// Restores a backup file into an EMPTY database, all or nothing:
//   DATABASE_URL=... npm run restore -- slpl-backup-2026-12-23.json
// Logins are not restored. Set SETUP_CODE, open /employees and add them again.

const fs = require('node:fs');
const { Client } = require('@neondatabase/serverless');
const db = require('../api/_lib/db');
const { restore } = require('../api/_lib/backup');

async function main() {
  const file = process.argv[2];
  if (!file || !process.env.DATABASE_URL) throw new Error('Usage: DATABASE_URL=... npm run restore -- <backup.json>');
  const backup = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (backup.app !== 'slpl-employee-tools' || backup.version !== 1) throw new Error('That is not an SLPL backup file.');

  const client = new Client(process.env.DATABASE_URL);
  await client.connect();
  db.useDatabase(async (text, params) => (await client.query(text, params)).rows);
  try {
    await client.query('BEGIN');
    await restore(backup.tables);
    await client.query('COMMIT');
    process.stdout.write(`Restored ${backup.tables.kits.length} kits and ${backup.tables.passes.length} gate passes.\n`);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  process.stderr.write(err.message + '\n');
  process.exitCode = 1;
});
