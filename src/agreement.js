'use strict';
// The Venture Partner Agreement: finding the blanks in an agreement PDF, the values each partner's copy
// is filled with, VINC's signatory for the automatic countersignature, and installing the shipped agreement.
const fs = require('fs');
const path = require('path');
const db = require('./db');
const S = require('./settings');
const U = require('./util');
const config = require('./config');

/* ---------------- Finding the blanks ---------------- */

let pdfjsPromise = null;
/** pdf.js, loaded once. It warns about canvas support it doesn't need for reading text; keep that out of the logs. */
function pdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = (async () => {
      const { log, warn } = console;
      console.log = (...a) => (/^Warning: Cannot (load|polyfill)/.test(String(a[0])) ? undefined : log(...a));
      console.warn = (...a) => (/^Warning: Cannot (load|polyfill)/.test(String(a[0])) ? undefined : warn(...a));
      try { return await import('pdfjs-dist/legacy/build/pdf.mjs'); } finally { console.log = log; console.warn = warn; }
    })();
  }
  return pdfjsPromise;
}

// Label (the text just before a blank) → the field it asks for. Order matters: first match wins.
const FIELDS = [
  [/made on$/i, 'effective_date'],
  [/VP\/\d{4}\/?$/i, 'agreement_no'],
  [/VINC ID:?$/i, 'vinc_id'],
  [/City Seat:?$/i, 'city_seat'],
  [/Date of birth:?$/i, 'dob'],
  [/\bN?ame\s*:?$/i, 'name'],
  [/Address:?$/i, 'address'],
  [/PAN:?$/i, 'pan'],
  [/E-?mail:?$/i, 'email'],
  [/(Mobile|Phone):?$/i, 'mobile'],
  [/Signature:?$/i, 'signature'],
  [/Place:?$/i, 'place'],
  [/Date:?$/i, 'date'],
];
const UNDERSCORES = /_(?:[ \u00a0]*_)*/g;

/**
 * Every fill-in blank (a run of underscores) in an agreement PDF, with what it asks for.
 * Returns [{ page, field, x, y, w, size, side }] in PDF points; y is the text baseline.
 * Fields: effective_date, agreement_no, vinc_id, city_seat, name, address, address2, pan, email, mobile,
 * dob, place, date, partner_signature, company_signature, and "unknown" for anything else.
 */
async function findBlanks(buffer) {
  const lib = await pdfjs();
  const doc = await lib.getDocument({ data: new Uint8Array(buffer), verbosity: 0, isEvalSupported: false, useSystemFonts: false }).promise;
  const blanks = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const width = page.view[2] - page.view[0];
    const items = (await page.getTextContent()).items.filter((it) => it.str && it.str.trim());
    // Group into lines by baseline.
    const lines = [];
    for (const it of items) {
      const y = it.transform[5];
      let line = lines.find((l) => Math.abs(l.y - y) < 2);
      if (!line) { line = { y, items: [] }; lines.push(line); }
      line.items.push(it);
    }
    lines.sort((a, b) => b.y - a.y);
    const pageBlanks = [];
    for (const line of lines) {
      line.items.sort((a, b) => a.transform[4] - b.transform[4]);
      // Walk the line, splitting each item into text and underscore runs, keeping x positions.
      const runs = [];
      for (const it of line.items) {
        const x0 = it.transform[4]; const n = it.str.length; const per = n ? it.width / n : 0;
        const size = Math.abs(it.transform[3]) || it.height || 10;
        let last = 0;
        for (const m of it.str.matchAll(UNDERSCORES)) {
          if (m.index > last) runs.push({ kind: 'text', str: it.str.slice(last, m.index), x: x0 + per * last, x1: x0 + per * m.index });
          runs.push({ kind: 'blank', x: x0 + per * m.index, x1: x0 + per * (m.index + m[0].length), size });
          last = m.index + m[0].length;
        }
        if (last < n) runs.push({ kind: 'text', str: it.str.slice(last), x: x0 + per * last, x1: x0 + it.width });
      }
      // Join neighbouring underscore runs ("_ _ _" items split by pdf.js), and label each blank by the text before it.
      let label = '';
      let prev = null;
      let end = -1;
      for (const r of runs) {
        // A wide gap starts a new column: text from the other column is not this blank's label.
        if (end >= 0 && r.x - end > 18) label = '';
        end = r.x1;
        if (r.kind === 'text') {
          label = (r.str.trim().startsWith('·') ? '' : label) + r.str;
          label = label.replace(/.*·/, '');
          if (r.str.trim()) prev = null;
          continue;
        }
        if (prev && r.x - prev.x1 < 12) { prev.x1 = r.x1; continue; }
        prev = { page: p, x: r.x, x1: r.x1, y: line.y, size: r.size, label: label.trim(), side: r.x < width / 2 - 20 ? 'left' : 'right' };
        pageBlanks.push(prev);
        label = '';
      }
    }
    for (const b of pageBlanks) {
      let field = (FIELDS.find(([re]) => re.test(b.label)) || [])[1];
      if (!field && !b.label) {
        // A blank alone on its line continues the blank above it (a second address line).
        const above = pageBlanks.filter((o) => o !== b && o.y > b.y && o.y - b.y < 24 && Math.abs(o.x - b.x) < 60 && o.field).sort((a, c) => a.y - c.y)[0];
        if (above && /^address/.test(above.field)) field = 'address2';
      }
      if (field === 'signature') field = b.side === 'left' ? 'company_signature' : 'partner_signature';
      b.field = field || 'unknown';
    }
    for (const b of pageBlanks) blanks.push({ page: b.page, field: b.field, label: b.label.slice(-40), x: +b.x.toFixed(1), y: +b.y.toFixed(1), w: +(b.x1 - b.x).toFixed(1), size: +b.size.toFixed(1), side: b.side });
  }
  await doc.destroy();
  return blanks;
}

/** The blanks of an agreement, found once and kept on the row. */
async function blanksOf(agreement) {
  if (agreement.blanks) { try { return JSON.parse(agreement.blanks); } catch { /* look again */ } }
  let found = [];
  try { found = await findBlanks(fs.readFileSync(path.resolve(config.uploadDir, agreement.file))); } catch (err) { console.error('[agreement] could not read blanks:', err.message); }
  db.prepare('UPDATE agreements SET blanks = ? WHERE id = ?').run(JSON.stringify(found), agreement.id);
  return found;
}
/** Partner details the agreement asks for, that the signing form must collect. */
const asks = (blanks) => new Set(blanks.map((b) => b.field));

/* ---------------- VINC's signatory ---------------- */

// Kept in the settings table, but not in the Settings form: the admin sets them on the Agreements page.
const SIGNER_KEYS = ['company_signer_name', 'company_signer_title', 'company_signature_file'];
const rawGet = (k) => { const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(k); return r ? r.value : ''; };
function setSigner(values) {
  const put = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  for (const k of SIGNER_KEYS) if (values[k] !== undefined) put.run(k, String(values[k] || ''));
}

/** Who countersigns for VINC, and their signature image if the admin uploaded one. */
function companySigner() {
  const file = rawGet('company_signature_file');
  let image = null;
  if (file) {
    try {
      const data = fs.readFileSync(path.resolve(config.uploadDir, file));
      image = { data, type: /\.jpe?g$/i.test(file) ? 'jpg' : 'png' };
    } catch { image = null; }
  }
  return {
    name: rawGet('company_signer_name'),
    title: rawGet('company_signer_title') || 'HR',
    file,
    image,
    company: 'VINC Deeptech Private Limited',
  };
}

/* ---------------- The values for one partner ---------------- */

const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const longDate = (iso) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });

/** The next agreement number: VP/<year>/00001, counting every countersigned agreement. */
function nextAgreementNo() {
  const n = db.prepare('SELECT COUNT(*) c FROM signatures WHERE agreement_no IS NOT NULL').get().c + 1;
  return String(n).padStart(5, '0');
}

/** The PAN on file from KYC, if any. */
function panOnFile(userId) {
  const k = db.prepare('SELECT pan_enc FROM kyc WHERE user_id = ?').get(userId);
  return k ? U.decrypt(k.pan_enc) : '';
}

/**
 * The text that goes into each blank for this partner.
 * details: { name, address, pan, dob, place } from the signing form.
 */
function fillValues(user, details, { agreementNo, signedAt, citySeat }) {
  return {
    effective_date: longDate(signedAt),
    agreement_no: agreementNo,
    vinc_id: user.vinc_id || '',
    city_seat: citySeat,
    name: details.name,
    address: details.address,
    pan: details.pan,
    email: user.email,
    mobile: user.phone || '',
    dob: details.dob ? longDate(`${details.dob}T12:00:00Z`) : '',
    place: details.place,
    date: longDate(signedAt),
  };
}

/* ---------------- The shipped agreement ---------------- */

const SHIPPED = path.join(config.root, 'assets', 'agreements', 'VINC_Venture_Partner_Agreement.pdf');

/**
 * Add the Venture Partner Agreement that ships with the portal, once, and make it the one partners sign.
 * If the admin has it already (same file), nothing changes, so switching it off later sticks.
 */
async function installShipped() {
  if (!fs.existsSync(SHIPPED)) return null;
  const buf = fs.readFileSync(SHIPPED);
  const sha = U.sha256(buf);
  if (db.prepare('SELECT 1 FROM agreements WHERE sha256 = ?').get(sha)) return null;
  const rel = `agreements/${U.token(18)}.pdf`;
  fs.writeFileSync(path.resolve(config.uploadDir, rel), buf);
  let blanks = [];
  try { blanks = await findBlanks(buf); } catch (err) { console.error('[agreement] could not read blanks:', err.message); }
  const { PDFDocument } = require('pdf-lib');
  const pages = (await PDFDocument.load(buf)).getPageCount();
  const id = db.transaction(() => {
    db.prepare('UPDATE agreements SET active = 0').run();
    return db.prepare(`INSERT INTO agreements (title, version, file, sha256, size, pages, notes, active, blanks) VALUES (?,?,?,?,?,?,?,1,?)`)
      .run('Venture Partner Agreement', '2026.1', rel, sha, buf.length, pages, 'Shipped with the portal. Filled in with each partner\'s details and countersigned by VINC automatically.', JSON.stringify(blanks)).lastInsertRowid;
  })();
  console.log(`Venture Partner Agreement installed and made active (${blanks.length} blanks found).`);
  return id;
}

module.exports = { findBlanks, blanksOf, asks, companySigner, setSigner, fillValues, nextAgreementNo, panOnFile, installShipped, PAN_RE, longDate };
