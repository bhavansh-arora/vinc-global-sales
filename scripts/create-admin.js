'use strict';
// Create (or reset the password of) an admin account.
//   npm run create-admin -- --email you@example.com --name "Your Name"
//   npm run create-admin -- --email you@example.com --id admin   (also log in as "admin")
//   npm run create-admin -- --id admin                          (the only admin, or the one already called "admin")
// The password is asked for on the terminal, or read from ADMIN_PASSWORD.
const bcrypt = require('bcryptjs');
const db = require('../src/db');
const U = require('../src/util');

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// A login ID is a short name such as "admin". It is stored upper-case, as VINC IDs are, and
// the login form accepts it in any case. VG- is kept for the IDs the portal issues.
const LOGIN_ID = /^[A-Za-z][A-Za-z0-9._-]{2,29}$/;

function checkLoginId(loginId, userId) {
  const id = String(loginId).trim().toUpperCase();
  if (!LOGIN_ID.test(id) || id.startsWith('VG-')) throw new Error('Use 3 to 30 letters or digits for the login ID, starting with a letter (not VG-).');
  const other = db.prepare('SELECT id FROM users WHERE vinc_id = ? AND id != ?').get(id, userId || 0);
  if (other) throw new Error(`The login ID ${id.toLowerCase()} is already in use.`);
  return id;
}

/** The admin a bare --id refers to: the one already using that login ID, or else the only admin. */
function adminForId(loginId) {
  const byId = db.prepare("SELECT * FROM users WHERE vinc_id = ? AND role = 'admin'").get(String(loginId).trim().toUpperCase());
  if (byId) return byId;
  const admins = db.prepare("SELECT * FROM users WHERE role = 'admin'").all();
  return admins.length === 1 ? admins[0] : null;
}

/** Create an admin, or reset an existing admin's password. Optionally give them a short login ID. Returns the user id. */
function createAdmin(email, password, name = 'VINC Admin', { loginId } = {}) {
  email = String(email || '').trim().toLowerCase();
  if (!EMAIL.test(email)) throw new Error('Enter a valid email address.');
  if (String(password || '').length < 10) throw new Error('Use a password of at least 10 characters.');
  const existing = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (existing && existing.role !== 'admin') throw new Error('That email belongs to a sales partner account.');
  const id = loginId ? checkLoginId(loginId, existing && existing.id) : null;
  const hash = bcrypt.hashSync(String(password), 11);
  return db.tx(() => {
    if (existing) {
      db.prepare("UPDATE users SET password_hash = ?, status = 'active', vinc_id = COALESCE(?, vinc_id) WHERE id = ?").run(hash, id, existing.id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(existing.id);
      U.audit(db, null, 'admin.password_reset_cli', 'user', existing.id, id ? `${email} · login ID ${id}` : email);
      return existing.id;
    }
    const r = db.prepare("INSERT INTO users (role, name, email, password_hash, status, vinc_id) VALUES ('admin',?,?,?,'active',?)")
      .run(String(name).trim() || 'VINC Admin', email, hash, id || U.vincId('VG-ADM'));
    U.audit(db, null, 'admin.created_cli', 'user', r.lastInsertRowid, id ? `${email} · login ID ${id}` : email);
    return r.lastInsertRowid;
  });
}

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
}

/** Read a line from the terminal without echoing it. */
function askHidden(question) {
  return new Promise((resolve) => {
    const { stdin, stdout } = process;
    if (!stdin.isTTY) {
      let buf = '';
      stdin.setEncoding('utf8');
      stdin.on('data', (c) => { buf += c; });
      stdin.on('end', () => resolve(buf.split('\n')[0]));
      return;
    }
    stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    // A paste (or fast typing) arrives as one chunk that can include the Enter, so go through
    // it character by character.
    // Terminal escape sequences (arrow keys, or the markers some terminals wrap around a paste)
    // are skipped, so they never end up inside the password.
    let esc = 0; // 0 = normal, 1 = after ESC, 2 = inside ESC [ … sequence
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (esc === 1) { esc = ch === '[' || ch === 'O' ? 2 : 0; continue; }
        if (esc === 2) { if (ch >= '@' && ch <= '~') esc = 0; continue; }
        if (ch === '\u001b') { esc = 1; continue; }
        if (ch === '\r' || ch === '\n' || ch === '\u0004') {
          stdin.setRawMode(false); stdin.pause(); stdin.off('data', onData); stdout.write('\n'); resolve(value);
          return;
        } else if (ch === '\u0003') {
          stdout.write('\n'); process.exit(130);
        } else if (ch === '\u007f' || ch === '\b') {
          value = value.slice(0, -1);
        } else if (ch >= ' ') {
          value += ch;
        }
      }
    };
    stdin.on('data', onData);
  });
}

/** Print every admin account and the names it can log in with. */
function listAdmins() {
  const rows = db.prepare("SELECT id, name, email, vinc_id, status, last_login_at FROM users WHERE role = 'admin' ORDER BY id").all();
  if (!rows.length) { console.log('There are no admin accounts yet.'); return; }
  console.log(`${rows.length} admin account${rows.length === 1 ? '' : 's'}:`);
  for (const r of rows) {
    const short = r.vinc_id && !r.vinc_id.startsWith('VG-') ? r.vinc_id.toLowerCase() : null;
    console.log(`  ${r.email}  ·  log in with: ${r.email}${short ? ` or "${short}"` : ''}${r.vinc_id && !short ? ` or ${r.vinc_id}` : ''}  ·  ${r.status}  ·  last login: ${r.last_login_at || 'never'}`);
  }
}

/** Ask for a login and password and say whether the site would accept them, exactly as /login does. */
async function checkLogin() {
  process.stdout.write('Email or login ID: ');
  const login = (await askLine()).trim();
  const password = await askHidden('Password: ');
  const user = db.prepare('SELECT * FROM users WHERE email = ? OR vinc_id = ?').get(login.toLowerCase(), login.toUpperCase());
  if (!user) { console.log(`No account uses "${login}". Run --list to see the admin logins.`); process.exit(1); }
  if (!bcrypt.compareSync(password, user.password_hash)) {
    console.log(`"${login}" is ${user.email}, but that password doesn't match (you typed ${password.length} characters). Set it again with --email ${user.email}.`);
    process.exit(1);
  }
  console.log(`OK: "${login}" and that password log in as ${user.email} (${user.role}${user.status !== 'active' ? `, status ${user.status}` : ''}).`);
}

function askLine() {
  return new Promise((resolve) => {
    process.stdin.resume();
    process.stdin.setEncoding('utf8');
    process.stdin.once('data', (d) => { process.stdin.pause(); resolve(String(d).split(/\r?\n/)[0]); });
  });
}

async function main() {
  if (process.argv.includes('--list')) return listAdmins();
  if (process.argv.includes('--check')) return checkLogin();
  let email = arg('email');
  const name = arg('name') || 'VINC Admin';
  const loginId = arg('id');
  if (!email && loginId) {
    const a = adminForId(loginId);
    if (!a) {
      console.error('There is more than one admin (or none). Add --email to say which account gets this login ID.');
      process.exit(1);
    }
    email = a.email;
  }
  if (!email) {
    console.log('Usage: npm run create-admin -- --email you@example.com [--name "Your Name"] [--id admin]');
    console.log('       npm run create-admin -- --list      (show admin accounts and their logins)');
    console.log('       npm run create-admin -- --check     (test a login and password)');
    process.exit(1);
  }
  if (loginId) {
    try { checkLoginId(loginId, (db.prepare('SELECT id FROM users WHERE email = ?').get(String(email).toLowerCase()) || {}).id); } catch (e) { console.error(e.message); process.exit(1); }
    console.log(`Setting the password for ${String(email).toLowerCase()}, who will also log in as "${String(loginId).trim().toLowerCase()}".`);
  }
  let password = process.env.ADMIN_PASSWORD;
  if (!password) {
    for (let tries = 1; ; tries++) {
      password = await askHidden('Password (at least 10 characters): ');
      if (password.length < 10) {
        console.error(`That was ${password.length} characters. Use at least 10.`);
      } else if (password !== await askHidden('Repeat the password: ')) {
        console.error('The two passwords were different.');
      } else break;
      if (tries === 3) process.exit(1);
    }
  }
  try {
    const existed = !!db.prepare('SELECT 1 FROM users WHERE email = ?').get(String(email).toLowerCase());
    createAdmin(email, password, name, { loginId });
    const how = loginId ? ` Log in at /login with "${String(loginId).trim().toLowerCase()}" or the email.` : ' Log in at /login.';
    console.log((existed ? `Password reset for ${String(email).toLowerCase()}.` : `Admin ${String(email).toLowerCase()} created.`) + how);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}

if (require.main === module) main();

module.exports = { createAdmin };
