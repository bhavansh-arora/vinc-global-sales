'use strict';
// Cookie sessions stored in SQLite, CSRF tokens and one-shot flash messages.
const db = require('./db');
const config = require('./config');
const { token } = require('./util');

const COOKIE = config.isProd ? '__Host-vs_sid' : 'vs_sid';
const TTL = config.sessionDays * 86400 * 1000;

const q = {
  get: db.prepare('SELECT * FROM sessions WHERE sid = ?'),
  put: db.prepare('INSERT INTO sessions (sid, user_id, data, expires) VALUES (?,?,?,?) ON CONFLICT(sid) DO UPDATE SET user_id=excluded.user_id, data=excluded.data, expires=excluded.expires'),
  del: db.prepare('DELETE FROM sessions WHERE sid = ?'),
  delUser: db.prepare('DELETE FROM sessions WHERE user_id = ? AND sid != ?'),
  delUserAll: db.prepare('DELETE FROM sessions WHERE user_id = ?'),
  gc: db.prepare('DELETE FROM sessions WHERE expires < ?'),
};
setInterval(() => q.gc.run(Date.now()), 3600 * 1000).unref();

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function setCookie(res, sid, maxAgeMs) {
  const parts = [`${COOKIE}=${sid}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${Math.floor(maxAgeMs / 1000)}`];
  if (config.isProd) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}

function middleware(req, res, next) {
  const sid = parseCookies(req.headers.cookie)[COOKIE];
  let row = sid ? q.get.get(sid) : null;
  if (row && row.expires < Date.now()) { q.del.run(sid); row = null; }
  const s = row ? { sid: row.sid, userId: row.user_id, data: JSON.parse(row.data || '{}') } : { sid: null, userId: null, data: {} };
  const before = row ? row.data : null;

  req.session = {
    get userId() { return s.userId; },
    get data() { return s.data; },
    /** Start a fresh session id for a user (on log-in), dropping the old one. */
    login(userId) {
      if (s.sid) q.del.run(s.sid);
      s.sid = token(32); s.userId = userId; s.data = { csrf: token(24) };
    },
    logout() { if (s.sid) q.del.run(s.sid); s.sid = null; s.userId = null; s.data = {}; setCookie(res, '', 0); },
    /** Log out every other device of this user. */
    dropOthers() { if (s.userId) q.delUser.run(s.userId, s.sid || ''); },
    ensure() { if (!s.sid) { s.sid = token(32); s.data = { csrf: token(24), ...s.data }; } },
  };

  // CSRF token: created lazily so anonymous GETs of public pages don't create sessions.
  req.csrfToken = () => {
    req.session.ensure();
    if (!s.data.csrf) s.data.csrf = token(24);
    return s.data.csrf;
  };
  // Flash messages: set now, shown on the next page.
  req.flash = (type, msg) => { req.session.ensure(); (s.data.flash = s.data.flash || []).push({ type, msg }); };
  res.locals.takeFlash = () => { const f = s.data.flash || []; delete s.data.flash; return f; };

  const save = () => {
    if (!s.sid) return;
    const data = JSON.stringify(s.data);
    if (data === before && row && row.sid === s.sid && row.expires - Date.now() > TTL / 2) return;
    q.put.run(s.sid, s.userId, data, Date.now() + TTL);
  };
  // Persist just before headers go out, so the cookie and the stored row always agree.
  const writeHead = res.writeHead;
  res.writeHead = function (...args) {
    try {
      save();
      if (s.sid && (!row || row.sid !== s.sid || row.expires - Date.now() <= TTL / 2)) setCookie(res, s.sid, TTL);
    } catch (e) { console.error('session save failed', e); }
    return writeHead.apply(this, args);
  };
  next();
}

/** Reject state-changing requests without the session's CSRF token. */
function verifyCsrf(req, res, next) {
  const sent = (req.body && req.body._csrf) || req.get('x-csrf-token');
  const want = req.session.data.csrf;
  if (!want || !sent || sent !== want) {
    for (const f of [].concat(req.file || [], ...Object.values(req.files || {}))) {
      try { require('fs').unlinkSync(f.path); } catch { /* ignore */ }
    }
    res.status(403);
    return res.render('public/error', { title: 'Session expired', code: 403, message: 'This form expired or was opened in another session. Go back, refresh the page and try again.' });
  }
  next();
}

function dropUserSessions(userId) { q.delUserAll.run(userId); }

module.exports = { middleware, verifyCsrf, dropUserSessions };
