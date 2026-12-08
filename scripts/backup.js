'use strict';
// Consistent copy of the live database, safe while the app is running.
//   npm run backup                 -> data/backups/vinc-sales-YYYYMMDD-HHMM.db
//   npm run backup -- /some/folder
// Also copy data/uploads (agreements, signed copies, KYC scans, training files) and keep the
// DATA_KEY: the database alone does not hold the files, and PAN/bank fields need the key.
const fs = require('fs');
const path = require('path');
const config = require('../src/config');
const db = require('../src/db');

const dir = path.resolve(process.argv[2] || path.join(config.dataDir, 'backups'));
fs.mkdirSync(dir, { recursive: true });
const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
const file = path.join(dir, `vinc-sales-${stamp}.db`);
db.backup(file)
  .then(() => console.log(`Backed up to ${file}`))
  .catch((e) => { console.error(e.message); process.exit(1); });
