'use strict';
// Programme settings with defaults. Admins edit them in Admin → Settings.
const db = require('./db');

const DEFAULT_LEVELS = [
  { name: 'Rookie', min: 0, mult: 1 },
  { name: 'Rising Star', min: 2500, mult: 1.05 },
  { name: 'Pro', min: 10000, mult: 1.1 },
  { name: 'Champion', min: 30000, mult: 1.15 },
  { name: 'Legend', min: 75000, mult: 1.25 },
];

// key: [default, type, label, hint]
const DEFS = {
  point_value: [1, 'number', 'Rupees per point', '1 point = ₹ this much when encashed.'],
  min_encash: [500, 'number', 'Minimum encashment (₹)', 'Smallest payout a partner can request.'],
  tds_rate: [2, 'number', 'TDS rate (%)', 'Deducted from each payout and shown on the payslip. Check the right section and rate with your CA.'],
  payout_day: [7, 'number', 'Payout day of the month', 'Shown to partners: requests are paid by this date of the next month.'],
  pass_mark: [70, 'number', 'Quiz pass mark (%)', 'Score needed to pass a training module quiz.'],
  daily_visit_cap: [10, 'number', 'Visits per day that earn points', 'Visits beyond this in one day are logged but earn 0 points.'],
  backdate_days: [3, 'number', 'Days a visit can be back-dated', 'Partners can log a visit up to this many days after it happened.'],
  week_bonus_days: [5, 'number', 'Active days for the weekly bonus', 'Log visits on this many different days in a Monday–Sunday week…'],
  week_bonus_points: [150, 'number', 'Weekly consistency bonus (points)', '…and earn this bonus once that week.'],
  target_visits: [40, 'number', 'Monthly visit target', 'Default target; can be changed per partner.'],
  target_visits_bonus: [500, 'number', 'Visit target bonus (points)', 'Paid once when the monthly visit target is reached.'],
  target_deals: [2, 'number', 'Monthly deals target', 'Confirmed deals in a month.'],
  target_deals_bonus: [1500, 'number', 'Deals target bonus (points)', 'Paid once when the monthly deals target is reached.'],
  referral_bonus: [1000, 'number', 'Referral bonus (points)', 'Paid to the referrer when the person they referred closes their first confirmed deal.'],
  certification_bonus: [250, 'number', 'Certification bonus (points)', 'Welcome bonus when a partner completes all required training.'],
  new_lead_points: [10, 'number', 'Points for adding a new school', 'Added when a partner registers a school not yet in the system.'],
  tier1_seats: [5, 'number', 'Partners per Tier 1 city', 'Seats in each Tier 1 (metro) city.'],
  tier2_seats: [3, 'number', 'Partners per Tier 2 city', 'Seats in each Tier 2 city.'],
  tier3_seats: [2, 'number', 'Partners per Tier 3 city', 'Seats in each Tier 3 city.'],
  tier4_seats: [1, 'number', 'Partners per Tier 4 city', 'Seats in each Tier 4 city or district.'],
  tier1_cities: [8, 'number', 'Tier 1 cities in the programme', 'Most Tier 1 cities you can add under Districts.'],
  tier2_cities: [98, 'number', 'Tier 2 cities in the programme', 'Most Tier 2 cities.'],
  tier3_cities: [250, 'number', 'Tier 3 cities in the programme', 'Most Tier 3 cities.'],
  tier4_cities: [440, 'number', 'Tier 4 cities in the programme', 'Most Tier 4 cities or districts.'],
  levels: [DEFAULT_LEVELS, 'json', 'Levels', 'Lifetime points needed for each level and the multiplier on deal points.'],
  support_email: ['info@vinc-global.com', 'text', 'Support email', 'Shown to partners and applicants.'],
  support_phone: ['', 'text', 'Support phone / WhatsApp', 'Optional.'],
  applications_open: [1, 'bool', 'Accept new applications', 'Turn off to pause the public application form.'],
};

let cache = null;
function load() {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const out = {};
  for (const [k, [def, type]] of Object.entries(DEFS)) out[k] = def;
  for (const r of rows) {
    const d = DEFS[r.key];
    if (!d) continue;
    try {
      out[r.key] = d[1] === 'number' || d[1] === 'bool' ? Number(r.value) : d[1] === 'json' ? JSON.parse(r.value) : r.value;
    } catch { /* keep default */ }
  }
  cache = out;
  return out;
}
const all = () => cache || load();
const get = (k) => all()[k];
function set(k, v) {
  const d = DEFS[k];
  if (!d) return;
  const val = d[1] === 'json' ? JSON.stringify(v) : String(v);
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, val);
  cache = null;
}

module.exports = { DEFS, DEFAULT_LEVELS, all, get, set, reload: load };
