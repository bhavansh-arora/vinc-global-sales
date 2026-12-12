#!/usr/bin/env node
'use strict';
// Check the mailbox settings in the environment: log in to SMTP (and IMAP, if set) without sending.
//   node scripts/mail-check.js              # log in only
//   node scripts/mail-check.js --send you@example.com   # also send a test email
const mail = require('../src/mail');

(async () => {
  const st = mail.status();
  if (!st.configured) { console.error('Email is not set up: SMTP_HOST, SMTP_USER and SMTP_PASS are needed.'); process.exit(1); }
  let failed = false;
  try {
    await mail.verify();
    console.log(`  ✓ SMTP login works: ${st.user} at ${st.host}:${st.port}`);
  } catch (err) {
    failed = true;
    console.error(`  ✗ SMTP login failed (${st.host}:${st.port}): ${err.message}`);
  }
  if (process.env.IMAP_HOST) {
    const { ImapFlow } = require('imapflow');
    const c = new ImapFlow({ host: process.env.IMAP_HOST, port: Number(process.env.IMAP_PORT || 993), secure: true, auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }, logger: false });
    try {
      await c.connect();
      const sent = (await c.list()).find((b) => b.specialUse === '\\Sent');
      console.log(`  ✓ IMAP login works: copies go to "${sent ? sent.path : 'Sent'}"`);
      await c.logout();
    } catch (err) {
      console.error(`  ! IMAP login failed (${process.env.IMAP_HOST}): ${err.message}. Emails still send; copies won't be filed in Sent.`);
    }
  }
  const i = process.argv.indexOf('--send');
  if (!failed && i > 0 && process.argv[i + 1]) {
    await mail.send({ to: process.argv[i + 1], subject: 'Test email from the VINC partner portal', text: 'If you can read this, partners can email proposals to schools.' });
    console.log(`  ✓ Test email sent to ${process.argv[i + 1]}`);
  }
  process.exit(failed ? 1 : 0);
})().catch((err) => { console.error(err.message); process.exit(1); });
