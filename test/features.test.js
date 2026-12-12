'use strict';
// The Venture Partner Agreement (filled in and countersigned), the document vault, and proposal emails to schools.
process.env.MAIL_TRANSPORT = 'json'; // messages go to mail.outbox instead of a mail server
const { start, client } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const db = require('../src/db');
const pdf = require('../src/pdf');
const up = require('../src/uploads');
const P = require('../src/programme');
const mail = require('../src/mail');
const { createAdmin } = require('../scripts/create-admin');
const { signaturePng } = require('../src/png');

let srv;
let admin;
let partner;
const ADMIN = { email: 'admin@example.com', password: 'admin-password-1' };
const PARTNER = { name: 'Ravi Shankar', email: 'ravi@example.com', password: 'partner-pass-1' };
const user = () => db.prepare('SELECT * FROM users WHERE email = ?').get(PARTNER.email);
const mysuru = () => db.prepare("SELECT id FROM districts WHERE name = 'Mysuru'").get().id;
const sig = () => `data:image/png;base64,${signaturePng(PARTNER.name).toString('base64')}`;

/** The text of one page of a PDF. */
async function pageText(buf, n) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf), verbosity: 0 }).promise;
  const content = await (await doc.getPage(n)).getTextContent();
  return content.items.map((i) => i.str).join(' ');
}

test.before(async () => {
  srv = await start();
  createAdmin(ADMIN.email, ADMIN.password, 'Test Admin');
  admin = client(srv.base);
  partner = client(srv.base);
  await admin.login(ADMIN.email, ADMIN.password);
});
test.after(() => srv.close());

test('the Venture Partner Agreement ships with the portal, active, with its blanks mapped', () => {
  const a = P.currentAgreement();
  assert.equal(a.title, 'Venture Partner Agreement');
  assert.equal(a.pages, 14);
  const fields = JSON.parse(a.blanks).map((b) => `${b.page}:${b.field}`);
  assert.deepEqual(fields, ['1:effective_date', '1:agreement_no', '1:vinc_id', '1:city_seat', '1:name', '1:address', '1:address2', '1:pan',
    '1:email', '1:mobile', '1:dob', '11:name', '11:company_signature', '11:partner_signature', '11:place']);
});

test('the admin sets VINC\'s signatory', async () => {
  const res = await admin.upload('/admin/agreements/signer', { name: 'Meera Iyer', designation: 'HR Manager' },
    { signature: { buf: signaturePng('Meera Iyer'), name: 'meera.png', type: 'image/png' } }, { from: '/admin/agreements' });
  assert.equal(res.status, 302);
  const s = require('../src/agreement').companySigner();
  assert.equal(s.name, 'Meera Iyer');
  assert.equal(s.title, 'HR Manager');
  assert.ok(s.image && s.image.data.length > 100);
  assert.equal((await admin.get('/files/company-signature')).status, 200);
  assert.match(await admin.html('/admin/agreements'), /15 blanks found/);
});

test('a partner applies and is approved', async () => {
  await partner.post('/apply', {
    name: PARTNER.name, email: PARTNER.email, phone: '90000 55555', city: 'Mysuru', state: 'Karnataka', district: `t:${mysuru()}`, occupation: 'Student',
    password: PARTNER.password, password2: PARTNER.password, adult: 'on', consent: 'on',
  });
  await admin.post(`/admin/partners/${user().id}/approve`, { districts: mysuru() }, { from: `/admin/partners/${user().id}` });
  assert.equal(user().status, 'onboarding');
  assert.match(await partner.html('/app/agreement'), /Postal address/);
});

test('signing checks the details the blanks need, then fills them in and VINC countersigns', async () => {
  const base = { agree: 'on', typed_name: PARTNER.name, signature: sig(), address: '14, 2nd Cross, Saraswathipuram, Mysuru 570009', dob: '2001-06-15', pan: 'abcpk1234q', place: 'Mysuru' };
  const post = (f) => partner.post('/app/agreement/sign', f, { from: '/app/agreement' });
  assert.equal((await post({ ...base, address: 'Mysuru' })).status, 400, 'a full address');
  assert.equal((await post({ ...base, pan: 'ABC123' })).status, 400, 'a valid PAN');
  const young = new Date(); young.setFullYear(young.getFullYear() - 16);
  assert.equal((await post({ ...base, dob: young.toISOString().slice(0, 10) })).status, 400, '18 or older');
  assert.equal((await post({ ...base, place: '' })).status, 400, 'a place of signing');

  const res = await post(base);
  assert.equal(res.status, 302);
  const s = db.prepare('SELECT * FROM signatures WHERE user_id = ?').get(user().id);
  assert.match(s.agreement_no, /^VP\/\d{4}\/00001$/);
  assert.ok(s.countersigned_at);
  assert.equal(s.countersigned_by, 'Meera Iyer, HR Manager');
  const fields = JSON.parse(s.fields);
  assert.equal(fields.pan, 'ABXXXXX34Q', 'only a masked PAN is kept');
  assert.equal(user().address, base.address);
  assert.equal(user().dob, '2001-06-15');

  const signed = fs.readFileSync(up.abs(s.signed_file));
  assert.equal((await pdf.inspect(up.abs(s.signed_file))).pages, 15, '14 pages plus the certificate');
  const p1 = await pageText(signed, 1);
  for (const v of [PARTNER.name, user().vinc_id, 'Mysuru', 'ABCPK1234Q', PARTNER.email, '15 June 2001', s.agreement_no.split('/')[2]]) assert.ok(p1.includes(v), `page 1 has ${v}`);
  const cert = await pageText(signed, 15);
  assert.match(cert, /Meera Iyer, HR Manager/);
  assert.ok(cert.includes(s.agreement_no));
  for (let i = 0; i < 40 && !mail.outbox.some((m) => m.to === PARTNER.email); i++) await new Promise((r) => setTimeout(r, 50)); // sent in the background
  const copy = mail.outbox.find((m) => m.to === PARTNER.email && /signed/i.test(m.subject));
  assert.ok(copy, 'the signed copy is emailed to the partner');
  assert.equal(copy.attachments.length, 1);
  assert.match(await partner.html('/app/agreement'), /Countersigned by VINC/);
});

test('a second partner gets the next agreement number', () => {
  assert.equal(require('../src/agreement').nextAgreementNo(), '00002');
});

test('the admin publishes documents; partners read them and opens are counted', async () => {
  const buf = await pdf.sampleAgreement();
  const res = await admin.upload('/admin/documents', { title: 'VINC Lab brochure', category: 'Product', description: 'What schools get.', sendable: 'on', pinned: 'on', active: 'on' },
    { file: { buf, name: 'brochure.pdf', type: 'application/pdf' } });
  assert.equal(res.status, 302);
  await admin.post('/admin/documents', { title: 'Draft pricing', url: 'https://example.com/pricing' }, { from: '/admin/documents' });
  const docs = db.prepare('SELECT * FROM documents ORDER BY id').all();
  assert.equal(docs.length, 2);
  assert.equal(docs[1].active, 0, 'saved as a draft');
  const html = await partner.html('/app/documents');
  assert.match(html, /VINC Lab brochure/);
  assert.doesNotMatch(html, /Draft pricing/, 'drafts stay hidden');
  assert.notEqual((await partner.get(`/files/doc/${docs[1].id}`)).status, 200, 'a draft cannot be opened');
  const open = await partner.get(`/app/documents/${docs[0].id}/open`);
  assert.equal(open.status, 302);
  assert.equal((await partner.get(`/files/doc/${docs[0].id}`)).status, 200);
  assert.equal(db.prepare('SELECT opens FROM document_views WHERE user_id = ? AND document_id = ?').get(user().id, docs[0].id).opens, 2);
  assert.equal((await admin.get(`/admin/documents/${docs[0].id}/readers`)).status, 200);
  assert.equal((await client(srv.base).get(`/files/doc/${docs[0].id}`)).status, 302, 'files need a login');
});

test('an active partner emails a school a proposal with the chosen documents attached', async () => {
  // Finish onboarding: every required module.
  for (const { id } of db.prepare('SELECT id FROM modules WHERE active = 1 AND required = 1').all()) {
    await partner.get(`/app/training/${id}`);
    await partner.post(`/app/training/${id}/read`, {}, { from: `/app/training/${id}` });
    const answers = Object.fromEntries(db.prepare('SELECT id, answer FROM questions WHERE module_id = ?').all(id).map((q) => [`q${q.id}`, String(q.answer)]));
    await partner.post(`/app/training/${id}/quiz`, answers, { from: `/app/training/${id}` });
  }
  assert.equal(user().status, 'active');
  const sid = db.prepare("INSERT INTO schools (district_id, name, name_key, stage, created_by) VALUES (?, 'Marimallappa High School', 'marimallappa high school', 'contacted', ?)")
    .run(mysuru(), user().id).lastInsertRowid;
  const doc = db.prepare("SELECT id FROM documents WHERE title = 'VINC Lab brochure'").get().id;
  const page = await partner.html(`/app/schools/${sid}`);
  assert.match(page, /Email a proposal/);

  const form = { to: 'principal@school.example', to_name: 'Mrs. Lakshmi', subject: 'VINC Global proposal', body: 'Dear Madam,\n\nPlease find our proposal attached.', docs: String(doc), copy_me: 'on' };
  const send = (f) => partner.post(`/app/schools/${sid}/email`, f, { from: `/app/schools/${sid}` });
  const before = mail.outbox.length;
  await send({ ...form, to: 'not-an-email' });
  assert.equal(mail.outbox.length, before, 'a bad address is refused');
  const res = await send(form);
  assert.equal(res.status, 302);
  const m = mail.outbox[mail.outbox.length - 1];
  assert.equal(mail.outbox.length, before + 1);
  assert.equal(m.to.address, 'principal@school.example');
  assert.equal(m.replyTo.address, PARTNER.email, 'replies go to the partner');
  assert.equal(m.cc, PARTNER.email, 'a copy to the partner');
  assert.match(m.from.name, /Ravi Shankar via VINC Global/);
  assert.equal(m.attachments.length, 1);
  assert.match(m.attachments[0].filename, /Proposal.*\.pdf$/);
  assert.match(m.text, /never collect/i);

  const e = db.prepare('SELECT * FROM school_emails WHERE school_id = ?').get(sid);
  assert.equal(e.status, 'sent');
  assert.equal(db.prepare('SELECT stage, contact_email FROM schools WHERE id = ?').get(sid).stage, 'proposal');
  const prop = await partner.get(`/files/proposal/${e.id}`);
  assert.equal(prop.status, 200);
  const pages = (await pdf.inspect(up.abs(e.proposal_file))).pages;
  assert.equal(pages, 2, 'the cover page plus the brochure');
  assert.match(await admin.html(`/admin/schools/${sid}`), /principal@school\.example/);
});

test('the admin sends a test email and sees the new pages', async () => {
  const before = mail.outbox.length;
  const res = await admin.post('/admin/settings/test-email', { to: 'ops@example.com' }, { from: '/admin/settings' });
  assert.equal(res.status, 302);
  assert.equal(mail.outbox.length, before + 1);
  for (const p of ['/admin/documents', '/admin/agreements', '/admin/settings', `/admin/documents?edit=1`]) assert.equal((await admin.get(p)).status, 200, p);
});
