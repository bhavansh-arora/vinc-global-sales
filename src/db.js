'use strict';
// SQLite schema and connection. One file, WAL mode, foreign keys on.
const Database = require('better-sqlite3');
const config = require('./config');

const db = new Database(config.dbFile);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  role TEXT NOT NULL CHECK (role IN ('admin','exec')),
  vinc_id TEXT UNIQUE,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  phone TEXT,
  password_hash TEXT NOT NULL,
  -- applied → onboarding → active → exit_requested → exited ; or rejected / suspended
  status TEXT NOT NULL DEFAULT 'applied',
  city TEXT,
  preferred_district_id INTEGER REFERENCES districts(id) ON DELETE SET NULL,
  occupation TEXT,
  college TEXT,
  about TEXT,
  referred_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  approved_at TEXT,
  approved_by INTEGER,
  certified_at TEXT,
  activated_at TEXT,
  exited_at TEXT,
  status_note TEXT,
  last_login_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX IF NOT EXISTS users_role_status ON users(role, status);

CREATE TABLE IF NOT EXISTS districts (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  state TEXT NOT NULL,
  notes TEXT,
  exec_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  assigned_at TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  UNIQUE (name, state)
);

-- Seats: a territory (city) holds as many partners as its tier allows (Settings → tierN_seats).
CREATE TABLE IF NOT EXISTS seats (
  district_id INTEGER NOT NULL REFERENCES districts(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  assigned_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  PRIMARY KEY (district_id, user_id)
);
CREATE INDEX IF NOT EXISTS seats_user ON seats(user_id);

CREATE TABLE IF NOT EXISTS schools (
  id INTEGER PRIMARY KEY,
  district_id INTEGER NOT NULL REFERENCES districts(id),
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  board TEXT,
  locality TEXT,
  address TEXT,
  pin TEXT,
  contact_name TEXT,
  contact_role TEXT,
  contact_phone TEXT,
  contact_email TEXT,
  students_6_8 INTEGER,
  total_students INTEGER,
  -- lead → contacted → demo → proposal → won / lost
  stage TEXT NOT NULL DEFAULT 'lead',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  UNIQUE (district_id, name_key)
);

CREATE TABLE IF NOT EXISTS visit_types (
  key TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  points INTEGER NOT NULL DEFAULT 0,
  sort INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS visits (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  school_id INTEGER NOT NULL REFERENCES schools(id),
  district_id INTEGER NOT NULL REFERENCES districts(id),
  visit_date TEXT NOT NULL,
  visit_type TEXT NOT NULL REFERENCES visit_types(key),
  person_met TEXT,
  person_role TEXT,
  interest INTEGER,
  sentiment TEXT,
  products TEXT,
  feedback TEXT NOT NULL,
  objections TEXT,
  next_step TEXT,
  next_followup TEXT,
  stage_after TEXT,
  points INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ok',
  admin_note TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX IF NOT EXISTS visits_user_date ON visits(user_id, visit_date);
CREATE INDEX IF NOT EXISTS visits_date ON visits(visit_date);
CREATE INDEX IF NOT EXISTS visits_school ON visits(school_id);

CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  short TEXT,
  description TEXT,
  price_note TEXT,
  points_mode TEXT NOT NULL DEFAULT 'fixed' CHECK (points_mode IN ('fixed','percent')),
  points_value REAL NOT NULL DEFAULT 0,
  unit_label TEXT NOT NULL DEFAULT 'per school',
  sort INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS deals (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  school_id INTEGER NOT NULL REFERENCES schools(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  quantity INTEGER NOT NULL DEFAULT 1,
  amount INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  proof_file TEXT,
  status TEXT NOT NULL DEFAULT 'submitted',
  base_points INTEGER NOT NULL DEFAULT 0,
  multiplier REAL NOT NULL DEFAULT 1,
  points INTEGER NOT NULL DEFAULT 0,
  admin_note TEXT,
  decided_by INTEGER,
  decided_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX IF NOT EXISTS deals_user ON deals(user_id, status);

-- Every point movement. status 'void' entries are kept for the audit trail but not counted.
CREATE TABLE IF NOT EXISTS ledger (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  points INTEGER NOT NULL,
  kind TEXT NOT NULL,
  ref_type TEXT,
  ref_id INTEGER,
  period TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'approved',
  note TEXT,
  bonus_key TEXT UNIQUE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX IF NOT EXISTS ledger_user ON ledger(user_id, status);
CREATE INDEX IF NOT EXISTS ledger_period ON ledger(period);

CREATE TABLE IF NOT EXISTS payouts (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL DEFAULT 'monthly',
  period TEXT NOT NULL,
  points INTEGER NOT NULL,
  rate REAL NOT NULL,
  gross_paise INTEGER NOT NULL,
  tds_rate REAL NOT NULL DEFAULT 0,
  tds_paise INTEGER NOT NULL DEFAULT 0,
  net_paise INTEGER NOT NULL,
  account_name TEXT,
  account_last4 TEXT,
  ifsc TEXT,
  upi TEXT,
  -- requested → approved → paid ; or rejected
  status TEXT NOT NULL DEFAULT 'requested',
  utr TEXT,
  paid_on TEXT,
  admin_note TEXT,
  ledger_id INTEGER REFERENCES ledger(id),
  decided_by INTEGER,
  decided_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS kyc (
  user_id INTEGER PRIMARY KEY REFERENCES users(id),
  legal_name TEXT,
  pan_enc TEXT,
  pan_mask TEXT,
  account_name TEXT,
  account_enc TEXT,
  account_last4 TEXT,
  ifsc TEXT,
  bank_name TEXT,
  upi TEXT,
  id_type TEXT,
  pan_file TEXT,
  id_file TEXT,
  bank_file TEXT,
  status TEXT NOT NULL DEFAULT 'submitted',
  admin_note TEXT,
  submitted_at TEXT,
  verified_at TEXT,
  verified_by INTEGER
);

CREATE TABLE IF NOT EXISTS agreements (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  version TEXT NOT NULL,
  file TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  size INTEGER,
  pages INTEGER,
  notes TEXT,
  active INTEGER NOT NULL DEFAULT 0,
  uploaded_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS signatures (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  agreement_id INTEGER NOT NULL REFERENCES agreements(id),
  typed_name TEXT NOT NULL,
  sig_file TEXT NOT NULL,
  signed_file TEXT,
  ip TEXT,
  user_agent TEXT,
  doc_sha256 TEXT NOT NULL,
  signed_sha256 TEXT,
  signed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  UNIQUE (user_id, agreement_id)
);

CREATE TABLE IF NOT EXISTS modules (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  summary TEXT,
  category TEXT,
  kind TEXT NOT NULL DEFAULT 'article' CHECK (kind IN ('article','pdf','video','file','link')),
  file TEXT,
  file_name TEXT,
  url TEXT,
  body TEXT,
  minutes INTEGER NOT NULL DEFAULT 10,
  required INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS questions (
  id INTEGER PRIMARY KEY,
  module_id INTEGER NOT NULL REFERENCES modules(id) ON DELETE CASCADE,
  prompt TEXT NOT NULL,
  options TEXT NOT NULL,
  answer INTEGER NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS progress (
  user_id INTEGER NOT NULL REFERENCES users(id),
  module_id INTEGER NOT NULL REFERENCES modules(id) ON DELETE CASCADE,
  opened_at TEXT,
  read_at TEXT,
  best_score INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  passed_at TEXT,
  PRIMARY KEY (user_id, module_id)
);

CREATE TABLE IF NOT EXISTS exits (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  reason_type TEXT,
  reason TEXT,
  last_day TEXT,
  handover TEXT,
  declaration_name TEXT,
  declared_at TEXT,
  -- requested → cleared ; or withdrawn
  status TEXT NOT NULL DEFAULT 'requested',
  initiated_by TEXT NOT NULL DEFAULT 'exec',
  admin_note TEXT,
  cleared_by INTEGER,
  cleared_at TEXT,
  final_payout_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS targets (
  user_id INTEGER NOT NULL REFERENCES users(id),
  period TEXT NOT NULL,
  visits INTEGER,
  deals INTEGER,
  PRIMARY KEY (user_id, period)
);

CREATE TABLE IF NOT EXISTS announcements (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT,
  pinned INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  sid TEXT PRIMARY KEY,
  user_id INTEGER,
  data TEXT NOT NULL DEFAULT '{}',
  expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY,
  actor_id INTEGER,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id INTEGER,
  detail TEXT,
  ip TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
`;

db.exec(SCHEMA);

// Columns added after the first release. SQLite has no ADD COLUMN IF NOT EXISTS, so check first.
function addColumn(table, column, type) {
  const has = db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
  if (!has) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
}
// The state and district an applicant chose on the sign-up form, when it isn't a VINC territory.
addColumn('users', 'pref_state', 'TEXT');
addColumn('users', 'pref_district', 'TEXT');
// City tiers (1 = metro … 4) and school owners, for cities shared by several partners.
const districtsHadTier = db.prepare('PRAGMA table_info(districts)').all().some((c) => c.name === 'tier');
addColumn('districts', 'tier', 'INTEGER NOT NULL DEFAULT 4');
const schoolsHadOwner = db.prepare('PRAGMA table_info(schools)').all().some((c) => c.name === 'owner_id');
addColumn('schools', 'owner_id', 'INTEGER REFERENCES users(id) ON DELETE SET NULL');
db.exec('CREATE INDEX IF NOT EXISTS schools_owner ON schools(owner_id)');
// Earlier versions gave each district one partner (districts.exec_id). Move those into seats,
// and give each school to the partner who held its district.
db.transaction(() => {
  if (!schoolsHadOwner) db.exec('UPDATE schools SET owner_id = (SELECT exec_id FROM districts d WHERE d.id = schools.district_id)');
  db.exec(`INSERT OR IGNORE INTO seats (district_id, user_id, assigned_at)
    SELECT id, exec_id, COALESCE(assigned_at, strftime('%Y-%m-%dT%H:%M:%SZ','now')) FROM districts WHERE exec_id IS NOT NULL`);
  db.exec('UPDATE districts SET exec_id = NULL, assigned_at = NULL WHERE exec_id IS NOT NULL');
})();

// The first time tiers appear, give the territories earlier versions seeded a starting tier, add the
// Tier 1 metros, and fold the unused Bengaluru zones into one Tier 1 city. The admin can change any of it.
if (!districtsHadTier && db.prepare('SELECT 1 FROM districts LIMIT 1').get()) db.transaction(() => {
  const setTier = db.prepare("UPDATE districts SET tier = ? WHERE name = ? AND state = 'Karnataka'");
  for (const n of ['Mysuru', 'Dakshina Kannada (Mangaluru)', 'Dharwad (Hubballi-Dharwad)', 'Belagavi', 'Kalaburagi', 'Davanagere', 'Ballari', 'Shivamogga', 'Tumakuru']) setTier.run(2, n);
  for (const n of ['Udupi', 'Hassan', 'Mandya', 'Bengaluru Rural']) setTier.run(3, n);
  const zones = ['Bengaluru North', 'Bengaluru South', 'Bengaluru East', 'Bengaluru West', 'Bengaluru Central'];
  const inUse = db.prepare(`SELECT 1 FROM districts d WHERE d.state = 'Karnataka' AND d.name IN (${zones.map(() => '?').join(',')}) AND (
    EXISTS (SELECT 1 FROM seats s WHERE s.district_id = d.id) OR EXISTS (SELECT 1 FROM schools s WHERE s.district_id = d.id)
    OR EXISTS (SELECT 1 FROM users u WHERE u.preferred_district_id = d.id))`).get(...zones);
  const hasCity = db.prepare("SELECT 1 FROM districts WHERE name = 'Bengaluru' AND state = 'Karnataka'").get();
  if (!inUse && !hasCity && db.prepare("SELECT 1 FROM districts WHERE name = 'Bengaluru Central' AND state = 'Karnataka'").get()) {
    db.exec("UPDATE districts SET name = 'Bengaluru', tier = 1 WHERE name = 'Bengaluru Central' AND state = 'Karnataka'");
    db.exec("UPDATE districts SET active = 0 WHERE state = 'Karnataka' AND name IN ('Bengaluru North', 'Bengaluru South', 'Bengaluru East', 'Bengaluru West')");
  } else if (hasCity) db.exec("UPDATE districts SET tier = 1 WHERE name = 'Bengaluru' AND state = 'Karnataka'");
  const addMetro = db.prepare('INSERT OR IGNORE INTO districts (name, state, tier) VALUES (?, ?, 1)');
  for (const [n, st] of [['Ahmedabad', 'Gujarat'], ['Chennai', 'Tamil Nadu'], ['Delhi', 'Delhi'], ['Hyderabad', 'Telangana'], ['Kolkata', 'West Bengal'], ['Mumbai', 'Maharashtra'], ['Pune', 'Maharashtra']]) addMetro.run(n, st);
})();

// Document vault: reference material the admin publishes for partners (brochures, proposals, policies).
// sendable = partners may attach it when they email a school.
db.exec(`
CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT,
  category TEXT,
  file TEXT,
  file_name TEXT,
  size INTEGER,
  url TEXT,
  sendable INTEGER NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE TABLE IF NOT EXISTS document_views (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  first_at TEXT NOT NULL,
  last_at TEXT NOT NULL,
  opens INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (user_id, document_id)
);
-- Emails partners send to schools from the portal (through the VINC mailbox).
CREATE TABLE IF NOT EXISTS school_emails (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  school_id INTEGER NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  to_email TEXT NOT NULL,
  to_name TEXT,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  attachments TEXT,
  proposal_file TEXT,
  status TEXT NOT NULL DEFAULT 'sent' CHECK (status IN ('sent','failed')),
  error TEXT,
  message_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX IF NOT EXISTS school_emails_school ON school_emails(school_id);
CREATE INDEX IF NOT EXISTS school_emails_user ON school_emails(user_id, created_at);
`);
// Partner details the Venture Partner Agreement asks for.
addColumn('users', 'address', 'TEXT');
addColumn('users', 'dob', 'TEXT');
// A signed agreement: the values filled into its blanks, its number, and VINC's countersignature.
addColumn('signatures', 'agreement_no', 'TEXT');
addColumn('signatures', 'fields', 'TEXT');
addColumn('signatures', 'countersigned_at', 'TEXT');
addColumn('signatures', 'countersigned_by', 'TEXT');
// Where an agreement's blanks are (found when it is uploaded), so they can be filled in at signing.
addColumn('agreements', 'blanks', 'TEXT');

// Which districts of india.js a territory stands for (JSON list). Empty for a city inside a district that is
// its own territory; null for a territory that is just the district of the same name.
const districtsHadCovers = db.prepare('PRAGMA table_info(districts)').all().some((c) => c.name === 'covers');
addColumn('districts', 'covers', 'TEXT');

/**
 * Bring the districts table in line with src/territory-map.js: every district of India in one of four tiers.
 * Territories already there are matched by name (or by an earlier name such as "Dakshina Kannada (Mangaluru)")
 * and keep their partners, schools and on/off switch. A tier is never lowered below the partners a city holds.
 * Territories the admin added that the map doesn't know are left as they are.
 */
db.applyTerritoryMap = () => {
  const MAP = require('./territory-map');
  const k = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
  const seatsFor = (tier) => {
    const v = db.prepare('SELECT value FROM settings WHERE key = ?').get(`tier${tier}_seats`);
    return v ? Math.max(1, Math.round(Number(v.value)) || 1) : { 1: 5, 2: 3, 3: 2, 4: 1 }[tier];
  };
  const rows = db.prepare('SELECT d.*, (SELECT COUNT(*) FROM seats s WHERE s.district_id = d.id) AS filled FROM districts d').all();
  const used = new Set();
  const find = (name, state, covers) => {
    const same = rows.filter((r) => !used.has(r.id) && r.state === state);
    const covered = covers || [name];
    return same.find((r) => k(r.name) === k(name))
      // "Dakshina Kannada (Mangaluru)" → Mangaluru, which covers Dakshina Kannada
      || same.find((r) => { const m = /^(.*?)\s*\((.*)\)\s*$/.exec(r.name); return m && k(m[2]) === k(name) && covered.some((c) => k(c) === k(m[1])); })
      // a territory the admin added under the district's own name ("Dakshina Kannada")
      || (covered.length === 1 ? same.find((r) => k(r.name) === k(covered[0])) : null);
  };
  const ins = db.prepare('INSERT INTO districts (name, state, tier, covers, notes) VALUES (?, ?, ?, ?, ?)');
  const upd = db.prepare('UPDATE districts SET name = ?, tier = ?, covers = ?, notes = COALESCE(notes, ?) WHERE id = ?');
  const nameFree = (name, state, id) => !db.prepare('SELECT 1 FROM districts WHERE name = ? AND state = ? AND id != ?').get(name, state, id);
  let added = 0;
  let kept = 0;
  db.transaction(() => {
    for (const [name, state, tier, covers, note] of MAP) {
      const cov = covers ? JSON.stringify(covers) : null;
      const r = find(name, state, covers);
      if (!r) { ins.run(name, state, tier, cov, note || null); added++; continue; }
      used.add(r.id);
      const t = r.filled > seatsFor(tier) ? r.tier : tier;
      if (t !== tier) kept++;
      upd.run(nameFree(name, state, r.id) ? name : r.name, t, cov, note || null, r.id);
    }
  })();
  return { added, kept };
};

// Installs from before the full map had a handful of starter cities: add the rest of India.
if (!districtsHadCovers && db.prepare('SELECT 1 FROM districts LIMIT 1').get()) db.applyTerritoryMap();

/** Run fn inside one transaction. */
db.tx = (fn) => db.transaction(fn)();

module.exports = db;
