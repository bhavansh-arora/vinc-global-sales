'use strict';
// The sales partner's side of the portal, under /app.
const fs = require('fs');
const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const U = require('../util');
const S = require('../settings');
const P = require('../programme');
const pdf = require('../pdf');
const up = require('../uploads');
const config = require('../config');
const { requireExec, ah } = require('../web');

const router = express.Router();
router.use(requireExec);

// What each account status may open. Everything else redirects to /app.
const ALLOWED = {
  applied: [/^\/$/],
  rejected: [/^\/$/],
  suspended: [/^\/$/],
  exited: [/^\/$/, /^\/wallet$/, /^\/payslip\/\d+$/, /^\/agreement$/, /^\/certificate$/],
};
router.use((req, res, next) => {
  const rules = ALLOWED[req.user.status];
  if (rules && !rules.some((r) => r.test(req.path))) return res.redirect('/app');
  next();
});

// Shared data for the partner layout.
router.use((req, res, next) => {
  const u = req.user;
  res.locals.me = {
    districts: P.districtsOf(u.id),
    balance: P.balance(u.id),
    level: P.levelFor(P.lifetime(u.id)),
    newDocs: u.status === 'applied' ? 0 : require('./documents').unread(u.id),
    needsSignature: ['active', 'exit_requested'].includes(u.status) && !P.hasSignedCurrent(u.id) && !!P.currentAgreement(),
    followupsDue: db.prepare(`SELECT COUNT(*) c FROM schools s JOIN districts d ON d.id = s.district_id
      JOIN visits v ON v.id = (SELECT id FROM visits WHERE school_id = s.id AND status='ok' ORDER BY visit_date DESC, id DESC LIMIT 1)
      WHERE ${P.mySchoolsSql(u.id)} AND s.stage NOT IN ('won','lost') AND v.next_followup IS NOT NULL AND v.next_followup <= ?`).get(U.today()).c,
  };
  next();
});

router.use(require('./documents').exec);

const myDistrictIds = (uid) => P.districtsOf(uid).map((d) => d.id);
/** A school this partner may work: their own, or an unassigned one in one of their territories. */
function mySchool(uid, id) {
  return db.prepare(`SELECT s.*, d.name AS district_name FROM schools s JOIN districts d ON d.id = s.district_id
    WHERE s.id = ? AND ${P.mySchoolsSql(uid)}`).get(id) || null;
}
function back(req, res, fallback) { res.redirect(req.get('referer') || fallback); }

/* ---------------- Dashboard ---------------- */

router.get('/', (req, res) => {
  const u = req.user;
  if (u.status === 'applied') {
    const pref = u.preferred_district_id ? db.prepare('SELECT * FROM districts WHERE id = ?').get(u.preferred_district_id) : null;
    return res.render('exec/pending', { title: 'Application received', pref });
  }
  if (['rejected', 'suspended'].includes(u.status)) return res.render('exec/closed', { title: 'Account' });
  if (u.status === 'exited') {
    const payouts = db.prepare('SELECT * FROM payouts WHERE user_id = ? ORDER BY id DESC').all(u.id);
    return res.render('exec/exited', { title: 'Thank you', payouts, exit: db.prepare("SELECT * FROM exits WHERE user_id = ? AND status = 'cleared' ORDER BY id DESC").get(u.id) });
  }
  const per = U.period();
  const ob = P.onboarding(u);
  const announcements = db.prepare('SELECT * FROM announcements ORDER BY pinned DESC, id DESC LIMIT 3').all();
  if (u.status === 'onboarding') return res.render('exec/onboarding', { title: 'Welcome', ob, announcements });

  const followups = db.prepare(`SELECT s.id, s.name, s.stage, v.next_followup, v.next_step FROM schools s
    JOIN districts d ON d.id = s.district_id
    JOIN visits v ON v.id = (SELECT id FROM visits WHERE school_id = s.id AND status='ok' ORDER BY visit_date DESC, id DESC LIMIT 1)
    WHERE ${P.mySchoolsSql(u.id)} AND s.stage NOT IN ('won','lost') AND v.next_followup IS NOT NULL AND v.next_followup <= ?
    ORDER BY v.next_followup`).all(U.addDays(U.today(), 7));
  const dueCount = followups.filter((f) => f.next_followup <= U.today()).length;
  const recent = db.prepare(`SELECT v.*, s.name AS school, t.label AS type_label FROM visits v JOIN schools s ON s.id = v.school_id
    JOIN visit_types t ON t.key = v.visit_type WHERE v.user_id = ? ORDER BY v.visit_date DESC, v.id DESC LIMIT 5`).all(u.id);
  const pipeline = db.prepare(`SELECT s.stage, COUNT(*) c FROM schools s WHERE ${P.mySchoolsSql(u.id)} GROUP BY s.stage`).all();
  const board = P.leaderboard(per, 200);
  const mine = board.find((r) => r.id === u.id);
  res.render('exec/dashboard', {
    title: 'Home', ob, announcements, followups: followups.slice(0, 6), followupCount: followups.length, dueCount, recent, board: board.slice(0, 5), mine, total: board.length,
    pipeline: Object.fromEntries(pipeline.map((p) => [p.stage, p.c])),
    month: P.monthStats(u.id, per), targets: P.targetsFor(u.id, per), projection: P.projection(u.id),
    streak: P.streak(u.id), weekDays: P.weekActiveDays(u.id), pending: P.pendingDealPoints(u.id), per,
  });
});

/* ---------------- Visits ---------------- */

function visitFormData(uid) {
  return {
    schools: db.prepare(`SELECT s.id, s.name, s.stage, s.locality, d.name AS district FROM schools s JOIN districts d ON d.id = s.district_id
      WHERE ${P.mySchoolsSql(uid)} ORDER BY s.name`).all(),
    types: db.prepare('SELECT * FROM visit_types WHERE active = 1 ORDER BY sort').all(),
    products: db.prepare('SELECT id, name FROM products WHERE active = 1 ORDER BY sort').all(),
    districts: P.districtsOf(uid),
  };
}

router.get('/visits/new', (req, res) => {
  const can = P.canWork(req.user);
  if (!can.ok) { req.flash('bad', can.reason); return res.redirect(can.href || '/app'); }
  res.render('exec/visit-new', { title: 'Log a visit', ...visitFormData(req.user.id), form: { school_id: U.int(req.query.school, 0) || '', visit_date: U.today() }, errors: {} });
});

router.post('/visits', (req, res) => {
  const u = req.user;
  const can = P.canWork(u);
  if (!can.ok) { req.flash('bad', can.reason); return res.redirect(can.href || '/app'); }
  const b = req.body;
  const f = {
    school_id: U.int(b.school_id, 0), new_school: b.school_id === 'new',
    ns_name: U.str(b.ns_name, 120), ns_district: U.int(b.ns_district, 0), ns_board: U.str(b.ns_board, 20), ns_locality: U.str(b.ns_locality, 80), ns_pin: U.str(b.ns_pin, 6),
    visit_date: U.str(b.visit_date, 10), visit_type: U.str(b.visit_type, 40), person_met: U.str(b.person_met, 80), person_role: U.str(b.person_role, 60),
    contact_phone: U.str(b.contact_phone, 20), interest: U.int(b.interest, 0), sentiment: U.str(b.sentiment, 10),
    products: [].concat(b.products || []).map((x) => U.int(x, 0)).filter(Boolean),
    feedback: U.str(b.feedback, 3000), objections: U.str(b.objections, 1500), next_step: U.str(b.next_step, 300),
    next_followup: U.str(b.next_followup, 10), stage_after: U.str(b.stage_after, 20),
  };
  const errors = {};
  const data = visitFormData(u.id);
  const dids = data.districts.map((d) => d.id);
  let school = null;
  if (f.new_school) {
    if (f.ns_name.length < 3) errors.ns_name = 'Enter the school’s name.';
    if (!dids.includes(f.ns_district)) errors.ns_district = 'Choose one of your districts.';
    if (f.ns_pin && !/^\d{6}$/.test(f.ns_pin)) errors.ns_pin = 'PIN codes have 6 digits.';
    const dup = !errors.ns_name && dids.includes(f.ns_district) && db.prepare('SELECT id FROM schools WHERE district_id = ? AND name_key = ?').get(f.ns_district, U.nameKey(f.ns_name));
    if (dup) errors.ns_name = mySchool(u.id, dup.id) ? 'This school is already in your list. Pick it from the list above.' : 'Another VINC partner in your city already works with this school.';
  } else {
    school = mySchool(u.id, f.school_id);
    if (!school) errors.school_id = 'Choose a school in your district, or add a new one.';
  }
  const minDate = U.addDays(U.today(), -S.get('backdate_days'));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.visit_date) || f.visit_date > U.today() || f.visit_date < minDate) errors.visit_date = `Pick a date between ${U.fmtDate(minDate)} and today.`;
  if (!data.types.some((t) => t.key === f.visit_type)) errors.visit_type = 'Choose what kind of visit this was.';
  if (f.feedback.length < 15) errors.feedback = 'Write what the school told you: at least a sentence or two.';
  if (!(f.interest >= 1 && f.interest <= 5)) errors.interest = 'Rate their interest from 1 to 5.';
  if (!['positive', 'neutral', 'negative'].includes(f.sentiment)) f.sentiment = 'neutral';
  if (f.next_followup && (!/^\d{4}-\d{2}-\d{2}$/.test(f.next_followup) || f.next_followup < f.visit_date)) errors.next_followup = 'The follow-up date must be on or after the visit date.';
  if (f.stage_after && !['lead', 'contacted', 'demo', 'proposal', 'lost'].includes(f.stage_after)) f.stage_after = '';
  if (Object.keys(errors).length) {
    res.status(400);
    return res.render('exec/visit-new', { title: 'Log a visit', ...data, form: { ...b, products: f.products }, errors });
  }

  const messages = [];
  const visitId = db.tx(() => {
    if (f.new_school) {
      const r = db.prepare(`INSERT INTO schools (district_id, name, name_key, board, locality, pin, contact_name, contact_role, contact_phone, stage, created_by, owner_id)
        VALUES (?,?,?,?,?,?,?,?,?,'contacted',?,?)`).run(f.ns_district, f.ns_name, U.nameKey(f.ns_name), f.ns_board || null, f.ns_locality || null, f.ns_pin || null,
        f.person_met || null, f.person_role || null, f.contact_phone || null, u.id, u.id);
      school = { id: r.lastInsertRowid, district_id: f.ns_district, name: f.ns_name, stage: 'contacted' };
      const lp = S.get('new_lead_points');
      if (lp > 0) { P.credit(u.id, lp, 'lead', { refType: 'school', refId: school.id, period: U.period(f.visit_date), note: `New school: ${f.ns_name}` }); messages.push(`+${lp} for adding a new school`); }
    }
    // Visiting an unassigned school in one of your cities makes it yours.
    if (!f.new_school && !school.owner_id) db.prepare('UPDATE schools SET owner_id = ? WHERE id = ? AND owner_id IS NULL').run(u.id, school.id);
    // Only the first visit to a school on a given day earns points.
    const sameDay = db.prepare("SELECT 1 FROM visits WHERE user_id = ? AND school_id = ? AND visit_date = ? AND status = 'ok'").get(u.id, school.id, f.visit_date);
    const pts = sameDay ? 0 : P.visitPoints(u.id, f.visit_date, f.visit_type);
    const r = db.prepare(`INSERT INTO visits (user_id, school_id, district_id, visit_date, visit_type, person_met, person_role, interest, sentiment, products,
      feedback, objections, next_step, next_followup, stage_after, points) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(u.id, school.id, school.district_id, f.visit_date, f.visit_type, f.person_met || null, f.person_role || null, f.interest, f.sentiment,
        f.products.join(',') || null, f.feedback, f.objections || null, f.next_step || null, f.next_followup || null, f.stage_after || null, pts);
    if (pts > 0) P.credit(u.id, pts, 'visit', { refType: 'visit', refId: r.lastInsertRowid, period: U.period(f.visit_date), note: `Visit: ${school.name}` });
    messages.unshift(pts > 0 ? `+${pts} points for this visit` : sameDay ? 'Logged. Only the first visit to a school each day earns points.' : `Logged. You've reached today's limit of ${S.get('daily_visit_cap')} visits that earn points.`);
    const stage = f.stage_after || (school.stage === 'lead' ? 'contacted' : null);
    if (stage && school.stage !== 'won') db.prepare('UPDATE schools SET stage = ?, updated_at = ? WHERE id = ?').run(stage, U.nowIso(), school.id);
    if (!f.new_school && f.contact_phone && !school.contact_phone) db.prepare('UPDATE schools SET contact_phone = ?, contact_name = COALESCE(contact_name, ?) WHERE id = ?').run(f.contact_phone, f.person_met || null, school.id);
    messages.push(...P.afterVisit(u.id, f.visit_date));
    return r.lastInsertRowid;
  });
  U.audit(db, u.id, 'visit.logged', 'visit', visitId, null, req.ip);
  req.flash('ok', `Visit saved. ${messages.join(' · ')}`);
  res.redirect(b.again === '1' ? '/app/visits/new' : `/app/schools/${school.id}`);
});

router.get('/visits', (req, res) => {
  const per = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : U.period();
  const visits = db.prepare(`SELECT v.*, s.name AS school, t.label AS type_label FROM visits v JOIN schools s ON s.id = v.school_id
    JOIN visit_types t ON t.key = v.visit_type WHERE v.user_id = ? AND substr(v.visit_date,1,7) = ? ORDER BY v.visit_date DESC, v.id DESC`).all(req.user.id, per);
  const months = db.prepare('SELECT DISTINCT substr(visit_date,1,7) m FROM visits WHERE user_id = ? ORDER BY m DESC').all(req.user.id).map((r) => r.m);
  if (!months.includes(U.period())) months.unshift(U.period());
  res.render('exec/visits', { title: 'My visits', visits, per, months });
});

/* ---------------- Schools & deals ---------------- */

router.get('/schools', (req, res) => {
  const due = req.query.due === '1';
  const stage = !due && P.STAGES.some(([k]) => k === req.query.stage) ? req.query.stage : '';
  const q = U.str(req.query.q, 60);
  let schools = db.prepare(`SELECT s.*, d.name AS district,
      (SELECT MAX(visit_date) FROM visits v WHERE v.school_id = s.id AND v.status='ok') AS last_visit,
      (SELECT COUNT(*) FROM visits v WHERE v.school_id = s.id AND v.status='ok') AS visit_count,
      (SELECT next_followup FROM visits v WHERE v.school_id = s.id AND v.status='ok' ORDER BY visit_date DESC, id DESC LIMIT 1) AS next_followup
    FROM schools s JOIN districts d ON d.id = s.district_id
    WHERE ${P.mySchoolsSql(req.user.id)} AND (? = '' OR s.stage = ?) AND (? = '' OR s.name LIKE ? OR s.locality LIKE ?)
    ORDER BY CASE s.stage WHEN 'proposal' THEN 0 WHEN 'demo' THEN 1 WHEN 'contacted' THEN 2 WHEN 'lead' THEN 3 WHEN 'won' THEN 4 ELSE 5 END, s.name`)
    .all(stage, stage, q, `%${q}%`, `%${q}%`);
  const soon = U.addDays(U.today(), 7);
  const isDue = (s) => s.next_followup && s.next_followup <= soon && !['won', 'lost'].includes(s.stage);
  const dueCount = due ? 0 : schools.filter(isDue).length;
  if (due) schools = schools.filter(isDue).sort((a, b) => a.next_followup.localeCompare(b.next_followup));
  const counts = Object.fromEntries(db.prepare(`SELECT s.stage, COUNT(*) c FROM schools s WHERE ${P.mySchoolsSql(req.user.id)} GROUP BY s.stage`).all().map((r) => [r.stage, r.c]));
  res.render('exec/schools', { title: 'My schools', schools, stage, q, counts, due, dueCount: due ? schools.length : dueCount, canWork: P.canWork(req.user) });
});

router.get('/schools/new', (req, res) => {
  const can = P.canWork(req.user);
  if (!can.ok) { req.flash('bad', can.reason); return res.redirect(can.href || '/app/schools'); }
  res.render('exec/school-form', { title: 'Add a school', school: {}, districts: P.districtsOf(req.user.id), errors: {} });
});

function readSchool(b) {
  return {
    name: U.str(b.name, 120), district_id: U.int(b.district_id, 0), board: U.str(b.board, 20), locality: U.str(b.locality, 80), address: U.str(b.address, 300),
    pin: U.str(b.pin, 6), contact_name: U.str(b.contact_name, 80), contact_role: U.str(b.contact_role, 60), contact_phone: U.str(b.contact_phone, 20),
    contact_email: U.str(b.contact_email, 120), students_6_8: U.int(b.students_6_8, 0) || null, total_students: U.int(b.total_students, 0) || null,
  };
}
function checkSchool(s, dids, existingId) {
  const e = {};
  if (s.name.length < 3) e.name = 'Enter the school’s name.';
  if (!dids.includes(s.district_id)) e.district_id = 'Choose one of your districts.';
  if (s.pin && !/^\d{6}$/.test(s.pin)) e.pin = 'PIN codes have 6 digits.';
  if (s.contact_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.contact_email)) e.contact_email = 'Check the email.';
  const dup = !e.name && db.prepare('SELECT id FROM schools WHERE district_id = ? AND name_key = ? AND id != ?').get(s.district_id, U.nameKey(s.name), existingId || 0);
  if (dup) e.name = 'A school with this name is already in this district.';
  return e;
}

router.post('/schools', (req, res) => {
  const can = P.canWork(req.user);
  if (!can.ok) { req.flash('bad', can.reason); return res.redirect('/app/schools'); }
  const s = readSchool(req.body);
  const districts = P.districtsOf(req.user.id);
  const errors = checkSchool(s, districts.map((d) => d.id));
  if (Object.keys(errors).length) return res.status(400).render('exec/school-form', { title: 'Add a school', school: s, districts, errors });
  const id = db.tx(() => {
    const r = db.prepare(`INSERT INTO schools (district_id, name, name_key, board, locality, address, pin, contact_name, contact_role, contact_phone, contact_email, students_6_8, total_students, created_by, owner_id)
      VALUES (@district_id,@name,@nk,@board,@locality,@address,@pin,@contact_name,@contact_role,@contact_phone,@contact_email,@students_6_8,@total_students,@uid,@uid)`)
      .run({ ...s, nk: U.nameKey(s.name), uid: req.user.id });
    const lp = S.get('new_lead_points');
    if (lp > 0) P.credit(req.user.id, lp, 'lead', { refType: 'school', refId: r.lastInsertRowid, note: `New school: ${s.name}` });
    return r.lastInsertRowid;
  });
  req.flash('ok', `School added${S.get('new_lead_points') > 0 ? ` · +${S.get('new_lead_points')} points` : ''}. Log your first visit when you go.`);
  res.redirect(`/app/schools/${id}`);
});

router.get('/schools/:id', (req, res) => {
  const s = mySchool(req.user.id, U.int(req.params.id));
  if (!s) return res.status(404).render('public/error', { title: 'Not found', code: 404, message: 'That school is not in your districts.' });
  const visits = db.prepare(`SELECT v.*, t.label AS type_label, u.name AS by_name FROM visits v JOIN visit_types t ON t.key = v.visit_type JOIN users u ON u.id = v.user_id
    WHERE v.school_id = ? ORDER BY v.visit_date DESC, v.id DESC`).all(s.id);
  const deals = db.prepare('SELECT d.*, p.name AS product FROM deals d JOIN products p ON p.id = d.product_id WHERE d.school_id = ? ORDER BY d.id DESC').all(s.id);
  const products = db.prepare('SELECT * FROM products WHERE active = 1 ORDER BY sort').all();
  const productNames = Object.fromEntries(db.prepare('SELECT id, name FROM products').all().map((p) => [p.id, p.name]));
  const emails = db.prepare('SELECT e.*, u.name AS by_name FROM school_emails e JOIN users u ON u.id = e.user_id WHERE e.school_id = ? ORDER BY e.id DESC LIMIT 20').all(s.id)
    .map((e) => ({ ...e, docs: JSON.parse(e.attachments || '[]') }));
  res.render('exec/school', {
    title: s.name, s, visits, deals, products, productNames, districts: P.districtsOf(req.user.id), canWork: P.canWork(req.user), errors: {}, mult: res.locals.me.level.level.mult,
    emails, sendDocs: DOCS.sendable(), mailReady: mail.configured(), draft: proposalDefaults(req.user, s),
  });
});

router.post('/schools/:id', (req, res) => {
  const s = mySchool(req.user.id, U.int(req.params.id));
  if (!s) return res.sendStatus(404);
  const n = readSchool({ ...s, ...req.body });
  const errors = checkSchool(n, myDistrictIds(req.user.id), s.id);
  if (Object.keys(errors).length) { req.flash('bad', Object.values(errors).join(' ')); return res.redirect(`/app/schools/${s.id}`); }
  const stage = ['lead', 'contacted', 'demo', 'proposal', 'lost'].includes(req.body.stage) && s.stage !== 'won' ? req.body.stage : s.stage;
  db.prepare(`UPDATE schools SET name=@name, name_key=@nk, district_id=@district_id, board=@board, locality=@locality, address=@address, pin=@pin, contact_name=@contact_name,
    contact_role=@contact_role, contact_phone=@contact_phone, contact_email=@contact_email, students_6_8=@students_6_8, total_students=@total_students, stage=@stage, updated_at=@now WHERE id=@id`)
    .run({ ...n, nk: U.nameKey(n.name), stage, now: U.nowIso(), id: s.id });
  req.flash('ok', 'School details saved.');
  res.redirect(`/app/schools/${s.id}`);
});

/* ---------------- Email a proposal to a school ---------------- */

const DOCS = require('./documents');
const mail = require('../mail');
const MAX_EMAILS_PER_DAY = 25;
const MAX_ATTACH_BYTES = 18 * 1024 * 1024;
const VALID_EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[a-z]{2,}$/i;

/** The partner's sign-off, as the agreement asks them to describe themselves: "VINC Venture Partner – City". */
function signOff(u, school) {
  return [u.name, `VINC Venture Partner – ${school.district_name}`, [u.phone, u.email].filter(Boolean).join(' · ')].join('\n');
}
function proposalDefaults(u, s) {
  const dear = s.contact_name ? `Dear ${s.contact_name},` : 'Dear Sir / Madam,';
  return {
    to: s.contact_email || '', toName: s.contact_name || '',
    subject: `VINC Global proposal for ${s.name}`,
    body: `${dear}\n\nThank you for your time. As discussed, please find attached VINC Global's proposal for ${s.name}, with details of the programmes we can run with your students.\n\nI would be glad to arrange a demo for your teachers, or to answer any questions.\n\nWarm regards,\n${signOff(u, s)}`,
  };
}
/** The chosen documents, limited to the ones the admin marked as sendable. */
function chosenDocs(body) {
  const ids = [].concat(body.docs || []).map((x) => U.int(x, 0)).filter(Boolean);
  return DOCS.sendable().filter((d) => ids.includes(d.id));
}
const isPdf = (d) => /\.pdf$/i.test(d.file || '');
async function buildPack(u, s, contactName, docs) {
  const pdfs = docs.filter(isPdf);
  if (!pdfs.length) return null;
  return pdf.proposalPack({
    school: s, contact: { name: contactName || s.contact_name, role: s.contact_role },
    partner: { ...u, city: s.district_name }, date: U.nowIso(),
    docs: pdfs.map((d) => ({ title: d.title, path: up.abs(d.file) })),
  });
}
const packName = (s) => `VINC-Global-Proposal-${s.name.replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').slice(0, 50)}.pdf`;

router.post('/schools/:id/proposal-preview', ah(async (req, res) => {
  const s = mySchool(req.user.id, U.int(req.params.id));
  if (!s) return res.sendStatus(404);
  const docs = chosenDocs(req.body);
  const pack = await buildPack(req.user, s, U.str(req.body.to_name, 80), docs);
  if (!pack) return res.status(400).render('public/error', { title: 'Nothing to preview', code: 400, message: 'Tick at least one PDF document to build the proposal.' });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Disposition', `inline; filename="${packName(s)}"`);
  res.send(pack.buffer);
}));

router.post('/schools/:id/email', ah(async (req, res) => {
  const u = req.user;
  const s = mySchool(u.id, U.int(req.params.id));
  if (!s) return res.sendStatus(404);
  const back = `/app/schools/${s.id}#email`;
  const fail = (msg) => { req.flash('bad', msg); res.redirect(back); };
  const can = P.canWork(u);
  if (!can.ok) return fail(can.reason);
  if (!mail.configured()) return fail('Email is not set up on the portal yet. Please tell the VINC team.');
  const to = U.str(req.body.to, 160).toLowerCase();
  const toName = U.str(req.body.to_name, 80);
  const subject = U.str(req.body.subject, 180);
  const body = String(req.body.body || '').replace(/\r\n/g, '\n').trim().slice(0, 8000);
  if (!VALID_EMAIL.test(to)) return fail("Enter the school's email address.");
  if (subject.length < 3) return fail('Add a subject.');
  if (body.length < 20) return fail('Write a short message to go with the proposal.');
  const today = db.prepare("SELECT COUNT(*) c FROM school_emails WHERE user_id = ? AND status = 'sent' AND created_at >= ?").get(u.id, `${U.today()}T00:00:00Z`).c;
  if (today >= MAX_EMAILS_PER_DAY) return fail(`You can send up to ${MAX_EMAILS_PER_DAY} emails a day from the portal. Try again tomorrow.`);
  const docs = chosenDocs(req.body);
  if (!docs.length && req.body.no_attachment !== 'on') return fail('Tick the documents to attach, or tick “Send without attachments”.');

  const pack = await buildPack(u, s, toName, docs);
  const attachments = [];
  if (pack) attachments.push({ filename: packName(s), content: pack.buffer, contentType: 'application/pdf' });
  for (const d of docs.filter((x) => !isPdf(x))) attachments.push({ filename: d.file_name || `${d.title}${require('path').extname(d.file)}`, path: up.abs(d.file) });
  const bytes = (pack ? pack.buffer.length : 0) + docs.filter((x) => !isPdf(x)).reduce((n, d) => n + (d.size || 0), 0);
  if (bytes > MAX_ATTACH_BYTES) return fail('Those attachments are too large for one email (over 18 MB). Pick fewer documents.');

  const footer = `—\nSent by ${u.name}, a VINC Venture Partner, through the VINC partner portal. Reply to this email to reach ${u.name.split(' ')[0]} directly.\nVINC Global · VINC Deeptech Pvt. Ltd. · info@vinc-global.com · vinc-global.com\nVINC partners never collect payments: all payments go only to VINC Deeptech Pvt. Ltd.'s official accounts.`;
  const text = `${body}\n\n${footer}`;
  const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const paras = (t) => t.split(/\n{2,}/).map((p) => `<p style="margin:0 0 14px">${esc(p).replace(/\n/g, '<br>')}</p>`).join('');
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;color:#2B1A10;max-width:640px">${paras(body)}`
    + `<div style="margin-top:22px;padding-top:12px;border-top:1px solid #E3D6C2;font-size:12px;color:#7A6552">${paras(footer.replace(/^—\n/, ''))}</div></div>`;
  const copyMe = req.body.copy_me === 'on';
  const record = (status, extra = {}) => {
    let file = null;
    if (pack && status === 'sent') { file = `proposals/${U.token(18)}.pdf`; fs.writeFileSync(up.abs(file), pack.buffer); }
    return db.prepare(`INSERT INTO school_emails (user_id, school_id, to_email, to_name, subject, body, attachments, proposal_file, status, error, message_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(u.id, s.id, to, toName || null, subject, body, JSON.stringify(docs.map((d) => ({ id: d.id, title: d.title }))),
      file, status, extra.error || null, extra.messageId || null).lastInsertRowid;
  };
  let result;
  try {
    result = await mail.send({ to, toName, cc: copyMe ? u.email : null, replyTo: { name: u.name, address: u.email }, fromName: `${u.name} via VINC Global`, subject, text, html, attachments });
  } catch (err) {
    console.error('[mail] send failed:', err.message);
    record('failed', { error: String(err.message).slice(0, 300) });
    return fail(err.userFacing ? err.message : "The email couldn't be sent just now. Please try again in a few minutes; if it keeps failing, tell the VINC team.");
  }
  const id = record('sent', { messageId: result.messageId });
  if (['lead', 'contacted', 'demo'].includes(s.stage)) db.prepare("UPDATE schools SET stage = 'proposal', updated_at = ? WHERE id = ?").run(U.nowIso(), s.id);
  if (s.contact_email == null || s.contact_email === '') db.prepare('UPDATE schools SET contact_email = ? WHERE id = ?').run(to, s.id);
  U.audit(db, u.id, 'school.emailed', 'school', s.id, `${to} · ${docs.length} document(s) · email ${id}`, req.ip);
  req.flash('ok', `Email sent to ${to}${pack ? `, with a ${pack.pages}-page proposal` : ''}.${pack && pack.skipped.length ? ` Skipped (not readable as PDF): ${pack.skipped.join(', ')}.` : ''} Log the proposal as a visit to earn its points.`);
  res.redirect(back);
}));

router.post('/schools/:id/deals', up.withUpload('deal', 'proof'), (req, res) => {
  const can = P.canWork(req.user);
  const s = mySchool(req.user.id, U.int(req.params.id));
  const fail = (msg) => { up.remove(up.rel(req.file, 'deals')); req.flash('bad', msg); res.redirect(s ? `/app/schools/${s.id}#deal` : '/app/schools'); };
  if (!can.ok) return fail(can.reason);
  if (!s) return fail('That school is not in your districts.');
  const product = db.prepare('SELECT * FROM products WHERE id = ? AND active = 1').get(U.int(req.body.product_id));
  if (!product) return fail('Choose a product.');
  const quantity = Math.max(1, U.int(req.body.quantity, 1));
  const amount = Math.max(0, U.int(String(req.body.amount || '').replace(/[,₹\s]/g, ''), 0));
  if (product.points_mode === 'percent' && amount <= 0) return fail('Enter the contract value in rupees.');
  const notes = U.str(req.body.notes, 1000);
  const r = db.prepare('INSERT INTO deals (user_id, school_id, product_id, quantity, amount, notes, proof_file) VALUES (?,?,?,?,?,?,?)')
    .run(req.user.id, s.id, product.id, quantity, amount, notes || null, up.rel(req.file, 'deals'));
  if (['lead', 'contacted', 'demo'].includes(s.stage)) db.prepare("UPDATE schools SET stage = 'proposal', updated_at = ? WHERE id = ?").run(U.nowIso(), s.id);
  if (!s.owner_id) db.prepare('UPDATE schools SET owner_id = ? WHERE id = ? AND owner_id IS NULL').run(req.user.id, s.id);
  const est = P.dealPoints(product, { amount, quantity }, res.locals.me.level.level.mult).points;
  U.audit(db, req.user.id, 'deal.submitted', 'deal', r.lastInsertRowid, null, req.ip);
  req.flash('ok', `Deal submitted for confirmation. About ${U.num(est)} points arrive once the admin confirms it.`);
  res.redirect(`/app/schools/${s.id}`);
});

/* ---------------- Training ---------------- */

router.get('/training', (req, res) => {
  const t = P.trainingStatus(req.user.id);
  res.render('exec/training', { title: 'Training', t, certified: req.user.certified_at });
});

function moduleFor(id) { return db.prepare('SELECT * FROM modules WHERE id = ? AND active = 1').get(id); }
function questionsFor(id) { return db.prepare('SELECT * FROM questions WHERE module_id = ? ORDER BY sort, id').all(id).map((q) => ({ ...q, options: JSON.parse(q.options) })); }

router.get('/training/:id', (req, res) => {
  const m = moduleFor(U.int(req.params.id));
  if (!m) return res.redirect('/app/training');
  // Articles, videos and links count as opened when viewed here; files when the file loads.
  if (m.kind !== 'pdf' && m.kind !== 'file') {
    db.prepare(`INSERT INTO progress (user_id, module_id, opened_at) VALUES (?,?,?) ON CONFLICT(user_id, module_id) DO UPDATE SET opened_at = COALESCE(opened_at, excluded.opened_at)`)
      .run(req.user.id, m.id, U.nowIso());
  }
  const prog = db.prepare('SELECT * FROM progress WHERE user_id = ? AND module_id = ?').get(req.user.id, m.id) || {};
  const all = P.trainingStatus(req.user.id).mods;
  const idx = all.findIndex((x) => x.id === m.id);
  res.render('exec/module', { title: m.title, m, prog, questions: questionsFor(m.id), result: null, next: all[idx + 1] || null, embed: videoEmbed(m.url) });
});

/** YouTube / Vimeo links become privacy-friendly embeds; anything else opens in a new tab. */
function videoEmbed(url) {
  if (!url) return null;
  let m = url.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/)([\w-]{11})/);
  if (m) return `https://www.youtube-nocookie.com/embed/${m[1]}`;
  m = url.match(/vimeo\.com\/(\d+)/);
  if (m) return `https://player.vimeo.com/video/${m[1]}`;
  return null;
}

router.post('/training/:id/read', (req, res) => {
  const m = moduleFor(U.int(req.params.id));
  if (!m) return res.redirect('/app/training');
  const prog = db.prepare('SELECT * FROM progress WHERE user_id = ? AND module_id = ?').get(req.user.id, m.id);
  if (!prog || !prog.opened_at) { req.flash('bad', 'Open the document first, then mark it as read.'); return res.redirect(`/app/training/${m.id}`); }
  const hasQuiz = questionsFor(m.id).length > 0;
  db.prepare('UPDATE progress SET read_at = COALESCE(read_at, ?), passed_at = CASE WHEN ? THEN passed_at ELSE COALESCE(passed_at, ?) END WHERE user_id = ? AND module_id = ?')
    .run(U.nowIso(), hasQuiz ? 1 : 0, U.nowIso(), req.user.id, m.id);
  afterTrainingStep(req);
  res.redirect(`/app/training/${m.id}${hasQuiz ? '#quiz' : ''}`);
});

function afterTrainingStep(req) {
  if (P.checkCertification(req.user.id)) {
    const bonus = S.get('certification_bonus');
    req.flash('ok', `You're VINC Certified!${bonus > 0 ? ` +${bonus} points welcome bonus.` : ''}`);
  }
  if (P.maybeActivate(req.user.id)) req.flash('ok', 'Your account is active. Log your first school visit and start earning!');
}

router.post('/training/:id/quiz', (req, res) => {
  const m = moduleFor(U.int(req.params.id));
  if (!m) return res.redirect('/app/training');
  const questions = questionsFor(m.id);
  let prog = db.prepare('SELECT * FROM progress WHERE user_id = ? AND module_id = ?').get(req.user.id, m.id);
  if (!prog || !prog.read_at) { req.flash('bad', 'Read the module and mark it as read before the quiz.'); return res.redirect(`/app/training/${m.id}`); }
  const answers = {};
  let correct = 0;
  for (const q of questions) {
    const a = U.int(req.body[`q${q.id}`], -1);
    answers[q.id] = a;
    if (a === q.answer) correct++;
  }
  const score = questions.length ? Math.round((correct / questions.length) * 100) : 100;
  const passed = score >= S.get('pass_mark');
  db.prepare('UPDATE progress SET attempts = attempts + 1, best_score = MAX(COALESCE(best_score,0), ?), passed_at = CASE WHEN ? AND passed_at IS NULL THEN ? ELSE passed_at END WHERE user_id = ? AND module_id = ?')
    .run(score, passed ? 1 : 0, U.nowIso(), req.user.id, m.id);
  if (passed) afterTrainingStep(req);
  prog = db.prepare('SELECT * FROM progress WHERE user_id = ? AND module_id = ?').get(req.user.id, m.id);
  const all = P.trainingStatus(req.user.id).mods;
  const idx = all.findIndex((x) => x.id === m.id);
  res.locals.user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  res.render('exec/module', { title: m.title, m, prog, questions, result: { score, correct, total: questions.length, passed, answers }, next: all[idx + 1] || null, embed: videoEmbed(m.url) });
});

router.get('/certificate', (req, res) => {
  if (!req.user.certified_at) return res.redirect('/app/training');
  res.render('print/certificate', { title: 'Certificate', u: req.user, districts: P.districtsOf(req.user.id) });
});

/* ---------------- Agreement ---------------- */

const AG = require('../agreement');

/** What the signing form shows: the details the agreement asks for, prefilled from the account and KYC. */
async function signForm(u, a, body) {
  const blanks = await AG.blanksOf(a);
  const asks = AG.asks(blanks);
  const pan = AG.panOnFile(u.id);
  const seat = P.districtsOf(u.id).map((d) => d.name).join(', ');
  const v = body || {};
  return {
    blanks: blanks.length,
    asks: { address: asks.has('address'), pan: asks.has('pan'), dob: asks.has('dob'), place: asks.has('place') },
    panOnFile: pan ? `${pan.slice(0, 2)}XXXXX${pan.slice(-3)}` : '',
    values: {
      address: v.address !== undefined ? v.address : (u.address || ''),
      dob: v.dob !== undefined ? v.dob : (u.dob || ''),
      pan: v.pan || '',
      place: v.place !== undefined ? v.place : (seat.split(',')[0] || u.city || ''),
    },
    seat,
  };
}

router.get('/agreement', ah(async (req, res) => {
  const a = P.currentAgreement();
  const sig = a ? P.signatureFor(req.user.id, a.id) : null;
  const history = db.prepare('SELECT s.*, a.title, a.version FROM signatures s JOIN agreements a ON a.id = s.agreement_id WHERE s.user_id = ? ORDER BY s.id DESC').all(req.user.id);
  const form = a && !sig ? await signForm(req.user, a) : null;
  res.render('exec/agreement', { title: 'Partner agreement', a, sig, history, error: null, form });
}));

router.post('/agreement/sign', ah(async (req, res) => {
  const u = req.user;
  if (!['onboarding', 'active', 'exit_requested'].includes(u.status)) return res.redirect('/app');
  const a = P.currentAgreement();
  if (!a) { req.flash('bad', 'There is no agreement to sign yet.'); return res.redirect('/app/agreement'); }
  if (P.signatureFor(u.id, a.id)) { req.flash('info', 'You have already signed this version.'); return res.redirect('/app/agreement'); }
  const form = await signForm(u, a, req.body);
  const typed = U.str(req.body.typed_name, 80).replace(/\s+/g, ' ');
  const dataUrl = String(req.body.signature || '');
  const fail = (error) => {
    res.status(400);
    res.render('exec/agreement', { title: 'Partner agreement', a, sig: null, history: [], error, form });
  };
  if (typed.toLowerCase() !== u.name.trim().replace(/\s+/g, ' ').toLowerCase()) return fail(`Type your full name exactly as it appears on your account: ${u.name}`);

  // The details the agreement's blanks ask for.
  const address = U.str(req.body.address, 200).replace(/\s+/g, ' ').trim();
  const dob = String(req.body.dob || '').trim();
  const place = U.str(req.body.place, 60).replace(/\s+/g, ' ').trim();
  let pan = form.panOnFile ? AG.panOnFile(u.id) : String(req.body.pan || '').toUpperCase().replace(/\s+/g, '');
  if (form.asks.address && address.length < 10) return fail('Enter your full postal address, with the PIN code.');
  if (form.asks.dob) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dob) || Number.isNaN(Date.parse(dob))) return fail('Enter your date of birth.');
    const adult = new Date(dob); adult.setFullYear(adult.getFullYear() + 18);
    if (adult > new Date()) return fail('You must be 18 or older to sign the agreement.');
    if (new Date(dob).getFullYear() < 1930) return fail('Check your date of birth.');
  }
  if (form.asks.pan && !AG.PAN_RE.test(pan)) return fail('Enter your PAN: 10 characters, like ABCDE1234F.');
  if (form.asks.place && place.length < 2) return fail('Enter the place where you are signing (your city).');
  if (req.body.agree !== 'on') return fail('Tick the box to confirm you have read and agree to the agreement.');
  const m = dataUrl.match(/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/);
  const png = m ? Buffer.from(m[1], 'base64') : null;
  if (!png || png.length < 800 || png.length > 400 * 1024 || png.readUInt32BE(0) !== 0x89504e47) return fail('Please draw your signature in the box.');

  const docPath = up.abs(a.file);
  const docSha = U.sha256(fs.readFileSync(docPath));
  if (docSha !== a.sha256) return fail('This agreement file changed after upload. Please contact the admin.');
  const signedAt = U.nowIso();
  const blanks = await AG.blanksOf(a);
  const company = blanks.length ? AG.companySigner() : null;
  const year = new Date(signedAt).getFullYear();
  const agreementNo = blanks.length ? AG.nextAgreementNo() : null;
  const values = AG.fillValues(u, { name: u.name, address, pan, dob, place }, { agreementNo, signedAt, citySeat: form.seat });
  const sigRel = `signatures/${U.token(18)}.png`;
  fs.writeFileSync(up.abs(sigRel), png);
  const signedPdf = await pdf.signAgreement({
    originalPath: docPath, signaturePng: png, agreement: a, signedAt, ip: req.ip, userAgent: req.get('user-agent'), docSha,
    signer: { ...u, typedName: typed, districts: form.seat },
    blanks, values, company, agreementNo: agreementNo ? `VP/${year}/${agreementNo}` : null,
  });
  const signedRel = `signed/${U.token(18)}.pdf`;
  fs.writeFileSync(up.abs(signedRel), signedPdf);
  const stored = { ...values, pan: pan ? `${pan.slice(0, 2)}XXXXX${pan.slice(-3)}` : '' };
  db.tx(() => {
    db.prepare(`INSERT INTO signatures (user_id, agreement_id, typed_name, sig_file, signed_file, ip, user_agent, doc_sha256, signed_sha256, signed_at,
      agreement_no, fields, countersigned_at, countersigned_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(u.id, a.id, typed, sigRel, signedRel, req.ip, U.str(req.get('user-agent'), 300), docSha, U.sha256(signedPdf), signedAt,
        agreementNo ? `VP/${year}/${agreementNo}` : null, JSON.stringify(stored), company ? signedAt : null,
        company ? ([company.name, company.title].filter(Boolean).join(', ') || company.company) : null);
    const sets = [];
    const args = [];
    if (address) { sets.push('address = ?'); args.push(address); }
    if (dob) { sets.push('dob = ?'); args.push(dob); }
    if (sets.length) db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...args, u.id);
  });
  U.audit(db, u.id, 'agreement.signed', 'agreement', a.id, `v${a.version}${agreementNo ? ` VP/${year}/${agreementNo}` : ''}`, req.ip);
  req.flash('ok', company ? 'Agreement signed and countersigned by VINC. Your copy is ready to download.' : 'Agreement signed. Your signed copy is ready to download.');
  if (P.maybeActivate(u.id)) req.flash('ok', 'Your account is active. Log your first school visit and start earning!');
  // Email the signed copy too, best effort: the download is always there.
  const mail = require('../mail');
  if (mail.configured()) {
    mail.send({
      to: u.email,
      subject: `Your signed ${a.title}${agreementNo ? ` (VP/${year}/${agreementNo})` : ''}`,
      text: `Dear ${u.name},\n\nThank you for signing the ${a.title}. ${company ? 'VINC has countersigned it, and the' : 'The'} signed copy is attached. You can download it again any time from the partner portal, under Agreement.\n\nWarm regards,\nVINC Global`,
      attachments: [{ filename: `VINC-${a.title.replace(/[^\w]+/g, '-')}-signed.pdf`, content: signedPdf }],
    }).catch((err) => console.error('[agreement] could not email the signed copy:', err.message));
  }
  res.redirect('/app/agreement');
}));

/* ---------------- Wallet & payouts ---------------- */

router.get('/wallet', (req, res) => {
  const u = req.user;
  const months = db.prepare('SELECT DISTINCT period FROM ledger WHERE user_id = ? ORDER BY period DESC').all(u.id).map((r) => r.period);
  const asked = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : null;
  const per = asked || (months.includes(U.period()) || !months.length ? U.period() : months[0]);
  const ledger = db.prepare('SELECT * FROM ledger WHERE user_id = ? AND period = ? ORDER BY created_at DESC, id DESC').all(u.id, per);
  const byKind = {};
  for (const l of ledger) if (l.status === 'approved' && l.kind !== 'encash') byKind[l.kind] = (byKind[l.kind] || 0) + l.points;
  const payouts = db.prepare('SELECT * FROM payouts WHERE user_id = ? ORDER BY id DESC').all(u.id);
  const pendingDeals = db.prepare("SELECT d.*, p.name AS product, s.name AS school FROM deals d JOIN products p ON p.id = d.product_id JOIN schools s ON s.id = d.school_id WHERE d.user_id = ? AND d.status = 'submitted' ORDER BY d.id DESC").all(u.id);
  res.render('exec/wallet', {
    title: 'Wallet', ledger, months: months.includes(per) ? months : [per, ...months], per, byKind, payouts, pendingDeals, enc: P.encashStatus(u), pending: P.pendingDealPoints(u.id),
    lifetime: P.lifetime(u.id), month: P.earnedIn(u.id, U.period()), paid: payouts.filter((p) => p.status === 'paid').reduce((s, p) => s + p.net_paise, 0),
  });
});

router.post('/wallet/encash', (req, res) => {
  const enc = P.encashStatus(req.user);
  if (!enc.ok) { req.flash('bad', enc.reason); return res.redirect('/app/wallet'); }
  const pts = U.int(req.body.points, enc.balance);
  if (pts < 1 || pts > enc.balance) { req.flash('bad', `Enter a number of points between 1 and ${U.num(enc.balance)}.`); return res.redirect('/app/wallet'); }
  if (pts * enc.rate < S.get('min_encash')) { req.flash('bad', `The minimum payout is ${U.inr(S.get('min_encash'))}.`); return res.redirect('/app/wallet'); }
  const id = P.createPayout(req.user.id, pts, 'monthly');
  U.audit(db, req.user.id, 'payout.requested', 'payout', id, String(pts), req.ip);
  req.flash('ok', `Payout requested for ${U.num(pts)} points. It will be paid by the ${S.get('payout_day')}th of next month.`);
  res.redirect('/app/wallet');
});

router.get('/payslip/:id', (req, res) => {
  const p = db.prepare('SELECT * FROM payouts WHERE id = ? AND user_id = ?').get(U.int(req.params.id), req.user.id);
  if (!p) return res.redirect('/app/wallet');
  res.render('print/payslip', { title: 'Payslip', p, u: req.user, kyc: P.kycOf(req.user.id) });
});

/* ---------------- Leaderboard & referrals ---------------- */

router.get('/leaderboard', (req, res) => {
  const per = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : U.period();
  const board = P.leaderboard(per, 100);
  res.render('exec/leaderboard', { title: 'Leaderboard', board, per, mine: board.find((r) => r.id === req.user.id), levels: P.levels() });
});

router.get('/refer', (req, res) => {
  const refs = db.prepare(`SELECT u.name, u.status, u.created_at,
      (SELECT COUNT(*) FROM deals d WHERE d.user_id = u.id AND d.status='confirmed') AS deals,
      (SELECT points FROM ledger l WHERE l.bonus_key = 'ref:' || u.id AND l.status='approved') AS bonus
    FROM users u WHERE u.referred_by = ? ORDER BY u.id DESC`).all(req.user.id);
  const base = config.publicUrl || `${req.protocol}://${req.get('host')}`;
  res.render('exec/refer', { title: 'Refer & earn', refs, link: `${base}/apply?ref=${encodeURIComponent(req.user.vinc_id || '')}` });
});

/* ---------------- Profile, KYC, password, exit ---------------- */

router.get('/profile', (req, res) => {
  const kyc = P.kycOf(req.user.id);
  const exit = db.prepare("SELECT * FROM exits WHERE user_id = ? AND status = 'requested' ORDER BY id DESC").get(req.user.id);
  const open = db.prepare(`SELECT s.id, s.name, s.stage FROM schools s WHERE s.owner_id = ? AND s.stage NOT IN ('won','lost') ORDER BY s.name`).all(req.user.id);
  res.render('exec/profile', { title: 'Profile & KYC', kyc, exit, open, panPlain: '', errors: {} });
});

router.post('/profile', (req, res) => {
  const phone = U.str(req.body.phone, 20);
  const city = U.str(req.body.city, 60);
  if (!/^[+\d][\d\s-]{9,15}$/.test(phone)) { req.flash('bad', 'Please enter a valid mobile number.'); return res.redirect('/app/profile'); }
  db.prepare('UPDATE users SET phone = ?, city = ? WHERE id = ?').run(phone, city || null, req.user.id);
  req.flash('ok', 'Profile saved.');
  res.redirect('/app/profile');
});

router.post('/password', ah(async (req, res) => {
  const ok = await bcrypt.compare(String(req.body.current || ''), req.user.password_hash);
  const pw = String(req.body.password || '');
  if (!ok) req.flash('bad', 'Your current password is not right.');
  else if (pw.length < 8) req.flash('bad', 'Use at least 8 characters for the new password.');
  else if (pw !== String(req.body.password2 || '')) req.flash('bad', "The new passwords don't match.");
  else {
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(await bcrypt.hash(pw, 11), req.user.id);
    req.session.dropOthers();
    req.flash('ok', 'Password changed. Other devices have been logged out.');
  }
  res.redirect('/app/profile#password');
}));

const KYC_FILES = [{ name: 'pan_file', maxCount: 1 }, { name: 'id_file', maxCount: 1 }, { name: 'bank_file', maxCount: 1 }];
router.post('/kyc', up.withUpload('kyc', KYC_FILES), (req, res) => {
  const uid = req.user.id;
  const files = Object.fromEntries(KYC_FILES.map(({ name }) => [name, up.rel((req.files || {})[name]?.[0], 'kyc')]));
  const cleanup = () => Object.values(files).forEach(up.remove);
  const prev = P.kycOf(uid);
  const b = req.body;
  const k = {
    legal_name: U.str(b.legal_name, 100), pan: U.str(b.pan, 10).toUpperCase(), account_name: U.str(b.account_name, 100),
    account: U.str(b.account, 20).replace(/\s/g, ''), account2: U.str(b.account2, 20).replace(/\s/g, ''), ifsc: U.str(b.ifsc, 11).toUpperCase(),
    bank_name: U.str(b.bank_name, 80), upi: U.str(b.upi, 80), id_type: U.str(b.id_type, 40),
  };
  const errs = [];
  if (k.legal_name.length < 3) errs.push('Enter your name as on your PAN.');
  if (!/^[A-Z]{5}\d{4}[A-Z]$/.test(k.pan) && !(prev && !k.pan)) errs.push('PAN should look like ABCDE1234F.');
  if (!/^\d{9,18}$/.test(k.account) && !(prev && !k.account)) errs.push('Enter your bank account number (9–18 digits).');
  if (k.account && k.account !== k.account2) errs.push("The account numbers don't match.");
  if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(k.ifsc)) errs.push('IFSC should look like SBIN0001234.');
  if (k.account_name.length < 3) errs.push('Enter the account holder name.');
  if (k.upi && !/^[\w.-]{2,}@[a-zA-Z]{2,}$/.test(k.upi)) errs.push('Check your UPI ID (like name@bank).');
  if (!['Aadhaar (masked)', 'Voter ID', 'Passport', 'Driving licence'].includes(k.id_type)) errs.push('Choose your ID proof type.');
  for (const [f, label] of [['pan_file', 'PAN card'], ['id_file', 'ID proof'], ['bank_file', 'cancelled cheque or passbook page']]) {
    if (!files[f] && !(prev && prev[f])) errs.push(`Upload your ${label}.`);
  }
  if (errs.length) { cleanup(); req.flash('bad', errs.join(' ')); return res.redirect('/app/profile#kyc'); }
  const row = {
    user_id: uid, legal_name: k.legal_name, account_name: k.account_name, ifsc: k.ifsc, bank_name: k.bank_name || null, upi: k.upi || null, id_type: k.id_type,
    pan_enc: k.pan ? U.encrypt(k.pan) : prev.pan_enc, pan_mask: k.pan ? `${k.pan.slice(0, 3)}XX${k.pan.slice(5, 7)}XX${k.pan.slice(9)}` : prev.pan_mask,
    account_enc: k.account ? U.encrypt(k.account) : prev.account_enc, account_last4: k.account ? k.account.slice(-4) : prev.account_last4,
    pan_file: files.pan_file || prev?.pan_file, id_file: files.id_file || prev?.id_file, bank_file: files.bank_file || prev?.bank_file, now: U.nowIso(),
  };
  db.prepare(`INSERT INTO kyc (user_id, legal_name, pan_enc, pan_mask, account_name, account_enc, account_last4, ifsc, bank_name, upi, id_type, pan_file, id_file, bank_file, status, submitted_at, admin_note, verified_at, verified_by)
    VALUES (@user_id,@legal_name,@pan_enc,@pan_mask,@account_name,@account_enc,@account_last4,@ifsc,@bank_name,@upi,@id_type,@pan_file,@id_file,@bank_file,'submitted',@now,NULL,NULL,NULL)
    ON CONFLICT(user_id) DO UPDATE SET legal_name=excluded.legal_name, pan_enc=excluded.pan_enc, pan_mask=excluded.pan_mask, account_name=excluded.account_name,
      account_enc=excluded.account_enc, account_last4=excluded.account_last4, ifsc=excluded.ifsc, bank_name=excluded.bank_name, upi=excluded.upi, id_type=excluded.id_type,
      pan_file=excluded.pan_file, id_file=excluded.id_file, bank_file=excluded.bank_file, status='submitted', submitted_at=excluded.submitted_at, admin_note=NULL, verified_at=NULL, verified_by=NULL`).run(row);
  if (prev) for (const f of ['pan_file', 'id_file', 'bank_file']) if (files[f] && prev[f] && prev[f] !== files[f]) up.remove(prev[f]);
  U.audit(db, uid, 'kyc.submitted', 'user', uid, null, req.ip);
  req.flash('ok', 'KYC submitted. The VINC team will verify it, usually within two working days.');
  res.redirect('/app/profile#kyc');
});

router.post('/exit', (req, res) => {
  const u = req.user;
  if (!['active', 'onboarding'].includes(u.status)) { req.flash('bad', 'An exit request is already in progress.'); return res.redirect('/app/profile#exit'); }
  const f = {
    reason_type: U.str(req.body.reason_type, 40), reason: U.str(req.body.reason, 1500), last_day: U.str(req.body.last_day, 10),
    handover: U.str(req.body.handover, 3000), declaration_name: U.str(req.body.declaration_name, 80).replace(/\s+/g, ' '),
  };
  const errs = [];
  if (!f.reason_type) errs.push('Tell us why you are leaving.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.last_day) || f.last_day < U.today() || f.last_day > U.addDays(U.today(), 60)) errs.push('Choose a last working day between today and 60 days from now.');
  if (req.body.declare !== 'on') errs.push('Tick the exit declaration.');
  if (f.declaration_name.toLowerCase() !== u.name.trim().replace(/\s+/g, ' ').toLowerCase()) errs.push(`Type your full name exactly: ${u.name}`);
  if (errs.length) { req.flash('bad', errs.join(' ')); return res.redirect('/app/profile#exit'); }
  db.tx(() => {
    db.prepare('INSERT INTO exits (user_id, reason_type, reason, last_day, handover, declaration_name, declared_at) VALUES (?,?,?,?,?,?,?)')
      .run(u.id, f.reason_type, f.reason || null, f.last_day, f.handover || null, f.declaration_name, U.nowIso());
    db.prepare("UPDATE users SET status = 'exit_requested', status_note = ? WHERE id = ?").run(`Previous status: ${u.status}`, u.id);
  });
  U.audit(db, u.id, 'exit.requested', 'user', u.id, f.last_day, req.ip);
  req.flash('ok', 'Exit request sent. You can keep working until your last day. The admin will clear your exit and settle your points.');
  res.redirect('/app/profile#exit');
});

router.post('/exit/withdraw', (req, res) => {
  const u = req.user;
  const ex = db.prepare("SELECT * FROM exits WHERE user_id = ? AND status = 'requested' ORDER BY id DESC").get(u.id);
  if (!ex || u.status !== 'exit_requested') return res.redirect('/app/profile');
  const prevStatus = /onboarding/.test(u.status_note || '') ? 'onboarding' : 'active';
  db.tx(() => {
    db.prepare("UPDATE exits SET status = 'withdrawn' WHERE id = ?").run(ex.id);
    db.prepare('UPDATE users SET status = ?, status_note = NULL WHERE id = ?').run(prevStatus, u.id);
  });
  req.flash('ok', 'Exit request withdrawn. Welcome back!');
  res.redirect('/app/profile#exit');
});

module.exports = router;
module.exports._internals = { videoEmbed };
