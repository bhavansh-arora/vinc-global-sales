'use strict';
// Small helpers: Indian dates and money, IDs, field encryption, audit log.
const crypto = require('crypto');
const config = require('./config');

const TZ = 'Asia/Kolkata';

/** YYYY-MM-DD for a Date, in India time. */
function ymd(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
const today = () => ymd(new Date());
/** YYYY-MM for a Date or a YYYY-MM-DD string. */
function period(d = new Date()) {
  if (typeof d === 'string') return d.slice(0, 7);
  return ymd(d).slice(0, 7);
}
function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function daysBetween(a, b) {
  return Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 86400000);
}
/** Day of week for YYYY-MM-DD: 0 Sunday … 6 Saturday. */
const dow = (dateStr) => new Date(dateStr + 'T00:00:00Z').getUTCDay();
/** ISO week key like 2026-W49 for YYYY-MM-DD. */
function isoWeek(dateStr) {
  const d = new Date(dateStr + 'T00:00:00Z');
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const firstThu = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((d - firstThu) / 86400000 - 3 + ((firstThu.getUTCDay() + 6) % 7)) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}
/** Monday of the ISO week containing dateStr. */
const weekStart = (dateStr) => addDays(dateStr, -((dow(dateStr) + 6) % 7));
function daysInMonth(per) {
  const [y, m] = per.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}
function monthLabel(per) {
  const [y, m] = per.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}
function prevPeriod(per) {
  const [y, m] = per.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return d.toISOString().slice(0, 7);
}

function fmtDate(s) {
  if (!s) return '';
  const d = s.length === 10 ? new Date(s + 'T00:00:00Z') : new Date(s);
  const tz = s.length === 10 ? 'UTC' : TZ;
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: tz });
}
function fmtDateShort(s) {
  if (!s) return '';
  const d = s.length === 10 ? new Date(s + 'T00:00:00Z') : new Date(s);
  const tz = s.length === 10 ? 'UTC' : TZ;
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: tz });
}
function fmtDateTime(s) {
  if (!s) return '';
  return new Date(s).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: TZ });
}
function timeAgo(s) {
  if (!s) return '';
  const sec = Math.round((Date.now() - new Date(s).getTime()) / 1000);
  if (sec < 60) return 'just now';
  if (sec < 3600) return `${Math.floor(sec / 60)} min ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)} h ago`;
  if (sec < 86400 * 7) return `${Math.floor(sec / 86400)} d ago`;
  return fmtDate(s);
}
/** Indian digit grouping: 1234567 → 12,34,567 */
const num = (n) => Number(n || 0).toLocaleString('en-IN');
function inr(rupees, decimals = 0) {
  return '₹' + Number(rupees || 0).toLocaleString('en-IN', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}
const inrPaise = (p) => inr((p || 0) / 100, 2);

const nowIso = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

/** Random ID from an unambiguous alphabet, e.g. VG-SAL-7K3P9Q. */
function vincId(prefix = 'VG-SAL') {
  const alpha = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (const b of crypto.randomBytes(6)) s += alpha[b % alpha.length];
  return `${prefix}-${s}`;
}
const token = (bytes = 24) => crypto.randomBytes(bytes).toString('base64url');
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// AES-256-GCM for PAN and bank account numbers.
function encrypt(text) {
  if (!text) return null;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', config.dataKey, iv);
  const enc = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return [iv.toString('base64'), c.getAuthTag().toString('base64'), enc.toString('base64')].join('.');
}
function decrypt(blob) {
  if (!blob) return '';
  try {
    const [iv, tag, enc] = blob.split('.').map((p) => Buffer.from(p, 'base64'));
    const d = crypto.createDecipheriv('aes-256-gcm', config.dataKey, iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
  } catch {
    return '';
  }
}

/** Key for spotting duplicate school names: case, punctuation, apostrophes and '&' vs 'and' don't matter. */
const nameKey = (s) => String(s || '').toLowerCase().replace(/['’`]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
const initials = (name) => String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
/** "Priya Sharma" → "Priya S." for public boards. */
function shortName(name) {
  const p = String(name || '').trim().split(/\s+/);
  return p.length > 1 ? `${p[0]} ${p[p.length - 1][0]}.` : p[0];
}
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
const str = (v, max = 2000) => (v == null ? '' : String(v)).trim().slice(0, max);
const int = (v, def = 0) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : def;
};

function audit(db, actorId, action, targetType, targetId, detail, ip) {
  db.prepare('INSERT INTO audit (actor_id, action, target_type, target_id, detail, ip) VALUES (?,?,?,?,?,?)')
    .run(actorId || null, action, targetType || null, targetId || null, detail ? String(detail).slice(0, 1000) : null, ip || null);
}

module.exports = {
  TZ, ymd, today, period, addDays, daysBetween, dow, isoWeek, weekStart, daysInMonth, monthLabel, prevPeriod,
  fmtDate, fmtDateShort, fmtDateTime, timeAgo, num, inr, inrPaise, nowIso,
  vincId, token, sha256, encrypt, decrypt, nameKey, initials, shortName, clamp, str, int, audit,
};
