'use strict';
// Create (or reset the password of) an admin account.
//   npm run create-admin -- --email you@example.com --name "Your Name"
// The password is asked for on the terminal, or read from ADMIN_PASSWORD.
const bcrypt = require('bcryptjs');
const db = require('../src/db');
const U = require('../src/util');

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Create an admin, or reset an existing admin's password. Returns the user id. */
function createAdmin(email, password, name = 'VINC Admin') {
  email = String(email || '').trim().toLowerCase();
  if (!EMAIL.test(email)) throw new Error('Enter a valid email address.');
  if (String(password || '').length < 10) throw new Error('Use a password of at least 10 characters.');
  const hash = bcrypt.hashSync(String(password), 11);
  const existing = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (existing) {
    if (existing.role !== 'admin') throw new Error('That email belongs to a sales partner account.');
    db.prepare("UPDATE users SET password_hash = ?, status = 'active' WHERE id = ?").run(hash, existing.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(existing.id);
    U.audit(db, null, 'admin.password_reset_cli', 'user', existing.id, email);
    return existing.id;
  }
  const r = db.prepare("INSERT INTO users (role, name, email, password_hash, status, vinc_id) VALUES ('admin',?,?,?,'active',?)")
    .run(String(name).trim() || 'VINC Admin', email, hash, U.vincId('VG-ADM'));
  U.audit(db, null, 'admin.created_cli', 'user', r.lastInsertRowid, email);
  return r.lastInsertRowid;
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
    const onData = (chunk) => {
      for (const ch of chunk) {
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

async function main() {
  const email = arg('email');
  const name = arg('name') || 'VINC Admin';
  if (!email) {
    console.log('Usage: npm run create-admin -- --email you@example.com [--name "Your Name"]');
    process.exit(1);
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
    createAdmin(email, password, name);
    console.log(existed ? `Password reset for ${email}.` : `Admin ${email} created. Log in at /login.`);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}

if (require.main === module) main();

module.exports = { createAdmin };
