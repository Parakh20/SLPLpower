// Tests for the employee tools, against an in-memory Postgres (PGlite).

const test = require('node:test');
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');

const db = require('../api/_lib/db');
const session = require('../api/session');
const users = require('../api/users');
const kits = require('../api/kits');

const CODE = 'test-setup-code';
const PASSWORD = 'correct horse battery';
process.env.SETUP_CODE = CODE;

async function call(handler, method, options = {}) {
  const { body, cookie = '', query = {}, type = 'application/json', ip = '10.0.0.1' } = options;
  const res = {
    headers: {},
    setHeader(k, v) { this.headers[k] = v; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
  };
  await handler({ method, body, query, headers: { cookie, 'content-type': type, 'x-real-ip': ip } }, res);
  const setCookie = res.headers['Set-Cookie'] || '';
  return { status: res.statusCode, body: res.body, setCookie, cookie: setCookie.split(';')[0] };
}

const signIn = (login, password = PASSWORD, ip) =>
  call(session, 'POST', { body: { action: 'login', login, password }, ip });

function emptyDatabase(t) {
  const pg = new PGlite();
  t.after(async () => { db.useDatabase(null); await pg.close(); });
  db.useDatabase(async (text, params) => (await pg.query(text, params)).rows);
}

async function fresh(t) {
  emptyDatabase(t);
  const setup = await call(session, 'POST', {
    body: { action: 'setup', code: CODE, login: 'Boss', name: 'The Boss', password: PASSWORD },
  });
  assert.equal(setup.status, 200);
  return setup.cookie;
}

// Creates an employee and replaces the temporary password.
async function addPerson(admin, login, role) {
  const made = await call(users, 'POST', { cookie: admin, body: { login, name: login, role, password: 'temporary-pass' } });
  assert.equal(made.status, 200);
  const first = await signIn(login, 'temporary-pass');
  const changed = await call(session, 'POST', {
    cookie: first.cookie, body: { action: 'password', current: 'temporary-pass', password: PASSWORD },
  });
  assert.equal(changed.status, 200);
  return { id: made.body.user.id, cookie: changed.cookie };
}

const KIT = {
  kit_number: 'TD-01', name: 'Tan delta kit', make_model: '', serial_number: 'X1', location: 'Store',
  holder: '', status: 'available', condition: 'good', cal_last: '2026-01-10', cal_due: '2027-01-10',
  cal_certificate: 'C-1', notes: '', items: [{ name: 'HV lead', qty: 2, state: 'ok' }],
};

test('reports not set up when there is no database', async () => {
  db.useDatabase(null);
  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  assert.equal((await call(session, 'GET')).status, 503);
});

test('setup needs the code and works only once', async (t) => {
  emptyDatabase(t);
  const body = { action: 'setup', login: 'boss', name: 'Boss', password: PASSWORD };
  assert.equal((await call(session, 'GET')).body.needsSetup, true);
  assert.equal((await call(session, 'POST', { body: { ...body, code: 'wrong' } })).status, 403);
  const done = await call(session, 'POST', { body: { ...body, code: CODE } });
  assert.equal(done.status, 200);
  assert.match(done.setCookie, /HttpOnly; Secure; SameSite=Strict/);
  assert.equal((await call(session, 'POST', { body: { ...body, login: 'two', code: CODE } })).status, 409);
  assert.equal((await call(session, 'GET')).body.needsSetup, false);
});

test('sign in, sign out and bad credentials', async (t) => {
  await fresh(t);
  assert.equal((await signIn('boss', 'nope')).status, 401);
  assert.equal((await signIn('nobody')).status, 401);
  const { status, cookie, body } = await signIn('BOSS');
  assert.equal(status, 200);
  assert.equal(body.user.password_hash, undefined);
  assert.equal((await call(kits, 'GET', { cookie })).status, 200);
  await call(session, 'POST', { cookie, body: { action: 'logout' } });
  assert.equal((await call(kits, 'GET', { cookie })).status, 401);
});

test('repeated failures are throttled for that address only', async (t) => {
  await fresh(t);
  for (let i = 0; i < 8; i += 1) assert.equal((await signIn('boss', 'nope')).status, 401);
  assert.equal((await signIn('boss')).status, 429);
  assert.equal((await signIn('boss', PASSWORD, '10.0.0.2')).status, 200);
});

test('one address cannot lock a login for everyone else', async (t) => {
  await fresh(t);
  for (let i = 0; i < 200; i += 1) {
    await db.run('INSERT INTO login_attempts (login, ip) VALUES ($1, $2)', ['boss', '10.9.9.9']);
  }
  assert.equal((await signIn('boss')).status, 200);
});

test('temporary passwords must be replaced, which ends older sessions', async (t) => {
  const admin = await fresh(t);
  await call(users, 'POST', { cookie: admin, body: { login: 'asha', name: 'Asha', role: 'store', password: 'temporary-pass' } });
  const first = await signIn('asha', 'temporary-pass');
  const blocked = await call(kits, 'GET', { cookie: first.cookie });
  assert.deepEqual([blocked.status, blocked.body.code], [403, 'must_change']);
  const change = (current, password) =>
    call(session, 'POST', { cookie: first.cookie, body: { action: 'password', current, password } });
  assert.equal((await change('wrong', PASSWORD)).status, 403);
  assert.equal((await change('temporary-pass', 'short')).status, 400);
  assert.equal((await change('temporary-pass', 'temporary-pass')).status, 400);
  const changed = await change('temporary-pass', PASSWORD);
  assert.equal((await call(kits, 'GET', { cookie: changed.cookie })).status, 200);
  assert.equal((await call(kits, 'GET', { cookie: first.cookie })).status, 401);
});

test('an admin reset made during a password change wins', async (t) => {
  await fresh(t);
  const { cookie } = await signIn('boss');
  const real = db.run;
  t.after(() => { db.run = real; });
  db.run = async (text, params) => {
    if (text.includes('AND password_hash = $3')) await real("UPDATE users SET password_hash = 'reset'");
    return real(text, params);
  };
  const body = { action: 'password', current: PASSWORD, password: 'a different password' };
  const result = await call(session, 'POST', { cookie, body });
  assert.deepEqual([result.status, result.setCookie], [409, '']);
});

test('roles limit who can edit, delete and manage employees', async (t) => {
  const admin = await fresh(t);
  const employee = await addPerson(admin, 'worker', 'employee');
  const store = await addPerson(admin, 'keeper', 'store');
  assert.equal((await call(kits, 'POST', { body: KIT })).status, 401);
  assert.equal((await call(kits, 'POST', { cookie: employee.cookie, body: KIT })).status, 403);
  const { status, body } = await call(kits, 'POST', { cookie: store.cookie, body: KIT });
  assert.equal(status, 200);
  const id = body.kit.id;
  assert.equal((await call(kits, 'GET', { cookie: employee.cookie })).body.kits.length, 1);
  assert.equal((await call(kits, 'PATCH', { cookie: employee.cookie, body: body.kit })).status, 403);
  assert.equal((await call(kits, 'DELETE', { cookie: store.cookie, body: { id } })).status, 403);
  const people = (await call(users, 'GET', { cookie: employee.cookie })).body.users;
  assert.deepEqual(people.map((person) => person.name), ['keeper', 'The Boss', 'worker']);
  assert.deepEqual(Object.keys(people[0]).sort(), ['can_approve', 'id', 'name', 'role']);
  assert.equal((await call(users, 'POST', { cookie: store.cookie, body: {} })).status, 403);
  assert.equal((await call(kits, 'DELETE', { cookie: admin, body: { id } })).status, 200);
  assert.equal((await call(kits, 'DELETE', { cookie: admin, body: { id } })).status, 409);
});

test('kit edits keep history and refuse stale or duplicate saves', async (t) => {
  const admin = await fresh(t);
  const { kit } = (await call(kits, 'POST', { cookie: admin, body: KIT })).body;
  assert.equal(kit.cal_due, '2027-01-10');
  assert.equal(typeof kit.cal_days, 'number');
  assert.deepEqual(kit.items, KIT.items);

  const edit = { ...kit, holder: 'Ravi', status: 'in use', items: [{ name: 'HV lead', qty: 2, state: 'missing' }] };
  const saved = await call(kits, 'PATCH', { cookie: admin, body: edit });
  assert.equal(saved.body.kit.version, 2);
  assert.equal((await call(kits, 'PATCH', { cookie: admin, body: { ...edit, holder: 'Other' } })).status, 409);
  await call(kits, 'PATCH', { cookie: admin, body: saved.body.kit });
  assert.equal((await call(kits, 'POST', { cookie: admin, body: { ...KIT, kit_number: 'td-01' } })).status, 409);

  const { events } = (await call(kits, 'GET', { cookie: admin, query: { history: String(kit.id) } })).body;
  assert.deepEqual(events.map((e) => e.action), ['changed', 'added']);
  assert.deepEqual(events[0].changes, [
    { label: 'With', from: '', to: 'Ravi' },
    { label: 'Status', from: 'available', to: 'in use' },
    { label: 'Contents', from: '2 x HV lead', to: '2 x HV lead (missing)' },
  ]);
});

test('an item edit is saved even when it reads the same in the history', async (t) => {
  const cookie = await fresh(t);
  const items = [{ name: 'Lead (damaged)', qty: 1, state: 'ok' }];
  const { kit } = (await call(kits, 'POST', { cookie, body: { ...KIT, items } })).body;
  const fixed = [{ name: 'Lead', qty: 1, state: 'damaged' }];
  const saved = await call(kits, 'PATCH', { cookie, body: { ...kit, items: fixed } });
  assert.deepEqual(saved.body.kit.items, fixed);
});

test('invalid kits are refused', async (t) => {
  const cookie = await fresh(t);
  const bad = [
    { kit_number: ' ' }, { name: '' }, { status: 'lost' }, { condition: null }, { cal_due: '2026-02-31' },
    { cal_due: '2025-01-01' }, { items: 'x' }, { items: [null] }, { items: [{ name: 'a', qty: 0, state: 'ok' }] },
    { items: [{ name: 'a', qty: 1, state: 'gone' }] },
  ];
  for (const change of bad) {
    const { status } = await call(kits, 'POST', { cookie, body: { ...KIT, ...change } });
    assert.equal(status, 400, JSON.stringify(change));
  }
  assert.equal((await call(kits, 'GET', { cookie, query: { history: 'abc' } })).status, 400);
  assert.equal((await call(kits, 'POST', { cookie, type: 'text/plain', body: KIT })).status, 415);
  assert.equal((await call(kits, 'PUT', { cookie, body: KIT })).status, 405);
});

test('admins manage employees but cannot lock themselves out', async (t) => {
  const admin = await fresh(t);
  const worker = await addPerson(admin, 'worker', 'employee');
  const add = (body) => call(users, 'POST', { cookie: admin, body: { login: 'new.one', name: 'N', role: 'employee', password: PASSWORD, ...body } });
  assert.equal((await add({ login: 'worker' })).status, 409);
  assert.equal((await add({ login: 'a b' })).status, 400);
  assert.equal((await add({ role: 'owner' })).status, 400);

  const { users: list } = (await call(users, 'GET', { cookie: admin })).body;
  const self = list.find((u) => u.login === 'boss');
  const patch = (body) => call(users, 'PATCH', { cookie: admin, body });
  assert.equal((await patch({ ...self, role: 'employee' })).status, 400);
  assert.equal((await patch({ ...self, active: false })).status, 400);
  assert.equal((await patch({ ...self, name: 'New Name' })).status, 200);

  const before = list.find((u) => u.id === worker.id);
  const target = { id: worker.id, version: before.version, name: 'Worker', role: 'store', active: true };
  assert.equal((await patch({ ...target, password: 'another-temporary' })).body.user.must_change, true);
  assert.equal((await call(kits, 'GET', { cookie: worker.cookie })).status, 401);
  assert.equal((await patch({ ...target, active: false })).status, 409);
  assert.equal((await patch({ ...target, version: target.version + 1, active: false })).status, 200);
  assert.equal((await signIn('worker', 'another-temporary')).status, 401);
  assert.equal((await patch({ ...target, id: 9999 })).status, 409);
});
