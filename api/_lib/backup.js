// What a backup contains, in the order a restore must insert it. Users come
// without password hashes, so a restore leaves logins to be created again.

const db = require('./db');

const PAGE_ROWS = 500;

const SOURCES = {
  kits: 'SELECT * FROM kits',
  kit_events: 'SELECT * FROM kit_events',
  passes: 'SELECT * FROM passes',
  pass_items: 'SELECT * FROM pass_items',
  pass_events: 'SELECT * FROM pass_events',
  pass_numbers: 'SELECT row_number() OVER (ORDER BY fy)::int AS id, fy, next FROM pass_numbers',
  // Where each photo is kept, not the picture itself.
  photos: 'SELECT * FROM photos WHERE kit_id IS NOT NULL OR pass_id IS NOT NULL',
  pass_settings: `SELECT id, store_name, manager_name, gm_name, reminder_email, approval_required, photos_required
    FROM pass_settings`,
  users: 'SELECT id, login, name, role, active, can_approve FROM users',
};
const TABLES = Object.keys(SOURCES);
const RESTORED = TABLES.filter((table) => table !== 'users');

// to_jsonb keeps dates as plain dates, whatever the driver does with them.
async function readPage(table, after) {
  const found = await db.run(
    `SELECT to_jsonb(t) AS row FROM (${SOURCES[table]}) t WHERE t.id > $1::int ORDER BY t.id LIMIT ${PAGE_ROWS}`,
    [after]
  );
  const rows = found.map(({ row }) => row);
  return { rows, next: rows.length === PAGE_ROWS ? rows.at(-1).id : null };
}

const HAS_SEQUENCE = ['kits', 'kit_events', 'passes', 'pass_items', 'pass_events', 'photos'];

// Columns added since the first backups, which those files do not have.
const LATER_COLUMNS = {
  passes: { kind: 'issue', approval: 'approved' },
  pass_items: { from_site: '' },
};

async function restoreTable(table, rows) {
  if (table === 'pass_settings') {
    const [saved] = rows;
    if (!saved) return;
    await db.run(
      `UPDATE pass_settings SET store_name = $1, manager_name = $2, gm_name = $3, reminder_email = $4,
         approval_required = $5, photos_required = $6`,
      [saved.store_name, saved.manager_name, saved.gm_name, saved.reminder_email,
        saved.approval_required ?? true, saved.photos_required ?? true]);
    return;
  }
  const complete = rows.map((row) => ({ ...LATER_COLUMNS[table], ...row }));
  for (let start = 0; start < rows.length; start += PAGE_ROWS) {
    const override = HAS_SEQUENCE.includes(table) ? 'OVERRIDING SYSTEM VALUE' : '';
    await db.run(
      `INSERT INTO ${table} ${override} SELECT * FROM jsonb_populate_recordset(NULL::${table}, $1::text::jsonb)`,
      [JSON.stringify(complete.slice(start, start + PAGE_ROWS))]
    );
  }
  if (HAS_SEQUENCE.includes(table) && rows.length) {
    await db.run(`SELECT setval(pg_get_serial_sequence('${table}', 'id'), (SELECT max(id) FROM ${table}))`);
  }
}

// Only into an empty register, so a restore can never overwrite live records.
async function restore(tables) {
  const [{ busy }] = await db.run('SELECT EXISTS (SELECT 1 FROM kits) OR EXISTS (SELECT 1 FROM passes) AS busy');
  if (busy) throw new Error('This database already has kits or gate passes. Restore into an empty one.');
  for (const table of RESTORED) await restoreTable(table, tables[table] || []);
}

module.exports = { TABLES, readPage, restore };
