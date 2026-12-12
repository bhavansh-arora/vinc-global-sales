'use strict';
// Document vault: reference material the admin publishes for partners to read (brochures, proposals,
// price lists, policies, pitch decks). Unlike training modules there is no quiz; the admin sees who opened what.
// Documents marked "sendable" can be attached when a partner emails a school.
const fs = require('fs');
const path = require('path');
const express = require('express');
const db = require('../db');
const U = require('../util');
const up = require('../uploads');

const CATEGORIES = ['Brochures', 'Proposals', 'Pitch decks', 'Price lists', 'Case studies', 'Training guides', 'Policies', 'Forms'];
const WORKING = "('onboarding','active','exit_requested')";

/** Published documents with this partner's open status, pinned first, then by category and title. */
function forPartner(userId) {
  return db.prepare(`SELECT d.*, v.first_at, v.last_at FROM documents d
    LEFT JOIN document_views v ON v.document_id = d.id AND v.user_id = ?
    WHERE d.active = 1 ORDER BY d.pinned DESC, COALESCE(d.category, 'zz'), d.title COLLATE NOCASE`).all(userId);
}
const unread = (userId) => db.prepare(`SELECT COUNT(*) c FROM documents d WHERE d.active = 1
  AND NOT EXISTS (SELECT 1 FROM document_views v WHERE v.document_id = d.id AND v.user_id = ?)`).get(userId).c;
/** Published documents a partner may attach to a school email. */
const sendable = () => db.prepare("SELECT * FROM documents WHERE active = 1 AND sendable = 1 AND file IS NOT NULL ORDER BY pinned DESC, title COLLATE NOCASE").all();

function recordView(userId, docId) {
  const now = U.nowIso();
  db.prepare(`INSERT INTO document_views (user_id, document_id, first_at, last_at) VALUES (?,?,?,?)
    ON CONFLICT(user_id, document_id) DO UPDATE SET last_at = excluded.last_at, opens = opens + 1`).run(userId, docId, now, now);
}

const kindOf = (d) => {
  if (!d.file) return 'link';
  const ext = path.extname(d.file).toLowerCase();
  if (ext === '.pdf') return 'pdf';
  if (['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) return 'image';
  if (['.mp4', '.webm'].includes(ext)) return 'video';
  return { '.pptx': 'slides', '.docx': 'document', '.xlsx': 'spreadsheet' }[ext] || 'file';
};
const sizeLabel = (n) => (!n ? '' : n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/* ---------------- Admin ---------------- */

const admin = express.Router();
const FILE = [{ name: 'file', maxCount: 1 }];

admin.get('/documents', (req, res) => {
  const partners = db.prepare(`SELECT COUNT(*) c FROM users WHERE role = 'exec' AND status IN ${WORKING}`).get().c;
  const docs = db.prepare(`SELECT d.*, (SELECT COUNT(*) FROM document_views v JOIN users u ON u.id = v.user_id
      WHERE v.document_id = d.id AND u.status IN ${WORKING}) AS readers
    FROM documents d ORDER BY d.active DESC, d.pinned DESC, COALESCE(d.category, 'zz'), d.title COLLATE NOCASE`).all();
  const cats = [...new Set(CATEGORIES.concat(docs.map((d) => d.category).filter(Boolean)))];
  const edit = req.query.edit ? docs.find((d) => d.id === U.int(req.query.edit)) : null;
  res.render('admin/documents', { title: 'Document vault', docs, partners, cats, edit, kindOf, sizeLabel });
});

admin.get('/documents/:id/readers', (req, res) => {
  const d = db.prepare('SELECT * FROM documents WHERE id = ?').get(U.int(req.params.id));
  if (!d) return res.redirect('/admin/documents');
  const rows = db.prepare(`SELECT u.id, u.name, u.vinc_id, u.status, v.first_at, v.last_at, v.opens FROM users u
    LEFT JOIN document_views v ON v.user_id = u.id AND v.document_id = ?
    WHERE u.role = 'exec' AND u.status IN ${WORKING} ORDER BY v.first_at IS NULL, v.first_at DESC, u.name`).all(d.id);
  res.render('admin/document-readers', { title: d.title, d, rows });
});

function saveDocument(req, res, existing) {
  const b = req.body;
  const file = (req.files || {}).file?.[0];
  const drop = () => { if (file) fs.rmSync(file.path, { force: true }); };
  const back = existing ? `/admin/documents?edit=${existing.id}#edit` : '/admin/documents#add';
  const d = {
    title: U.str(b.title, 140), description: U.str(b.description, 1000) || null, category: U.str(b.category, 60) || null,
    url: U.str(b.url, 500) || null, sendable: b.sendable === 'on' ? 1 : 0, pinned: b.pinned === 'on' ? 1 : 0, active: b.active === 'on' ? 1 : 0,
  };
  const errs = [];
  if (d.title.length < 3) errs.push('Give the document a title.');
  if (!file && !(existing && existing.file) && !d.url) errs.push('Upload a file or add a link.');
  if (d.url && !/^https:\/\/\S+$/.test(d.url)) errs.push('Links must start with https://');
  if (d.sendable && !file && !(existing && existing.file)) errs.push('Only uploaded files can be emailed to schools.');
  if (errs.length) { drop(); req.flash('bad', errs.join(' ')); return res.redirect(back); }
  const now = U.nowIso();
  if (file) {
    d.file = up.rel(file, 'vault');
    d.file_name = U.str(file.originalname, 140);
    d.size = file.size;
    if (existing && existing.file) up.remove(existing.file);
  } else if (existing) {
    Object.assign(d, { file: existing.file, file_name: existing.file_name, size: existing.size });
    if (b.remove_file === 'on' && d.url) { up.remove(existing.file); Object.assign(d, { file: null, file_name: null, size: null, sendable: 0 }); }
  } else Object.assign(d, { file: null, file_name: null, size: null });
  if (existing) {
    db.prepare(`UPDATE documents SET title=@title, description=@description, category=@category, file=@file, file_name=@file_name, size=@size,
      url=@url, sendable=@sendable, pinned=@pinned, active=@active, updated_at=@now WHERE id=@id`).run({ ...d, now, id: existing.id });
    U.audit(db, req.user.id, 'document.edited', 'document', existing.id, d.title, req.ip);
    req.flash('ok', `${d.title} saved.`);
  } else {
    const id = db.prepare(`INSERT INTO documents (title, description, category, file, file_name, size, url, sendable, pinned, active, created_by, created_at, updated_at)
      VALUES (@title, @description, @category, @file, @file_name, @size, @url, @sendable, @pinned, @active, @by, @now, @now)`).run({ ...d, by: req.user.id, now }).lastInsertRowid;
    U.audit(db, req.user.id, 'document.added', 'document', id, d.title, req.ip);
    req.flash('ok', d.active ? `${d.title} is published in the partners' document vault.` : `${d.title} saved as a draft.`);
  }
  res.redirect('/admin/documents');
}

admin.post('/documents', up.withUpload('vault', FILE), (req, res) => saveDocument(req, res, null));
admin.post('/documents/:id', up.withUpload('vault', FILE), (req, res) => {
  const d = db.prepare('SELECT * FROM documents WHERE id = ?').get(U.int(req.params.id));
  if (!d) return res.redirect('/admin/documents');
  if (req.body.action === 'toggle') {
    db.prepare('UPDATE documents SET active = ?, updated_at = ? WHERE id = ?').run(d.active ? 0 : 1, U.nowIso(), d.id);
    U.audit(db, req.user.id, d.active ? 'document.unpublished' : 'document.published', 'document', d.id, d.title, req.ip);
    req.flash('ok', d.active ? `${d.title} is hidden from partners.` : `${d.title} is published.`);
    return res.redirect('/admin/documents');
  }
  if (req.body.action === 'delete') {
    const used = db.prepare("SELECT 1 FROM school_emails WHERE attachments LIKE ?").get(`%"id":${d.id},%`);
    db.prepare('DELETE FROM documents WHERE id = ?').run(d.id);
    if (!used) up.remove(d.file);
    U.audit(db, req.user.id, 'document.deleted', 'document', d.id, d.title, req.ip);
    req.flash('ok', `${d.title} deleted.`);
    return res.redirect('/admin/documents');
  }
  saveDocument(req, res, d);
});

/* ---------------- Partner ---------------- */

const exec = express.Router();

exec.get('/documents', (req, res) => {
  const docs = forPartner(req.user.id);
  const groups = [];
  const pinned = docs.filter((d) => d.pinned);
  if (pinned.length) groups.push({ name: 'Start here', docs: pinned });
  for (const d of docs.filter((x) => !x.pinned)) {
    const name = d.category || 'Other';
    let g = groups.find((x) => x.name === name);
    if (!g) { g = { name, docs: [] }; groups.push(g); }
    g.docs.push(d);
  }
  res.render('exec/documents', { title: 'Document vault', groups, total: docs.length, unread: docs.filter((d) => !d.first_at).length, kindOf, sizeLabel });
});

// A linked document: record the open, then go to the link.
exec.get('/documents/:id/open', (req, res) => {
  const d = db.prepare('SELECT * FROM documents WHERE id = ? AND active = 1').get(U.int(req.params.id));
  if (!d) return res.redirect('/app/documents');
  recordView(req.user.id, d.id);
  if (d.file) return res.redirect(`/files/doc/${d.id}`);
  res.redirect(d.url);
});

module.exports = { admin, exec, forPartner, unread, sendable, recordView, kindOf, sizeLabel, CATEGORIES };
