// Tests for backup, restore, reminders and CSV downloads.

const test = require('node:test');
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');

process.env.RESEND_API_KEY = 'test-key';
const db = require('../api/_lib/db');
const auth = require('../api/_lib/auth');
const adminApi = require('../api/admin');
const { TABLES, readPage, restore } = require('../api/_lib/backup');
const { sendScheduledReminder } = require('../api/_lib/reminders');

function mockRes() {
  return {
    headers: {},
    setHeader(k, v) { this.headers[k] = v; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
  };
}

async function call(cookie, method, body, query = {}) {
  const res = mockRes();
  await adminApi({ method, body, query, headers: { cookie, 'content-type': 'application/json' } }, res);
  return { status: res.statusCode, body: res.body };
}

function openDatabase(t) {
  const pg = new PGlite();
  t.after(async () => { db.useDatabase(null); await pg.close(); });
  const query = async (text, params) => (await pg.query(text, params)).rows;
  db.useDatabase(query);
  return query;
}

async function signedIn(role) {
  const [user] = await db.run(
    "INSERT INTO users (login, name, role, password_hash, must_change) VALUES ($1, $1, $1, 'secret-hash', false) RETURNING id", [role]);
  const res = mockRes();
  await auth.startSession(res, user.id);
  return res.headers['Set-Cookie'].split(';')[0];
}

const addKit = (number, days, status = 'available') => db.run(
  `INSERT INTO kits (kit_number, name, status, condition, cal_due) VALUES ($1, 'Kit <b>', $2, 'good', (now() AT TIME ZONE 'Asia/Kolkata')::date + $3::int)`,
  [number, status, days]);

const addLatePass = () => db.run(
  `WITH p AS (INSERT INTO passes (fy, num, number, issued_at, issued_by, issued_to, designation, contact, site_name, site_location,
       purpose, sign_manager, sign_gm, sign_other, created_by, expected_return)
     VALUES ('26-27', 1, 'SLPL/26-27/GP/1', now(), 'S', 'Ravi', '', '98', 'Site', 'L', 'TESTING', '', '', '', 'S', '2026-01-01') RETURNING id)
   INSERT INTO pass_items (pass_id, sn, kit_id, kit_number, name, make_model, serial_number, cond_out)
   SELECT id, 1, 1, 'A', 'Kit', '', '', 'good' FROM p`);

function stubMail(t, ok = true) {
  const sent = [];
  const original = global.fetch;
  global.fetch = async (url, options) => { sent.push(JSON.parse(options.body)); return { ok, status: 500, text: async () => 'no' }; };
  t.after(() => { global.fetch = original; });
  return sent;
}

test('only admins reach backup and reminders', async (t) => {
  openDatabase(t);
  const store = await signedIn('store');
  assert.equal((await call(store, 'GET')).status, 403);
  assert.equal((await call(store, 'GET', null, { table: 'kits' })).status, 403);
  assert.equal((await call(store, 'POST', { action: 'remind' })).status, 403);
});

test('a backup leaves out password hashes and refuses other tables', async (t) => {
  openDatabase(t);
  const admin = await signedIn('admin');
  const users = await call(admin, 'GET', null, { table: 'users' });
  assert.equal(users.body.rows.length, 1);
  assert.doesNotMatch(JSON.stringify(users.body), /secret-hash/);
  for (const query of [{ table: 'sessions' }, { table: 'kits; x' }, { table: 'kits', after: '-1' }]) {
    assert.equal((await call(admin, 'GET', null, query)).status, 400);
  }
});

test('a backup restores into an empty database exactly', async (t) => {
  openDatabase(t);
  await db.run("INSERT INTO kits (kit_number, name, status, condition, cal_due, items) SELECT 'K' || n, 'Kit', 'available', 'good', '2027-01-02', '[{\"name\":\"Lead\",\"qty\":2,\"state\":\"ok\"}]' FROM generate_series(1, 1203) n");
  await addLatePass();
  await db.run("INSERT INTO pass_numbers VALUES ('25-26', 90), ('26-27', 161)");
  await db.run("UPDATE pass_settings SET gm_name = 'GM'");
  const takeAll = async () => {
    const tables = {};
    for (const table of TABLES) {
      tables[table] = [];
      for (let after = 0; after !== null;) {
        const page = await readPage(table, after);
        tables[table].push(...page.rows);
        after = page.next;
      }
    }
    return tables;
  };
  const backup = JSON.parse(JSON.stringify(await takeAll()));
  assert.equal(backup.kits.length, 1203);
  await assert.rejects(restore(backup), /already has kits/);

  openDatabase(t);
  await restore(backup);
  assert.deepEqual(await takeAll(), backup);
  const [next] = await db.run("INSERT INTO kits (kit_number, name, status, condition) VALUES ('NEW', 'n', 'available', 'good') RETURNING id");
  assert.equal(next.id, 1204);
});

test('the reminder lists due kits and late passes, once a day', async (t) => {
  openDatabase(t);
  const admin = await signedIn('admin');
  const sent = stubMail(t);
  assert.equal((await call(admin, 'POST', { action: 'remind' })).status, 400);
  assert.equal((await call(admin, 'POST', { action: 'settings', reminder_email: 'a@b.com, c@d.com' })).status, 400);
  assert.equal((await call(admin, 'POST', { action: 'settings', reminder_email: 'store@example.com' })).status, 200);
  assert.deepEqual((await call(admin, 'POST', { action: 'remind' })).body, { sent: false, to: 'store@example.com' });

  await addKit('LATE', -3);
  await addKit('<i>SOON', 30);
  await addKit('FAR', 31);
  await addKit('OLD', -9, 'retired');
  await addLatePass();
  assert.equal((await sendScheduledReminder()).sent, true);
  assert.equal((await sendScheduledReminder()).sent, false);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].subject, 'SLPL equipment: 2 kits for calibration, 1 late gate pass');
  assert.match(sent[0].text, /LATE: Kit <b>: calibration overdue by 3 days/);
  assert.match(sent[0].text, /GP\/1: 1 kit with Ravi \(98\) at Site/);
  assert.doesNotMatch(sent[0].text, /FAR|OLD/);
  assert.doesNotMatch(sent[0].html, /<i>|<b>/);
});

test('a failed scheduled reminder can run again', async (t) => {
  openDatabase(t);
  await db.run("UPDATE pass_settings SET reminder_email = 'store@example.com'");
  await addKit('LATE', -3);
  const sent = stubMail(t, false);
  await assert.rejects(sendScheduledReminder());
  await assert.rejects(sendScheduledReminder());
  assert.equal(sent.length, 2);
});

test('CSV cells are quoted and cannot run as formulas', async () => {
  const { toCsv } = await import('data:text/javascript,' + encodeURIComponent(
    require('node:fs').readFileSync(require('node:path').join(__dirname, '../assets/js/employees/csv.js'), 'utf8')));
  const csv = toCsv([['A', 'a'], ['B', (row) => row.b]], [{ a: '=1+1', b: 'say "hi", ok' }, { a: '+91 98765-43210', b: null }, { a: '-cmd', b: 5 }]);
  assert.equal(csv, '"A","B"\r\n"\'=1+1","say ""hi"", ok"\r\n"+91 98765-43210",""\r\n"\'-cmd","5"\r\n');
});
