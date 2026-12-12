'use strict';
// PDF work with pdf-lib: checking uploads, stamping signed agreements, and the demo agreement.
const fs = require('fs');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const U = require('./util');

const INK = rgb(0.169, 0.102, 0.063);
const MUTED = rgb(0.43, 0.33, 0.26);
const AMBER = rgb(0.85, 0.54, 0.11);
const TEAL = rgb(0.12, 0.44, 0.4);

/** Check an uploaded PDF opens; returns its page count. */
async function inspect(filePath) {
  const doc = await PDFDocument.load(fs.readFileSync(filePath), { ignoreEncryption: true });
  return { pages: doc.getPageCount() };
}

// pdf-lib's standard fonts only encode WinAnsi; swap characters they cannot draw.
const safe = (s) => String(s ?? '').replace(/₹/g, 'Rs ').replace(/[–—]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/…/g, '...').replace(/·/g, '-').replace(/[^\x20-\x7E\xA0-\xFF\n]/g, '?');

function wrap(text, font, size, width) {
  const lines = [];
  for (const para of safe(text).split('\n')) {
    let line = '';
    for (let word of para.split(/\s+/)) {
      // Break strings with no spaces (hashes, long URLs) that would run off the page.
      while (font.widthOfTextAtSize(word, size) > width) {
        let n = word.length - 1;
        while (n > 1 && font.widthOfTextAtSize(word.slice(0, n), size) > width) n--;
        if (line) { lines.push(line); line = ''; }
        lines.push(word.slice(0, n));
        word = word.slice(n);
      }
      const t = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(t, size) > width && line) { lines.push(line); line = word; } else line = t;
    }
    lines.push(line);
  }
  return lines;
}

/** Fit text into a width: shrink the font down to 60% of size, then cut it. */
function fitText(t, font, size, width) {
  let sz = size;
  const str = safe(t);
  while (sz > size * 0.6 && font.widthOfTextAtSize(str, sz) > width) sz -= 0.25;
  let out = str;
  while (out.length > 1 && font.widthOfTextAtSize(out, sz) > width) out = out.slice(0, -1);
  return { text: out, size: sz };
}

/**
 * Fill an agreement's blanks with the partner's details and both signatures. Values sit on the dashed
 * line, as a filled-in form would. blanks: from agreement.findBlanks; values: field → text.
 */
async function fillBlanks(doc, { blanks, values, partnerPng, company, signedAt }) {
  if (!blanks || !blanks.length) return;
  const pages = doc.getPages();
  const serif = await doc.embedFont(StandardFonts.TimesRoman);
  const script = await doc.embedFont(StandardFonts.TimesRomanBoldItalic);
  const small = await doc.embedFont(StandardFonts.Helvetica);
  const PEN = rgb(0.08, 0.16, 0.42);
  const when = U.fmtDateTime(signedAt) + ' IST';
  // A long address runs on from the first address line to the second.
  const addr = blanks.find((b) => b.field === 'address');
  const addr2 = blanks.find((b) => b.field === 'address2');
  const split = {};
  if (addr && values.address) {
    const size = Math.min(addr.size, 10.5);
    const lines = wrap(values.address, serif, size, addr.w - 4);
    if (addr2 && lines.length > 1) {
      const first = lines[0];
      split.address = first;
      split.address2 = safe(values.address).slice(first.length).trim();
    }
  }
  const sigPng = partnerPng ? await doc.embedPng(partnerPng) : null;
  let coPng = null;
  if (company && company.image) {
    try { coPng = company.image.type === 'jpg' ? await doc.embedJpg(company.image.data) : await doc.embedPng(company.image.data); } catch { coPng = null; }
  }
  for (const b of blanks) {
    const page = pages[b.page - 1];
    if (!page) continue;
    const caption = (t) => {
      const c = fitText(t, small, 6.2, Math.max(b.w + 40, 150));
      page.drawText(c.text, { x: b.x, y: b.y - 9, size: c.size, font: small, color: MUTED });
    };
    if (b.field === 'partner_signature' && sigPng) {
      const d = sigPng.scaleToFit(Math.min(b.w, 150), 30);
      page.drawImage(sigPng, { x: b.x + 4, y: b.y - 1, width: d.width, height: d.height });
      caption(`Signed electronically - ${when}`);
      continue;
    }
    if (b.field === 'company_signature' && company) {
      if (coPng) {
        const d = coPng.scaleToFit(Math.min(b.w, 150), 30);
        page.drawImage(coPng, { x: b.x + 4, y: b.y - 1, width: d.width, height: d.height });
      } else {
        const t = fitText(company.name || 'VINC Deeptech Pvt. Ltd.', script, 14, b.w);
        page.drawText(t.text, { x: b.x + 4, y: b.y + 2, size: t.size, font: script, color: PEN });
      }
      caption(`Countersigned electronically - ${when}`);
      continue;
    }
    const v = split[b.field] !== undefined ? split[b.field] : values[b.field];
    if (!v) continue;
    const t = fitText(v, serif, Math.min(b.size, 10.5), b.w - 4);
    page.drawText(t.text, { x: b.x + 3, y: b.y + 1.8, size: t.size, font: serif, color: PEN });
  }
}

/**
 * The signed copy: the agreement with the partner's details filled in, the partner's signature and
 * VINC's countersignature, a footer stamp on every page, and a signature certificate as the last page.
 */
async function signAgreement({ originalPath, signaturePng, agreement, signer, signedAt, ip, userAgent, docSha, blanks, values, company, agreementNo }) {
  const original = fs.readFileSync(originalPath);
  let doc;
  try {
    doc = await PDFDocument.load(original, { ignoreEncryption: true });
  } catch {
    doc = await PDFDocument.create();
  }
  await fillBlanks(doc, { blanks, values, partnerPng: signaturePng, company, signedAt });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const when = U.fmtDateTime(signedAt) + ' IST';
  const ref = agreementNo ? `Agreement ${agreementNo}. ` : '';
  const stamp = safe(`${ref}Signed electronically by ${signer.name} (${signer.vinc_id}) on ${when}${company ? ' and countersigned by VINC Deeptech Private Limited' : ''}. Certificate on the last page.`);
  for (const page of doc.getPages()) {
    const { width } = page.getSize();
    page.drawText(stamp, { x: 24, y: 12, size: 6.5, font, color: MUTED, maxWidth: width - 48 });
  }

  const page = doc.addPage([595.28, 841.89]);
  const W = 595.28; const M = 56;
  let y = 780;
  page.drawRectangle({ x: 0, y: 812, width: W, height: 30, color: INK });
  page.drawText('VINC GLOBAL - PARTNER PORTAL', { x: M, y: 823, size: 9, font: bold, color: rgb(0.94, 0.71, 0.3) });
  page.drawText('Electronic signature certificate', { x: M, y, size: 22, font: bold, color: INK }); y -= 26;
  page.drawText(safe(`${agreement.title} - version ${agreement.version}${agreementNo ? ` - ${agreementNo}` : ''}`), { x: M, y, size: 12, font, color: MUTED }); y -= 30;

  const table = (heading, rows) => {
    page.drawText(safe(heading), { x: M, y, size: 10, font: bold, color: TEAL }); y -= 18;
    for (const [k, v] of rows) {
      page.drawText(safe(k).toUpperCase(), { x: M, y, size: 7.5, font: bold, color: MUTED });
      const lines = wrap(v, font, 10, W - M * 2 - 170);
      lines.forEach((ln, i) => page.drawText(ln, { x: M + 170, y: y - i * 13, size: 10, font, color: INK }));
      y -= 13 * lines.length + 7;
    }
    y -= 8;
  };
  table('The Venture Partner', [
    ['Signed by', signer.name], ['VINC ID', signer.vinc_id], ['Email', signer.email], ['Phone', signer.phone || '-'],
    ['City seat', signer.districts || '-'], ['Typed name', signer.typedName], ['Signed at', when], ['IP address', ip || '-'],
    ['Device', (userAgent || '-').slice(0, 110)],
  ]);
  if (company) {
    table('VINC Deeptech Private Limited', [
      ['Countersigned by', [company.name, company.title].filter(Boolean).join(', ') || 'VINC Deeptech Private Limited'],
      ['Countersigned at', `${when}, automatically on receipt of the Partner's signature through the portal`],
    ]);
  }
  table('The document', [['Original SHA-256', docSha]]);

  page.drawText('PARTNER SIGNATURE', { x: M, y, size: 7.5, font: bold, color: MUTED }); y -= 8;
  const png = await doc.embedPng(signaturePng);
  const dims = png.scaleToFit(230, 80);
  page.drawRectangle({ x: M, y: y - 90, width: 260, height: 90, borderColor: rgb(0.86, 0.8, 0.68), borderWidth: 1, color: rgb(1, 0.98, 0.94) });
  page.drawImage(png, { x: M + 15, y: y - 85 + (80 - dims.height) / 2, width: dims.width, height: dims.height });
  y -= 110;
  const consent = `By signing, ${signer.name} confirmed they had read the agreement in full, that the details filled in are correct, agreed to be bound by it, and consented to sign electronically under the Information Technology Act, 2000 (clause 13.4).${company ? ' VINC Deeptech Private Limited countersigned it electronically at the same time.' : ''} The SHA-256 fingerprint identifies the exact document that was signed: any change to the original produces a different fingerprint.`;
  for (const ln of wrap(consent, font, 9, W - M * 2)) { page.drawText(ln, { x: M, y, size: 9, font, color: MUTED }); y -= 12.5; }
  page.drawLine({ start: { x: M, y: 70 }, end: { x: W - M, y: 70 }, thickness: 1, color: AMBER });
  page.drawText('Generated by the VINC partner portal. Keep this copy for your records.', { x: M, y: 54, size: 8.5, font, color: TEAL });
  return Buffer.from(await doc.save());
}

/** A clearly-marked sample agreement for the demo data. Replace it with your own in Admin → Agreements. */
async function sampleAgreement() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const W = 595.28; const H = 841.89; const M = 60;
  const sections = [
    ['SAMPLE ONLY', 'This is a placeholder created by the demo data so the signing flow can be tried. It is not legal advice and not a real agreement. Upload your own agreement in Admin > Agreements.'],
    ['1. Engagement', 'VINC engages the Partner as an independent sales partner to introduce VINC products and services to schools in the district(s) assigned in the portal. Nothing in this agreement makes the Partner an employee of VINC.'],
    ['2. Exclusive district', 'While this agreement is in force, VINC will not assign the Partner\'s district to another sales partner, and the Partner will work only in that district. The admin may change districts with notice in the portal.'],
    ['3. Points and payouts', 'The Partner earns points for verified activity and confirmed sales at the rates published in the portal. Points are converted to money at the published rate, paid monthly to the Partner\'s verified bank account, after deduction of tax at source where applicable.'],
    ['4. Conduct', 'The Partner will represent VINC honestly, quote only approved prices, never claim any affiliation with or endorsement by NCERT or CBSE, log only genuine visits, and keep school contacts and VINC information confidential.'],
    ['5. Training', 'The Partner will complete the training modules in the portal before starting work, and any new required modules within 14 days of publication.'],
    ['6. Exit', 'Either party may end this agreement with 15 days\' notice through the portal. The Partner will hand over all open school leads and sign the exit declaration. Approved points are settled in a final payout.'],
    ['7. Governing law', 'This agreement is governed by the laws of India, with courts at Bengaluru having jurisdiction.'],
  ];
  let page = doc.addPage([W, H]);
  let y = H - 70;
  page.drawText('VINC Sales Partner Agreement', { x: M, y, size: 22, font: bold, color: INK }); y -= 22;
  page.drawText('Version 1.0 - SAMPLE', { x: M, y, size: 11, font, color: AMBER }); y -= 34;
  for (const [h, body] of sections) {
    if (y < 140) { page = doc.addPage([W, H]); y = H - 70; }
    page.drawText(safe(h), { x: M, y, size: 12.5, font: bold, color: INK }); y -= 18;
    for (const ln of wrap(body, font, 10.5, W - M * 2)) { page.drawText(ln, { x: M, y, size: 10.5, font, color: INK }); y -= 15; }
    y -= 12;
  }
  return Buffer.from(await doc.save());
}

/**
 * A proposal for one school: a cover page addressed to the school and signed off by the partner,
 * followed by every page of the chosen PDF documents. Returns { buffer, pages, skipped } where
 * skipped lists documents that could not be read as PDFs.
 */
async function proposalPack({ school, contact, partner, docs, date }) {
  const doc = await PDFDocument.create();
  doc.setTitle(safe(`VINC Global proposal for ${school.name}`));
  doc.setAuthor('VINC Deeptech Pvt. Ltd.');
  doc.setCreator('VINC partner portal');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const serif = await doc.embedFont(StandardFonts.TimesRomanItalic);
  const W = 595.28; const H = 841.89; const M = 60;
  const page = doc.addPage([W, H]);
  const text = (t, x, y, size, f = font, color = INK) => page.drawText(safe(t), { x, y, size, font: f, color });

  // Band with the brand, as on vinc-global.com
  page.drawRectangle({ x: 0, y: H - 150, width: W, height: 150, color: INK });
  text('VINC', M, H - 78, 34, bold, rgb(0.97, 0.94, 0.89));
  text('GLOBAL', M + bold.widthOfTextAtSize('VINC', 34) + 10, H - 78, 12, bold, rgb(0.94, 0.71, 0.3));
  text('Skill education for schools  -  VINC Lab, Kaushal Bodh LMS, Composite Skill Labs, Learning Centres', M, H - 108, 9.5, font, rgb(0.85, 0.8, 0.72));
  [AMBER, rgb(0.76, 0.33, 0.2), TEAL, rgb(0.48, 0.25, 0.42)].forEach((c, i) => page.drawRectangle({ x: M + i * ((W - 2 * M) / 4), y: H - 150, width: (W - 2 * M) / 4, height: 6, color: c }));

  let y = H - 210;
  text('PROPOSAL', M, y, 10, bold, MUTED); y -= 34;
  for (const ln of wrap(school.name, bold, 26, W - 2 * M)) { text(ln, M, y, 26, bold); y -= 30; }
  const place = [school.locality, school.district_name].filter(Boolean).join(', ');
  if (place) { text(place, M, y, 12, font, MUTED); y -= 18; }
  text(U.fmtDate(date), M, y, 11, font, MUTED); y -= 46;

  const col = (label, lines, x, top) => {
    let yy = top;
    text(label.toUpperCase(), x, yy, 8.5, bold, MUTED); yy -= 18;
    lines.filter(Boolean).forEach((l, i) => { text(l, x, yy, i ? 10.5 : 12, i ? font : bold, i ? INK : INK); yy -= i ? 15 : 17; });
    return yy;
  };
  const half = (W - 2 * M) / 2;
  const y1 = col('Prepared for', [contact.name || 'The Principal', contact.role, school.name], M, y);
  const y2 = col('Prepared by', [partner.name, `VINC Venture Partner - ${partner.city || 'India'}`, partner.vinc_id ? `VINC ID ${partner.vinc_id}` : '', partner.phone, partner.email], M + half, y);
  y = Math.min(y1, y2) - 26;

  if (docs.length) {
    page.drawLine({ start: { x: M, y: y + 8 }, end: { x: W - M, y: y + 8 }, thickness: 0.8, color: rgb(0.86, 0.8, 0.68) });
    y -= 14;
    text('IN THIS PROPOSAL', M, y, 8.5, bold, MUTED); y -= 20;
    docs.forEach((d, i) => { text(`${i + 1}.  ${d.title}`, M, y, 11.5); y -= 18; });
    y -= 10;
  }

  const note = 'Prices, scope and timelines in this proposal are confirmed by VINC Deeptech Pvt. Ltd. All payments are made only to VINC Deeptech Pvt. Ltd.\'s official bank account or payment link: VINC partners never collect money. Kaushal Bodh is an NCERT textbook series; VINC is an independent provider and is not affiliated with or endorsed by NCERT or CBSE.';
  let ny = 150;
  for (const ln of wrap(note, font, 8.5, W - 2 * M)) { text(ln, M, ny, 8.5, font, MUTED); ny -= 12; }
  page.drawLine({ start: { x: M, y: 92 }, end: { x: W - M, y: 92 }, thickness: 1, color: AMBER });
  text('VINC DEEPTECH PVT. LTD.  -  info@vinc-global.com  -  vinc-global.com', M, 74, 9, bold, INK);
  text('Unit 2201A, 22nd Floor, World Trade Center, Brigade Gateway, Malleshwaram, Bengaluru 560055', M, 60, 8.5, font, MUTED);
  page.drawText(safe('Thank you for your time.'), { x: W - M - serif.widthOfTextAtSize('Thank you for your time.', 13), y: 74, size: 13, font: serif, color: TEAL });

  let pages = 1;
  const skipped = [];
  for (const d of docs) {
    try {
      const src = await PDFDocument.load(fs.readFileSync(d.path), { ignoreEncryption: true });
      const copied = await doc.copyPages(src, src.getPageIndices());
      copied.forEach((p) => doc.addPage(p));
      pages += copied.length;
    } catch {
      skipped.push(d.title);
    }
  }
  return { buffer: Buffer.from(await doc.save()), pages, skipped };
}

module.exports = { inspect, signAgreement, sampleAgreement, proposalPack, safe, wrap };
