'use strict';
// Versioned URLs for files under public/: /static/css/site.css?v=3f9a1c2b.
// The version is a hash of the file, so a browser holding last week's copy fetches the new
// one as soon as the file changes, while unchanged files stay cached for a long time.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');

const PUBLIC = path.join(__dirname, '..', 'public');
const cache = new Map();

function version(rel) {
  const file = path.join(PUBLIC, rel);
  if (!file.startsWith(PUBLIC + path.sep)) return '';
  try {
    if (config.isProd && cache.has(rel)) return cache.get(rel);
    const v = crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex').slice(0, 10);
    if (config.isProd) cache.set(rel, v);
    return v;
  } catch {
    return '';
  }
}

/** asset('js/app.js') → '/static/js/app.js?v=<hash>' */
function asset(rel) {
  rel = String(rel).replace(/^\/?(static\/)?/, '');
  const v = version(rel);
  return `/static/${rel}${v ? `?v=${v}` : ''}`;
}

module.exports = { asset };
