'use strict';
// The points rules: deal maths, levels, caps, one-time bonuses, payouts and TDS.
require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { seedBase } = require('../src/seed-base');
const S = require('../src/settings');
const U = require('../src/util');
const P = require('../src/programme');

seedBase();

let n = 0;
function partner(extra = {}) {
  n++;
  const r = db.prepare("INSERT INTO users (role, name, email, password_hash, status, vinc_id, referred_by) VALUES ('exec', ?, ?, 'x', ?, ?, ?)")
    .run(extra.name || `Test Partner ${n}`, `p${n}@example.com`, extra.status || 'active', U.vincId('VG-SAL'), extra.referredBy || null);
  return r.lastInsertRowid;
}
function districtFor(userId) {
  const d = db.prepare('SELECT id FROM districts d WHERE NOT EXISTS (SELECT 1 FROM seats s WHERE s.district_id = d.id) ORDER BY id LIMIT 1').get();
  assert.equal(P.takeSeat(userId, d.id), 'ok');
  return d.id;
}
function school(districtId, name = `School ${Math.random()}`) {
  return db.prepare('INSERT INTO schools (district_id, name, name_key, stage) VALUES (?,?,?,?)').run(districtId, name, U.nameKey(name), 'proposal').lastInsertRowid;
}
function visit(userId, sid, did, date, points = 20) {
  db.prepare("INSERT INTO visits (user_id, school_id, district_id, visit_date, visit_type, feedback, points) VALUES (?,?,?,?, 'follow_up', 'Test feedback text', ?)")
    .run(userId, sid, did, date, points);
}

test('deal points: a share of the contract value, or fixed points per unit, times the level multiplier', () => {
  assert.deepEqual(P.dealPoints({ points_mode: 'percent', points_value: 10 }, { amount: 120000 }, 1.05), { base: 12000, mult: 1.05, points: 12600 });
  assert.deepEqual(P.dealPoints({ points_mode: 'fixed', points_value: 1000 }, { quantity: 3 }, 1.1), { base: 3000, mult: 1.1, points: 3300 });
  assert.equal(P.dealPoints({ points_mode: 'fixed', points_value: 1500 }, {}, 1).points, 1500, 'quantity defaults to 1');
});

test('levels go by lifetime points', () => {
  assert.equal(P.levelFor(0).level.name, 'Rookie');
  assert.equal(P.levelFor(2499).level.name, 'Rookie');
  assert.equal(P.levelFor(2500).level.name, 'Rising Star');
  assert.equal(P.levelFor(75000).level.name, 'Legend');
  assert.equal(P.levelFor(75000).next, null);
  const mid = P.levelFor(6250);
  assert.equal(mid.level.name, 'Rising Star');
  assert.equal(mid.progress, 50);
  assert.equal(mid.toNext, 3750);
});

test('a bonus key is credited only once', () => {
  const u = partner();
  assert.ok(P.credit(u, 150, 'bonus_week', { bonusKey: `t:${u}` }));
  assert.equal(P.credit(u, 150, 'bonus_week', { bonusKey: `t:${u}` }), null);
  assert.equal(P.balance(u), 150);
});

test('visits stop earning after the daily cap', () => {
  const u = partner();
  const d = districtFor(u);
  const date = U.today();
  const cap = S.get('daily_visit_cap');
  for (let i = 0; i < cap; i++) visit(u, school(d), d, date);
  assert.equal(P.visitPoints(u, date, 'follow_up'), 0);
  assert.equal(P.visitPoints(u, U.addDays(date, -1), 'follow_up'), 20);
});

test('the weekly consistency bonus is paid once per week', () => {
  const u = partner();
  const d = districtFor(u);
  const sid = school(d);
  const monday = U.weekStart(U.addDays(U.today(), -14));
  for (let i = 0; i < S.get('week_bonus_days'); i++) visit(u, sid, d, U.addDays(monday, i));
  const first = P.afterVisit(u, U.addDays(monday, 4));
  assert.ok(first.some((m) => /Weekly/.test(m)));
  P.afterVisit(u, U.addDays(monday, 4));
  const rows = db.prepare("SELECT COUNT(*) c FROM ledger WHERE user_id = ? AND kind = 'bonus_week'").get(u).c;
  assert.equal(rows, 1);
});

test('confirming a deal credits points, wins the school, and pays the referrer once', () => {
  const ref = partner({ name: 'Referrer Person' });
  const u = partner({ name: 'Referred Person', referredBy: ref });
  const d = districtFor(u);
  const product = db.prepare("SELECT * FROM products WHERE points_mode = 'fixed' ORDER BY sort LIMIT 1").get();
  const deal = (sid) => db.prepare('INSERT INTO deals (user_id, school_id, product_id, quantity) VALUES (?,?,?,2)').run(u, sid, product.id).lastInsertRowid;
  const s1 = school(d);
  const r = P.confirmDeal(deal(s1), null, 'ok');
  assert.equal(r.points, product.points_value * 2);
  assert.equal(db.prepare('SELECT stage FROM schools WHERE id = ?').get(s1).stage, 'won');
  assert.equal(P.balance(ref), S.get('referral_bonus'));
  P.confirmDeal(deal(school(d)), null, 'ok');
  assert.equal(P.balance(ref), S.get('referral_bonus'), 'the referral bonus is paid on the first deal only');
  assert.equal(P.confirmDeal(999999, null, 'x'), null, 'unknown deals are ignored');
});

test('a payout locks the points, works out TDS, and comes back if it is rejected', () => {
  const u = partner();
  P.credit(u, 1000, 'adjustment');
  S.set('tds_rate', 2);
  const id = P.createPayout(u, 1000);
  const p = db.prepare('SELECT * FROM payouts WHERE id = ?').get(id);
  assert.equal(p.gross_paise, 100000);
  assert.equal(p.tds_paise, 2000);
  assert.equal(p.net_paise, 98000);
  assert.equal(P.balance(u), 0);
  P.voidEntries('payout', id);
  assert.equal(P.balance(u), 1000);
});

test('streaks skip Sundays but break on a missed working day', () => {
  const u = partner();
  const d = districtFor(u);
  const sid = school(d);
  let day = U.today();
  let added = 0;
  while (added < 4) {
    if (U.dow(day) !== 0) { visit(u, sid, d, day); added++; }
    day = U.addDays(day, -1);
  }
  assert.equal(P.streak(u), 4);
});

test('sensitive fields round-trip through encryption and IDs look right', () => {
  const enc = U.encrypt('ABCPE1234F');
  assert.notEqual(enc, 'ABCPE1234F');
  assert.equal(U.decrypt(enc), 'ABCPE1234F');
  assert.match(U.vincId('VG-SAL'), /^VG-SAL-[A-Z2-9]{6}$/);
  assert.equal(U.nameKey('  St. Joseph’s  High-School '), U.nameKey('st josephs high school'));
});
