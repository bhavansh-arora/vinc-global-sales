'use strict';
// Request helpers shared by the routes: the signed-in user, role guards, view locals, markdown.
const db = require('./db');
const U = require('./util');
const S = require('./settings');
const P = require('./programme');
const { icon } = require('./icons');
const { verifyCsrf } = require('./session');

function loadUser(req, res, next) {
  const id = req.session.userId;
  req.user = id ? db.prepare('SELECT * FROM users WHERE id = ?').get(id) : null;
  if (id && !req.user) req.session.logout();
  next();
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** A small, safe markdown subset for training articles: ## headings, lists, **bold**, *italic*, paragraphs. */
function markdown(src) {
  const inline = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\*(.+?)\*/g, '<em>$1</em>');
  const out = [];
  let list = null;
  const close = () => { if (list) { out.push(`</${list}>`); list = null; } };
  for (const raw of String(src || '').split(/\r?\n/)) {
    const line = raw.trimEnd();
    let m;
    if (!line.trim()) { close(); continue; }
    if ((m = line.match(/^(#{2,3})\s+(.*)$/))) { close(); out.push(`<h${m[1].length + 1}>${inline(m[2])}</h${m[1].length + 1}>`); continue; }
    if ((m = line.match(/^\s*[-*]\s+(.*)$/))) { if (list !== 'ul') { close(); out.push('<ul>'); list = 'ul'; } out.push(`<li>${inline(m[1])}</li>`); continue; }
    if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) { if (list !== 'ol') { close(); out.push('<ol>'); list = 'ol'; } out.push(`<li>${inline(m[1])}</li>`); continue; }
    close();
    out.push(`<p>${inline(line)}</p>`);
  }
  close();
  return out.join('\n');
}

function locals(req, res, next) {
  res.locals.user = req.user;
  res.locals.U = U;
  res.locals.icon = icon;
  res.locals.esc = esc;
  res.locals.md = markdown;
  res.locals.settings = S.all();
  res.locals.path = req.path;
  res.locals.csrf = () => req.csrfToken();
  res.locals.csrfField = () => `<input type="hidden" name="_csrf" value="${esc(req.csrfToken())}">`;
  res.locals.STAGES = P.STAGES;
  res.locals.STATUS_LABELS = P.STATUS_LABELS;
  res.locals.KIND_LABELS = P.KIND_LABELS;
  res.locals.query = req.query;
  res.locals.stageChip = (stage) => {
    const label = (P.STAGES.find(([k]) => k === stage) || [stage, stage])[1];
    const cls = { contacted: 'teal', demo: 'plum', proposal: 'warn', won: 'ok', lost: 'bad' }[stage] || '';
    return `<span class="chip ${cls}">${esc(label)}</span>`;
  };
  res.locals.statusChip = (status, labels) => {
    const cls = {
      active: 'ok', verified: 'ok', paid: 'ok', confirmed: 'ok', cleared: 'ok', approved: 'teal', onboarding: 'teal', applied: 'warn', submitted: 'warn', requested: 'warn',
      exit_requested: 'plum', rejected: 'bad', suspended: 'bad', void: 'bad', exited: '', withdrawn: '',
    }[status] || '';
    const label = (labels || P.STATUS_LABELS)[status] || String(status || '').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
    return `<span class="chip ${cls}"><span class="dot"></span>${esc(label)}</span>`;
  };
  next();
}

function requireLogin(req, res, next) {
  if (!req.user) {
    if (req.method === 'GET') req.flash('info', 'Please log in to continue.');
    return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
  }
  next();
}
function requireAdmin(req, res, next) {
  if (!req.user) return requireLogin(req, res, next);
  if (req.user.role !== 'admin') return res.status(403).render('public/error', { title: 'Admins only', code: 403, message: 'This page is for VINC admins.' });
  next();
}
function requireExec(req, res, next) {
  if (!req.user) return requireLogin(req, res, next);
  if (req.user.role !== 'exec') return res.redirect('/admin');
  next();
}

/** Check CSRF on urlencoded POSTs. Multipart routes check it after parsing (see uploads.withUpload). */
function csrfForForms(req, res, next) {
  if (req.method !== 'POST' || req.is('multipart/form-data')) return next();
  return verifyCsrf(req, res, next);
}

/** Wrap an async route so errors reach the error handler (Express 5 does this too; kept explicit). */
const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/** Sidebar counts for admins. */
function adminBadges() {
  const c = (sql) => db.prepare(sql).get().c;
  return {
    applications: c("SELECT COUNT(*) c FROM users WHERE role='exec' AND status='applied'"),
    deals: c("SELECT COUNT(*) c FROM deals WHERE status='submitted'"),
    payouts: c("SELECT COUNT(*) c FROM payouts WHERE status IN ('requested','approved')"),
    kyc: c("SELECT COUNT(*) c FROM kyc WHERE status='submitted'"),
    exits: c("SELECT COUNT(*) c FROM exits WHERE status='requested'"),
  };
}

module.exports = { loadUser, locals, requireLogin, requireAdmin, requireExec, csrfForForms, ah, esc, markdown, adminBadges };
