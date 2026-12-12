'use strict';
// Each test file runs in its own process with its own throwaway data folder.
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'vinc-sales-test-'));
process.env.NODE_ENV = 'test';
process.on('exit', () => fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }));

/** Start the app on a random port. */
async function start() {
  const app = require('../server');
  await app.ready;
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      resolve({ base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) });
    });
  });
}

/** A tiny browser: keeps cookies, never follows redirects, and finds CSRF tokens in pages. */
function client(base) {
  const jar = new Map();
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const keep = (res) => {
    for (const c of res.headers.getSetCookie()) {
      const [kv] = c.split(';');
      const i = kv.indexOf('=');
      jar.set(kv.slice(0, i), kv.slice(i + 1));
    }
    return res;
  };
  const c = {
    async get(p) { return keep(await fetch(base + p, { headers: { cookie: cookie() }, redirect: 'manual' })); },
    async html(p) { return (await c.get(p)).text(); },
    async token(p) {
      const m = (await c.html(p)).match(/name="_csrf" value="([^"]+)"/);
      if (!m) throw new Error(`No CSRF token on ${p}`);
      return m[1];
    },
    async post(p, fields, { from = p, csrf = true } = {}) {
      const body = new URLSearchParams();
      if (csrf) body.append('_csrf', await c.token(from));
      for (const [k, v] of Object.entries(fields)) for (const x of [].concat(v)) body.append(k, x);
      return keep(await fetch(base + p, { method: 'POST', body, headers: { cookie: cookie(), referer: base + from }, redirect: 'manual' }));
    },
    async upload(p, fields, files, { from = p } = {}) {
      const fd = new FormData();
      fd.append('_csrf', await c.token(from));
      for (const [k, v] of Object.entries(fields)) fd.append(k, v);
      for (const [k, { buf, name, type }] of Object.entries(files)) fd.append(k, new Blob([buf], { type }), name);
      return keep(await fetch(base + p, { method: 'POST', body: fd, headers: { cookie: cookie(), referer: base + from }, redirect: 'manual' }));
    },
    async login(login, password) {
      const res = await c.post('/login', { login, password });
      if (res.status !== 302) throw new Error(`Login failed for ${login}: ${res.status}`);
      return res;
    },
  };
  return c;
}

module.exports = { start, client };
