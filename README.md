# VINC Sales Partner Portal

A portal for the young people who sell VINC products and services to schools. Partners apply, take a seat in a city, sign the partner agreement online, train themselves from the document vault, log every school visit with the school's feedback, earn points, and cash the points out to their bank account each month. Admins see all the activity in one dashboard and run approvals, deals, KYC, payouts and exits.

It uses the vinc-global.com design system: the same colours, type, buttons and cards, in light and dark mode.

## What's inside

**For partners** (`/app`)
- **Apply and onboard.** Apply in two minutes. Once approved, a checklist walks the partner through three steps: city assigned, agreement signed, training passed. The account turns active by itself when all three are done.
- **E-signature.** The partner reads the agreement in the portal, types their full name and draws a signature. The portal stamps every page and adds a certificate page with the signer, time, IP address and the document's SHA-256 fingerprint. Both sides can download the signed copy. When the admin publishes a new version, everyone is asked to sign again before they can keep working.
- **Training vault.** Articles, PDFs, videos (YouTube, Vimeo or uploaded), files and links, each with an optional quiz and pass mark. Passing every required module makes the partner VINC Certified, with a printable certificate and a welcome bonus.
- **Visits and feedback.** Log a visit in under a minute: school (or add a new one on the spot), visit type, who they met, what the school said, interest 1–5, mood, products discussed, objections, next step and follow-up date. Each partner also gets a school pipeline (lead → contacted → demo → proposal → won/lost) and follow-up reminders.
- **Deals.** Submit a sale with an optional PO or invoice. Points are credited when the admin confirms it.
- **Wallet.** Balance, pending points, history by month, encashment, payslips showing TDS.
- **Motivation.** Monthly leaderboard with a podium, five levels with deal-point multipliers, streaks, weekly consistency bonus, monthly visit and deal targets, and a referral bonus.
- **Exit.** The partner asks to leave, gives a last day and a handover note, and signs an exit declaration. The admin clears the exit, the remaining points are settled in a final payout, and their seat opens up; their schools in that city become unassigned for the next partner.

**For admins** (`/admin`)
- **Dashboard.** Visits today and this month, deals won, points owed, visits per day, top partners, the school pipeline, the latest visit feedback, and partners who have gone quiet. Work waiting in the queues is shown at the top.
- **Activity.** Every visit, filtered by date, partner, district, visit type, mood and status, with a CSV export. Fake or duplicate visits can be rejected, which removes their points.
- **Partners.** Approve applications and assign cities (this issues the VG-SAL-XXXXXX ID). Reject, suspend, reactivate, adjust points, set targets, reset passwords, or end an engagement.
- **Queues.** Deals to confirm, KYC to verify (viewing PAN or bank details is logged), payouts (approve, download the bank file, mark as paid with the UTR), and exits to clear.
- **Territories.** Cities are grouped in four tiers. Out of the box the programme allows Tier 1: 8 cities × 5 partners, Tier 2: 98 × 3, Tier 3: 250 × 2 and Tier 4: 440 × 1, or 1,274 partner seats across 796 cities; both numbers per tier are in Settings. Partners in the same city each keep the schools they open; an unassigned school belongs to whoever in the city works it first. Add cities one at a time or paste many as `City, State, Tier` lines.
- **Programme.** Training vault and quizzes, agreements (upload and publish a version), territories, points per visit type, products and deal points, levels, announcements, settings, admins, and the audit log.

## Rules you can change (Admin → Settings / Products & points)

| Setting | Default |
|---|---|
| Value of 1 point | ₹1 |
| Minimum encashment | ₹500 (one request a month) |
| TDS on payouts | 2% (Section 194H; **check the rate and section with your CA**) |
| Quiz pass mark | 70% |
| Visits that earn points per day | 10; only the first visit to a school each day earns |
| Backdating visits | up to 3 days |
| Weekly consistency bonus | +150 for visits on 5 days in a week |
| Monthly targets | 40 visits (+500), 2 deals (+1,500); targets can be set per partner |
| Referral bonus | +1,000 when the referred partner closes their first deal |
| Certification bonus | +250 |
| New school added | +10 |
| Visit points | first visit 50, follow-up 20, principal meeting 100, demo 150, proposal 80, event 60, call 5 |
| Levels | Rookie, Rising Star 2,500 (×1.05), Pro 10,000 (×1.1), Champion 30,000 (×1.15), Legend 75,000 (×1.25) |

**Please confirm before launch.** The product list and deal points are placeholders built from vinc-global.com:
- LMS: 10% of contract value.
- Composite Skill Lab setup: 5% of contract value. The scope and pricing of this product are assumptions; confirm both with the VINC team.
- Learning Centre Building and Applied AI: 1,000 and 1,500 points per enrolment.

Set the real figures in Admin → Products & points. The starter training modules are also drafts for you to edit.

The portal never claims affiliation with NCERT or CBSE, and the footer says so.

## Run it locally

Needs Node.js 20 or newer.

```bash
npm install
```

```bash
npm run seed:demo
```

```bash
npm start
```

Open http://127.0.0.1:3100. The demo prints its logins: `admin@example.com` / `Admin@VINC2026`, and partners such as `priya@example.com` / `Partner@2026`, with partners at every stage (applied, onboarding, active, exit requested). The demo agreement, KYC scans, PAN and account numbers are placeholders. To start again from scratch run `npm run seed:demo -- --reset`, which **deletes** the database and uploads.

Without demo data, create your first admin and start:

```bash
npm run create-admin -- --email you@vinc-global.com --name "Your Name"
```

Add `--id admin` to also log in with the short ID `admin` instead of the email. On a server set up by `deploy/install.sh`, use `sudo bash deploy/admin.sh --id admin` (it runs as the app's user with its settings). Either way the password is typed at a hidden prompt.

```bash
npm test
```

runs the test suite: the points rules, plus the full journey over HTTP (apply, approve, sign, train, visit, KYC, payout, exit), and the CSRF and access checks.

The landing page's 3D scenes live in `client/scene3d.js` (three.js). After changing it, rebuild the minified bundle that the site serves, `public/js/scene3d.js`, and commit both:

```bash
npm run build:3d
```

The servers never build anything: three.js and esbuild are development dependencies only.

## Deploy to sales.vinc-global.com

The installer is built for a server that already hosts other sites. It adds only its own pieces and leaves everything else alone:
- a `vinc-sales` system user and `/opt/vinc-sales`, with the code, the data and the app's own copy of Node.js 22, so other sites' Node versions are never touched;
- one systemd service, listening on 127.0.0.1 on the first free port from 3100;
- one site for the domain in whichever web server is running: nginx, Caddy or Apache. The site is checked before the server reloads and removed again if the check fails. HTTPS comes from certbot (nginx, Apache) or from Caddy itself;
- if your sites are served by Caddy in a Docker container, the site goes into the Caddyfile that container reads (checked by that Caddy before it reloads, and put back if rejected), and the app listens on the Docker bridge address so the container can reach it. A backup of the Caddyfile is kept in `/opt/vinc-sales/Caddyfile.before-vinc-sales`;
- a nightly database backup.

If a hosting panel (cPanel, Plesk, CloudPanel, HestiaCP, aaPanel and others) is found, the installer does not touch the web server. It tells you which address to proxy to from the panel instead.

**1. DNS.** Add an `A` record for `sales` in the vinc-global.com DNS, pointing at the VPS's IP address. Do this first, so the HTTPS certificate can be issued.

**2. Deploy from your computer**, in the project folder:

```bash
./deploy/push.sh user@your-vps-ip --email you@vinc-global.com
```

This copies the project over SSH and runs `deploy/install.sh` with sudo. On the first run it asks for the first admin's email, name and password. The email after `--email` is for Let's Encrypt certificate expiry notices.

Or, if you're already logged in to the VPS as root, run the installer there from a clone of this branch:

```bash
bash deploy/install.sh --email you@vinc-global.com
```

To update that way, run `git pull` in the clone and the same command again.

**3. Save the encryption key.** The first run creates `/opt/vinc-sales/.env` with a new `DATA_KEY`. Copy that key into your password manager.

**Updating.** Run the same `push.sh` (or `install.sh`) command again. Data and settings are kept, and if the new version does not start, the previous one is put back automatically.

**Useful commands on the server:**
- Logs: `journalctl -u vinc-sales -f`
- Restart: `sudo systemctl restart vinc-sales`
- Settings: `sudo nano /opt/vinc-sales/.env`, then restart

**Backups.** Everything lives in `/opt/vinc-sales/data`:
- `vinc-sales.db` is copied nightly to `data/backups`, and 14 days are kept. You can also run `npm run backup` by hand.
- `uploads/` holds agreements, signed copies, KYC scans and training files.
- the `DATA_KEY` in `.env`: PAN and bank account numbers are encrypted with it (AES-256-GCM). Without the key those fields cannot be read.

Copy all three off the server regularly: a backup on the same disk doesn't protect against losing the server.

`deploy/Caddyfile` and `deploy/vinc-sales.service` are examples for setting the app up by hand instead.

## Security notes

- **Passwords and sessions:** passwords are hashed with bcrypt. Sessions are stored server-side in HTTP-only cookies (`__Host-` prefixed and Secure in production). Every form carries a CSRF token, and login and apply are rate-limited.
- **Content Security Policy:** strict, with no inline scripts. Only YouTube (no-cookie) and Vimeo can be embedded.
- **Uploads:** checked by type and size, stored under random names outside the web root, and served only to people allowed to see them.
- **Sensitive data:** PAN and bank account numbers are encrypted at rest, and only masked values are shown to partners. Admin views of KYC, the bank file download, and every approval, payment and point adjustment go to the audit log.
- **Email:** there is no email sending yet. Admins reset passwords from the partner's page and share the temporary password.

## Project layout

```
server.js            app setup, security headers, routes
src/                 config, database schema, sessions, points rules (programme.js), PDFs, uploads
src/routes/          public pages, partner app (/app), admin (/admin), protected files (/files)
views/               EJS templates (public, exec, admin, print)
public/              vinc.css (VINC design system), site.css (public pages), portal.css, app.js
scripts/             create-admin, seed-demo, backup
deploy/              Caddyfile and systemd unit
test/                node --test suites
```
