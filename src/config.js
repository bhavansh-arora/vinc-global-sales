'use strict';
// Runtime configuration, read once from the environment (see .env.example).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const root = path.resolve(__dirname, '..');

// Load a .env file if present (KEY=value lines), without overriding real env vars.
(function loadDotEnv() {
  const file = path.join(root, '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
})();

const dataDir = path.resolve(process.env.DATA_DIR || path.join(root, 'data'));
const uploadDir = path.join(dataDir, 'uploads');
for (const d of [dataDir, uploadDir, ...['agreements', 'vault', 'kyc', 'signatures', 'signed', 'deals', 'proposals', 'company'].map((s) => path.join(uploadDir, s))]) {
  fs.mkdirSync(d, { recursive: true });
}

// A 32-byte key encrypts PAN and bank account numbers at rest. Set DATA_KEY (64 hex chars) in
// production and back it up: without it those fields cannot be read. If unset, one is generated
// once and kept in the data folder.
function loadKey() {
  if (process.env.DATA_KEY && /^[0-9a-f]{64}$/i.test(process.env.DATA_KEY)) return Buffer.from(process.env.DATA_KEY, 'hex');
  const keyFile = path.join(dataDir, '.data-key');
  if (fs.existsSync(keyFile)) return Buffer.from(fs.readFileSync(keyFile, 'utf8').trim(), 'hex');
  const k = crypto.randomBytes(32);
  fs.writeFileSync(keyFile, k.toString('hex'), { mode: 0o600 });
  return k;
}

const isProd = process.env.NODE_ENV === 'production';

module.exports = {
  root,
  dataDir,
  uploadDir,
  dbFile: process.env.DB_FILE || path.join(dataDir, 'vinc-sales.db'),
  port: Number(process.env.PORT || 3100),
  host: process.env.HOST || '127.0.0.1',
  isProd,
  // Set to 1 when the app runs behind Caddy / nginx so secure cookies and client IPs work.
  trustProxy: process.env.TRUST_PROXY === '1' || isProd,
  publicUrl: (process.env.PUBLIC_URL || '').replace(/\/$/, ''),
  dataKey: loadKey(),
  sessionDays: Number(process.env.SESSION_DAYS || 14),
};
