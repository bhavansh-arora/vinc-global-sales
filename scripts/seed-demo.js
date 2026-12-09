'use strict';
// Demo data for trying the portal: an admin, a sample agreement, partners at every stage, and about
// seven weeks of visits, deals, bonuses and payouts, all run through the real points rules.
//   npm run seed:demo             (only into an empty database)
//   npm run seed:demo -- --reset  (DELETES the database and uploads first; the encryption key is kept)
const fs = require('fs');
const path = require('path');
const config = require('../src/config');

const RESET = process.argv.includes('--reset');
if (config.isProd && !process.argv.includes('--allow-production')) {
  console.error('NODE_ENV is production: demo data is not loaded here. Use a local copy to try the demo.');
  process.exit(1);
}
if (RESET) {
  for (const f of [config.dbFile, `${config.dbFile}-wal`, `${config.dbFile}-shm`]) fs.rmSync(f, { force: true });
  for (const sub of fs.readdirSync(config.uploadDir)) {
    const dir = path.join(config.uploadDir, sub);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f), { force: true, recursive: true });
  }
}

const bcrypt = require('bcryptjs');
const db = require('../src/db');
const { seedBase } = require('../src/seed-base');
const U = require('../src/util');
const P = require('../src/programme');
const pdf = require('../src/pdf');
const up = require('../src/uploads');
const { signaturePng, placeholderScan } = require('../src/png');

seedBase();
if (db.prepare('SELECT COUNT(*) c FROM users').get().c) {
  console.error('This database already has accounts. To wipe everything and load the demo, run: npm run seed:demo -- --reset');
  process.exit(1);
}

const ADMIN = { email: 'admin@example.com', password: 'Admin@VINC2026', name: 'Meera Joshi' };
const PARTNER_PASSWORD = 'Partner@2026';

/* ---------- Helpers ---------- */

let seed = 20261208;
function rnd() {
  seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = (a) => a[Math.floor(rnd() * a.length)];
const between = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const chance = (p) => rnd() < p;

const TODAY = U.today();
const day = (n) => U.addDays(TODAY, n);
/** ISO timestamp for an India-time clock time on a date, never later than now. */
function stamp(date, h = 11, m = 0) {
  const t = new Date(`${date}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+05:30`);
  return (t > new Date() ? new Date() : t).toISOString().replace(/\.\d{3}Z$/, 'Z');
}
const maxId = (table) => db.prepare(`SELECT COALESCE(MAX(id),0) m FROM ${table}`).get().m;
function restampLedger(sinceId, ts, period) {
  if (period) db.prepare('UPDATE ledger SET created_at = ?, period = ? WHERE id > ?').run(ts, period, sinceId);
  else db.prepare('UPDATE ledger SET created_at = ? WHERE id > ?').run(ts, sinceId);
}
function audit(actor, action, type, id, detail, ts) {
  db.prepare('INSERT INTO audit (actor_id, action, target_type, target_id, detail, ip, created_at) VALUES (?,?,?,?,?,?,?)')
    .run(actor, action, type, id, detail || null, '203.0.113.10', ts);
}

/* ---------- Files ---------- */

function save(dir, ext, buf) {
  const rel = `${dir}/${U.token(18)}.${ext}`;
  fs.writeFileSync(up.abs(rel), buf);
  return rel;
}

/* ---------- Content pools ---------- */

const SCHOOL_A = ['Sunrise', 'Green Meadows', 'Lotus', 'Silver Oak', 'Bluebell', 'Morning Star', 'Harmony', 'Little Scholars', 'Banyan Tree', 'Riverside', 'Hillview', 'Sapling', 'Orchid', 'Pinewood', 'Rainbow', 'Brightway', 'New Horizon', 'Wisdom Valley', 'Sri Saraswathi', 'Gyan Jyothi', 'Navodaya Nagar', 'Kaveri', 'Sahyadri', 'Tungabhadra', 'Jasmine'];
const SCHOOL_B = ['Public School', 'International School', 'English Medium School', 'Academy', 'High School', 'Vidyalaya', 'School', 'Convent School'];
const BOARDS = ['CBSE', 'CBSE', 'CBSE', 'ICSE', 'State board'];
const ROLES = ['Principal', 'Vice principal', 'Academic coordinator', 'ICT teacher', 'Correspondent', 'Trustee'];
const PEOPLE_MET = ['Mrs. Lakshmi', 'Mr. Prakash', 'Ms. Fathima', 'Mr. Naveen', 'Mrs. Shobha', 'Fr. Thomas', 'Mr. Girish', 'Ms. Ritu', 'Mrs. Anitha', 'Mr. Basavaraj'];
const FEEDBACK = {
  first_visit: [
    'Met the front office and the academic coordinator. They had not heard of VINC. Left the brochure and asked for a 20-minute slot with the principal next week.',
    'Coordinator showed us the Kaushal Bodh books sitting in the library. They have not started the projects yet and were curious how the LMS would run them.',
    'Principal was out for a meeting. The ICT teacher listened to the pitch and said skill education is on their list for next term. Took the brochure.',
    'New CBSE school, about 600 students. Management wants something for Grades 6 to 8 that looks good to parents. Asked for a demo date.',
  ],
  principal_meeting: [
    'Principal liked that the school runs the programme under its own name and colours. Wants to see the parent dashboard before deciding.',
    'Management worried about teacher workload. Explained the one-tap rubrics and auto-marked quizzes. They want a demo for the Grade 7 teachers.',
    'Met the correspondent. Budget for next year is being finalised in January. Asked us to send pricing per student for Grades 6 to 8.',
    'Principal asked how the projects connect to the CBSE skill subjects. Walked through two sample projects. Positive, but wants the trustee to see it.',
  ],
  follow_up: [
    'Followed up on the brochure. Principal busy with inspections; coordinator says the decision is after the PTM next week.',
    'Shared the sample student portfolio on WhatsApp. They are comparing us with a robotics kit vendor; our point was that the LMS covers the full curriculum.',
    'Dropped in to answer questions on student logins. The ICT teacher wants to know whether it works on the lab tablets.',
    'Coordinator confirmed the teachers liked the demo. Waiting for the management meeting on Saturday.',
  ],
  demo: [
    'Ran the LMS demo for 6 teachers in the computer lab. The digital portfolio got the best response. ICT teacher asked about logins for about 400 students.',
    'Demo for the principal and two coordinators. Students tried an auto-marked quiz. Principal asked for a quote for Grades 6 to 8.',
    'Showed the teacher and school dashboards. Science HoD liked the rubrics. They asked whether parents can see progress: showed the parent view.',
  ],
  proposal: [
    'Shared the quotation for the LMS licence for Grades 6 to 8. Accounts will review it at the next board meeting.',
    'Sent the proposal with the per-student price. Principal wants to start from the next academic year and asked about training for teachers.',
    'Quotation shared for the LMS plus a Learning Centre slot for interested Grade 9 students. Management is comparing it with last year\'s budget.',
  ],
  event: [
    'Set up a stall at the school\'s science exhibition. Around 40 parents asked about the weekend Applied AI programme for Grades 9 to 12.',
    'Spoke at the PTM for 10 minutes about skill projects. Several parents asked the school to take it up.',
  ],
  call: [
    'Called the coordinator to confirm the demo date. Confirmed for next week.',
    'Call with the principal: still keen, waiting for the trustee\'s approval.',
    'Quick call to share the updated quotation. They will revert after the exams.',
  ],
  lost: [
    'Principal said they have signed with another vendor for this year. Asked us to come back in March for next year.',
    'Management decided not to add anything new this year because of the building work. Keep in touch for next year.',
  ],
};
const OBJECTIONS = ['Budget for this year is already fixed', 'Already use another LMS for computers', 'Teachers are overloaded before exams', 'Want to see a school that already uses it', null, null, null];
const NEXT_STEPS = { first_visit: 'Meet the principal', principal_meeting: 'Book the demo', follow_up: 'Follow up after the PTM', demo: 'Send the quotation', proposal: 'Follow up on the quotation', event: 'Share the parent sign-up list with the principal', call: 'Visit for the demo' };

/* ---------- Admin, agreement and partners ---------- */

async function main() {
  const adminHash = bcrypt.hashSync(ADMIN.password, 11);
  const partnerHash = bcrypt.hashSync(PARTNER_PASSWORD, 10);
  const adminId = db.prepare("INSERT INTO users (role, name, email, password_hash, status, vinc_id, created_at) VALUES ('admin',?,?,?,'active',?,?)")
    .run(ADMIN.name, ADMIN.email, adminHash, U.vincId('VG-ADM'), stamp(day(-60))).lastInsertRowid;

  const agreementPdf = await pdf.sampleAgreement();
  const agreementRel = save('agreements', 'pdf', agreementPdf);
  const agreementId = db.prepare('INSERT INTO agreements (title, version, file, sha256, size, pages, notes, active, uploaded_by, created_at) VALUES (?,?,?,?,?,?,?,1,?,?)')
    .run('VINC Sales Partner Agreement', '1.0', agreementRel, U.sha256(agreementPdf), agreementPdf.length, (await pdf.inspect(up.abs(agreementRel))).pages,
      'SAMPLE created by the demo data. Replace it with your own agreement.', adminId, stamp(day(-58))).lastInsertRowid;
  const agreement = db.prepare('SELECT * FROM agreements WHERE id = ?').get(agreementId);

  const districtId = (name) => db.prepare('SELECT id FROM districts WHERE name = ?').get(name).id;
  const modules = db.prepare('SELECT id FROM modules WHERE active = 1 AND required = 1 ORDER BY sort, id').all().map((m) => m.id);
  const products = Object.fromEntries(db.prepare('SELECT id, sort FROM products').all().map((p) => [p.sort, p.id]));
  const PRODUCT = { lms: products[1], lab: products[2], building: products[3], ai: products[4] };

  const people = [
    { key: 'priya', name: 'Priya Raghavan', city: 'Bengaluru', district: 'Bengaluru', status: 'active', join: -48, work: { p: 0.92, min: 2, max: 4, today: 2 }, kyc: 'verified', occupation: 'Final-year B.Com student', college: 'Mount Carmel College', about: 'I ran the placement cell at college and love talking to principals.' },
    { key: 'rahul', name: 'Rahul Shetty', city: 'Mangaluru', district: 'Dakshina Kannada (Mangaluru)', status: 'active', join: -44, work: { p: 0.72, min: 1, max: 3, today: 1 }, kyc: 'verified', occupation: 'MBA student', college: 'St Aloysius College', about: 'Part-time; free on most afternoons and Saturdays.' },
    { key: 'vikram', name: 'Vikram Rao', city: 'Tumakuru', district: 'Tumakuru', status: 'exit_requested', join: -40, until: -3, work: { p: 0.55, min: 1, max: 2 }, kyc: 'verified', occupation: 'Engineering graduate', college: 'SIT Tumakuru', about: 'Preparing for higher studies.' },
    { key: 'sneha', name: 'Sneha Kulkarni', city: 'Hubballi', district: 'Dharwad (Hubballi-Dharwad)', status: 'active', join: -30, ref: 'priya', work: { p: 0.8, min: 1, max: 3, today: 1 }, kyc: null, occupation: 'B.Ed student', college: 'Karnatak University', about: 'Did my teaching practice in three schools in Hubballi.' },
    { key: 'arjun', name: 'Arjun Mehta', city: 'Mysuru', district: 'Mysuru', status: 'active', join: -26, work: { p: 0.62, min: 1, max: 3 }, kyc: 'submitted', occupation: 'Freelance event manager', college: '', about: 'I know many school managements in Mysuru through school events.' },
    { key: 'ananya', name: 'Ananya Iyer', city: 'Bengaluru', district: 'Bengaluru', status: 'active', join: -24, until: -9, work: { p: 0.5, min: 1, max: 2 }, kyc: 'rejected', occupation: 'M.Sc student', college: 'Christ University', about: 'Interested in ed-tech.' },
    { key: 'kavya', name: 'Kavya Nair', city: 'Udupi', district: 'Udupi', status: 'onboarding', join: -3, passed: 2, occupation: 'BBA graduate', college: 'MGM College', about: 'Looking for flexible work while I prepare for the CAT.' },
    { key: 'irfan', name: 'Mohammed Irfan', city: 'Belagavi', preferred: 'Belagavi', status: 'applied', join: -2, occupation: 'B.Sc student', college: 'RLS Institute', about: 'I tutor Grade 8 students and know the schools around Tilakwadi.' },
    { key: 'divya', name: 'Divya Hegde', city: 'Shivamogga', preferred: 'Shivamogga', status: 'applied', join: -1, ref: 'priya', occupation: 'Recent graduate', college: 'Sahyadri Arts College', about: 'Priya told me about the programme. I am free full-time.' },
  ];
  const byKey = {};

  people.forEach((p, i) => {
    const email = `${p.name.split(' ')[0].toLowerCase()}@example.com`;
    const joined = day(p.join);
    const pref = p.preferred || p.district;
    const id = db.prepare(`INSERT INTO users (role, name, email, phone, password_hash, status, city, preferred_district_id, occupation, college, about, referred_by, created_at)
      VALUES ('exec',?,?,?,?,?,?,?,?,?,?,?,?)`).run(p.name, email, `90000 ${String(10101 + i * 1111)}`, partnerHash, p.status, p.city,
      districtId(pref), p.occupation, p.college || null, p.about, p.ref ? byKey[p.ref].id : null, stamp(joined, 10, 15)).lastInsertRowid;
    Object.assign(p, { id, email });
    byKey[p.key] = p;
    audit(id, 'partner.applied', 'user', id, null, stamp(joined, 10, 15));
    if (p.status === 'applied') return;

    const approved = day(p.join + 1);
    const vincId = U.vincId('VG-SAL');
    p.vinc_id = vincId;
    db.prepare('UPDATE users SET vinc_id = ?, approved_at = ?, approved_by = ?, last_login_at = ? WHERE id = ?')
      .run(vincId, stamp(approved, 12), adminId, stamp(day(Math.min(0, (p.until ?? 0))), 9, 30), id);
    db.prepare('INSERT INTO seats (district_id, user_id, assigned_at) VALUES (?,?,?)').run(districtId(p.district), id, stamp(approved, 12));
    audit(adminId, 'partner.approved', 'user', id, `${vincId} · ${p.district}`, stamp(approved, 12));

    // Training: every required module passed (or the first few for someone still onboarding).
    const passCount = p.status === 'onboarding' ? p.passed : modules.length;
    modules.forEach((mid, j) => {
      const opened = stamp(approved, 14 + j, 5);
      if (j < passCount) {
        db.prepare('INSERT INTO progress (user_id, module_id, opened_at, read_at, best_score, attempts, passed_at) VALUES (?,?,?,?,?,?,?)')
          .run(id, mid, opened, opened, pick([80, 100, 100, 75, 100]), between(1, 2), stamp(approved, 14 + j, 40));
      } else if (j === passCount) {
        db.prepare('INSERT INTO progress (user_id, module_id, opened_at) VALUES (?,?,?)').run(id, mid, opened);
      }
    });
    if (passCount === modules.length) {
      db.prepare('UPDATE users SET certified_at = ? WHERE id = ?').run(stamp(approved, 19), id);
      const before = maxId('ledger');
      P.credit(id, 250, 'bonus_certified', { note: 'Welcome bonus: VINC Certified', bonusKey: `cert:${id}`, period: U.period(approved) });
      restampLedger(before, stamp(approved, 19));
    }
  });

  // Signatures and signed copies for everyone past onboarding.
  for (const p of people.filter((x) => ['active', 'exit_requested'].includes(x.status))) {
    const signedAt = stamp(day(p.join + 2), 18, 20);
    const png = signaturePng(p.name);
    const sigRel = save('signatures', 'png', png);
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(p.id);
    const ua = 'Mozilla/5.0 (Linux; Android 14) demo data';
    const signed = await pdf.signAgreement({
      originalPath: up.abs(agreement.file), signaturePng: png, agreement, signedAt, ip: '203.0.113.24', userAgent: ua, docSha: agreement.sha256,
      signer: { ...u, typedName: u.name, districts: p.district },
    });
    const signedRel = save('signed', 'pdf', signed);
    db.prepare('INSERT INTO signatures (user_id, agreement_id, typed_name, sig_file, signed_file, ip, user_agent, doc_sha256, signed_sha256, signed_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(p.id, agreementId, u.name, sigRel, signedRel, '203.0.113.24', ua, agreement.sha256, U.sha256(signed), signedAt);
    db.prepare('UPDATE users SET activated_at = ? WHERE id = ?').run(signedAt, p.id);
    audit(p.id, 'agreement.signed', 'agreement', agreementId, 'v1.0', signedAt);
  }

  // KYC. The documents are blank placeholder cards, and the PAN and account numbers are made up.
  const PANS = { priya: 'AQPPR4821K', rahul: 'BKZPS7310M', vikram: 'CRVPR2290D', arjun: 'DMHPM6604L', ananya: 'EIYPI1187Q' };
  for (const p of people.filter((x) => x.kyc)) {
    const pan = PANS[p.key];
    const account = `5010${String(p.id).padStart(4, '0')}${String(between(1000, 9999))}`;
    const submitted = stamp(day(p.join + 4), 20, 10);
    const decided = p.kyc === 'submitted' ? null : stamp(day(p.join + 5), 11);
    db.prepare(`INSERT INTO kyc (user_id, legal_name, pan_enc, pan_mask, account_name, account_enc, account_last4, ifsc, bank_name, upi, id_type, pan_file, id_file, bank_file, status, admin_note, submitted_at, verified_at, verified_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(p.id, p.name.toUpperCase(), U.encrypt(pan), `${pan.slice(0, 3)}XX${pan.slice(5, 7)}XX${pan.slice(9)}`,
      p.name.toUpperCase(), U.encrypt(account), account.slice(-4), pick(['SBIN0040123', 'CNRB0001234', 'HDFC0002345', 'UTIB0003456']),
      pick(['State Bank of India', 'Canara Bank', 'HDFC Bank', 'Axis Bank']), `${p.key}@okdemo`, 'Aadhaar (masked)',
      save('kyc', 'png', placeholderScan([30, 111, 102, 255])), save('kyc', 'png', placeholderScan([217, 138, 28, 255])), save('kyc', 'png', placeholderScan([43, 26, 16, 255])),
      p.kyc, p.kyc === 'rejected' ? 'The PAN card photo is blurred. Please upload a clearer copy.' : null, submitted,
      p.kyc === 'verified' ? decided : null, decided ? adminId : null);
    if (decided) audit(adminId, `kyc.${p.kyc === 'verified' ? 'verified' : 'rejected'}`, 'user', p.id, null, decided);
  }

  /* ---------- Schools ---------- */

  const names = {};
  function schoolName(did) {
    names[did] = names[did] || new Set(db.prepare('SELECT name_key FROM schools WHERE district_id = ?').all(did).map((r) => r.name_key));
    for (let i = 0; i < 400; i++) {
      const n = `${pick(SCHOOL_A)} ${pick(SCHOOL_B)}`;
      if (!names[did].has(U.nameKey(n))) { names[did].add(U.nameKey(n)); return n; }
    }
    throw new Error('Ran out of school names');
  }
  function addSchool(p, date, stage, createdBy) {
    const did = districtId(p.district);
    const name = schoolName(did);
    const total = between(4, 24) * 50;
    const r = db.prepare(`INSERT INTO schools (district_id, name, name_key, board, locality, pin, contact_name, contact_role, contact_phone, total_students, students_6_8, stage, created_by, owner_id, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(did, name, U.nameKey(name), pick(BOARDS), pick(['Main road', 'Old town', 'Ring road', 'Station area', 'New extension', 'Temple street']),
      String(between(560001, 591999)), pick(PEOPLE_MET), pick(ROLES), `90000 ${between(20000, 99999)}`, total, Math.round(total * 0.25), stage, createdBy, p.id, stamp(date, 9), stamp(date, 9));
    return db.prepare('SELECT * FROM schools WHERE id = ?').get(r.lastInsertRowid);
  }
  // Each district starts with a short list of leads from the VINC team.
  for (const p of people.filter((x) => x.district)) for (let i = 0; i < 5; i++) addSchool(p, day(p.join + 1), 'lead', adminId);

  /* ---------- Day-by-day activity ---------- */

  const STAGE_RANK = { lead: 0, contacted: 1, demo: 2, proposal: 3, won: 4, lost: -1 };
  function logVisit(p, date, slot, used) {
    const did = districtId(p.district);
    const open = db.prepare("SELECT * FROM schools WHERE district_id = ? AND stage NOT IN ('won','lost')").all(did).filter((s) => !used.has(s.id));
    const leads = open.filter((s) => s.stage === 'lead');
    const worked = open.filter((s) => s.stage !== 'lead');
    let school; let type; let stageAfter = null; let fb;
    const ledgerBefore = maxId('ledger');
    if (leads.length && chance(0.45)) {
      school = leads[0]; type = 'first_visit'; stageAfter = 'contacted';
    } else if (!worked.length || chance(0.2)) {
      school = addSchool(p, date, 'contacted', p.id); type = 'first_visit';
      P.credit(p.id, 10, 'lead', { refType: 'school', refId: school.id, period: U.period(date), note: `New school: ${school.name}` });
    } else {
      school = pick(worked);
      const r = rnd();
      if (school.stage === 'contacted') {
        if (r < 0.32) type = 'principal_meeting';
        else if (r < 0.52) type = 'follow_up';
        else if (r < 0.74) { type = 'demo'; stageAfter = 'demo'; } else if (r < 0.86) type = 'call';
        else type = 'event';
      } else if (school.stage === 'demo') {
        if (r < 0.4) type = 'follow_up';
        else if (r < 0.78) { type = 'proposal'; stageAfter = 'proposal'; } else type = 'principal_meeting';
      } else {
        if (r < 0.45) type = 'follow_up';
        else if (r < 0.8) type = 'call';
        else if (r < 0.9) type = 'principal_meeting';
        else { type = 'follow_up'; stageAfter = 'lost'; fb = pick(FEEDBACK.lost); }
      }
    }
    used.add(school.id);
    fb = fb || pick(FEEDBACK[type]);
    const rank = STAGE_RANK[stageAfter || school.stage];
    const interest = stageAfter === 'lost' ? between(1, 2) : U.clamp(between(2, 4) + (rank >= 2 ? 1 : 0), 1, 5);
    const sentiment = interest >= 4 ? 'positive' : interest === 3 ? 'neutral' : 'negative';
    const followup = stageAfter !== 'lost' && chance(0.75) ? U.addDays(date, between(2, 9)) : null;
    const prods = [PRODUCT.lms, ...(chance(0.3) ? [pick([PRODUCT.lab, PRODUCT.building, PRODUCT.ai])] : [])];
    const points = P.visitPoints(p.id, date, type);
    const ts = stamp(date, 10 + slot * 2, between(0, 50));
    const v = db.prepare(`INSERT INTO visits (user_id, school_id, district_id, visit_date, visit_type, person_met, person_role, interest, sentiment, products, feedback, objections, next_step, next_followup, stage_after, points, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(p.id, school.id, did, date, type, school.contact_name, school.contact_role, interest, sentiment,
      prods.join(','), fb, pick(OBJECTIONS), stageAfter === 'lost' ? null : NEXT_STEPS[type], followup, stageAfter, points, ts);
    if (points > 0) P.credit(p.id, points, 'visit', { refType: 'visit', refId: v.lastInsertRowid, period: U.period(date), note: `Visit: ${school.name}` });
    const stage = stageAfter || (school.stage === 'lead' ? 'contacted' : null);
    if (stage) db.prepare('UPDATE schools SET stage = ?, updated_at = ? WHERE id = ?').run(stage, ts, school.id);
    P.afterVisit(p.id, date);
    restampLedger(ledgerBefore, ts);
  }

  function bestSchool(p) {
    const rows = db.prepare("SELECT * FROM schools WHERE district_id = ? AND stage NOT IN ('won','lost')").all(districtId(p.district));
    rows.sort((a, b) => STAGE_RANK[b.stage] - STAGE_RANK[a.stage]);
    return rows[0];
  }
  const dealIds = {};
  function submitDeal(tag, key, date, product, { quantity = 1, amount = 0, notes }) {
    const p = byKey[key];
    const school = bestSchool(p);
    db.prepare("UPDATE schools SET stage = 'proposal', updated_at = ? WHERE id = ? AND stage != 'proposal'").run(stamp(date, 15), school.id);
    dealIds[tag] = db.prepare('INSERT INTO deals (user_id, school_id, product_id, quantity, amount, notes, created_at) VALUES (?,?,?,?,?,?,?)')
      .run(p.id, school.id, PRODUCT[product], quantity, amount, notes, stamp(date, 16, 30)).lastInsertRowid;
  }
  function confirmDeal(tag, date) {
    const before = maxId('ledger');
    P.confirmDeal(dealIds[tag], adminId, 'Order form checked with the school.');
    const ts = stamp(date, 12, 30);
    db.prepare('UPDATE deals SET decided_at = ? WHERE id = ?').run(ts, dealIds[tag]);
    restampLedger(before, ts, U.period(date));
    audit(adminId, 'deal.confirmed', 'deal', dealIds[tag], null, ts);
  }
  function payout(key, date, { paidOn, utr } = {}) {
    const p = byKey[key];
    const pts = Math.floor(P.balance(p.id) / 100) * 100;
    const before = maxId('ledger');
    const id = P.createPayout(p.id, pts, 'monthly');
    const ts = stamp(date, 20, 5);
    restampLedger(before, ts, U.period(date));
    db.prepare('UPDATE payouts SET period = ?, created_at = ? WHERE id = ?').run(U.period(date), ts, id);
    if (paidOn) {
      db.prepare("UPDATE payouts SET status = 'paid', utr = ?, paid_on = ?, decided_by = ?, decided_at = ? WHERE id = ?").run(utr, paidOn, adminId, stamp(paidOn, 15), id);
      audit(adminId, 'payout.paid', 'payout', id, utr, stamp(paidOn, 15));
    }
  }

  const firstOfMonth = `${U.period(TODAY)}-01`;
  const EVENTS = {
    [-30]: () => submitDeal('p1', 'priya', day(-30), 'lms', { amount: 120000, notes: 'Annual LMS licence for Grades 6 to 8, about 360 students. Signed order form from the principal.' }),
    [-28]: () => confirmDeal('p1', day(-28)),
    [-32]: () => payout('priya', day(-32), { paidOn: day(-27), utr: 'DEMO26110700412' }),
    [-22]: () => submitDeal('r1', 'rahul', day(-22), 'lms', { amount: 90000, notes: 'LMS licence for Grades 6 and 7. Purchase order shared by the correspondent.' }),
    [-20]: () => confirmDeal('r1', day(-20)),
    [-15]: () => submitDeal('v1', 'vikram', day(-15), 'building', { quantity: 1, notes: 'One Grade 7 student enrolled in the Building weekend programme.' }),
    [-13]: () => { confirmDeal('v1', day(-13)); },
    [-12]: () => submitDeal('a1', 'ananya', day(-12), 'lms', { amount: 60000, notes: 'LMS licence, Grade 6 only.' }),
    [-10]: () => {
      const ts = stamp(day(-10), 11);
      db.prepare("UPDATE deals SET status = 'rejected', admin_note = ?, decided_by = ?, decided_at = ? WHERE id = ?")
        .run('The school placed this order directly with VINC before your first visit, so it cannot be credited.', adminId, ts, dealIds.a1);
      audit(adminId, 'deal.rejected', 'deal', dealIds.a1, null, ts);
    },
    [-7]: () => submitDeal('s1', 'sneha', day(-7), 'building', { quantity: 2, notes: 'Two Grade 8 students enrolled after the PTM talk. Fee receipts attached by the school.' }),
    [-6]: () => submitDeal('p2', 'priya', day(-6), 'building', { quantity: 3, notes: 'Three students from Grade 6 and 7 enrolled for the weekend Building programme.' }),
    [-5]: () => confirmDeal('s1', day(-5)),
    [-4]: () => confirmDeal('p2', day(-4)),
    [-2]: () => submitDeal('m1', 'arjun', day(-2), 'lab', { amount: 300000, notes: 'Composite Skill Lab setup. Management approved the quotation; waiting for the signed copy.' }),
    [-1]: () => submitDeal('p3', 'priya', day(-1), 'ai', { quantity: 2, notes: 'Two Grade 10 students for the Applied AI weekend programme.' }),
  };

  for (let n = -48; n <= 0; n++) {
    const date = day(n);
    if (U.dow(date) !== 0) {
      for (const p of people.filter((x) => x.work)) {
        if (n < p.join + 3 || n > (p.until ?? 0)) continue;
        let count;
        if (n === 0) count = p.work.today || 0;
        else if (p.key === 'priya' && n >= -12) count = between(p.work.min, p.work.max); // an unbroken streak
        else count = chance(p.work.p) ? between(p.work.min, p.work.max) : 0;
        const used = new Set();
        for (let i = 0; i < count; i++) logVisit(p, date, i, used);
      }
    }
    if (EVENTS[n]) EVENTS[n]();
  }
  // Rahul asks for this month's payout; it waits for the admin.
  payout('rahul', U.addDays(TODAY, -1) >= firstOfMonth ? U.addDays(TODAY, -1) : TODAY);

  /* ---------- Exit request, targets, announcements ---------- */

  const vk = byKey.vikram;
  db.prepare('INSERT INTO exits (user_id, reason_type, reason, last_day, handover, declaration_name, declared_at, created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(vk.id, 'Studies or exams', 'I got admission for an M.Tech and classes start next month.', day(12),
      'Hillview and Sapling schools want a demo in January. The coordinator at the Kaveri school asked for the quote again. All contacts are in the portal.',
      vk.name, stamp(day(-2), 19), stamp(day(-2), 19));
  db.prepare("UPDATE users SET status_note = 'Previous status: active' WHERE id = ?").run(vk.id);
  audit(vk.id, 'exit.requested', 'user', vk.id, day(12), stamp(day(-2), 19));

  db.prepare('INSERT INTO targets (user_id, period, visits, deals) VALUES (?,?,?,?)').run(byKey.priya.id, U.period(TODAY), 60, 3);

  const ann = db.prepare('INSERT INTO announcements (title, body, pinned, created_by, created_at) VALUES (?,?,?,?,?)');
  ann.run('Welcome to the new partner portal', 'Log every school visit here on the same day, with what the school told you. Your points, streak and wallet update straight away. Questions? Reply to the WhatsApp group or email the VINC team.', 1, adminId, stamp(day(-45), 10));
  ann.run('Payout dates', 'Encashment requests are checked in the first week of the month and paid by the 7th to your verified bank account. Make sure your KYC is verified before you request.', 0, adminId, stamp(day(-20), 18));
  ann.run('Book demos before exam season', 'Schools get busy with pre-board exams from late January. Aim to finish demos and send quotations in December so decisions can be made before the new academic year.', 0, adminId, stamp(day(-3), 9));

  /* ---------- Done ---------- */

  const count = (sql) => db.prepare(sql).get().c;
  console.log(`
Demo data loaded.
  ${count("SELECT COUNT(*) c FROM users WHERE role = 'exec'")} partners, ${count('SELECT COUNT(*) c FROM schools')} schools, ${count('SELECT COUNT(*) c FROM visits')} visits, ${count('SELECT COUNT(*) c FROM deals')} deals, ${count('SELECT COUNT(*) c FROM payouts')} payouts

Admin
  ${ADMIN.email}  /  ${ADMIN.password}

Partners (password for all: ${PARTNER_PASSWORD})
${people.map((p) => `  ${p.email.padEnd(22)} ${p.status.padEnd(15)} ${p.district || `applied for ${p.preferred}`}`).join('\n')}

The agreement, KYC scans, PAN and bank numbers are placeholders. Do not use demo data in production.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
