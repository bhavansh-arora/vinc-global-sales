'use strict';
// The admin side of the portal, under /admin.
const fs = require('fs');
const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const U = require('../util');
const S = require('../settings');
const P = require('../programme');
const pdf = require('../pdf');
const up = require('../uploads');
const charts = require('../charts');
const config = require('../config');
const { requireAdmin, adminBadges, ah } = require('../web');
const { dropUserSessions } = require('../session');

const router = express.Router();
router.use(requireAdmin);
router.use((req, res, next) => { res.locals.badges = adminBadges(); next(); });

const ok = (req, msg) => req.flash('ok', msg);
const bad = (req, msg) => req.flash('bad', msg);
const log = (req, action, type, id, detail) => U.audit(db, req.user.id, action, type, id, detail, req.ip);
const getUser = (id) => db.prepare("SELECT * FROM users WHERE id = ? AND role = 'exec'").get(id);

function csv(res, filename, cols, rows) {
  const cell = (v) => {
    let s = v == null ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // keep spreadsheet formulas from running
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const body = [cols.map((c) => cell(c[0])).join(','), ...rows.map((r) => cols.map((c) => cell(typeof c[1] === 'function' ? c[1](r) : r[c[1]])).join(','))].join('\r\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send('﻿' + body);
}

/* ---------------- Dashboard ---------------- */

router.get('/', (req, res) => {
  const t = U.today();
  const per = U.period();
  const c = (sql, ...a) => db.prepare(sql).get(...a).c;
  const kpi = {
    partners: c("SELECT COUNT(*) c FROM users WHERE role='exec' AND status IN ('active','exit_requested')"),
    onboarding: c("SELECT COUNT(*) c FROM users WHERE role='exec' AND status='onboarding'"),
    visitsToday: c("SELECT COUNT(*) c FROM visits WHERE visit_date = ? AND status='ok'", t),
    visitsYesterday: c("SELECT COUNT(*) c FROM visits WHERE visit_date = ? AND status='ok'", U.addDays(t, -1)),
    visitsMonth: c("SELECT COUNT(*) c FROM visits WHERE substr(visit_date,1,7) = ? AND status='ok'", per),
    pipeline: c("SELECT COUNT(*) c FROM schools WHERE stage IN ('contacted','demo','proposal')"),
    wonMonth: c("SELECT COUNT(*) c FROM deals WHERE status='confirmed' AND substr(decided_at,1,7) = ?", per),
    wonValue: db.prepare("SELECT COALESCE(SUM(amount),0) c FROM deals WHERE status='confirmed' AND substr(decided_at,1,7) = ?").get(per).c,
    wonPoints: db.prepare("SELECT COALESCE(SUM(points),0) c FROM deals WHERE status='confirmed' AND substr(decided_at,1,7) = ?").get(per).c,
    owed: c("SELECT COALESCE(SUM(points),0) c FROM ledger WHERE status='approved'"),
    toPay: db.prepare("SELECT COALESCE(SUM(net_paise),0) c FROM payouts WHERE status IN ('requested','approved')").get().c,
    activeToday: c("SELECT COUNT(DISTINCT user_id) c FROM visits WHERE visit_date = ? AND status='ok'", t),
  };
  const daily = db.prepare("SELECT visit_date d, COUNT(*) c FROM visits WHERE visit_date >= ? AND status='ok' GROUP BY visit_date").all(U.addDays(t, -29));
  const byDay = Object.fromEntries(daily.map((r) => [r.d, r.c]));
  const series = Array.from({ length: 30 }, (_, i) => {
    const d = U.addDays(t, i - 29);
    return { label: U.fmtDate(d), short: U.fmtDateShort(d), value: byDay[d] || 0 };
  });
  const stages = Object.fromEntries(db.prepare('SELECT stage, COUNT(*) c FROM schools GROUP BY stage').all().map((r) => [r.stage, r.c]));
  const top = P.leaderboard(per, 8);
  const feed = db.prepare(`SELECT v.*, s.name AS school, u.name AS partner, u.id AS uid, d.name AS district, t.label AS type_label FROM visits v
    JOIN schools s ON s.id = v.school_id JOIN users u ON u.id = v.user_id JOIN districts d ON d.id = v.district_id JOIN visit_types t ON t.key = v.visit_type
    ORDER BY v.created_at DESC, v.id DESC LIMIT 10`).all();
  const quiet = db.prepare(`SELECT u.id, u.name, (SELECT MAX(visit_date) FROM visits v WHERE v.user_id = u.id AND v.status='ok') AS last
    FROM users u WHERE u.role='exec' AND u.status='active' AND COALESCE((SELECT MAX(visit_date) FROM visits v WHERE v.user_id = u.id AND v.status='ok'),'') < ?
    ORDER BY last LIMIT 6`).all(U.addDays(t, -3));
  res.render('admin/dashboard', {
    title: 'Dashboard', kpi, feed, quiet, per,
    visitsChart: charts.columns(series, { title: 'Day', unit: 'visits', every: 6 }),
    stageChart: charts.bars(P.STAGES.map(([k, l]) => ({ label: l, value: stages[k] || 0, href: `/admin/schools?stage=${k}` })), { title: 'Stage', unit: 'schools' }),
    topChart: charts.bars(top.filter((r) => r.points > 0).map((r) => ({ label: r.name, value: r.points, href: `/admin/partners/${r.id}` })), { title: 'Partner', unit: 'points', empty: 'No points earned yet this month.' }),
  });
});

/* ---------------- Activity (all visits and feedback) ---------------- */

function activityQuery(q) {
  const f = {
    from: /^\d{4}-\d{2}-\d{2}$/.test(q.from || '') ? q.from : U.addDays(U.today(), -6),
    to: /^\d{4}-\d{2}-\d{2}$/.test(q.to || '') ? q.to : U.today(),
    partner: U.int(q.partner, 0), district: U.int(q.district, 0), type: U.str(q.type, 40), sentiment: U.str(q.sentiment, 10), status: U.str(q.status, 10),
  };
  const rows = db.prepare(`SELECT v.*, s.name AS school, s.board, u.name AS partner, u.vinc_id, d.name AS district, t.label AS type_label FROM visits v
    JOIN schools s ON s.id = v.school_id JOIN users u ON u.id = v.user_id JOIN districts d ON d.id = v.district_id JOIN visit_types t ON t.key = v.visit_type
    WHERE v.visit_date BETWEEN @from AND @to AND (@partner = 0 OR v.user_id = @partner) AND (@district = 0 OR v.district_id = @district)
      AND (@type = '' OR v.visit_type = @type) AND (@sentiment = '' OR v.sentiment = @sentiment) AND (@status = '' OR v.status = @status)
    ORDER BY v.visit_date DESC, v.id DESC LIMIT 2000`).all(f);
  return { f, rows };
}

router.get('/activity', (req, res) => {
  const { f, rows } = activityQuery(req.query);
  const products = Object.fromEntries(db.prepare('SELECT id, name FROM products').all().map((p) => [p.id, p.name]));
  if (req.query.format === 'csv') {
    return csv(res, `vinc-visits-${f.from}-to-${f.to}.csv`, [
      ['Date', 'visit_date'], ['Partner', 'partner'], ['VINC ID', 'vinc_id'], ['District', 'district'], ['School', 'school'], ['Board', 'board'],
      ['Visit type', 'type_label'], ['Person met', 'person_met'], ['Role', 'person_role'], ['Interest (1-5)', 'interest'], ['Sentiment', 'sentiment'],
      ['Products of interest', (r) => (r.products || '').split(',').filter(Boolean).map((id) => products[id]).join('; ')],
      ['Feedback', 'feedback'], ['Objections', 'objections'], ['Next step', 'next_step'], ['Follow-up', 'next_followup'], ['Points', 'points'], ['Status', 'status'],
    ], rows);
  }
  const summary = {};
  for (const r of rows) {
    const s = (summary[r.user_id] = summary[r.user_id] || { id: r.user_id, name: r.partner, district: r.district, visits: 0, schools: new Set(), demos: 0, interest: 0, days: new Set() });
    s.visits++; s.schools.add(r.school_id); s.days.add(r.visit_date); s.interest += r.interest || 0; if (r.visit_type === 'demo') s.demos++;
  }
  res.render('admin/activity', {
    title: 'Activity', f, rows, products,
    summary: Object.values(summary).sort((a, b) => b.visits - a.visits),
    partners: db.prepare("SELECT id, name FROM users WHERE role='exec' AND status NOT IN ('applied','rejected') ORDER BY name").all(),
    districts: db.prepare('SELECT id, name FROM districts ORDER BY name').all(),
    types: db.prepare('SELECT * FROM visit_types ORDER BY sort').all(),
  });
});

router.post('/visits/:id/reject', (req, res) => {
  const v = db.prepare('SELECT * FROM visits WHERE id = ?').get(U.int(req.params.id));
  if (!v || v.status !== 'ok') return res.redirect(req.get('referer') || '/admin/activity');
  const note = U.str(req.body.note, 300) || 'Rejected by admin';
  db.tx(() => {
    db.prepare("UPDATE visits SET status = 'rejected', admin_note = ? WHERE id = ?").run(note, v.id);
    P.voidEntries('visit', v.id);
  });
  log(req, 'visit.rejected', 'visit', v.id, note);
  ok(req, `Visit rejected and its ${v.points} points removed.`);
  res.redirect(req.get('referer') || '/admin/activity');
});

router.post('/visits/:id/restore', (req, res) => {
  const v = db.prepare('SELECT * FROM visits WHERE id = ?').get(U.int(req.params.id));
  if (!v || v.status !== 'rejected') return res.redirect(req.get('referer') || '/admin/activity');
  db.tx(() => {
    db.prepare("UPDATE visits SET status = 'ok', admin_note = NULL WHERE id = ?").run(v.id);
    db.prepare("UPDATE ledger SET status = 'approved' WHERE ref_type = 'visit' AND ref_id = ? AND status = 'void'").run(v.id);
  });
  log(req, 'visit.restored', 'visit', v.id);
  ok(req, 'Visit restored.');
  res.redirect(req.get('referer') || '/admin/activity');
});

/* ---------------- Partners ---------------- */

const TABS = [['applied', 'Applications'], ['onboarding', 'Onboarding'], ['active', 'Active'], ['exit_requested', 'Exiting'], ['exited', 'Exited'], ['closed', 'Not selected / blocked']];

router.get('/partners', (req, res) => {
  const tab = TABS.some(([k]) => k === req.query.tab) ? req.query.tab : 'active';
  const statuses = tab === 'closed' ? ['rejected', 'suspended'] : [tab];
  const per = U.period();
  const rows = db.prepare(`SELECT u.*, pd.name AS preferred_district,
      (SELECT group_concat(d.name, ', ') FROM seats st JOIN districts d ON d.id = st.district_id WHERE st.user_id = u.id) AS districts,
      (SELECT COUNT(*) FROM visits v WHERE v.user_id = u.id AND substr(v.visit_date,1,7) = ? AND v.status='ok') AS visits_month,
      (SELECT MAX(visit_date) FROM visits v WHERE v.user_id = u.id AND v.status='ok') AS last_visit,
      (SELECT COALESCE(SUM(points),0) FROM ledger l WHERE l.user_id = u.id AND l.period = ? AND l.status='approved' AND l.kind != 'encash') AS points_month,
      (SELECT status FROM kyc k WHERE k.user_id = u.id) AS kyc_status,
      r.name AS referrer
    FROM users u LEFT JOIN districts pd ON pd.id = u.preferred_district_id LEFT JOIN users r ON r.id = u.referred_by
    WHERE u.role = 'exec' AND u.status IN (${statuses.map(() => '?').join(',')}) ORDER BY ${tab === 'applied' ? 'u.created_at' : 'u.name'}`).all(per, per, ...statuses);
  const counts = Object.fromEntries(db.prepare("SELECT status, COUNT(*) c FROM users WHERE role='exec' GROUP BY status").all().map((r) => [r.status, r.c]));
  counts.closed = (counts.rejected || 0) + (counts.suspended || 0);
  const a = P.currentAgreement();
  const signed = new Set(a ? db.prepare('SELECT user_id FROM signatures WHERE agreement_id = ?').all(a.id).map((r) => r.user_id) : []);
  const trained = Object.fromEntries(rows.map((r) => [r.id, P.trainingStatus(r.id)]));
  res.render('admin/partners', { title: 'Partners', tab, tabs: TABS, rows, counts, signed, trained, agreement: a });
});

router.get('/partners/:id', (req, res) => {
  const u = getUser(U.int(req.params.id));
  if (!u) return res.redirect('/admin/partners');
  const per = U.period();
  res.render('admin/partner', {
    title: u.name, u, per,
    ob: P.onboarding(u),
    preferred: u.preferred_district_id ? db.prepare('SELECT * FROM districts WHERE id = ?').get(u.preferred_district_id) : null,
    referrer: u.referred_by ? db.prepare('SELECT id, name, vinc_id FROM users WHERE id = ?').get(u.referred_by) : null,
    districts: P.districtsOf(u.id),
    freeDistricts: (() => { const mine = new Set(P.districtsOf(u.id).map((d) => d.id)); return P.territories({ activeOnly: true }).filter((d) => !mine.has(d.id)); })(),
    month: P.monthStats(u.id, per), targets: P.targetsFor(u.id, per), balance: P.balance(u.id), lifetime: P.lifetime(u.id),
    level: P.levelFor(P.lifetime(u.id)), streak: P.streak(u.id),
    visits: db.prepare(`SELECT v.*, s.name AS school, t.label AS type_label FROM visits v JOIN schools s ON s.id = v.school_id JOIN visit_types t ON t.key = v.visit_type
      WHERE v.user_id = ? ORDER BY v.visit_date DESC, v.id DESC LIMIT 15`).all(u.id),
    deals: db.prepare('SELECT d.*, p.name AS product, s.name AS school FROM deals d JOIN products p ON p.id = d.product_id JOIN schools s ON s.id = d.school_id WHERE d.user_id = ? ORDER BY d.id DESC LIMIT 20').all(u.id),
    ledger: db.prepare('SELECT * FROM ledger WHERE user_id = ? ORDER BY id DESC LIMIT 25').all(u.id),
    payouts: db.prepare('SELECT * FROM payouts WHERE user_id = ? ORDER BY id DESC').all(u.id),
    signatures: db.prepare('SELECT s.*, a.title, a.version FROM signatures s JOIN agreements a ON a.id = s.agreement_id WHERE s.user_id = ? ORDER BY s.id DESC').all(u.id),
    exits: db.prepare('SELECT * FROM exits WHERE user_id = ? ORDER BY id DESC').all(u.id),
    deletable: !hasRecords(u.id),
    referrals: db.prepare('SELECT id, name, status FROM users WHERE referred_by = ? ORDER BY id DESC').all(u.id),
  });
});

/** Give a partner seats in these territories. Returns how many were added and the names of any that were full. */
function assignDistricts(userId, ids) {
  let n = 0;
  const full = [];
  for (const id of ids) {
    const r = P.takeSeat(userId, id);
    if (r === 'ok') n++;
    else if (r === 'full') full.push(db.prepare('SELECT name FROM districts WHERE id = ?').get(id).name);
  }
  return { n, full };
}
const fullNote = (full) => (full.length ? ` ${full.join(', ')} ${full.length === 1 ? 'has' : 'have'} no open seats, so ${full.length === 1 ? 'it was' : 'they were'} skipped.` : '');
const idsFrom = (v) => [].concat(v || []).map((x) => U.int(x, 0)).filter(Boolean);

router.post('/partners/:id/approve', (req, res) => {
  const u = getUser(U.int(req.params.id));
  if (!u || u.status !== 'applied') return res.redirect('/admin/partners?tab=applied');
  const ids = idsFrom(req.body.districts);
  if (!ids.length) { bad(req, 'Assign at least one district when approving.'); return res.redirect(`/admin/partners/${u.id}`); }
  let vid;
  do { vid = U.vincId('VG-SAL'); } while (db.prepare('SELECT 1 FROM users WHERE vinc_id = ?').get(vid));
  const open = new Set(P.territories({ activeOnly: true }).filter((d) => d.open > 0).map((d) => d.id));
  if (!ids.some((id) => open.has(id))) { bad(req, 'Every territory you picked is full. Choose one with an open seat, or raise the seats for its tier in Settings.'); return res.redirect(`/admin/partners/${u.id}`); }
  const { n, full } = db.tx(() => {
    db.prepare("UPDATE users SET status = 'onboarding', vinc_id = ?, approved_at = ?, approved_by = ?, status_note = NULL WHERE id = ?").run(vid, U.nowIso(), req.user.id, u.id);
    return assignDistricts(u.id, ids);
  });
  log(req, 'partner.approved', 'user', u.id, vid);
  ok(req, `${u.name} approved as ${vid} with ${n} territor${n === 1 ? 'y' : 'ies'}.${fullNote(full)} They'll see their onboarding checklist when they log in.`);
  res.redirect(`/admin/partners/${u.id}`);
});

router.post('/partners/:id/reject', (req, res) => {
  const u = getUser(U.int(req.params.id));
  if (!u || u.status !== 'applied') return res.redirect('/admin/partners?tab=applied');
  db.prepare("UPDATE users SET status = 'rejected', status_note = ? WHERE id = ?").run(U.str(req.body.note, 500) || null, u.id);
  log(req, 'partner.rejected', 'user', u.id);
  ok(req, `${u.name}'s application was marked not selected.`);
  res.redirect('/admin/partners?tab=applied');
});

/** Where to go after a quick action: back to the list it was taken from, or the partner's page. */
const backTo = (req, u) => (/^\/admin\/partners(\?tab=\w+)?$/.test(String(req.body.back || '')) ? req.body.back : `/admin/partners/${u.id}`);

/** Does this partner have work or money records? Those are kept; such a partner is removed from the programme instead. */
function hasRecords(userId) {
  return ['visits', 'deals', 'ledger', 'payouts', 'kyc', 'signatures', 'exits'].some((t) => db.prepare(`SELECT 1 FROM ${t} WHERE user_id = ? LIMIT 1`).get(userId));
}

// Block: the partner is logged out and can't use the portal until unblocked. Their seat stays theirs.
router.post('/partners/:id/suspend', (req, res) => {
  const u = getUser(U.int(req.params.id));
  if (!u || !['onboarding', 'active', 'exit_requested'].includes(u.status)) return res.redirect('/admin/partners');
  db.prepare("UPDATE users SET status = 'suspended', status_note = ? WHERE id = ?").run(`${u.status}|${U.str(req.body.note, 400)}`, u.id);
  dropUserSessions(u.id);
  log(req, 'partner.suspended', 'user', u.id, req.body.note);
  ok(req, `${u.name} is blocked and has been logged out. Their seat stays reserved; unblock them, or remove them from the programme to free it.`);
  res.redirect(backTo(req, u));
});

// Delete: only for accounts with no work or money records (applicants, people not selected, test accounts).
router.post('/partners/:id/delete', (req, res) => {
  const u = getUser(U.int(req.params.id));
  if (!u) return res.redirect('/admin/partners');
  if (hasRecords(u.id)) {
    bad(req, `${u.name} has visits, points, payouts or signed documents, which VINC must keep. Use "Remove from programme" instead: it ends their access and keeps the records.`);
    return res.redirect(`/admin/partners/${u.id}`);
  }
  db.tx(() => {
    P.leaveAllSeats(u.id);
    for (const t of ['progress', 'targets', 'sessions']) db.prepare(`DELETE FROM ${t} WHERE user_id = ?`).run(u.id);
    db.prepare('UPDATE users SET referred_by = NULL WHERE referred_by = ?').run(u.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(u.id);
  });
  log(req, 'partner.deleted', 'user', u.id, `${u.name} <${u.email}>`);
  ok(req, `${u.name}'s account was deleted.`);
  res.redirect(`/admin/partners?tab=${u.status === 'applied' ? 'applied' : 'closed'}`);
});

router.post('/partners/:id/reactivate', (req, res) => {
  const u = getUser(U.int(req.params.id));
  if (!u || !['suspended', 'rejected'].includes(u.status)) return res.redirect('/admin/partners');
  let next = 'applied';
  if (u.status === 'suspended') next = (u.status_note || '').split('|')[0] || 'active';
  if (next === 'exit_requested') next = 'active';
  db.prepare('UPDATE users SET status = ?, status_note = NULL WHERE id = ?').run(next, u.id);
  if (next === 'onboarding') P.maybeActivate(u.id);
  log(req, 'partner.reactivated', 'user', u.id, next);
  ok(req, `${u.name} is ${u.status === 'suspended' ? 'unblocked' : 'back in the applications'} (${P.STATUS_LABELS[next]}).`);
  res.redirect(backTo(req, u));
});

router.post('/partners/:id/districts', (req, res) => {
  const u = getUser(U.int(req.params.id));
  if (!u) return res.redirect('/admin/partners');
  const add = idsFrom(req.body.add);
  const remove = idsFrom(req.body.remove);
  const { full } = db.tx(() => {
    for (const id of remove) P.leaveSeat(u.id, id);
    return add.length ? assignDistricts(u.id, add) : { full: [] };
  });
  if (u.status === 'onboarding') P.maybeActivate(u.id);
  log(req, 'partner.districts', 'user', u.id, JSON.stringify({ add, remove }));
  (full.length ? bad : ok)(req, `Territories updated.${fullNote(full)}`);
  res.redirect(`/admin/partners/${u.id}#districts`);
});

router.post('/partners/:id/targets', (req, res) => {
  const u = getUser(U.int(req.params.id));
  if (!u) return res.redirect('/admin/partners');
  const per = /^\d{4}-\d{2}$/.test(req.body.period || '') ? req.body.period : U.period();
  db.prepare('INSERT INTO targets (user_id, period, visits, deals) VALUES (?,?,?,?) ON CONFLICT(user_id, period) DO UPDATE SET visits=excluded.visits, deals=excluded.deals')
    .run(u.id, per, Math.max(0, U.int(req.body.visits, 0)), Math.max(0, U.int(req.body.deals, 0)));
  ok(req, `Targets for ${U.monthLabel(per)} saved.`);
  res.redirect(`/admin/partners/${u.id}#targets`);
});

router.post('/partners/:id/adjust', (req, res) => {
  const u = getUser(U.int(req.params.id));
  if (!u) return res.redirect('/admin/partners');
  const pts = U.int(req.body.points, 0);
  const note = U.str(req.body.note, 200);
  if (!pts || !note) { bad(req, 'Enter the points (use a minus sign to deduct) and a reason the partner will see.'); return res.redirect(`/admin/partners/${u.id}#ledger`); }
  P.credit(u.id, pts, 'adjustment', { note });
  log(req, 'points.adjusted', 'user', u.id, `${pts}: ${note}`);
  ok(req, `${pts > 0 ? 'Added' : 'Deducted'} ${U.num(Math.abs(pts))} points.`);
  res.redirect(`/admin/partners/${u.id}#ledger`);
});

router.post('/partners/:id/password', ah(async (req, res) => {
  const u = getUser(U.int(req.params.id));
  if (!u) return res.redirect('/admin/partners');
  const temp = U.token(6).replace(/[-_]/g, 'x');
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(await bcrypt.hash(temp, 11), u.id);
  dropUserSessions(u.id);
  log(req, 'partner.password_reset', 'user', u.id);
  ok(req, `Temporary password for ${u.name}: ${temp}. Share it privately; they can change it under Profile.`);
  res.redirect(`/admin/partners/${u.id}`);
}));

router.post('/partners/:id/edit', (req, res) => {
  const u = getUser(U.int(req.params.id));
  if (!u) return res.redirect('/admin/partners');
  const name = U.str(req.body.name, 80);
  const email = U.str(req.body.email, 120).toLowerCase();
  if (name.length < 3 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { bad(req, 'Check the name and email.'); return res.redirect(`/admin/partners/${u.id}`); }
  if (db.prepare('SELECT 1 FROM users WHERE email = ? AND id != ?').get(email, u.id)) { bad(req, 'Another account uses that email.'); return res.redirect(`/admin/partners/${u.id}`); }
  db.prepare('UPDATE users SET name = ?, email = ?, phone = ? WHERE id = ?').run(name, email, U.str(req.body.phone, 20) || null, u.id);
  log(req, 'partner.edited', 'user', u.id);
  ok(req, 'Partner details saved.');
  res.redirect(`/admin/partners/${u.id}`);
});

/** End an engagement: cleared exit (partner-initiated) or offboarding (admin-initiated). Frees districts and settles points. */
function settleExit(req, u, exitId, note) {
  return db.tx(() => {
    const bal = P.balance(u.id);
    const kyc = P.kycOf(u.id);
    let payoutId = null;
    if (bal > 0) payoutId = P.createPayout(u.id, bal, 'final', kyc && kyc.status === 'verified' ? null : 'KYC not verified: verify before paying.');
    db.prepare("UPDATE exits SET status = 'cleared', admin_note = ?, cleared_by = ?, cleared_at = ?, final_payout_id = ? WHERE id = ?").run(note || null, req.user.id, U.nowIso(), payoutId, exitId);
    db.prepare("UPDATE users SET status = 'exited', exited_at = ?, status_note = NULL WHERE id = ?").run(U.nowIso(), u.id);
    P.leaveAllSeats(u.id);
    return { bal, payoutId };
  });
}

router.post('/partners/:id/offboard', (req, res) => {
  const u = getUser(U.int(req.params.id));
  if (!u || !['onboarding', 'active', 'suspended', 'exit_requested'].includes(u.status)) return res.redirect('/admin/partners');
  const note = U.str(req.body.note, 500);
  if (!note) { bad(req, 'Give a reason for ending the engagement.'); return res.redirect(`/admin/partners/${u.id}#offboard`); }
  let ex = db.prepare("SELECT * FROM exits WHERE user_id = ? AND status = 'requested'").get(u.id);
  if (!ex) {
    const r = db.prepare("INSERT INTO exits (user_id, reason_type, reason, last_day, initiated_by) VALUES (?, 'Ended by VINC', ?, ?, 'admin')").run(u.id, note, U.today());
    ex = { id: r.lastInsertRowid };
  }
  const { bal } = settleExit(req, u, ex.id, note);
  dropUserSessions(u.id);
  log(req, 'partner.offboarded', 'user', u.id, note);
  ok(req, `${u.name}'s engagement has ended. ${bal > 0 ? `A final settlement of ${U.num(bal)} points is in Payouts.` : 'No points were left to settle.'} Their seats are open again.`);
  res.redirect(`/admin/partners/${u.id}`);
});

/* ---------------- Exits ---------------- */

router.get('/exits', (req, res) => {
  const rows = db.prepare(`SELECT e.*, u.name, u.vinc_id, u.status AS user_status,
      (SELECT group_concat(d.name, ', ') FROM seats st JOIN districts d ON d.id = st.district_id WHERE st.user_id = u.id) AS districts,
      (SELECT COUNT(*) FROM schools s WHERE s.owner_id = u.id AND s.stage NOT IN ('won','lost')) AS open_schools
    FROM exits e JOIN users u ON u.id = e.user_id ORDER BY CASE e.status WHEN 'requested' THEN 0 ELSE 1 END, e.id DESC LIMIT 200`).all();
  res.render('admin/exits', { title: 'Exits', rows, balances: Object.fromEntries(rows.map((r) => [r.user_id, P.balance(r.user_id)])) });
});

router.post('/exits/:id/clear', (req, res) => {
  const ex = db.prepare("SELECT * FROM exits WHERE id = ? AND status = 'requested'").get(U.int(req.params.id));
  const u = ex && getUser(ex.user_id);
  if (!u) return res.redirect('/admin/exits');
  const { bal } = settleExit(req, u, ex.id, U.str(req.body.note, 500));
  dropUserSessions(u.id);
  log(req, 'exit.cleared', 'user', u.id);
  ok(req, `Exit cleared for ${u.name}. ${bal > 0 ? `Final settlement of ${U.num(bal)} points added to Payouts.` : 'No points left to settle.'}`);
  res.redirect('/admin/exits');
});

/* ---------------- Schools ---------------- */

router.get('/schools', (req, res) => {
  const f = { q: U.str(req.query.q, 60), stage: U.str(req.query.stage, 20), district: U.int(req.query.district, 0) };
  const rows = db.prepare(`SELECT s.*, d.name AS district, u.name AS partner, u.id AS partner_id,
      (SELECT COUNT(*) FROM visits v WHERE v.school_id = s.id AND v.status='ok') AS visits,
      (SELECT MAX(visit_date) FROM visits v WHERE v.school_id = s.id AND v.status='ok') AS last_visit
    FROM schools s JOIN districts d ON d.id = s.district_id LEFT JOIN users u ON u.id = s.owner_id
    WHERE (@q = '' OR s.name LIKE '%' || @q || '%' OR s.locality LIKE '%' || @q || '%') AND (@stage = '' OR s.stage = @stage) AND (@district = 0 OR s.district_id = @district)
    ORDER BY s.updated_at DESC LIMIT 1000`).all(f);
  if (req.query.format === 'csv') {
    return csv(res, 'vinc-schools.csv', [['School', 'name'], ['District', 'district'], ['Board', 'board'], ['Locality', 'locality'], ['PIN', 'pin'], ['Stage', 'stage'],
      ['Contact', 'contact_name'], ['Role', 'contact_role'], ['Phone', 'contact_phone'], ['Email', 'contact_email'], ['Students 6-8', 'students_6_8'], ['Partner', 'partner'], ['Visits', 'visits'], ['Last visit', 'last_visit']], rows);
  }
  res.render('admin/schools', { title: 'Schools', rows, f, districts: db.prepare('SELECT id, name FROM districts ORDER BY name').all() });
});

router.get('/schools/:id', (req, res) => {
  const s = db.prepare('SELECT s.*, d.name AS district, u.name AS partner, u.id AS partner_id FROM schools s JOIN districts d ON d.id = s.district_id LEFT JOIN users u ON u.id = s.owner_id WHERE s.id = ?').get(U.int(req.params.id));
  if (!s) return res.redirect('/admin/schools');
  const visits = db.prepare('SELECT v.*, t.label AS type_label, u.name AS partner FROM visits v JOIN visit_types t ON t.key = v.visit_type JOIN users u ON u.id = v.user_id WHERE v.school_id = ? ORDER BY v.visit_date DESC, v.id DESC').all(s.id);
  const deals = db.prepare('SELECT d.*, p.name AS product, u.name AS partner FROM deals d JOIN products p ON p.id = d.product_id JOIN users u ON u.id = d.user_id WHERE d.school_id = ? ORDER BY d.id DESC').all(s.id);
  const productNames = Object.fromEntries(db.prepare('SELECT id, name FROM products').all().map((p) => [p.id, p.name]));
  const emails = db.prepare('SELECT e.*, u.name AS partner FROM school_emails e JOIN users u ON u.id = e.user_id WHERE e.school_id = ? ORDER BY e.id DESC').all(s.id);
  res.render('admin/school', { title: s.name, s, visits, deals, productNames, emails });
});

/* ---------------- Deals ---------------- */

router.get('/deals', (req, res) => {
  const tab = ['submitted', 'confirmed', 'rejected'].includes(req.query.tab) ? req.query.tab : 'submitted';
  const rows = db.prepare(`SELECT d.*, p.name AS product, p.points_mode, p.points_value, p.unit_label, s.name AS school, u.name AS partner, u.id AS uid, dd.name AS district
    FROM deals d JOIN products p ON p.id = d.product_id JOIN schools s ON s.id = d.school_id JOIN users u ON u.id = d.user_id JOIN districts dd ON dd.id = s.district_id
    WHERE d.status = ? ORDER BY d.id DESC LIMIT 500`).all(tab);
  for (const r of rows) if (r.status === 'submitted') Object.assign(r, { est: P.dealPoints(r, r, P.levelFor(P.lifetime(r.user_id)).level.mult) });
  const counts = Object.fromEntries(db.prepare('SELECT status, COUNT(*) c FROM deals GROUP BY status').all().map((r) => [r.status, r.c]));
  res.render('admin/deals', { title: 'Deals', rows, tab, counts });
});

router.post('/deals/:id/confirm', (req, res) => {
  const d = db.prepare('SELECT * FROM deals WHERE id = ?').get(U.int(req.params.id));
  if (!d || d.status !== 'submitted') return res.redirect('/admin/deals');
  // The admin may correct the amount / quantity before confirming.
  if (req.body.amount !== undefined) {
    db.prepare('UPDATE deals SET amount = ?, quantity = ? WHERE id = ?').run(Math.max(0, U.int(String(req.body.amount).replace(/[,₹\s]/g, ''), d.amount)), Math.max(1, U.int(req.body.quantity, d.quantity)), d.id);
  }
  const r = P.confirmDeal(d.id, req.user.id, U.str(req.body.note, 300));
  log(req, 'deal.confirmed', 'deal', d.id, String(r && r.points));
  ok(req, `Deal confirmed. ${U.num(r.points)} points credited.`);
  res.redirect('/admin/deals');
});

router.post('/deals/:id/reject', (req, res) => {
  const d = db.prepare('SELECT * FROM deals WHERE id = ?').get(U.int(req.params.id));
  if (!d || d.status !== 'submitted') return res.redirect('/admin/deals');
  const note = U.str(req.body.note, 300);
  if (!note) { bad(req, 'Give a reason the partner will see.'); return res.redirect('/admin/deals'); }
  db.prepare("UPDATE deals SET status = 'rejected', admin_note = ?, decided_by = ?, decided_at = ? WHERE id = ?").run(note, req.user.id, U.nowIso(), d.id);
  log(req, 'deal.rejected', 'deal', d.id, note);
  ok(req, 'Deal rejected.');
  res.redirect('/admin/deals');
});

/* ---------------- Payouts ---------------- */

router.get('/payouts', (req, res) => {
  const tab = ['open', 'paid', 'rejected'].includes(req.query.tab) ? req.query.tab : 'open';
  const where = tab === 'open' ? "p.status IN ('requested','approved')" : `p.status = '${tab}'`;
  const rows = db.prepare(`SELECT p.*, u.name, u.vinc_id, k.status AS kyc_status FROM payouts p JOIN users u ON u.id = p.user_id LEFT JOIN kyc k ON k.user_id = p.user_id
    WHERE ${where} ORDER BY p.id DESC LIMIT 500`).all();
  if (req.query.format === 'csv') {
    // Bulk-payment sheet for approved payouts. Full account numbers are included: handle the file carefully.
    const approved = db.prepare("SELECT p.*, u.name, u.vinc_id, u.email, k.account_enc, k.bank_name FROM payouts p JOIN users u ON u.id = p.user_id LEFT JOIN kyc k ON k.user_id = p.user_id WHERE p.status = 'approved' ORDER BY p.id").all();
    log(req, 'payouts.exported', 'payout', null, String(approved.length));
    return csv(res, `vinc-payouts-${U.today()}.csv`, [
      ['Payout ID', 'id'], ['VINC ID', 'vinc_id'], ['Beneficiary name', 'account_name'], ['Account number', (r) => U.decrypt(r.account_enc)], ['IFSC', 'ifsc'],
      ['Bank', 'bank_name'], ['UPI', 'upi'], ['Amount (INR)', (r) => (r.net_paise / 100).toFixed(2)], ['Email', 'email'], ['Narration', (r) => `VINC ${r.kind === 'final' ? 'final settlement' : 'payout'} ${r.period}`],
    ], approved);
  }
  const totals = db.prepare("SELECT status, COUNT(*) c, COALESCE(SUM(net_paise),0) net FROM payouts GROUP BY status").all();
  res.render('admin/payouts', { title: 'Payouts', rows, tab, totals: Object.fromEntries(totals.map((t) => [t.status, t])) });
});

router.post('/payouts/:id/approve', (req, res) => {
  const p = db.prepare("SELECT p.*, k.status AS kyc FROM payouts p LEFT JOIN kyc k ON k.user_id = p.user_id WHERE p.id = ?").get(U.int(req.params.id));
  if (!p || p.status !== 'requested') return res.redirect('/admin/payouts');
  if (p.kyc !== 'verified') { bad(req, 'Verify this partner’s KYC before approving the payout.'); return res.redirect('/admin/payouts'); }
  // Refresh bank details from the verified KYC.
  const k = P.kycOf(p.user_id);
  db.prepare("UPDATE payouts SET status = 'approved', decided_by = ?, decided_at = ?, account_name = ?, account_last4 = ?, ifsc = ?, upi = ? WHERE id = ?")
    .run(req.user.id, U.nowIso(), k.account_name, k.account_last4, k.ifsc, k.upi, p.id);
  log(req, 'payout.approved', 'payout', p.id);
  ok(req, 'Payout approved. Pay it from the bank, then mark it paid with the UTR.');
  res.redirect('/admin/payouts');
});

router.post('/payouts/:id/paid', (req, res) => {
  const p = db.prepare('SELECT * FROM payouts WHERE id = ?').get(U.int(req.params.id));
  if (!p || p.status !== 'approved') return res.redirect('/admin/payouts');
  const utr = U.str(req.body.utr, 40).toUpperCase();
  const paidOn = /^\d{4}-\d{2}-\d{2}$/.test(req.body.paid_on || '') ? req.body.paid_on : U.today();
  if (!/^[A-Z0-9]{6,30}$/.test(utr)) { bad(req, 'Enter the bank UTR / reference number.'); return res.redirect('/admin/payouts'); }
  db.prepare("UPDATE payouts SET status = 'paid', utr = ?, paid_on = ? WHERE id = ?").run(utr, paidOn, p.id);
  log(req, 'payout.paid', 'payout', p.id, utr);
  ok(req, `Marked paid (UTR ${utr}). The partner can download the payslip.`);
  res.redirect('/admin/payouts');
});

router.post('/payouts/:id/reject', (req, res) => {
  const p = db.prepare('SELECT * FROM payouts WHERE id = ?').get(U.int(req.params.id));
  if (!p || !['requested', 'approved'].includes(p.status)) return res.redirect('/admin/payouts');
  const note = U.str(req.body.note, 300);
  if (!note) { bad(req, 'Give a reason the partner will see.'); return res.redirect('/admin/payouts'); }
  db.tx(() => {
    db.prepare("UPDATE payouts SET status = 'rejected', admin_note = ?, decided_by = ?, decided_at = ? WHERE id = ?").run(note, req.user.id, U.nowIso(), p.id);
    db.prepare("UPDATE ledger SET status = 'void' WHERE id = ?").run(p.ledger_id);
  });
  log(req, 'payout.rejected', 'payout', p.id, note);
  ok(req, 'Payout rejected; the points are back in the partner’s wallet.');
  res.redirect('/admin/payouts');
});

router.get('/payouts/:id/payslip', (req, res) => {
  const p = db.prepare('SELECT * FROM payouts WHERE id = ?').get(U.int(req.params.id));
  if (!p) return res.redirect('/admin/payouts');
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(p.user_id);
  res.render('print/payslip', { title: 'Payslip', p, u, kyc: P.kycOf(u.id) });
});

/* ---------------- KYC ---------------- */

router.get('/kyc', (req, res) => {
  const rows = db.prepare(`SELECT k.*, u.name, u.vinc_id, u.status AS user_status FROM kyc k JOIN users u ON u.id = k.user_id
    ORDER BY CASE k.status WHEN 'submitted' THEN 0 WHEN 'rejected' THEN 1 ELSE 2 END, k.submitted_at DESC`).all();
  res.render('admin/kyc', { title: 'KYC', rows });
});

router.get('/kyc/:userId', (req, res) => {
  const k = P.kycOf(U.int(req.params.userId));
  if (!k) return res.redirect('/admin/kyc');
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(k.user_id);
  log(req, 'kyc.viewed', 'user', u.id);
  res.render('admin/kyc-detail', { title: `KYC · ${u.name}`, k, u, pan: U.decrypt(k.pan_enc), account: U.decrypt(k.account_enc) });
});

router.post('/kyc/:userId/:action', (req, res) => {
  const k = P.kycOf(U.int(req.params.userId));
  if (!k) return res.redirect('/admin/kyc');
  if (req.params.action === 'verify') {
    db.prepare("UPDATE kyc SET status = 'verified', verified_at = ?, verified_by = ?, admin_note = NULL WHERE user_id = ?").run(U.nowIso(), req.user.id, k.user_id);
    log(req, 'kyc.verified', 'user', k.user_id);
    ok(req, 'KYC verified.');
  } else if (req.params.action === 'reject') {
    const note = U.str(req.body.note, 300);
    if (!note) { bad(req, 'Say what needs fixing.'); return res.redirect(`/admin/kyc/${k.user_id}`); }
    db.prepare("UPDATE kyc SET status = 'rejected', admin_note = ? WHERE user_id = ?").run(note, k.user_id);
    log(req, 'kyc.rejected', 'user', k.user_id, note);
    ok(req, 'KYC sent back for correction.');
  }
  res.redirect('/admin/kyc');
});

router.use(require('./documents').admin);

/* ---------------- Training vault ---------------- */

router.get('/training', (req, res) => {
  const execs = db.prepare("SELECT COUNT(*) c FROM users WHERE role='exec' AND status IN ('onboarding','active','exit_requested')").get().c;
  const mods = db.prepare(`SELECT m.*, (SELECT COUNT(*) FROM questions q WHERE q.module_id = m.id) AS qcount,
      (SELECT COUNT(*) FROM progress p JOIN users u ON u.id = p.user_id WHERE p.module_id = m.id AND p.passed_at IS NOT NULL AND u.status IN ('onboarding','active','exit_requested')) AS passed,
      (SELECT ROUND(AVG(best_score)) FROM progress p WHERE p.module_id = m.id AND p.best_score IS NOT NULL) AS avg_score
    FROM modules m ORDER BY m.active DESC, m.sort, m.id`).all();
  res.render('admin/training', { title: 'Training vault', mods, execs });
});

const MODULE_FILE = [{ name: 'file', maxCount: 1 }];
function moduleQuestions(id) { return id ? db.prepare('SELECT * FROM questions WHERE module_id = ? ORDER BY sort, id').all(id).map((q) => ({ ...q, options: JSON.parse(q.options) })) : []; }

router.get('/training/new', (req, res) => res.render('admin/module-form', { title: 'New module', m: { kind: 'pdf', minutes: 10, required: 1, active: 1, sort: 99 }, questions: [] }));
router.get('/training/:id', (req, res) => {
  const m = db.prepare('SELECT * FROM modules WHERE id = ?').get(U.int(req.params.id));
  if (!m) return res.redirect('/admin/training');
  res.render('admin/module-form', { title: `Edit · ${m.title}`, m, questions: moduleQuestions(m.id) });
});

function saveModule(req, res, existing) {
  const b = req.body;
  const file = (req.files || {}).file?.[0];
  const m = {
    title: U.str(b.title, 140), summary: U.str(b.summary, 400), category: U.str(b.category, 60), kind: ['article', 'pdf', 'video', 'file', 'link'].includes(b.kind) ? b.kind : 'article',
    url: U.str(b.url, 500), body: U.str(b.body, 50000), minutes: Math.max(1, U.int(b.minutes, 10)), required: b.required === 'on' ? 1 : 0,
    sort: U.int(b.sort, 99), active: b.active === 'on' ? 1 : 0,
  };
  const errs = [];
  if (m.title.length < 3) errs.push('Give the module a title.');
  if (m.kind === 'article' && m.body.length < 20) errs.push('Write the article text.');
  if (['pdf', 'file'].includes(m.kind) && !file && !(existing && existing.file)) errs.push('Upload the document.');
  if (m.kind === 'pdf' && file && !/\.pdf$/i.test(file.originalname)) errs.push('Choose “PDF” only for .pdf files; use “Download / video file” for others.');
  if (['video', 'link'].includes(m.kind) && !/^https:\/\//.test(m.url) && !file) errs.push('Add an https:// link (YouTube, Vimeo, Google Drive…) or upload a video file.');
  // Questions: q_prompt[i], q_opt_i_0..3, q_ans_i
  const questions = [];
  for (let i = 0; i < 30; i++) {
    const prompt = U.str(b[`q_prompt_${i}`], 400);
    if (!prompt) continue;
    const opts = [0, 1, 2, 3].map((j) => U.str(b[`q_opt_${i}_${j}`], 200));
    const filled = opts.map((o, j) => [o, j]).filter(([o]) => o);
    const ans = U.int(b[`q_ans_${i}`], -1);
    if (filled.length < 2) { errs.push(`Question “${prompt.slice(0, 40)}” needs at least two options.`); continue; }
    if (!opts[ans]) { errs.push(`Mark the right answer for “${prompt.slice(0, 40)}”.`); continue; }
    questions.push({ prompt, options: filled.map(([o]) => o), answer: filled.findIndex(([, j]) => j === ans) });
  }
  if (errs.length) {
    if (file) fs.rmSync(file.path, { force: true });
    bad(req, errs.join(' '));
    return res.redirect(existing ? `/admin/training/${existing.id}` : '/admin/training/new');
  }
  const fileRel = file ? `vault/${file.filename}` : existing?.file || null;
  const fileName = file ? file.originalname.slice(0, 120) : existing?.file_name || null;
  const id = db.tx(() => {
    let mid = existing?.id;
    const row = { ...m, file: fileRel, file_name: fileName };
    if (mid) db.prepare('UPDATE modules SET title=@title, summary=@summary, category=@category, kind=@kind, url=@url, body=@body, minutes=@minutes, required=@required, sort=@sort, active=@active, file=@file, file_name=@file_name WHERE id=@id').run({ ...row, id: mid });
    else mid = db.prepare('INSERT INTO modules (title, summary, category, kind, url, body, minutes, required, sort, active, file, file_name) VALUES (@title,@summary,@category,@kind,@url,@body,@minutes,@required,@sort,@active,@file,@file_name)').run(row).lastInsertRowid;
    const old = JSON.stringify(moduleQuestions(mid).map((q) => [q.prompt, q.options, q.answer]));
    const now = JSON.stringify(questions.map((q) => [q.prompt, q.options, q.answer]));
    if (old !== now) {
      db.prepare('DELETE FROM questions WHERE module_id = ?').run(mid);
      questions.forEach((q, i) => db.prepare('INSERT INTO questions (module_id, prompt, options, answer, sort) VALUES (?,?,?,?,?)').run(mid, q.prompt, JSON.stringify(q.options), q.answer, i));
      // A changed quiz must be retaken by those who have not passed it yet; passes stay.
    }
    return mid;
  });
  if (file && existing?.file && existing.file !== fileRel) up.remove(existing.file);
  log(req, existing ? 'module.updated' : 'module.created', 'module', id, m.title);
  ok(req, existing ? 'Module saved.' : 'Module added to the vault. Partners see it straight away.');
  res.redirect('/admin/training');
}

router.post('/training', up.withUpload('vault', MODULE_FILE), (req, res) => saveModule(req, res, null));
router.post('/training/:id', up.withUpload('vault', MODULE_FILE), (req, res) => {
  const m = db.prepare('SELECT * FROM modules WHERE id = ?').get(U.int(req.params.id));
  if (!m) return res.redirect('/admin/training');
  saveModule(req, res, m);
});

/* ---------------- Agreements ---------------- */

router.get('/agreements', (req, res) => {
  const list = db.prepare(`SELECT a.*, (SELECT COUNT(*) FROM signatures s WHERE s.agreement_id = a.id) AS signed FROM agreements a ORDER BY a.id DESC`).all();
  const current = list.find((a) => a.active);
  let pending = [];
  if (current) {
    pending = db.prepare(`SELECT u.id, u.name, u.vinc_id, u.status FROM users u WHERE u.role='exec' AND u.status IN ('onboarding','active','exit_requested')
      AND NOT EXISTS (SELECT 1 FROM signatures s WHERE s.user_id = u.id AND s.agreement_id = ?) ORDER BY u.name`).all(current.id);
  }
  const recent = db.prepare('SELECT s.*, u.name, u.vinc_id, a.version FROM signatures s JOIN users u ON u.id = s.user_id JOIN agreements a ON a.id = s.agreement_id ORDER BY s.id DESC LIMIT 30').all();
  const AG = require('../agreement');
  const signer = AG.companySigner();
  const blanks = current && current.blanks ? (() => { try { return JSON.parse(current.blanks).length; } catch { return 0; } })() : 0;
  res.render('admin/agreements', { title: 'Agreements', list, current, pending, recent, signer: { name: signer.name, title: signer.title, file: signer.file }, blanks });
});

// VINC's signatory: whose name and signature go on every countersigned agreement.
router.post('/agreements/signer', up.withUpload('company', 'signature'), (req, res) => {
  const AG = require('../agreement');
  const before = AG.companySigner();
  const f = req.file;
  const values = {
    company_signer_name: U.str(req.body.name, 80).replace(/\s+/g, ' ').trim(),
    company_signer_title: U.str(req.body.designation, 60).replace(/\s+/g, ' ').trim() || 'HR',
  };
  if (f) values.company_signature_file = `company/${f.filename}`;
  if (req.body.remove_signature === 'on' && !f) values.company_signature_file = '';
  AG.setSigner(values);
  if (values.company_signature_file !== undefined && before.file && before.file !== values.company_signature_file) up.remove(before.file);
  log(req, 'agreement.signer', 'settings', null, `${values.company_signer_name} (${values.company_signer_title})`);
  ok(req, 'VINC signatory saved. It is used for every agreement signed from now on.');
  res.redirect('/admin/agreements#signer');
});

router.post('/agreements', up.withUpload('agreement', 'file'), ah(async (req, res) => {
  const f = req.file;
  const title = U.str(req.body.title, 140) || 'VINC Sales Partner Agreement';
  const version = U.str(req.body.version, 20);
  const fail = (m) => { if (f) fs.rmSync(f.path, { force: true }); bad(req, m); res.redirect('/admin/agreements'); };
  if (!f) return fail('Choose the agreement PDF.');
  if (!version) return fail('Give this version a number, like 1.0 or 2026-12.');
  if (db.prepare('SELECT 1 FROM agreements WHERE title = ? AND version = ?').get(title, version)) return fail('That title and version already exist. Use a new version number.');
  let info;
  try { info = await pdf.inspect(f.path); } catch { return fail("That PDF couldn't be read. Export it again and retry."); }
  const buf = fs.readFileSync(f.path);
  const activate = req.body.activate === 'on';
  // Blanks (runs of underscores) are found once, so each partner's copy can be filled in and countersigned.
  let blanks = [];
  try { blanks = await require('../agreement').findBlanks(buf); } catch { blanks = []; }
  const id = db.tx(() => {
    if (activate) db.prepare('UPDATE agreements SET active = 0').run();
    return db.prepare('INSERT INTO agreements (title, version, file, sha256, size, pages, notes, active, uploaded_by, blanks) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(title, version, `agreements/${f.filename}`, U.sha256(buf), buf.length, info.pages, U.str(req.body.notes, 500) || null, activate ? 1 : 0, req.user.id, JSON.stringify(blanks)).lastInsertRowid;
  });
  log(req, 'agreement.uploaded', 'agreement', id, version);
  ok(req, activate ? `Version ${version} is now the current agreement. Partners are asked to sign it when they next log in.` : `Version ${version} uploaded. Activate it when you're ready.`);
  res.redirect('/admin/agreements');
}));

router.post('/agreements/:id/activate', (req, res) => {
  const a = db.prepare('SELECT * FROM agreements WHERE id = ?').get(U.int(req.params.id));
  if (!a) return res.redirect('/admin/agreements');
  db.tx(() => { db.prepare('UPDATE agreements SET active = 0').run(); db.prepare('UPDATE agreements SET active = 1 WHERE id = ?').run(a.id); });
  log(req, 'agreement.activated', 'agreement', a.id, a.version);
  ok(req, `Version ${a.version} is now current. Active partners must sign it before logging more visits.`);
  res.redirect('/admin/agreements');
});

/* ---------------- Districts ---------------- */

router.get('/districts', (req, res) => {
  const extra = Object.fromEntries(db.prepare(`SELECT d.id,
      (SELECT COUNT(*) FROM schools s WHERE s.district_id = d.id) AS schools,
      (SELECT COUNT(*) FROM schools s WHERE s.district_id = d.id AND s.stage = 'won') AS won,
      (SELECT COUNT(*) FROM users a WHERE a.preferred_district_id = d.id AND a.status = 'applied') AS applicants
    FROM districts d`).all().map((r) => [r.id, r]));
  const tierF = P.TIERS.includes(U.int(req.query.tier, 0)) ? U.int(req.query.tier, 0) : 0;
  const all = P.territories();
  const stateF = all.some((d) => d.state === req.query.state) ? req.query.state : '';
  const q = U.nameKey(U.str(req.query.q, 60));
  const hit = (d) => !q || [d.name, d.state, ...d.covers, d.notes || ''].some((x) => U.nameKey(x).includes(q));
  let rows = all.map((d) => ({ ...d, ...extra[d.id] })).filter((d) => (!tierF || d.tier === tierF) && (!stateF || d.state === stateF) && hit(d));
  // With no filter, list only the territories in use: all of them, each with its edit form, make a very long page.
  const inUseOnly = !tierF && !stateF && !q && req.query.all !== '1';
  if (inUseOnly) rows = rows.filter((d) => d.filled || d.schools || d.applicants || !d.active);
  const stateList = [...new Set(all.map((d) => d.state))].sort();
  res.render('admin/districts', {
    title: 'Territories', rows, cap: P.capacity(), tierF, stateF, inUseOnly, req_all: req.query.all === '1', q: U.str(req.query.q, 60), stateList, total: all.length,
    tiers: P.TIERS, tierLabels: P.TIER_LABELS, states: require('../india').STATE_NAMES,
  });
});

/** Active cities already in a tier, not counting one territory (when editing it). */
const citiesInTier = (tier, exceptId = 0) => db.prepare('SELECT COUNT(*) c FROM districts WHERE active = 1 AND tier = ? AND id != ?').get(tier, exceptId).c;
const tierFullMsg = (tier) => `${P.TIER_LABELS[tier]} already has its ${U.num(P.citiesAllowed(tier))} cities. Deactivate one, or raise the limit in Settings.`;

function addTerritory(name, state, tier, notes) {
  if (citiesInTier(tier) >= P.citiesAllowed(tier)) return tierFullMsg(tier);
  try { db.prepare('INSERT INTO districts (name, state, tier, notes) VALUES (?,?,?,?)').run(name, state, tier, notes || null); } catch { return `${name} already exists.`; }
  return null;
}

router.post('/districts', (req, res) => {
  const back = U.str(req.body.back, 100);
  const to = /^\/admin\/partners\/\d+$/.test(back) ? back : '/admin/districts';
  const bulk = U.str(req.body.bulk, 50000);
  if (bulk) {
    // One territory per line: "City, State, Tier". Tier is optional and defaults to the form's tier.
    const fallback = P.tierOf(req.body.tier);
    const added = [];
    const problems = [];
    db.tx(() => {
      for (const [i, line] of bulk.split(/\r?\n/).entries()) {
        if (!line.trim()) continue;
        const parts = line.split(/[,\t]/).map((x) => x.trim()).filter(Boolean);
        const tierRaw = parts.length >= 3 ? parts[parts.length - 1].replace(/^tier\s*/i, '') : '';
        const tier = tierRaw ? Number(tierRaw) : fallback;
        const [name, state] = parts;
        if (!name || !state || !P.TIERS.includes(tier)) { problems.push(`line ${i + 1}: write it as City, State, Tier`); continue; }
        const err = addTerritory(name.slice(0, 80), state.slice(0, 60), tier);
        if (err) problems.push(`${name}: ${err}`); else added.push(name);
      }
    });
    log(req, 'district.bulk_added', 'district', null, `${added.length} added`);
    if (added.length) ok(req, `${added.length} territor${added.length === 1 ? 'y' : 'ies'} added.`);
    if (problems.length) bad(req, `Not added: ${problems.slice(0, 8).join('; ')}${problems.length > 8 ? `; and ${problems.length - 8} more` : ''}.`);
    return res.redirect(to);
  }
  const name = U.str(req.body.name, 80);
  const state = U.str(req.body.state, 60);
  const tier = P.tierOf(req.body.tier);
  if (!name || !state) { bad(req, 'Enter the city and the state.'); return res.redirect(to); }
  const err = addTerritory(name, state, tier, U.str(req.body.notes, 300));
  if (err) { bad(req, err); return res.redirect(to); }
  log(req, 'district.added', 'district', null, `${name}, ${state}, tier ${tier}`);
  ok(req, `${name} added as a ${P.TIER_LABELS[tier]} city with ${P.seatsPerCity(tier)} partner seat${P.seatsPerCity(tier) === 1 ? '' : 's'}.`);
  res.redirect(to);
});

router.post('/districts/:id', (req, res) => {
  const d = db.prepare('SELECT * FROM districts WHERE id = ?').get(U.int(req.params.id));
  if (!d) return res.redirect('/admin/districts');
  const back = `/admin/districts${P.TIERS.includes(U.int(req.body.tierF, 0)) ? `?tier=${U.int(req.body.tierF, 0)}` : ''}#d${d.id}`;
  if (req.body.action === 'free') {
    const holders = db.prepare('SELECT user_id FROM seats WHERE district_id = ?').all(d.id);
    db.tx(() => { for (const h of holders) P.leaveSeat(h.user_id, d.id); });
    log(req, 'district.freed', 'district', d.id);
    ok(req, `All seats in ${d.name} are open again. Its schools stay in the city, unassigned, for the next partners.`);
    return res.redirect(back);
  }
  const name = U.str(req.body.name, 80) || d.name;
  const tier = P.tierOf(req.body.tier || d.tier);
  const active = req.body.active === 'on' ? 1 : 0;
  if (active && (tier !== d.tier || !d.active) && citiesInTier(tier, d.id) >= P.citiesAllowed(tier)) { bad(req, tierFullMsg(tier)); return res.redirect(back); }
  const filled = db.prepare('SELECT COUNT(*) c FROM seats WHERE district_id = ?').get(d.id).c;
  if (filled > P.seatsPerCity(tier)) { bad(req, `${d.name} has ${filled} partners, but a ${P.TIER_LABELS[tier]} city has ${P.seatsPerCity(tier)} seat${P.seatsPerCity(tier) === 1 ? '' : 's'}. Move partners out first.`); return res.redirect(back); }
  try {
    // Districts it covers, one per comma. Just its own name means "the district of the same name".
    let covers = d.covers;
    if (req.body.covers !== undefined) {
      const list = [...new Set(U.str(req.body.covers, 1500).split(',').map((x) => x.trim().slice(0, 80)).filter(Boolean))];
      covers = list.length === 1 && list[0] === name ? null : JSON.stringify(list);
    }
    db.prepare('UPDATE districts SET name = ?, state = ?, tier = ?, notes = ?, covers = ?, active = ? WHERE id = ?').run(name, U.str(req.body.state, 60) || d.state, tier, U.str(req.body.notes, 300) || null, covers, active, d.id);
  } catch { bad(req, `Another territory is already called ${name}.`); return res.redirect(back); }
  log(req, 'district.edited', 'district', d.id, `tier ${tier}`);
  ok(req, `${name} saved.`);
  res.redirect(back);
});

/* ---------------- Products, points & levels ---------------- */

router.get('/points', (req, res) => {
  res.render('admin/points', {
    title: 'Products & points',
    types: db.prepare('SELECT * FROM visit_types ORDER BY sort').all(),
    products: db.prepare('SELECT * FROM products ORDER BY active DESC, sort, id').all(),
    levels: P.levels(),
  });
});

router.post('/points/visit-types', (req, res) => {
  const types = db.prepare('SELECT * FROM visit_types').all();
  db.tx(() => {
    for (const t of types) {
      db.prepare('UPDATE visit_types SET label = ?, points = ?, sort = ?, active = ? WHERE key = ?')
        .run(U.str(req.body[`label_${t.key}`], 80) || t.label, Math.max(0, U.int(req.body[`points_${t.key}`], t.points)), U.int(req.body[`sort_${t.key}`], t.sort), req.body[`active_${t.key}`] === 'on' ? 1 : 0, t.key);
    }
    const label = U.str(req.body.new_label, 80);
    if (label) {
      const key = U.nameKey(label).replace(/ /g, '_').slice(0, 30) || `type_${Date.now()}`;
      db.prepare('INSERT OR IGNORE INTO visit_types (key, label, points, sort) VALUES (?,?,?,?)').run(key, label, Math.max(0, U.int(req.body.new_points, 0)), 99);
    }
  });
  log(req, 'points.visit_types', null, null);
  ok(req, 'Visit points saved. New visits use these values; past visits keep the points they earned.');
  res.redirect('/admin/points');
});

router.post('/points/products', (req, res) => {
  const b = req.body;
  const id = U.int(b.id, 0);
  const p = {
    name: U.str(b.name, 120), short: U.str(b.short, 140), description: U.str(b.description, 1500), price_note: U.str(b.price_note, 120),
    points_mode: b.points_mode === 'percent' ? 'percent' : 'fixed', points_value: Math.max(0, Number(b.points_value) || 0), unit_label: U.str(b.unit_label, 60) || 'per school',
    sort: U.int(b.sort, 99), active: b.active === 'on' ? 1 : 0,
  };
  if (p.name.length < 3) { bad(req, 'Give the product a name.'); return res.redirect('/admin/points#products'); }
  if (id) db.prepare('UPDATE products SET name=@name, short=@short, description=@description, price_note=@price_note, points_mode=@points_mode, points_value=@points_value, unit_label=@unit_label, sort=@sort, active=@active WHERE id=@id').run({ ...p, id });
  else db.prepare('INSERT INTO products (name, short, description, price_note, points_mode, points_value, unit_label, sort, active) VALUES (@name,@short,@description,@price_note,@points_mode,@points_value,@unit_label,@sort,@active)').run(p);
  log(req, id ? 'product.updated' : 'product.created', 'product', id || null, p.name);
  ok(req, `${p.name} saved. Deals confirmed from now on use these points.`);
  res.redirect('/admin/points#products');
});

router.post('/points/levels', (req, res) => {
  const levels = [];
  for (let i = 0; i < 8; i++) {
    const name = U.str(req.body[`lv_name_${i}`], 30);
    if (!name) continue;
    levels.push({ name, min: Math.max(0, U.int(req.body[`lv_min_${i}`], 0)), mult: Math.min(3, Math.max(1, Number(req.body[`lv_mult_${i}`]) || 1)) });
  }
  levels.sort((a, b) => a.min - b.min);
  if (!levels.length || levels[0].min !== 0) { bad(req, 'The first level must start at 0 points.'); return res.redirect('/admin/points#levels'); }
  S.set('levels', levels);
  log(req, 'points.levels', null, null, JSON.stringify(levels));
  ok(req, 'Levels saved.');
  res.redirect('/admin/points#levels');
});

/* ---------------- Announcements ---------------- */

router.get('/announcements', (req, res) => {
  res.render('admin/announcements', { title: 'Announcements', rows: db.prepare('SELECT a.*, u.name AS author FROM announcements a LEFT JOIN users u ON u.id = a.created_by ORDER BY pinned DESC, id DESC').all() });
});
router.post('/announcements', (req, res) => {
  const title = U.str(req.body.title, 140);
  if (!title) { bad(req, 'Give it a headline.'); return res.redirect('/admin/announcements'); }
  db.prepare('INSERT INTO announcements (title, body, pinned, created_by) VALUES (?,?,?,?)').run(title, U.str(req.body.body, 3000) || null, req.body.pinned === 'on' ? 1 : 0, req.user.id);
  ok(req, 'Announcement posted. Partners see it on their home page.');
  res.redirect('/admin/announcements');
});
router.post('/announcements/:id/:action', (req, res) => {
  const id = U.int(req.params.id);
  if (req.params.action === 'delete') db.prepare('DELETE FROM announcements WHERE id = ?').run(id);
  if (req.params.action === 'pin') db.prepare('UPDATE announcements SET pinned = 1 - pinned WHERE id = ?').run(id);
  res.redirect('/admin/announcements');
});

/* ---------------- Settings, admins, audit ---------------- */

router.get('/settings', (req, res) => {
  res.render('admin/settings', {
    title: 'Settings', defs: S.DEFS, values: S.all(),
    admins: db.prepare("SELECT id, name, email, last_login_at FROM users WHERE role = 'admin' ORDER BY name").all(),
    mail: require('../mail').status(),
    mailStats: db.prepare("SELECT COUNT(*) total, SUM(status = 'failed') failed, MAX(created_at) last FROM school_emails").get(),
  });
});

// Check the mailbox settings by sending a test email to the admin.
router.post('/settings/test-email', ah(async (req, res) => {
  const mail = require('../mail');
  const to = U.str(req.body.to, 160) || req.user.email;
  try {
    await mail.send({ to, subject: 'Test email from the VINC partner portal', text: `This is a test from ${config.publicUrl || 'the VINC partner portal'}.\n\nIf you can read this, partners can email proposals to schools.` });
    log(req, 'mail.test', 'user', req.user.id, to);
    ok(req, `Test email sent to ${to}. Check that inbox, and the Sent folder of ${mail.fromAddress()}.`);
  } catch (err) {
    bad(req, `The test email failed: ${err.message}`);
  }
  res.redirect('/admin/settings#mail');
}));

router.post('/settings', (req, res) => {
  for (const [k, [, type]] of Object.entries(S.DEFS)) {
    if (type === 'json') continue;
    if (type === 'bool') S.set(k, req.body[k] === 'on' ? 1 : 0);
    else if (req.body[k] !== undefined) {
      if (type === 'number') { const n = Number(req.body[k]); if (Number.isFinite(n) && n >= 0) S.set(k, n); } else S.set(k, U.str(req.body[k], 200));
    }
  }
  log(req, 'settings.updated', null, null);
  ok(req, 'Settings saved.');
  res.redirect('/admin/settings');
});

router.post('/admins', ah(async (req, res) => {
  const name = U.str(req.body.name, 80);
  const email = U.str(req.body.email, 120).toLowerCase();
  const pw = String(req.body.password || '');
  if (name.length < 3 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || pw.length < 10) { bad(req, 'Enter a name, a valid email and a password of at least 10 characters.'); return res.redirect('/admin/settings#admins'); }
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) { bad(req, 'That email already has an account.'); return res.redirect('/admin/settings#admins'); }
  const r = db.prepare("INSERT INTO users (role, name, email, password_hash, status, vinc_id) VALUES ('admin',?,?,?,'active',?)").run(name, email, await bcrypt.hash(pw, 11), U.vincId('VG-ADM'));
  log(req, 'admin.created', 'user', r.lastInsertRowid, email);
  ok(req, `${name} can now log in as an admin.`);
  res.redirect('/admin/settings#admins');
}));

router.post('/password', ah(async (req, res) => {
  const okPw = await bcrypt.compare(String(req.body.current || ''), req.user.password_hash);
  const pw = String(req.body.password || '');
  if (!okPw) bad(req, 'Your current password is not right.');
  else if (pw.length < 10) bad(req, 'Use at least 10 characters for an admin password.');
  else if (pw !== String(req.body.password2 || '')) bad(req, "The new passwords don't match.");
  else {
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(await bcrypt.hash(pw, 11), req.user.id);
    req.session.dropOthers();
    ok(req, 'Password changed.');
  }
  res.redirect('/admin/settings#password');
}));

router.get('/audit', (req, res) => {
  const rows = db.prepare('SELECT a.*, u.name AS actor FROM audit a LEFT JOIN users u ON u.id = a.actor_id ORDER BY a.id DESC LIMIT 300').all();
  res.render('admin/audit', { title: 'Audit log', rows });
});

module.exports = router;
