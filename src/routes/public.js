'use strict';
// Public pages: landing, apply, log in / out.
const express = require('express');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const db = require('../db');
const U = require('../util');
const S = require('../settings');
const P = require('../programme');

const router = express.Router();
const limiter = (max) => rateLimit({
  windowMs: 15 * 60 * 1000, limit: max, standardHeaders: 'draft-7', legacyHeaders: false,
  handler: (req, res) => res.status(429).render('public/error', { title: 'Too many attempts', code: 429, message: 'Too many attempts from your network. Please wait 15 minutes and try again.' }),
});

function landingData() {
  const visitTypes = db.prepare('SELECT * FROM visit_types WHERE active = 1 ORDER BY sort').all();
  const products = db.prepare('SELECT * FROM products WHERE active = 1 ORDER BY sort').all();
  const districts = db.prepare('SELECT id, name, state, exec_id FROM districts WHERE active = 1 ORDER BY state, name').all();
  return {
    visitTypes, products, districts,
    openDistricts: districts.filter((d) => !d.exec_id).length,
    levels: P.levels(),
    partners: db.prepare("SELECT COUNT(*) c FROM users WHERE role='exec' AND status IN ('active','exit_requested')").get().c,
  };
}

router.get('/', (req, res) => {
  if (req.user) return res.redirect(req.user.role === 'admin' ? '/admin' : '/app');
  res.render('public/landing', { title: 'Become a VINC Sales Partner', ...landingData() });
});

router.get('/apply', (req, res) => {
  if (req.user) return res.redirect('/app');
  const { districts } = landingData();
  res.render('public/apply', { title: 'Apply to join', districts, form: { ref: U.str(req.query.ref, 20) }, errors: {} });
});

router.post('/apply', limiter(20), async (req, res) => {
  const { districts } = landingData();
  const f = {
    name: U.str(req.body.name, 80), email: U.str(req.body.email, 120).toLowerCase(), phone: U.str(req.body.phone, 20),
    city: U.str(req.body.city, 60), district: U.int(req.body.district, 0), occupation: U.str(req.body.occupation, 40),
    college: U.str(req.body.college, 120), about: U.str(req.body.about, 1000), ref: U.str(req.body.ref, 20).toUpperCase(),
    adult: req.body.adult === 'on', consent: req.body.consent === 'on',
  };
  const errors = {};
  if (!S.get('applications_open')) errors.form = 'Applications are paused right now. Please check back soon.';
  if (f.name.length < 3) errors.name = 'Please enter your full name.';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email)) errors.email = 'Please enter a valid email.';
  if (!/^[+\d][\d\s-]{9,15}$/.test(f.phone)) errors.phone = 'Please enter a valid mobile number.';
  if (!f.city) errors.city = 'Which city do you live in?';
  if (!f.occupation) errors.occupation = 'Please choose one.';
  const pw = String(req.body.password || '');
  if (pw.length < 8) errors.password = 'Use at least 8 characters.';
  else if (pw !== String(req.body.password2 || '')) errors.password2 = "The passwords don't match.";
  if (!f.adult) errors.adult = 'You must be 18 or older to join.';
  if (!f.consent) errors.consent = 'Please agree so we can contact you about your application.';
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(f.email)) errors.email = 'This email already has an account. Log in instead.';
  let referrer = null;
  if (f.ref) {
    referrer = db.prepare("SELECT id FROM users WHERE vinc_id = ? AND role = 'exec' AND status IN ('onboarding','active','exit_requested')").get(f.ref);
    if (!referrer) errors.ref = "We couldn't find that referral code. Check it, or leave it empty.";
  }
  const district = f.district ? districts.find((d) => d.id === f.district) : null;
  if (Object.keys(errors).length) {
    res.status(400);
    return res.render('public/apply', { title: 'Apply to join', districts, form: f, errors });
  }
  const hash = await bcrypt.hash(pw, 11);
  const r = db.prepare(`INSERT INTO users (role, name, email, phone, password_hash, status, city, preferred_district_id, occupation, college, about, referred_by)
    VALUES ('exec',?,?,?,?, 'applied', ?,?,?,?,?,?)`).run(f.name, f.email, f.phone, hash, f.city, district ? district.id : null, f.occupation, f.college, f.about, referrer ? referrer.id : null);
  U.audit(db, r.lastInsertRowid, 'partner.applied', 'user', r.lastInsertRowid, null, req.ip);
  req.session.login(r.lastInsertRowid);
  res.redirect('/app');
});

router.get('/login', (req, res) => {
  if (req.user) return res.redirect(req.user.role === 'admin' ? '/admin' : '/app');
  res.render('public/login', { title: 'Log in', error: null, login: '', next: U.str(req.query.next, 200) });
});

router.post('/login', limiter(30), async (req, res) => {
  const login = U.str(req.body.login, 120);
  const next = U.str(req.body.next, 200);
  const user = db.prepare('SELECT * FROM users WHERE email = ? OR vinc_id = ?').get(login.toLowerCase(), login.toUpperCase());
  const ok = user && (await bcrypt.compare(String(req.body.password || ''), user.password_hash));
  if (!ok) {
    res.status(401);
    return res.render('public/login', { title: 'Log in', error: 'That email / VINC ID and password don’t match.', login, next });
  }
  req.session.login(user.id);
  db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(U.nowIso(), user.id);
  U.audit(db, user.id, 'login', 'user', user.id, null, req.ip);
  const safeNext = next.startsWith('/') && !next.startsWith('//') ? next : null;
  res.redirect(safeNext || (user.role === 'admin' ? '/admin' : '/app'));
});

router.post('/logout', (req, res) => {
  req.session.logout();
  res.redirect('/');
});

module.exports = router;
