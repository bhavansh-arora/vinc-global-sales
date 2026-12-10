'use strict';
// The whole journey through HTTP: apply, approval, e-signature, training, a visit,
// admin review, plus CSRF and access checks.
const { start, client } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const db = require('../src/db');
const pdf = require('../src/pdf');
const up = require('../src/uploads');
const P = require('../src/programme');
const U = require('../src/util');
const { createAdmin } = require('../scripts/create-admin');
const { signaturePng } = require('../src/png');

let srv;
let admin;
let partner;
const ADMIN = { email: 'admin@example.com', password: 'admin-password-1' };
const PARTNER = { name: 'Asha Kumar', email: 'asha@example.com', password: 'partner-pass-1' };
const userId = () => db.prepare('SELECT id FROM users WHERE email = ?').get(PARTNER.email).id;
const userRow = () => db.prepare('SELECT * FROM users WHERE email = ?').get(PARTNER.email);

test.before(async () => {
  srv = await start();
  createAdmin(ADMIN.email, ADMIN.password, 'Test Admin');
  admin = client(srv.base);
  partner = client(srv.base);
});
test.after(() => srv.close());

test('public pages load and private ones ask for a login', async () => {
  const anon = client(srv.base);
  for (const p of ['/', '/apply', '/login', '/healthz']) assert.equal((await anon.get(p)).status, 200, p);
  assert.equal((await anon.get('/no-such-page')).status, 404);
  const res = await anon.get('/admin');
  assert.equal(res.status, 302);
  assert.match(res.headers.get('location'), /^\/login\?next=/);
});

test('security headers: strict CSP with no inline scripts', async () => {
  const res = await client(srv.base).get('/');
  const csp = res.headers.get('content-security-policy');
  assert.match(csp, /script-src 'self'/);
  assert.doesNotMatch(csp, /script-src[^;]*unsafe-inline/);
  assert.equal(res.headers.get('x-powered-by'), null);
});

test('a form posted without a CSRF token is refused', async () => {
  const res = await client(srv.base).post('/login', { login: ADMIN.email, password: ADMIN.password }, { csrf: false });
  assert.equal(res.status, 403);
});

test('an admin can be given a short login ID', async () => {
  const id = createAdmin(ADMIN.email, ADMIN.password, 'Test Admin', { loginId: 'admin' });
  assert.equal(db.prepare('SELECT vinc_id FROM users WHERE id = ?').get(id).vinc_id, 'ADMIN');
  const res = await client(srv.base).login('admin', ADMIN.password);
  assert.equal(res.headers.get('location'), '/admin');
  assert.throws(() => createAdmin('other-admin@example.com', 'another-pass-1', 'Other', { loginId: 'Admin' }), /already in use/);
  assert.throws(() => createAdmin(ADMIN.email, ADMIN.password, 'Test Admin', { loginId: 'VG-SAL-1' }), /login ID/);
});

test('the admin uploads and activates an agreement', async () => {
  await admin.login(ADMIN.email, ADMIN.password);
  const buf = await pdf.sampleAgreement();
  const res = await admin.upload('/admin/agreements', { title: 'Partner Agreement', version: '1.0', activate: 'on' },
    { file: { buf, name: 'agreement.pdf', type: 'application/pdf' } });
  assert.equal(res.status, 302);
  const a = P.currentAgreement();
  assert.ok(a, 'an active agreement exists');
  assert.equal(a.pages, 1);
});

test('the sign-up form checks the state and district', async () => {
  const page = await client(srv.base).html('/apply');
  assert.match(page, /name="state"/);
  assert.match(page, /Maharashtra/, 'every state is offered');
  // A district that a city territory covers is offered through that territory.
  const mangaluru = db.prepare("SELECT id FROM districts WHERE name = 'Mangaluru' AND state = 'Karnataka'").get().id;
  const ka = await client(srv.base).html('/apply?state=Karnataka');
  assert.match(page + ka, /Mangaluru \(Dakshina Kannada\)/);
  assert.doesNotMatch(page + ka, /value="n:Dakshina Kannada"/);
  const nashik = db.prepare("SELECT id FROM districts WHERE name = 'Nashik' AND state = 'Maharashtra'").get().id;
  const visitor = client(srv.base);
  await visitor.get('/apply');
  const base_ = { name: 'Test Person', phone: '90000 55555', city: 'Nashik', occupation: 'Student', password: 'longpassword1', password2: 'longpassword1', adult: 'on', consent: 'on' };
  let r = await visitor.post('/apply', { ...base_, email: 'nostate@example.com', district: `t:${nashik}` }, { from: '/apply' });
  assert.equal(r.status, 400, 'a state is required');
  r = await visitor.post('/apply', { ...base_, email: 'wrongstate@example.com', state: 'Kerala', district: `t:${nashik}` }, { from: '/apply' });
  assert.equal(r.status, 400, 'the district must belong to the state');
  r = await visitor.post('/apply', { ...base_, email: 'covered@example.com', state: 'Karnataka', district: 'n:Dakshina Kannada' }, { from: '/apply' });
  assert.equal(r.status, 400, 'a covered district is picked through its territory');
  r = await visitor.post('/apply', { ...base_, email: 'typed@example.com', state: 'Goa', district: 'other', district_other: '' }, { from: '/apply' });
  assert.equal(r.status, 400, 'a typed district needs a name');
  r = await visitor.post('/apply', { ...base_, email: 'nashik@example.com', state: 'Maharashtra', district: `t:${nashik}` }, { from: '/apply' });
  assert.equal(r.status, 302);
  assert.equal(db.prepare('SELECT preferred_district_id p FROM users WHERE email = ?').get('nashik@example.com').p, nashik);
  const visitor2 = client(srv.base);
  await visitor2.get('/apply');
  r = await visitor2.post('/apply', { ...base_, email: 'navapur@example.com', state: 'Maharashtra', district: 'other', district_other: 'Navapur' }, { from: '/apply' });
  assert.equal(r.status, 302);
  const u = db.prepare('SELECT * FROM users WHERE email = ?').get('navapur@example.com');
  assert.equal(u.pref_state, 'Maharashtra');
  assert.equal(u.pref_district, 'Navapur');
  assert.equal(u.preferred_district_id, null, 'Navapur is not a VINC territory');
  // The admin sees it and can make it a territory in one click, once the tier has room.
  const detail = await admin.html(`/admin/partners/${u.id}`);
  assert.match(detail, /Navapur, Maharashtra/);
  assert.match(detail, /Add it as a territory/);
  const S = require('../src/settings');
  const limit = S.get('tier4_cities');
  S.set('tier4_cities', limit + 1);
  r = await admin.post('/admin/districts', { name: 'Navapur', state: 'Maharashtra', tier: '4', back: `/admin/partners/${u.id}` }, { from: `/admin/partners/${u.id}` });
  S.set('tier4_cities', limit);
  assert.equal(r.headers.get('location'), `/admin/partners/${u.id}`);
  assert.equal(db.prepare("SELECT tier FROM districts WHERE name = 'Navapur' AND state = 'Maharashtra'").get().tier, 4);
  db.prepare("DELETE FROM users WHERE email IN ('navapur@example.com', 'nashik@example.com')").run();
  db.prepare("DELETE FROM districts WHERE name = 'Navapur'").run();
});

test('someone applies and waits for approval', async () => {
  const district = db.prepare("SELECT id FROM districts WHERE name = 'Mysuru'").get().id;
  const res = await partner.post('/apply', {
    name: PARTNER.name, email: PARTNER.email, phone: '90000 12345', city: 'Mysuru', state: 'Karnataka', district: `t:${district}`, occupation: 'Student',
    password: PARTNER.password, password2: PARTNER.password, adult: 'on', consent: 'on',
  });
  assert.equal(res.status, 302);
  assert.equal(userRow().status, 'applied');
  assert.equal(userRow().preferred_district_id, district);
  assert.equal(userRow().pref_state, 'Karnataka');
  assert.match(await partner.html('/app'), /application/i);
  const blocked = await partner.get('/app/wallet');
  assert.equal(blocked.status, 302, 'applicants cannot open the working pages');
});

test('a partner cannot open admin pages', async () => {
  assert.equal((await partner.get('/admin')).status, 403);
  assert.equal((await partner.get('/admin/kyc')).status, 403);
});

test('the admin approves with a district and a VINC ID is issued', async () => {
  const district = db.prepare("SELECT id FROM districts WHERE name = 'Mysuru'").get().id;
  const res = await admin.post(`/admin/partners/${userId()}/approve`, { districts: district }, { from: `/admin/partners/${userId()}` });
  assert.equal(res.status, 302);
  const u = userRow();
  assert.equal(u.status, 'onboarding');
  assert.match(u.vinc_id, /^VG-SAL-/);
  assert.deepEqual(P.districtsOf(u.id).map((d) => d.id), [district], 'the partner holds a seat in Mysuru');
  assert.equal((await partner.get('/app/visits/new')).status, 302, 'no visits before onboarding is done');
});

test('signing needs the exact name and a drawn signature, then stamps a signed copy', async () => {
  const sig = `data:image/png;base64,${signaturePng(PARTNER.name).toString('base64')}`;
  const wrong = await partner.post('/app/agreement/sign', { agree: 'on', typed_name: 'Someone Else', signature: sig }, { from: '/app/agreement' });
  assert.equal(wrong.status, 400);
  const empty = await partner.post('/app/agreement/sign', { agree: 'on', typed_name: PARTNER.name, signature: '' }, { from: '/app/agreement' });
  assert.equal(empty.status, 400);
  const ok = await partner.post('/app/agreement/sign', { agree: 'on', typed_name: PARTNER.name.toLowerCase(), signature: sig }, { from: '/app/agreement' });
  assert.equal(ok.status, 302);
  const s = db.prepare('SELECT * FROM signatures WHERE user_id = ?').get(userId());
  assert.ok(s);
  assert.equal(s.doc_sha256, P.currentAgreement().sha256);
  const signed = fs.readFileSync(up.abs(s.signed_file));
  assert.equal((await pdf.inspect(up.abs(s.signed_file))).pages, 2, 'original page plus the certificate page');
  assert.ok(signed.length > 1000);
  const dl = await partner.get(`/files/signed/${s.id}`);
  assert.equal(dl.status, 200);
  assert.equal(dl.headers.get('content-type'), 'application/pdf');
  assert.equal((await client(srv.base).get(`/files/signed/${s.id}`)).status, 302, 'files need a login');
});

test('passing every module certifies the partner and activates the account', async () => {
  const mods = db.prepare('SELECT id FROM modules WHERE active = 1 AND required = 1').all();
  const first = mods[0].id;
  const qs = db.prepare('SELECT id, answer FROM questions WHERE module_id = ?').all(first);
  await partner.get(`/app/training/${first}`);
  await partner.post(`/app/training/${first}/read`, {}, { from: `/app/training/${first}` });
  const wrongAnswers = Object.fromEntries(qs.map((q) => [`q${q.id}`, String((q.answer + 1) % 4)]));
  await partner.post(`/app/training/${first}/quiz`, wrongAnswers, { from: `/app/training/${first}` });
  assert.equal(db.prepare('SELECT passed_at FROM progress WHERE user_id = ? AND module_id = ?').get(userId(), first).passed_at, null);

  for (const { id } of mods) {
    await partner.get(`/app/training/${id}`);
    await partner.post(`/app/training/${id}/read`, {}, { from: `/app/training/${id}` });
    const answers = Object.fromEntries(db.prepare('SELECT id, answer FROM questions WHERE module_id = ?').all(id).map((q) => [`q${q.id}`, String(q.answer)]));
    await partner.post(`/app/training/${id}/quiz`, answers, { from: `/app/training/${id}` });
  }
  const u = userRow();
  assert.ok(u.certified_at, 'certified');
  assert.equal(u.status, 'active');
  assert.equal(P.balance(u.id), 250, 'certification bonus');
  assert.equal((await partner.get('/app/certificate')).status, 200);
});

test('logging a visit to a new school earns visit and lead points; duplicates are caught', async () => {
  const district = db.prepare("SELECT id FROM districts WHERE name = 'Mysuru'").get().id;
  const form = {
    school_id: 'new', ns_name: "St. Joseph's High School", ns_district: district, ns_board: 'CBSE', visit_date: U.today(), // India time, as the server checks
    visit_type: 'first_visit', person_met: 'Mrs. Rao', person_role: 'Principal', interest: '4', sentiment: 'positive',
    feedback: 'Principal wants a demo for the Grade 7 teachers next week.', next_step: 'Book the demo',
  };
  const res = await partner.post('/app/visits', form, { from: '/app/visits/new' });
  assert.equal(res.status, 302);
  const v = db.prepare('SELECT * FROM visits WHERE user_id = ?').get(userId());
  assert.equal(v.points, 50);
  assert.equal(P.balance(userId()), 250 + 50 + 10);
  const dup = await partner.post('/app/visits', { ...form, ns_name: 'st josephs high school' }, { from: '/app/visits/new' });
  assert.equal(dup.status, 400, 'the same school cannot be added twice');
});

test('partners only see their own schools and files', async () => {
  const other = db.prepare("SELECT id FROM districts WHERE name = 'Udupi'").get().id;
  const sid = db.prepare("INSERT INTO schools (district_id, name, name_key) VALUES (?, 'Elsewhere School', 'elsewhere school')").run(other).lastInsertRowid;
  const res = await partner.get(`/app/schools/${sid}`);
  assert.notEqual(res.status, 200);
  assert.notEqual((await partner.get('/files/kyc/1/pan')).status, 200);
});

test('a city holds as many partners as its tier allows, and each keeps their own schools', async () => {
  const mysuru = db.prepare("SELECT * FROM districts WHERE name = 'Mysuru'").get();
  assert.equal(mysuru.tier, 2);
  assert.equal(P.seatsPerCity(2), 3);
  const bcrypt = require('bcryptjs');
  const mk = (name, email) => db.prepare(`INSERT INTO users (role, name, email, password_hash, status, vinc_id) VALUES ('exec', ?, ?, ?, 'active', ?)`)
    .run(name, email, bcrypt.hashSync('second-partner-1', 4), `VG-SAL-T${email.length}${name.length}`).lastInsertRowid;
  const ravi = mk('Ravi Gowda', 'ravi@example.com');
  const meena = mk('Meena Das', 'meena@example.com');
  const extra = mk('Extra Person', 'extra-person@example.com');
  assert.equal(P.takeSeat(ravi, mysuru.id), 'ok');
  assert.equal(P.takeSeat(ravi, mysuru.id), 'already');
  assert.equal(P.takeSeat(meena, mysuru.id), 'ok');
  assert.equal(P.takeSeat(extra, mysuru.id), 'full', 'a Tier 2 city takes 3 partners, no more');
  const t = P.territories().find((d) => d.id === mysuru.id);
  assert.equal(t.filled, 3);
  assert.equal(t.open, 0);

  // The partner's school from the visit test is theirs alone.
  const asha = db.prepare("SELECT id FROM schools WHERE name = ?").get("St. Joseph's High School");
  assert.equal(db.prepare('SELECT owner_id FROM schools WHERE id = ?').get(asha.id).owner_id, userId());
  const second = client(srv.base);
  await second.login('ravi@example.com', 'second-partner-1');
  assert.equal((await second.get(`/app/schools/${asha.id}`)).status, 404, 'another partner in the same city cannot open it');
  assert.equal((await partner.get(`/app/schools/${asha.id}`)).status, 200);

  // An unassigned school in the city is open to every partner there until one of them works it.
  const open = db.prepare("INSERT INTO schools (district_id, name, name_key) VALUES (?, 'Open Lead School', 'open lead school')").run(mysuru.id).lastInsertRowid;
  assert.equal((await second.get(`/app/schools/${open}`)).status, 200);
  assert.equal((await partner.get(`/app/schools/${open}`)).status, 200);
  db.prepare('UPDATE schools SET owner_id = ? WHERE id = ?').run(ravi, open);
  assert.equal((await partner.get(`/app/schools/${open}`)).status, 404, 'once claimed it belongs to that partner');

  // The admin's applicant page reports a full city.
  const r = await admin.post(`/admin/partners/${extra}/districts`, { add: String(mysuru.id) }, { from: `/admin/partners/${extra}` });
  assert.equal(r.status, 302);
  assert.equal(P.districtsOf(extra).length, 0);

  // Taking a partner out releases their schools in that city.
  P.leaveSeat(ravi, mysuru.id);
  assert.equal(db.prepare('SELECT owner_id FROM schools WHERE id = ?').get(open).owner_id, null);
  P.leaveSeat(meena, mysuru.id);
  db.prepare('DELETE FROM schools WHERE id = ?').run(open);
  db.prepare('DELETE FROM users WHERE id IN (?, ?, ?)').run(ravi, meena, extra);
});

test('every district of India is in exactly one territory', () => {
  const IN = require('../src/india');
  const rows = P.territories();
  const count = (t) => rows.filter((d) => d.tier === t && d.active).length;
  assert.deepEqual([1, 2, 3, 4].map(count), [8, 98, 250, 440]);
  const seen = new Map();
  for (const d of rows) for (const c of d.covers) {
    const k = `${d.state}::${c}`;
    assert.ok(!seen.has(k), `${c} is covered by ${seen.get(k)} and ${d.name}`);
    seen.set(k, d.name);
  }
  for (const st of IN.STATE_NAMES) for (const dist of IN.districtsOf(st)) assert.ok(seen.has(`${st}::${dist}`), `${dist}, ${st} has no territory`);
  assert.deepEqual(rows.find((d) => d.name === 'Delhi').covers.length, 11);
  assert.equal(rows.find((d) => d.name === 'Navi Mumbai').area, 'in Thane district');
});

test('the territory map merges into an older list without duplicates', () => {
  // An install from before the full map: Mangaluru under its old name, in the wrong tier.
  const m = db.prepare("SELECT * FROM districts WHERE name = 'Mangaluru' AND state = 'Karnataka'").get();
  db.prepare("UPDATE districts SET name = 'Dakshina Kannada (Mangaluru)', tier = 4, covers = NULL WHERE id = ?").run(m.id);
  const before = db.prepare('SELECT COUNT(*) c FROM districts').get().c;
  const res = db.applyTerritoryMap();
  assert.equal(res.added, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM districts').get().c, before);
  const after = db.prepare('SELECT * FROM districts WHERE id = ?').get(m.id);
  assert.equal(after.name, 'Mangaluru');
  assert.equal(after.tier, 2);
  assert.equal(after.covers, '["Dakshina Kannada"]');
});

test('each tier has a city limit', async () => {
  const S = require('../src/settings');
  const limits = [1, 2, 3].map((t) => S.get(`tier${t}_cities`));
  assert.equal(P.capacity().maxSeats, 8 * 5 + 98 * 3 + 250 * 2 + 440 * 1);
  let r = await admin.post('/admin/districts', { name: 'Testpur', state: 'Gujarat', tier: '1' }, { from: '/admin/districts' });
  assert.equal(r.status, 302);
  assert.equal(db.prepare("SELECT 1 FROM districts WHERE name = 'Testpur'").get(), undefined, 'a 9th Tier 1 city is refused');
  await admin.post('/admin/districts', { bulk: 'Testpur, Gujarat, 2\nTestganj, Gujarat\nnonsense', tier: '3' }, { from: '/admin/districts' });
  assert.equal(db.prepare("SELECT 1 FROM districts WHERE name IN ('Testpur', 'Testganj')").get(), undefined, 'full tiers take no more cities');
  S.set('tier2_cities', limits[1] + 1);
  S.set('tier3_cities', limits[2] + 1);
  await admin.post('/admin/districts', { bulk: 'Testpur, Gujarat, 2\nTestganj, Gujarat\nnonsense', tier: '3' }, { from: '/admin/districts' });
  assert.equal(db.prepare("SELECT tier FROM districts WHERE name = 'Testpur'").get().tier, 2);
  assert.equal(db.prepare("SELECT tier FROM districts WHERE name = 'Testganj'").get().tier, 3, 'a line with no tier uses the default');
  const id = db.prepare("SELECT id FROM districts WHERE name = 'Testpur'").get().id;
  await admin.post(`/admin/districts/${id}`, { name: 'Testpur', state: 'Gujarat', tier: '1', active: 'on' }, { from: '/admin/districts' });
  assert.equal(db.prepare('SELECT tier FROM districts WHERE id = ?').get(id).tier, 2, 'moving a city into a full tier is refused');
  S.set('tier1_cities', limits[0] + 1);
  await admin.post(`/admin/districts/${id}`, { name: 'Testpur', state: 'Gujarat', tier: '1', active: 'on' }, { from: '/admin/districts' });
  assert.equal(db.prepare('SELECT tier FROM districts WHERE id = ?').get(id).tier, 1, 'raising the limit makes room');
  [1, 2, 3].forEach((t, i) => S.set(`tier${t}_cities`, limits[i]));
  db.prepare("DELETE FROM districts WHERE name IN ('Testpur', 'Testganj')").run();
  const home = await client(srv.base).html('/');
  assert.match(home, /1,274 seats across 796 cities/);
  assert.match(home, /Find your city/);
  assert.match(home, /Navi Mumbai/);
  const list = await admin.html('/admin/districts?q=dakshina');
  assert.match(list, /Mangaluru/);
  assert.match(list, /1 of 796 territories/);
});

test('the admin rejects a visit and its points are voided', async () => {
  const v = db.prepare('SELECT * FROM visits WHERE user_id = ?').get(userId());
  const res = await admin.post(`/admin/visits/${v.id}/reject`, { note: 'Duplicate entry' }, { from: '/admin/activity' });
  assert.equal(res.status, 302);
  assert.equal(db.prepare('SELECT status FROM visits WHERE id = ?').get(v.id).status, 'rejected');
  assert.equal(P.balance(userId()), 250 + 10);
});

test('every partner page renders', async () => {
  const pages = ['/app', '/app/visits/new', '/app/visits', '/app/schools', '/app/training', '/app/agreement', '/app/wallet', '/app/leaderboard', '/app/refer', '/app/profile'];
  for (const p of pages) assert.equal((await partner.get(p)).status, 200, p);
});

test('KYC, encashment and payout: TDS on the payslip, UTR recorded', async () => {
  const scan = { buf: signaturePng('scan'), name: 'scan.png', type: 'image/png' };
  const kyc = await partner.upload('/app/kyc', {
    legal_name: 'ASHA KUMAR', pan: 'ABCPK1234L', account_name: 'ASHA KUMAR', account: '123456789012', account2: '123456789012',
    ifsc: 'SBIN0001234', bank_name: 'State Bank of India', id_type: 'Voter ID',
  }, { pan_file: scan, id_file: scan, bank_file: scan }, { from: '/app/profile' });
  assert.equal(kyc.status, 302);
  const k = P.kycOf(userId());
  assert.equal(k.status, 'submitted');
  assert.equal(k.pan_mask, 'ABCXX12XXL');
  assert.notEqual(k.pan_enc, 'ABCPK1234L', 'PAN is stored encrypted');
  assert.equal(U.decrypt(k.account_enc), '123456789012');
  assert.equal((await partner.get(`/files/kyc/${userId()}/pan`)).status, 200, 'partners can open their own scans');
  assert.equal((await admin.get(`/files/kyc/${userId()}/pan`)).status, 200, 'admins can open them');
  assert.notEqual((await client(srv.base).get(`/files/kyc/${userId()}/pan`)).status, 200, 'nobody else can');

  const early = await partner.post('/app/wallet/encash', { points: '260' }, { from: '/app/wallet' });
  assert.equal(early.status, 302);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM payouts').get().c, 0, 'no payout before KYC is verified');

  assert.equal((await admin.post(`/admin/kyc/${userId()}/verify`, {}, { from: `/admin/kyc/${userId()}` })).status, 302);
  assert.equal(P.kycOf(userId()).status, 'verified');
  P.credit(userId(), 1000, 'adjustment', { note: 'Test top-up' });

  const req = await partner.post('/app/wallet/encash', { points: '1000' }, { from: '/app/wallet' });
  assert.equal(req.status, 302);
  const p = db.prepare('SELECT * FROM payouts WHERE user_id = ?').get(userId());
  assert.equal(p.status, 'requested');
  assert.equal(p.net_paise, 100000 - 2000);
  assert.equal(p.account_last4, '9012');
  assert.equal(P.balance(userId()), 260);

  await admin.post(`/admin/payouts/${p.id}/approve`, {}, { from: '/admin/payouts' });
  await admin.post(`/admin/payouts/${p.id}/paid`, { utr: 'utr123456789' }, { from: '/admin/payouts' });
  const paid = db.prepare('SELECT * FROM payouts WHERE id = ?').get(p.id);
  assert.equal(paid.status, 'paid');
  assert.equal(paid.utr, 'UTR123456789');
  const slip = await partner.html(`/app/payslip/${p.id}`);
  assert.match(slip, /UTR123456789/);
  assert.match(slip, /980/);
});

test('exit: request, admin clearance, final settlement and the seat is freed', async () => {
  const lastDay = U.addDays(U.today(), 10);
  const res = await partner.post('/app/exit', { reason_type: 'Studies or exams', last_day: lastDay, declare: 'on', declaration_name: PARTNER.name, handover: 'All leads are in the portal.' }, { from: '/app/profile' });
  assert.equal(res.status, 302);
  assert.equal(userRow().status, 'exit_requested');
  const ex = db.prepare("SELECT * FROM exits WHERE user_id = ? AND status = 'requested'").get(userId());
  assert.ok(ex);
  await admin.post(`/admin/exits/${ex.id}/clear`, { note: 'Handover checked' }, { from: '/admin/exits' });
  const u = userRow();
  assert.equal(u.status, 'exited');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM seats WHERE user_id = ?').get(u.id).c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM schools WHERE owner_id = ?').get(u.id).c, 0, 'their schools are released to the city');
  const fin = db.prepare("SELECT * FROM payouts WHERE user_id = ? AND kind = 'final'").get(u.id);
  assert.equal(fin.points, 260, 'remaining points are settled');
  assert.equal(P.balance(u.id), 0);
});

test('the admin can block, unblock and delete partners', async () => {
  const bcrypt = require('bcryptjs');
  const mk = (email, status) => db.prepare(`INSERT INTO users (role, name, email, password_hash, status) VALUES ('exec', 'Block Test', ?, ?, ?)`)
    .run(email, bcrypt.hashSync('block-test-pass-1', 4), status).lastInsertRowid;
  const id = mk('blockme@example.com', 'active');
  const them = client(srv.base);
  await them.login('blockme@example.com', 'block-test-pass-1');
  let r = await admin.post(`/admin/partners/${id}/suspend`, { back: '/admin/partners?tab=active', note: 'test' }, { from: '/admin/partners?tab=active' });
  assert.equal(r.headers.get('location'), '/admin/partners?tab=active', 'a quick action returns to the list');
  assert.equal(db.prepare('SELECT status FROM users WHERE id = ?').get(id).status, 'suspended');
  assert.equal((await them.get('/app')).status, 302, 'blocking logs them out');
  await them.login('blockme@example.com', 'block-test-pass-1');
  assert.match(await them.html('/app'), /blocked/, 'a blocked partner only sees the closed-account page');
  assert.equal((await them.get('/app/visits/new')).status, 302);
  await admin.post(`/admin/partners/${id}/reactivate`, {}, { from: `/admin/partners/${id}` });
  assert.equal(db.prepare('SELECT status FROM users WHERE id = ?').get(id).status, 'active', 'unblocked');

  // Accounts without records can be deleted; partners with history can't.
  r = await admin.post(`/admin/partners/${id}/delete`, {}, { from: `/admin/partners/${id}` });
  assert.equal(db.prepare('SELECT 1 FROM users WHERE id = ?').get(id), undefined);
  const applicant = mk('applicant-del@example.com', 'applied');
  assert.match(await admin.html(`/admin/partners/${applicant}`), /Delete application/);
  await admin.post(`/admin/partners/${applicant}/delete`, {}, { from: `/admin/partners/${applicant}` });
  assert.equal(db.prepare('SELECT 1 FROM users WHERE id = ?').get(applicant), undefined);
  await admin.post(`/admin/partners/${userId()}/delete`, {}, { from: `/admin/partners/${userId()}` });
  assert.ok(db.prepare('SELECT 1 FROM users WHERE id = ?').get(userId()), 'a partner with visits and payouts is kept');
});

test('every admin page renders', async () => {
  const pages = ['/admin', '/admin/activity', '/admin/partners', `/admin/partners/${userId()}`, '/admin/exits', '/admin/schools', '/admin/deals',
    '/admin/payouts', '/admin/kyc', '/admin/training', '/admin/training/new', '/admin/agreements', '/admin/districts', '/admin/points',
    '/admin/announcements', '/admin/settings', '/admin/audit'];
  for (const p of pages) assert.equal((await admin.get(p)).status, 200, p);
});
