# VINC Sales Partner Portal

A portal for the young people who sell VINC products and services to schools. Partners apply, get a district of their own, sign the partner agreement online, train themselves from the document vault, log every school visit with the school's feedback, earn points, and cash the points out to their bank account each month. Admins see all the activity in one dashboard and run approvals, deals, KYC, payouts and exits.

It uses the vinc-global.com design system: the same colours, type, buttons and cards, in light and dark mode.

## What's inside

**For partners** (`/app`)
- **Apply and onboard.** Apply in two minutes. Once approved, a checklist walks the partner through three steps: district assigned, agreement signed, training passed. The account turns active by itself when all three are done.
- **E-signature.** The partner reads the agreement in the portal, types their full name and draws a signature. The portal stamps every page and adds a certificate page with the signer, time, IP address and the document's SHA-256 fingerprint. Both sides can download the signed copy. When the admin publishes a new version, everyone is asked to sign again before they can keep working.
- **Training vault.** Articles, PDFs, videos (YouTube, Vimeo or uploaded), files and links, each with an optional quiz and pass mark. Passing every required module makes the partner VINC Certified, with a printable certificate and a welcome bonus.
- **Visits and feedback.** Log a visit in under a minute: school (or add a new one on the spot), visit type, who they met, what the school said, interest 1–5, mood, products discussed, objections, next step and follow-up date. Each partner also gets a school pipeline (lead → contacted → demo → proposal → won/lost) and follow-up reminders.
- **Deals.** Submit a sale with an optional PO or invoice. Points are credited when the admin confirms it.
- **Wallet.** Balance, pending points, history by month, encashment, payslips showing TDS.
- **Motivation.** Monthly leaderboard with a podium, five levels with deal-point multipliers, streaks, weekly consistency bonus, monthly visit and deal targets, and a referral bonus.
- **Exit.** The partner asks to leave, gives a last day and a handover note, and signs an exit declaration. The admin clears the exit, the remaining points are settled in a final payout, and the district is freed.

**For admins** (`/admin`)
- **Dashboard.** Visits today and this month, deals won, points owed, visits per day, top partners, the school pipeline, the latest visit feedback, and partners who have gone quiet. Work waiting in the queues is shown at the top.
- **Activity.** Every visit, filtered by date, partner, district, visit type, mood and status, with a CSV export. Fake or duplicate visits can be rejected, which removes their points.
- **Partners.** Approve applications and assign districts (this issues the VG-SAL-XXXXXX ID). Reject, suspend, reactivate, adjust points, set targets, reset passwords, or end an engagement.
- **Queues.** Deals to confirm, KYC to verify (viewing PAN or bank details is logged), payouts (approve, download the bank file, mark as paid with the UTR), and exits to clear.
- **Programme.** Training vault and quizzes, agreements (upload and publish a version), districts, points per visit type, products and deal points, levels, announcements, settings, admins, and the audit log.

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

```bash
npm test
```

runs the test suite: the points rules, plus the full journey over HTTP (apply, approve, sign, train, visit, KYC, payout, exit), and the CSRF and access checks.

## Deploy

A small VPS is enough; the database is a single SQLite file.

1. Copy the project to `/opt/vinc-sales`, run `npm ci --omit=dev`, and create a `vinc` user that owns `data/`.
2. Copy `.env.example` to `.env`. Set `NODE_ENV=production`, `TRUST_PROXY=1`, `PUBLIC_URL`, and a `DATA_KEY`, and **store a copy of the key somewhere safe**.
3. Create the first admin with `npm run create-admin -- --email ...`.
4. Install the service from `deploy/vinc-sales.service` and put Caddy in front with `deploy/Caddyfile`. Caddy handles HTTPS. The app only listens on 127.0.0.1.

**Backups.** Everything lives in `data/`:
- `vinc-sales.db`: run `npm run backup` (safe while the app is running) on a schedule.
- `uploads/`: agreements, signed copies, KYC scans, training files. Copy it with the database.
- the `DATA_KEY`: PAN and bank account numbers are encrypted with it (AES-256-GCM). Without the key those fields cannot be read.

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
