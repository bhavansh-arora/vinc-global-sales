'use strict';
// Business rules of the Sales Partner programme: onboarding gates, points, levels, bonuses,
// targets, streaks and the leaderboard. Routes call these; they never write points directly.
const db = require('./db');
const S = require('./settings');
const U = require('./util');

/* ---------------- Onboarding ---------------- */

const currentAgreement = () => db.prepare('SELECT * FROM agreements WHERE active = 1 ORDER BY id DESC LIMIT 1').get();
function signatureFor(userId, agreementId) {
  return db.prepare('SELECT * FROM signatures WHERE user_id = ? AND agreement_id = ?').get(userId, agreementId);
}
function hasSignedCurrent(userId) {
  const a = currentAgreement();
  return !!(a && signatureFor(userId, a.id));
}

/* ---------------- Territories and seats ---------------- */
// A territory (city or district) has a tier; the tier sets how many partners it holds.
// Partners in the same city never share a school: each school belongs to whoever registered it.

const TIERS = [1, 2, 3, 4];
const TIER_LABELS = { 1: 'Tier 1', 2: 'Tier 2', 3: 'Tier 3', 4: 'Tier 4' };
const tierOf = (t) => (TIERS.includes(Number(t)) ? Number(t) : 4);
const seatsPerCity = (tier) => Math.max(1, Math.round(Number(S.get(`tier${tierOf(tier)}_seats`)) || 1));
const citiesAllowed = (tier) => Math.max(0, Math.round(Number(S.get(`tier${tierOf(tier)}_cities`)) || 0));

const districtsOf = (userId) => db.prepare(`SELECT d.*, s.assigned_at AS seat_since FROM districts d JOIN seats s ON s.district_id = d.id
  WHERE s.user_id = ? ORDER BY d.name`).all(userId);

/** The india.js districts a territory stands for. */
function coversOf(d) {
  if (d.covers == null) return [d.name];
  try { const c = JSON.parse(d.covers); return Array.isArray(c) ? c.map(String) : [d.name]; } catch { return [d.name]; }
}
/** A short note on what a territory covers, when its name doesn't say it: "Dakshina Kannada", "11 districts", "in Thane district". */
function areaOf(d) {
  const c = coversOf(d);
  if (!c.length) return d.notes && /^City in /.test(d.notes) ? d.notes.replace(/^City in/, 'in') : '';
  if (c.length === 1 && c[0] === d.name) return '';
  return c.length <= 2 ? c.join(' + ') : `${c.length} districts`;
}

/** Every territory with its seat count, filled seats and partner names. */
function territories({ activeOnly = false } = {}) {
  return db.prepare(`SELECT d.*,
      (SELECT COUNT(*) FROM seats s WHERE s.district_id = d.id) AS filled,
      (SELECT group_concat(u.name || '|' || u.id, ';') FROM seats s JOIN users u ON u.id = s.user_id WHERE s.district_id = d.id) AS partner_list
    FROM districts d ${activeOnly ? 'WHERE d.active = 1' : ''} ORDER BY d.state, d.name`).all().map((d) => {
    const seats = seatsPerCity(d.tier);
    const partners = (d.partner_list || '').split(';').filter(Boolean).map((x) => { const [name, id] = x.split('|'); return { name, id: Number(id) }; });
    return { ...d, tier: tierOf(d.tier), seats, open: Math.max(0, seats - d.filled), partners, covers: coversOf(d), area: areaOf(d) };
  });
}

/** Programme size by tier: cities added vs allowed, seats filled vs available. */
function capacity() {
  const all = territories({ activeOnly: true });
  const tiers = TIERS.map((t) => {
    const rows = all.filter((d) => d.tier === t);
    const per = seatsPerCity(t);
    const max = citiesAllowed(t);
    return { tier: t, label: TIER_LABELS[t], per, maxCities: max, maxSeats: max * per, cities: rows.length, seats: rows.reduce((n, d) => n + d.seats, 0), filled: rows.reduce((n, d) => n + d.filled, 0) };
  });
  const sum = (k) => tiers.reduce((n, t) => n + t[k], 0);
  return { tiers, maxCities: sum('maxCities'), maxSeats: sum('maxSeats'), cities: sum('cities'), seats: sum('seats'), filled: sum('filled'), open: sum('seats') - sum('filled') };
}

/** Give a partner a seat in a territory. Returns 'ok', 'already', 'full' or 'missing'. */
function takeSeat(userId, districtId) {
  const d = db.prepare('SELECT * FROM districts WHERE id = ? AND active = 1').get(districtId);
  if (!d) return 'missing';
  if (db.prepare('SELECT 1 FROM seats WHERE district_id = ? AND user_id = ?').get(districtId, userId)) return 'already';
  const filled = db.prepare('SELECT COUNT(*) c FROM seats WHERE district_id = ?').get(districtId).c;
  if (filled >= seatsPerCity(d.tier)) return 'full';
  db.prepare('INSERT INTO seats (district_id, user_id, assigned_at) VALUES (?,?,?)').run(districtId, userId, U.nowIso());
  return 'ok';
}

/** Take a partner out of a territory. Their schools there become unassigned, for another partner in the city to pick up. */
function leaveSeat(userId, districtId) {
  db.prepare('DELETE FROM seats WHERE district_id = ? AND user_id = ?').run(districtId, userId);
  db.prepare('UPDATE schools SET owner_id = NULL WHERE owner_id = ? AND district_id = ?').run(userId, districtId);
}
function leaveAllSeats(userId) {
  for (const d of districtsOf(userId)) leaveSeat(userId, d.id);
}

/** SQL condition for "schools this partner works": their own, plus unassigned schools in their territories. */
function mySchoolsSql(userId, a = 's') {
  const id = Number(userId) | 0;
  return `(${a}.owner_id = ${id} OR (${a}.owner_id IS NULL AND ${a}.district_id IN (SELECT district_id FROM seats WHERE user_id = ${id})))`;
}

function trainingStatus(userId) {
  const mods = db.prepare(`SELECT m.id, m.title, m.required, m.minutes, m.category, m.kind, m.summary,
      (SELECT COUNT(*) FROM questions q WHERE q.module_id = m.id) AS qcount,
      p.opened_at, p.read_at, p.best_score, p.attempts, p.passed_at
    FROM modules m LEFT JOIN progress p ON p.module_id = m.id AND p.user_id = ?
    WHERE m.active = 1 ORDER BY m.sort, m.id`).all(userId);
  const required = mods.filter((m) => m.required);
  const passed = required.filter((m) => m.passed_at).length;
  return { mods, required: required.length, passed, done: required.length > 0 && passed === required.length };
}

function kycOf(userId) { return db.prepare('SELECT * FROM kyc WHERE user_id = ?').get(userId); }

/** The checklist an approved partner works through before they can earn. */
function onboarding(user) {
  const agreement = currentAgreement();
  const signed = agreement ? !!signatureFor(user.id, agreement.id) : false;
  const training = trainingStatus(user.id);
  const kyc = kycOf(user.id);
  const districts = districtsOf(user.id);
  const steps = [
    { key: 'district', label: 'City assigned', done: districts.length > 0, href: '/app/profile', note: districts.length ? districts.map((d) => d.name).join(', ') : 'The admin gives you a seat in a city when approving you.' },
    { key: 'agreement', label: 'Sign the partner agreement', done: signed, href: '/app/agreement', note: agreement ? (signed ? `Signed ${agreement.title} v${agreement.version}` : `${agreement.title} v${agreement.version} is ready to sign`) : 'The admin will upload the agreement soon.' },
    { key: 'training', label: 'Complete your training', done: training.done, href: '/app/training', note: training.required ? `${training.passed} of ${training.required} modules passed` : 'Training modules will appear here soon.' },
    { key: 'kyc', label: 'KYC for payouts', done: kyc && kyc.status === 'verified', href: '/app/profile#kyc', note: !kyc ? 'PAN, bank account and ID proof. Needed before your first payout.' : kyc.status === 'verified' ? 'Verified' : kyc.status === 'rejected' ? 'Needs correction' : 'Submitted, waiting for verification', optional: true },
  ];
  const required = steps.filter((s) => !s.optional);
  return { steps, agreement, signed, training, kyc, districts, ready: required.every((s) => s.done) };
}

/** Move an onboarding partner to active once the district, agreement and training are done. */
function maybeActivate(userId) {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!u || u.status !== 'onboarding') return false;
  if (!onboarding(u).ready) return false;
  db.prepare("UPDATE users SET status = 'active', activated_at = ? WHERE id = ?").run(U.nowIso(), userId);
  U.audit(db, userId, 'partner.activated', 'user', userId);
  return true;
}

/** Mark the partner certified when every required module is passed, with the welcome bonus. */
function checkCertification(userId) {
  const u = db.prepare('SELECT certified_at FROM users WHERE id = ?').get(userId);
  if (!u || u.certified_at) return false;
  if (!trainingStatus(userId).done) return false;
  db.prepare('UPDATE users SET certified_at = ? WHERE id = ?').run(U.nowIso(), userId);
  const bonus = S.get('certification_bonus');
  if (bonus > 0) credit(userId, bonus, 'bonus_certified', { note: 'Welcome bonus: VINC Certified', bonusKey: `cert:${userId}` });
  return true;
}

/** Can this partner log visits and deals right now? */
function canWork(user) {
  if (!user || user.role !== 'exec') return { ok: false, reason: 'Only sales partners log visits.' };
  if (!['active', 'exit_requested'].includes(user.status)) {
    return { ok: false, reason: user.status === 'onboarding' ? 'Finish your onboarding checklist to start logging visits.' : 'Your account is not active.' };
  }
  if (!hasSignedCurrent(user.id)) return { ok: false, reason: 'A new version of the partner agreement is waiting for your signature.', href: '/app/agreement' };
  if (!districtsOf(user.id).length) return { ok: false, reason: 'You have no district assigned. Contact the admin.' };
  return { ok: true };
}

/* ---------------- Points ---------------- */

/** Add a ledger entry. With bonusKey the entry is created at most once (returns null if it exists). */
function credit(userId, points, kind, { refType = null, refId = null, period = U.period(), note = null, bonusKey = null } = {}) {
  if (!points) return null;
  const r = db.prepare(`INSERT INTO ledger (user_id, points, kind, ref_type, ref_id, period, note, bonus_key)
    VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(bonus_key) DO NOTHING`).run(userId, Math.round(points), kind, refType, refId, period, note, bonusKey);
  return r.changes ? r.lastInsertRowid : null;
}
function voidEntries(refType, refId) {
  db.prepare("UPDATE ledger SET status = 'void' WHERE ref_type = ? AND ref_id = ? AND status = 'approved'").run(refType, refId);
}

const balance = (userId) => db.prepare("SELECT COALESCE(SUM(points),0) v FROM ledger WHERE user_id = ? AND status = 'approved'").get(userId).v;
const lifetime = (userId) => db.prepare("SELECT COALESCE(SUM(points),0) v FROM ledger WHERE user_id = ? AND status = 'approved' AND kind != 'encash' AND points > 0").get(userId).v;
const earnedIn = (userId, per) => db.prepare("SELECT COALESCE(SUM(points),0) v FROM ledger WHERE user_id = ? AND period = ? AND status = 'approved' AND kind != 'encash'").get(userId, per).v;
function pendingDealPoints(userId) {
  const rows = db.prepare("SELECT d.*, p.points_mode, p.points_value FROM deals d JOIN products p ON p.id = d.product_id WHERE d.user_id = ? AND d.status = 'submitted'").all(userId);
  const mult = levelFor(lifetime(userId)).level.mult;
  return rows.reduce((s, d) => s + dealPoints(d, d, mult).points, 0);
}

function levels() {
  const l = S.get('levels');
  return (Array.isArray(l) && l.length ? l : S.DEFAULT_LEVELS).slice().sort((a, b) => a.min - b.min);
}
function levelFor(points) {
  const ls = levels();
  let i = 0;
  ls.forEach((l, j) => { if (points >= l.min) i = j; });
  const level = ls[i];
  const next = ls[i + 1] || null;
  const progress = next ? Math.round(((points - level.min) / (next.min - level.min)) * 100) : 100;
  return { level, next, index: i, progress: U.clamp(progress, 0, 100), toNext: next ? next.min - points : 0 };
}

/** Points for a deal: fixed points per unit, or a percentage of the contract value, times the level multiplier. */
function dealPoints(product, deal, mult = 1) {
  const rate = S.get('point_value') || 1;
  let base = 0;
  if (product.points_mode === 'percent') base = Math.round(((deal.amount || 0) * (product.points_value / 100)) / rate);
  else base = Math.round((product.points_value || 0) * (deal.quantity || 1));
  return { base, mult, points: Math.round(base * mult) };
}

/** Points a new visit earns, after the daily cap. */
function visitPoints(userId, visitDate, typeKey) {
  const vt = db.prepare('SELECT points FROM visit_types WHERE key = ?').get(typeKey);
  if (!vt) return 0;
  const scored = db.prepare("SELECT COUNT(*) c FROM visits WHERE user_id = ? AND visit_date = ? AND status = 'ok' AND points > 0").get(userId, visitDate).c;
  return scored >= S.get('daily_visit_cap') ? 0 : vt.points;
}

function targetsFor(userId, per = U.period()) {
  const t = db.prepare('SELECT * FROM targets WHERE user_id = ? AND period = ?').get(userId, per) || {};
  return { visits: t.visits ?? S.get('target_visits'), deals: t.deals ?? S.get('target_deals') };
}

function monthStats(userId, per = U.period()) {
  const visits = db.prepare("SELECT COUNT(*) c FROM visits WHERE user_id = ? AND substr(visit_date,1,7) = ? AND status = 'ok'").get(userId, per).c;
  const deals = db.prepare("SELECT COUNT(*) c FROM deals WHERE user_id = ? AND status = 'confirmed' AND substr(created_at,1,7) = ?").get(userId, per).c;
  return { visits, deals, points: earnedIn(userId, per) };
}

/** Weekly consistency and monthly visit-target bonuses, after a visit is logged. */
function afterVisit(userId, visitDate) {
  const awarded = [];
  const days = S.get('week_bonus_days');
  const wk = U.weekStart(visitDate);
  const active = db.prepare("SELECT COUNT(DISTINCT visit_date) c FROM visits WHERE user_id = ? AND visit_date BETWEEN ? AND ? AND status = 'ok'")
    .get(userId, wk, U.addDays(wk, 6)).c;
  if (days > 0 && active >= days) {
    const id = credit(userId, S.get('week_bonus_points'), 'bonus_week', { period: U.period(visitDate), note: `Weekly consistency bonus (${U.isoWeek(visitDate)})`, bonusKey: `week:${userId}:${U.isoWeek(visitDate)}` });
    if (id) awarded.push(`Weekly consistency bonus: +${S.get('week_bonus_points')} points`);
  }
  const per = U.period(visitDate);
  const t = targetsFor(userId, per);
  if (t.visits > 0 && monthStats(userId, per).visits >= t.visits) {
    const id = credit(userId, S.get('target_visits_bonus'), 'bonus_target', { period: per, note: `Visit target reached (${U.monthLabel(per)})`, bonusKey: `tv:${userId}:${per}` });
    if (id) awarded.push(`Monthly visit target reached: +${S.get('target_visits_bonus')} points`);
  }
  return awarded;
}

/** Admin confirms a deal: credit points with the partner's level multiplier, then deal-target and referral bonuses. */
function confirmDeal(dealId, adminId, note) {
  return db.tx(() => {
    const d = db.prepare('SELECT * FROM deals WHERE id = ?').get(dealId);
    if (!d || d.status !== 'submitted') return null;
    const product = db.prepare('SELECT * FROM products WHERE id = ?').get(d.product_id);
    const mult = levelFor(lifetime(d.user_id)).level.mult;
    const p = dealPoints(product, d, mult);
    db.prepare("UPDATE deals SET status = 'confirmed', base_points = ?, multiplier = ?, points = ?, admin_note = ?, decided_by = ?, decided_at = ? WHERE id = ?")
      .run(p.base, mult, p.points, note || null, adminId, U.nowIso(), dealId);
    credit(d.user_id, p.points, 'deal', { refType: 'deal', refId: d.id, note: `${product.name}${mult > 1 ? ` (×${mult} level bonus)` : ''}` });
    db.prepare("UPDATE schools SET stage = 'won', updated_at = ? WHERE id = ?").run(U.nowIso(), d.school_id);

    const per = U.period(d.created_at.slice(0, 10));
    const t = targetsFor(d.user_id, per);
    if (t.deals > 0 && monthStats(d.user_id, per).deals >= t.deals) {
      credit(d.user_id, S.get('target_deals_bonus'), 'bonus_target', { period: U.period(), note: `Deals target reached (${U.monthLabel(per)})`, bonusKey: `td:${d.user_id}:${per}` });
    }
    // Referral: the referrer earns once, on the referred partner's first confirmed deal.
    const u = db.prepare('SELECT id, name, referred_by FROM users WHERE id = ?').get(d.user_id);
    if (u.referred_by) {
      const confirmed = db.prepare("SELECT COUNT(*) c FROM deals WHERE user_id = ? AND status = 'confirmed'").get(u.id).c;
      const ref = db.prepare('SELECT status FROM users WHERE id = ?').get(u.referred_by);
      if (confirmed === 1 && ref && ['onboarding', 'active', 'exit_requested'].includes(ref.status)) {
        credit(u.referred_by, S.get('referral_bonus'), 'bonus_referral', { note: `Referral bonus: ${U.shortName(u.name)} closed their first deal`, bonusKey: `ref:${u.id}` });
      }
    }
    return { ...d, ...p };
  });
}

/** Consecutive working days (Mon–Sat) with at least one visit, ending today or the last working day. */
function streak(userId) {
  const dates = new Set(db.prepare("SELECT DISTINCT visit_date d FROM visits WHERE user_id = ? AND status = 'ok' AND visit_date >= ?")
    .all(userId, U.addDays(U.today(), -120)).map((r) => r.d));
  let d = U.today();
  if (!dates.has(d)) d = U.addDays(d, -1); // today isn't over yet
  let n = 0;
  for (let i = 0; i < 120; i++) {
    if (U.dow(d) === 0) { d = U.addDays(d, -1); continue; } // Sundays don't break a streak
    if (!dates.has(d)) break;
    n++; d = U.addDays(d, -1);
  }
  return n;
}
function weekActiveDays(userId, date = U.today()) {
  const wk = U.weekStart(date);
  return db.prepare("SELECT COUNT(DISTINCT visit_date) c FROM visits WHERE user_id = ? AND visit_date BETWEEN ? AND ? AND status = 'ok'").get(userId, wk, U.addDays(wk, 6)).c;
}

/** Simple run-rate projection of this month's points. */
function projection(userId) {
  const per = U.period();
  const earned = earnedIn(userId, per);
  const day = Number(U.today().slice(8, 10));
  const dim = U.daysInMonth(per);
  return { earned, projected: Math.round((earned / Math.max(day, 1)) * dim), day, dim };
}

function leaderboard(per = U.period(), limit = 50) {
  const rows = db.prepare(`SELECT u.id, u.name, u.vinc_id, u.status,
      COALESCE((SELECT SUM(points) FROM ledger l WHERE l.user_id = u.id AND l.period = ? AND l.status = 'approved' AND l.kind != 'encash'),0) AS points,
      (SELECT COUNT(*) FROM visits v WHERE v.user_id = u.id AND substr(v.visit_date,1,7) = ? AND v.status = 'ok') AS visits,
      (SELECT COUNT(*) FROM deals d WHERE d.user_id = u.id AND d.status = 'confirmed' AND substr(d.created_at,1,7) = ?) AS deals,
      COALESCE((SELECT SUM(points) FROM ledger l WHERE l.user_id = u.id AND l.status = 'approved' AND l.kind != 'encash' AND l.points > 0),0) AS lifetime,
      (SELECT group_concat(dd.name, ', ') FROM districts dd JOIN seats st ON st.district_id = dd.id WHERE st.user_id = u.id) AS districts
    FROM users u WHERE u.role = 'exec' AND u.status IN ('active','exit_requested')
    ORDER BY points DESC, deals DESC, visits DESC, u.name LIMIT ?`).all(per, per, per, limit);
  return rows.map((r, i) => ({ ...r, rank: i + 1, level: levelFor(r.lifetime).level }));
}

/** Can this partner request an encashment now? */
function encashStatus(user) {
  const kyc = kycOf(user.id);
  const bal = balance(user.id);
  const rate = S.get('point_value') || 1;
  const open = db.prepare("SELECT * FROM payouts WHERE user_id = ? AND status IN ('requested','approved') ORDER BY id DESC LIMIT 1").get(user.id);
  const thisMonth = db.prepare("SELECT 1 FROM payouts WHERE user_id = ? AND period = ? AND kind = 'monthly' AND status != 'rejected'").get(user.id, U.period());
  let reason = null;
  if (!['active', 'exit_requested'].includes(user.status)) reason = 'Encashment is available to active partners.';
  else if (!kyc || kyc.status !== 'verified') reason = 'Your KYC must be verified before your first payout.';
  else if (user.status === 'active' && !hasSignedCurrent(user.id)) reason = 'Sign the current partner agreement first.';
  else if (open) reason = 'You already have a payout request in progress.';
  else if (thisMonth) reason = 'You have already requested this month’s payout. You can request again next month.';
  else if (bal * rate < S.get('min_encash')) reason = `You need at least ${U.inr(S.get('min_encash'))} (${U.num(Math.ceil(S.get('min_encash') / rate))} points) to encash.`;
  return { ok: !reason, reason, balance: bal, rupees: bal * rate, rate, open, kyc };
}

/** Lock points into a payout request with TDS worked out. kind: monthly | final */
function createPayout(userId, points, kind = 'monthly', note = null) {
  return db.tx(() => {
    const rate = S.get('point_value') || 1;
    const tdsRate = Number(S.get('tds_rate')) || 0;
    const gross = Math.round(points * rate * 100);
    const tds = Math.round((gross * tdsRate) / 100);
    const kyc = kycOf(userId) || {};
    const ledgerId = credit(userId, -points, 'encash', { note: kind === 'final' ? 'Final settlement' : 'Encashment request' });
    const r = db.prepare(`INSERT INTO payouts (user_id, kind, period, points, rate, gross_paise, tds_rate, tds_paise, net_paise, account_name, account_last4, ifsc, upi, ledger_id, admin_note)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(userId, kind, U.period(), points, rate, gross, tdsRate, tds, gross - tds,
      kyc.account_name || null, kyc.account_last4 || null, kyc.ifsc || null, kyc.upi || null, ledgerId, note);
    db.prepare("UPDATE ledger SET ref_type = 'payout', ref_id = ? WHERE id = ?").run(r.lastInsertRowid, ledgerId);
    return r.lastInsertRowid;
  });
}

const STAGES = [
  ['lead', 'Lead'], ['contacted', 'Contacted'], ['demo', 'Demo done'], ['proposal', 'Proposal sent'], ['won', 'Won'], ['lost', 'Lost'],
];
const STATUS_LABELS = {
  applied: 'Applied', onboarding: 'Onboarding', active: 'Active', exit_requested: 'Exit requested', exited: 'Exited', rejected: 'Not selected', suspended: 'Blocked',
};
const KIND_LABELS = {
  visit: 'Visit', lead: 'New school', deal: 'Deal', bonus_week: 'Weekly bonus', bonus_target: 'Target bonus', bonus_referral: 'Referral bonus',
  bonus_certified: 'Certification bonus', adjustment: 'Adjustment', encash: 'Encashment',
};

module.exports = {
  currentAgreement, signatureFor, hasSignedCurrent, districtsOf, territories, capacity, takeSeat, leaveSeat, leaveAllSeats, mySchoolsSql,
  TIERS, TIER_LABELS, tierOf, seatsPerCity, citiesAllowed, trainingStatus, kycOf, onboarding, maybeActivate, checkCertification, canWork,
  credit, voidEntries, balance, lifetime, earnedIn, pendingDealPoints, levels, levelFor, dealPoints, visitPoints, targetsFor, monthStats,
  afterVisit, confirmDeal, streak, weekActiveDays, projection, leaderboard, encashStatus, createPayout, STAGES, STATUS_LABELS, KIND_LABELS,
};
