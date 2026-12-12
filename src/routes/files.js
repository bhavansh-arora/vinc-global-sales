'use strict';
// Private files. Every download checks who is asking.
const express = require('express');
const db = require('../db');
const up = require('../uploads');
const { requireLogin } = require('../web');

const router = express.Router();
router.use(requireLogin);

const isAdmin = (req) => req.user.role === 'admin';
const deny = (res) => res.status(404).render('public/error', { title: 'Not found', code: 404, message: "That file isn't available to you." });
const slug = (s) => String(s || 'file').replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);

// Training vault: any approved partner (not applicants) and admins.
router.get('/vault/:id', (req, res) => {
  if (!isAdmin(req) && ['applied', 'rejected'].includes(req.user.status)) return deny(res);
  const m = db.prepare('SELECT * FROM modules WHERE id = ?').get(req.params.id);
  if (!m || !m.file || (!m.active && !isAdmin(req))) return deny(res);
  if (!isAdmin(req)) {
    db.prepare(`INSERT INTO progress (user_id, module_id, opened_at) VALUES (?,?,strftime('%Y-%m-%dT%H:%M:%SZ','now'))
      ON CONFLICT(user_id, module_id) DO UPDATE SET opened_at = COALESCE(opened_at, excluded.opened_at)`).run(req.user.id, m.id);
  }
  up.send(res, m.file, m.file_name || slug(m.title));
});

// Document vault: partners past the application (not blocked), and admins. Drafts only for admins.
router.get('/doc/:id', (req, res) => {
  if (!isAdmin(req) && ['applied', 'rejected', 'suspended', 'exited'].includes(req.user.status)) return deny(res);
  const d = db.prepare('SELECT * FROM documents WHERE id = ?').get(req.params.id);
  if (!d || !d.file || (!d.active && !isAdmin(req))) return deny(res);
  if (!isAdmin(req)) require('./documents').recordView(req.user.id, d.id);
  up.send(res, d.file, d.file_name || slug(d.title));
});

// The agreement to sign: approved partners and admins.
router.get('/agreement/:id', (req, res) => {
  if (!isAdmin(req) && ['applied', 'rejected'].includes(req.user.status)) return deny(res);
  const a = db.prepare('SELECT * FROM agreements WHERE id = ?').get(req.params.id);
  if (!a) return deny(res);
  if (!isAdmin(req) && !a.active && !db.prepare('SELECT 1 FROM signatures WHERE user_id = ? AND agreement_id = ?').get(req.user.id, a.id)) return deny(res);
  up.send(res, a.file, `${slug(a.title)}-v${a.version}.pdf`);
});

// A signed copy: the signer and admins.
router.get('/signed/:id', (req, res) => {
  const s = db.prepare('SELECT s.*, a.title, a.version, u.vinc_id FROM signatures s JOIN agreements a ON a.id = s.agreement_id JOIN users u ON u.id = s.user_id WHERE s.id = ?').get(req.params.id);
  if (!s || !s.signed_file || (!isAdmin(req) && s.user_id !== req.user.id)) return deny(res);
  up.send(res, s.signed_file, `${slug(s.title)}-v${s.version}-signed-${s.vinc_id}.pdf`);
});

// VINC's countersignature image: admins only.
router.get('/company-signature', (req, res) => {
  if (!isAdmin(req)) return deny(res);
  const f = require('../agreement').companySigner().file;
  if (!f) return deny(res);
  up.send(res, f, 'vinc-signature' + (/\.jpe?g$/i.test(f) ? '.jpg' : '.png'));
});

router.get('/signature/:id', (req, res) => {
  const s = db.prepare('SELECT * FROM signatures WHERE id = ?').get(req.params.id);
  if (!s || (!isAdmin(req) && s.user_id !== req.user.id)) return deny(res);
  up.send(res, s.sig_file, 'signature.png');
});

// A proposal PDF emailed to a school: the partner who sent it and admins.
router.get('/proposal/:id', (req, res) => {
  const e = db.prepare('SELECT * FROM school_emails WHERE id = ?').get(req.params.id);
  if (!e || !e.proposal_file || (!isAdmin(req) && e.user_id !== req.user.id)) return deny(res);
  up.send(res, e.proposal_file, `proposal-${e.id}.pdf`);
});

// KYC documents: the owner and admins.
router.get('/kyc/:userId/:which', (req, res) => {
  const uid = Number(req.params.userId);
  if (!isAdmin(req) && uid !== req.user.id) return deny(res);
  const k = db.prepare('SELECT * FROM kyc WHERE user_id = ?').get(uid);
  const col = { pan: 'pan_file', id: 'id_file', bank: 'bank_file' }[req.params.which];
  if (!k || !col || !k[col]) return deny(res);
  up.send(res, k[col], `kyc-${req.params.which}-${uid}`);
});

// Deal proof (PO / invoice): the partner who logged it and admins.
router.get('/deal/:id', (req, res) => {
  const d = db.prepare('SELECT * FROM deals WHERE id = ?').get(req.params.id);
  if (!d || !d.proof_file || (!isAdmin(req) && d.user_id !== req.user.id)) return deny(res);
  up.send(res, d.proof_file, `deal-${d.id}-proof`);
});

module.exports = router;
