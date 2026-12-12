'use strict';
// VINC Sales Partner Portal: Express app entry point.
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const config = require('./src/config');
const db = require('./src/db');
const { seedBase } = require('./src/seed-base');
const session = require('./src/session');
const web = require('./src/web');

seedBase();
// The Venture Partner Agreement that ships with the portal: added once, with its blanks mapped.
const shippedAgreement = require('./src/agreement').installShipped().catch((err) => console.error('[agreement] install failed:', err.message));

const app = express();
app.disable('x-powered-by');
if (config.trustProxy) app.set('trust proxy', 1);
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
      imgSrc: ["'self'", 'data:', 'blob:'],
      mediaSrc: ["'self'"],
      connectSrc: ["'self'"],
      frameSrc: ["'self'", 'https://www.youtube-nocookie.com', 'https://player.vimeo.com'],
      frameAncestors: ["'self'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      upgradeInsecureRequests: config.isProd ? [] : null,
    },
  },
  crossOriginEmbedderPolicy: false,
}));

// Pages link to /static/… with ?v=<file hash> (src/assets.js), so a versioned file never changes
// and can be cached for a year; a bare URL is only kept for an hour.
app.locals.asset = require('./src/assets').asset;
app.use('/static', express.static(path.join(__dirname, 'public'), {
  maxAge: 0,
  setHeaders: (res) => {
    if (!config.isProd) return res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Cache-Control', res.req.query.v ? 'public, max-age=31536000, immutable' : 'public, max-age=3600');
  },
}));
app.get('/favicon.ico', (req, res) => res.redirect(301, '/static/img/vinc-mark.svg'));
app.get('/healthz', (req, res) => res.json({ ok: true }));

// Pages are built per request: browsers check back every time instead of reusing a stale copy.
app.use((req, res, next) => { res.setHeader('Cache-Control', 'no-cache, private'); next(); });
app.use(express.urlencoded({ extended: false, limit: '2mb' }));
app.use(session.middleware);
app.use(web.loadUser);
app.use(web.locals);
app.use(web.csrfForForms);

app.use('/', require('./src/routes/public'));
app.use('/files', require('./src/routes/files'));
app.use('/app', require('./src/routes/exec'));
app.use('/admin', require('./src/routes/admin'));

app.use((req, res) => {
  res.status(404).render('public/error', { title: 'Page not found', code: 404, message: "We couldn't find that page." });
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  if (err.userFacing && req.method === 'POST' && req.get('referer')) {
    req.flash('bad', err.message);
    return res.redirect(req.get('referer'));
  }
  res.status(status).render('public/error', {
    title: status === 500 ? 'Something went wrong' : 'Request problem', code: status,
    message: err.userFacing ? err.message : status === 500 ? 'Something went wrong on our side. Please try again.' : 'That request could not be completed.',
  });
});

if (require.main === module) {
  const admins = db.prepare("SELECT COUNT(*) c FROM users WHERE role = 'admin'").get().c;
  if (!admins) {
    if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
      require('./scripts/create-admin').createAdmin(process.env.ADMIN_EMAIL, process.env.ADMIN_PASSWORD, process.env.ADMIN_NAME || 'VINC Admin');
      console.log(`Created admin ${process.env.ADMIN_EMAIL}.`);
    } else {
      console.log('No admin account yet. Run: npm run create-admin -- --email you@example.com --name "Your Name"');
    }
  }
  app.listen(config.port, config.host, () => console.log(`VINC Sales Partner Portal on http://${config.host}:${config.port}`));
}

app.ready = shippedAgreement;
module.exports = app;
