'use strict';
// Outgoing email through the VINC mailbox (SMTP), with a copy filed in its Sent folder (IMAP).
// Settings come from the environment; the password lives only in the server's .env:
//   SMTP_HOST=send.one.com  SMTP_PORT=587  SMTP_USER=info@vinc-global.com  SMTP_PASS=…
//   IMAP_HOST=imap.one.com  IMAP_PORT=993  (optional: file a copy of each email in "Sent")
//   MAIL_FROM_NAME=VINC Global
// MAIL_TRANSPORT=json builds messages without sending them (tests and local development).
const nodemailer = require('nodemailer');
const MailComposer = require('nodemailer/lib/mail-composer');

const env = () => ({
  host: process.env.SMTP_HOST || '',
  port: Number(process.env.SMTP_PORT || 587),
  user: process.env.SMTP_USER || '',
  pass: process.env.SMTP_PASS || '',
  imapHost: process.env.IMAP_HOST || '',
  imapPort: Number(process.env.IMAP_PORT || 993),
  fromName: process.env.MAIL_FROM_NAME || 'VINC Global',
  dryRun: process.env.MAIL_TRANSPORT === 'json',
});

/** Is sending set up? (A dry run counts, so the flow can be tried without a mailbox.) */
const configured = () => { const e = env(); return e.dryRun || !!(e.host && e.user && e.pass); };
const fromAddress = () => env().user || 'info@vinc-global.com';

let transport = null;
let transportKey = '';
function smtp() {
  const e = env();
  const key = `${e.host}|${e.port}|${e.user}|${e.pass}`;
  if (transport && transportKey === key) return transport;
  transport = nodemailer.createTransport({
    host: e.host, port: e.port, secure: e.port === 465, requireTLS: e.port !== 465,
    auth: { user: e.user, pass: e.pass },
    connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 60000,
  });
  transportKey = key;
  return transport;
}

/** The last messages built in a dry run (tests read these). */
const outbox = [];

/** File a copy in the mailbox's Sent folder. Best effort: a failure here never fails the send. */
async function fileInSent(raw) {
  const e = env();
  if (!e.imapHost || e.dryRun) return false;
  const { ImapFlow } = require('imapflow');
  const client = new ImapFlow({ host: e.imapHost, port: e.imapPort, secure: true, auth: { user: e.user, pass: e.pass }, logger: false });
  try {
    await client.connect();
    const boxes = await client.list();
    const sent = boxes.find((b) => b.specialUse === '\\Sent') || boxes.find((b) => /^(inbox[./])?sent( items| messages)?$/i.test(b.path));
    await client.append(sent ? sent.path : 'Sent', raw, ['\\Seen']);
    return true;
  } catch (err) {
    console.error('[mail] could not file a copy in Sent:', err.message);
    return false;
  } finally {
    try { await client.logout(); } catch { /* already closed */ }
  }
}

/**
 * Send one email from the VINC mailbox. Returns { messageId }.
 * opts: { to, toName, cc, replyTo, fromName, subject, text, html, attachments: [{ filename, content|path, contentType }] }
 */
async function send(opts) {
  if (!configured()) { const err = new Error('Email is not set up on this server yet.'); err.userFacing = true; throw err; }
  const e = env();
  const message = {
    from: { name: opts.fromName || e.fromName, address: fromAddress() },
    to: opts.toName ? { name: opts.toName, address: opts.to } : opts.to,
    cc: opts.cc || undefined,
    replyTo: opts.replyTo || undefined,
    subject: opts.subject,
    text: opts.text,
    html: opts.html,
    attachments: opts.attachments || [],
    headers: { 'X-Mailer': 'VINC partner portal' },
  };
  const raw = await new MailComposer(message).compile().build();
  const messageId = (/^Message-ID:\s*(<[^>]+>)/mi.exec(raw.toString('utf8', 0, 8192)) || [])[1] || null;
  if (e.dryRun) {
    outbox.push({ ...message, raw, messageId });
    if (outbox.length > 20) outbox.shift();
    return { messageId, dryRun: true };
  }
  const envelope = { from: fromAddress(), to: [opts.to].concat(opts.cc ? [opts.cc] : []) };
  await smtp().sendMail({ envelope, raw });
  fileInSent(raw).catch(() => {});
  return { messageId };
}

/** Log in to the SMTP server without sending anything. */
async function verify() {
  if (env().dryRun) return true;
  if (!configured()) throw new Error('SMTP_HOST, SMTP_USER and SMTP_PASS are not set.');
  return smtp().verify();
}

/** What the admin sees about the setup (never the password). */
function status() {
  const e = env();
  return { configured: configured(), dryRun: e.dryRun, host: e.host, port: e.port, user: e.user, imap: e.imapHost ? `${e.imapHost}:${e.imapPort}` : '' };
}

module.exports = { send, verify, configured, status, fromAddress, outbox };
