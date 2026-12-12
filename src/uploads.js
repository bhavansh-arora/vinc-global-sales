'use strict';
// File uploads: random names in private folders under data/uploads, type and size checks,
// and a CSRF check that runs once multer has parsed the multipart body.
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const config = require('./config');
const { token } = require('./util');
const { verifyCsrf } = require('./session');

const TYPES = {
  pdf: { exts: ['.pdf'], mimes: ['application/pdf'] },
  image: { exts: ['.jpg', '.jpeg', '.png', '.webp'], mimes: ['image/jpeg', 'image/png', 'image/webp'] },
  video: { exts: ['.mp4', '.webm'], mimes: ['video/mp4', 'video/webm'] },
  sigimage: { exts: ['.jpg', '.jpeg', '.png'], mimes: ['image/jpeg', 'image/png'] },
  office: { exts: ['.pptx', '.docx', '.xlsx'], mimes: ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'] },
};

function make(folder, kinds, maxMb) {
  const allowed = kinds.flatMap((k) => TYPES[k].exts);
  const mimes = kinds.flatMap((k) => TYPES[k].mimes);
  return multer({
    storage: multer.diskStorage({
      destination: path.join(config.uploadDir, folder),
      filename: (req, file, cb) => cb(null, token(18) + path.extname(file.originalname).toLowerCase()),
    }),
    limits: { fileSize: maxMb * 1024 * 1024, files: 4, fields: 60 },
    fileFilter: (req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      if (!allowed.includes(ext) || !mimes.includes(file.mimetype)) {
        const err = new Error(`That file type isn't allowed here. Use ${allowed.join(', ')}.`);
        err.status = 400; err.userFacing = true;
        return cb(err);
      }
      cb(null, true);
    },
  });
}

const uploaders = {
  agreement: make('agreements', ['pdf'], 20),
  vault: make('vault', ['pdf', 'image', 'video', 'office'], 200),
  kyc: make('kyc', ['pdf', 'image'], 6),
  deal: make('deals', ['pdf', 'image'], 10),
  company: make('company', ['sigimage'], 2),
};

/** Middleware chain: parse the upload(s), then check CSRF. fields: [{ name, maxCount }] or a single field name. */
function withUpload(kind, fields) {
  const up = uploaders[kind];
  const parse = typeof fields === 'string' ? up.single(fields) : up.fields(fields);
  return [
    (req, res, next) => parse(req, res, (err) => {
      if (!err) return next();
      if (err.code === 'LIMIT_FILE_SIZE') { err.status = 400; err.userFacing = true; err.message = 'That file is too large.'; }
      next(err);
    }),
    verifyCsrf,
  ];
}

/** Stored relative path, e.g. "kyc/abc.pdf". */
const rel = (file, folder) => (file ? `${folder}/${file.filename}` : null);
const abs = (relPath) => {
  const p = path.resolve(config.uploadDir, relPath || '');
  if (!p.startsWith(config.uploadDir + path.sep)) throw new Error('bad path');
  return p;
};
function remove(relPath) { if (relPath) { try { fs.unlinkSync(abs(relPath)); } catch { /* already gone */ } } }

const MIME = {
  '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.pptx': TYPES.office.mimes[0], '.docx': TYPES.office.mimes[1], '.xlsx': TYPES.office.mimes[2],
};

/** Send a private file. inline for PDFs/images/video, attachment otherwise. */
function send(res, relPath, downloadName) {
  let p;
  try { p = abs(relPath); } catch { return res.sendStatus(404); }
  if (!fs.existsSync(p)) return res.sendStatus(404);
  const ext = path.extname(p).toLowerCase();
  const inline = ['.pdf', '.png', '.jpg', '.jpeg', '.webp', '.mp4', '.webm'].includes(ext);
  res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
  res.setHeader('Cache-Control', 'private, no-store');
  const name = (downloadName || path.basename(p)).replace(/[^\w.\- ()]/g, '_');
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${name}${path.extname(name) ? '' : ext}"`);
  res.sendFile(p);
}

module.exports = { withUpload, rel, abs, remove, send };
