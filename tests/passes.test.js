// Tests for gate passes, against an in-memory Postgres (PGlite).

const test = require('node:test');
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');

const db = require('../api/_lib/db');
const auth = require('../api/_lib/auth');
const kitsApi = require('../api/kits');
const passesApi = require('../api/passes');
const { today, financialYear } = require('../api/_lib/pass-fields');

const FY = financialYear(today());
const shift = (days) => new Date(Date.parse(today()) + days * 864e5).toISOString().slice(0, 10);

function mockRes() {
  return {
    headers: {},
    setHeader(k, v) { this.headers[k] = v; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
  };
}

async function call(handler, method, cookie, body, query = {}) {
  const res = mockRes();
  await handler({ method, body, query, headers: { cookie, 'content-type': 'application/json' } }, res);
  return { status: res.statusCode, body: res.body };
}

async function signedIn(role) {
  const [user] = await db.run(
    "INSERT INTO users (login, name, role, password_hash, must_change) VALUES ($1, $1, $1, 'x', false) RETURNING id", [role]);
  const res = mockRes();
  await auth.startSession(res, user.id);
  return res.headers['Set-Cookie'].split(';')[0];
}

async function setUp(t) {
  const pg = new PGlite();
  t.after(async () => { db.useDatabase(null); await pg.close(); });
  db.useDatabase(async (text, params) => (await pg.query(text, params)).rows);
  const [admin, store, employee] = [await signedIn('admin'), await signedIn('store'), await signedIn('employee')];
  const settings = await call(passesApi, 'POST', admin, { action: 'settings', next: 161, seen: 1, store_name: 'S', manager_name: 'M', gm_name: 'G', approval_required: 'no' });
  assert.equal(settings.status, 200);
  const kits = [];
  for (const number of ['1001', '1002', '1003']) {
    const made = await call(kitsApi, 'POST', store, { kit_number: number, name: 'Kit ' + number, status: 'available', condition: 'good' });
    assert.equal(made.status, 200);
    kits.push(made.body.kit);
  }
  const act = (cookie, action, body) => call(passesApi, 'POST', cookie, { action, ...body });
  const kit = async (id) => (await call(kitsApi, 'GET', store)).body.kits.find((k) => k.id === id);
  return { admin, store, employee, kits, act, kit };
}

const request = (kits, extra = {}) => ({
  issued_by: 'Store Keeper', issued_to: 'Ravi', designation: 'Engineer', contact: '9876543210', site_name: 'Site A',
  site_location: 'Vadodara', expected_return: shift(7), purpose: 'TESTING',
  kits: kits.map(({ id }) => ({ id, condition: 'good' })), ...extra,
});

test('financial years run April to March', () => {
  assert.deepEqual(['2027-03-31', '2027-04-01', '2099-12-01'].map(financialYear), ['26-27', '27-28', '99-00']);
});

test('issuing takes the next number and moves the kits', async (t) => {
  const { store, kits, act, kit } = await setUp(t);
  const { status, body } = await act(store, 'issue', request(kits.slice(0, 2)));
  assert.equal(status, 200, body.error);
  assert.equal(body.pass.number, `SLPL/${FY}/GP/161`);
  assert.equal(body.pass.sign_manager, 'M');
  assert.deepEqual(body.pass.items.map((i) => i.kit_number), ['1001', '1002']);
  const moved = await kit(kits[0].id);
  assert.deepEqual([moved.status, moved.holder, moved.pass_number, moved.pass_site], ['in use', 'Ravi', body.pass.number, 'Site A']);
  const second = await act(store, 'issue', request([kits[2]]));
  assert.equal(second.body.pass.num, 162);
});

test('a kit that is out blocks the whole pass and uses no number', async (t) => {
  const { store, kits, act, kit } = await setUp(t);
  await act(store, 'issue', request([kits[0]]));
  const blocked = await act(store, 'issue', request(kits));
  assert.equal(blocked.status, 409);
  assert.match(blocked.body.error, /1001 is already out with Ravi/);
  assert.equal((await kit(kits[1].id)).status, 'available');
  assert.equal((await act(store, 'issue', request([kits[1]]))).body.pass.num, 162);
  assert.equal((await act(store, 'issue', request([{ id: 999 }]))).status, 409);
});

test('kits come back in parts, with condition and note', async (t) => {
  const { store, kits, act, kit } = await setUp(t);
  const { pass } = (await act(store, 'issue', request(kits.slice(0, 2)))).body;
  const back = (item, version, condition = 'good') =>
    act(store, 'receive', { id: pass.id, version, returned_on: today(), items: [{ id: item.id, condition, note: 'Lead cut' }] });
  const first = await back(pass.items[0], 1, 'damaged');
  assert.equal(first.status, 200, first.body.error);
  assert.deepEqual([first.body.pass.items[0].cond_in, first.body.pass.items[1].returned_on], ['damaged', null]);
  const returned = await kit(kits[0].id);
  assert.deepEqual([returned.status, returned.holder, returned.condition, returned.pass_id], ['available', '', 'damaged', null]);
  assert.equal((await back(pass.items[1], 1)).status, 409);
  assert.equal((await back(pass.items[0], 2)).status, 409);
  assert.equal((await back(pass.items[1], 2)).status, 200);
  assert.equal((await act(store, 'extend', { id: pass.id, version: 3, expected_return: shift(9) })).status, 409);
});

test('return dates must fall between issue and today', async (t) => {
  const { store, kits, act } = await setUp(t);
  const { pass } = (await act(store, 'issue', request([kits[0]]))).body;
  const items = [{ id: pass.items[0].id, condition: 'good' }];
  for (const returned_on of [shift(1), shift(-1), '']) {
    assert.equal((await act(store, 'receive', { id: pass.id, version: 1, returned_on, items })).status, 400);
  }
  assert.equal((await act(store, 'receive', { id: pass.id, version: 1, returned_on: today(), items: [] })).status, 400);
});

test('only an admin cancels, and the kits return to stock', async (t) => {
  const { admin, store, kits, act, kit } = await setUp(t);
  const { pass } = (await act(store, 'issue', request([kits[0]]))).body;
  const body = { id: pass.id, version: 1, reason: 'Wrong site' };
  assert.equal((await act(store, 'cancel', body)).status, 403);
  assert.equal((await act(admin, 'cancel', { ...body, reason: '' })).status, 400);
  const done = await act(admin, 'cancel', body);
  assert.equal(done.body.pass.cancel_reason, 'Wrong site');
  assert.equal((await kit(kits[0].id)).pass_id, null);
  assert.equal((await act(admin, 'cancel', { ...body, version: 2 })).status, 409);
});

test('a pass with received kits cannot be cancelled', async (t) => {
  const { admin, store, kits, act } = await setUp(t);
  const { pass } = (await act(store, 'issue', request(kits))).body;
  await act(store, 'receive', { id: pass.id, version: 1, returned_on: today(), items: [{ id: pass.items[0].id, condition: 'good' }] });
  assert.equal((await act(admin, 'cancel', { id: pass.id, version: 2, reason: 'x' })).status, 409);
});

test('extending changes the date and is recorded', async (t) => {
  const { store, kits, act } = await setUp(t);
  const { pass } = (await act(store, 'issue', request([kits[0]]))).body;
  assert.equal((await act(store, 'extend', { id: pass.id, version: 1, expected_return: shift(-1) })).status, 400);
  const later = await act(store, 'extend', { id: pass.id, version: 1, expected_return: shift(20) });
  assert.equal(later.body.pass.expected_return, shift(20));
  const { events } = (await call(passesApi, 'GET', store, null, { id: String(pass.id) })).body;
  assert.match(events[0].detail, /Changed the expected return/);
});

test('old paper passes keep their number and date', async (t) => {
  const { store, kits, act } = await setUp(t);
  const old = (extra) => act(store, 'issue', request([kits[0]], { old: true, num: 150, issued_date: today(), issued_time: '00:00', contact: '', expected_return: '', ...extra }));
  assert.equal((await old({ num: 161 })).status, 400);
  assert.equal((await old({ issued_date: shift(1) })).status, 400);
  const saved = await old({});
  assert.equal(saved.status, 200, saved.body.error);
  assert.deepEqual([saved.body.pass.num, saved.body.pass.issued_on, saved.body.pass.expected_return], [150, today(), null]);
  const again = await act(store, 'issue', request([kits[1]], { old: true, num: 150, issued_date: today() }));
  assert.equal(again.status, 409);
  assert.equal((await act(store, 'issue', request([kits[1]]))).body.pass.num, 161);
});

test('an open pass stays listed however many newer ones there are', async (t) => {
  const { store, kits, act } = await setUp(t);
  const { pass } = (await act(store, 'issue', request([kits[0]], { old: true, num: 1, issued_date: '2020-05-01', expected_return: '' }))).body;
  await db.run(`INSERT INTO passes (fy, num, number, issued_at, issued_by, issued_to, designation, contact, site_name,
      site_location, purpose, sign_manager, sign_gm, sign_other, created_by)
    SELECT 'x', n, 'x' || n, now(), '', '', '', '', '', '', '', '', '', '', '' FROM generate_series(1, 1001) n`);
  const { passes } = (await call(passesApi, 'GET', store)).body;
  assert.equal(passes.length, 1001);
  assert.equal(passes.at(-1).id, pass.id);
});

test('employees can look up passes but not change them', async (t) => {
  const { store, employee, kits, act } = await setUp(t);
  await act(store, 'issue', request([kits[0]]));
  const list = await call(passesApi, 'GET', employee);
  assert.equal(list.body.passes.length, 1);
  assert.equal((await act(employee, 'issue', request([kits[1]]))).status, 403);
  assert.equal((await act(store, 'settings', { next: 200 })).status, 403);
  assert.equal((await act(store, 'nonsense', {})).status, 400);
});

test('incomplete gate passes are refused', async (t) => {
  const { admin, kits, act } = await setUp(t);
  const bad = [{ issued_to: '' }, { contact: '12345' }, { site_name: ' ' }, { purpose: 'FUN' }, { purpose: 'OTHER' },
    { expected_return: '' }, { expected_return: shift(-1) }, { kits: [] }, { kits: [null] },
    { kits: [kits[0], kits[0]].map(({ id }) => ({ id, condition: 'good' })) }];
  for (const change of bad) {
    assert.equal((await act(admin, 'issue', request([kits[0]], change))).status, 400, JSON.stringify(change));
  }
});

test('the next number cannot go back over used ones', async (t) => {
  const { admin, kits, act } = await setUp(t);
  await act(admin, 'issue', request([kits[0]]));
  assert.equal((await act(admin, 'settings', { next: 161, seen: 162 })).status, 409);
  assert.equal((await act(admin, 'settings', { next: 0, seen: 162 })).status, 400);
  assert.equal((await act(admin, 'settings', { next: 300, seen: 161 })).status, 409);
  const renamed = await act(admin, 'settings', { next: 161, seen: 161, gm_name: 'New GM' });
  assert.deepEqual([renamed.body.settings.next, renamed.body.settings.gm_name], [162, 'New GM']);
  assert.equal((await act(admin, 'settings', { next: 300, seen: 162 })).body.settings.next, 300);
});

test('a kit that is out keeps its holder on edit and cannot be deleted', async (t) => {
  const { admin, store, kits, act, kit } = await setUp(t);
  await act(store, 'issue', request([kits[0]]));
  const out = await kit(kits[0].id);
  const edited = await call(kitsApi, 'PATCH', store, { ...out, status: 'retired', holder: 'Nobody', notes: 'New lead' });
  assert.deepEqual([edited.body.kit.status, edited.body.kit.holder, edited.body.kit.notes], ['in use', 'Ravi', 'New lead']);
  assert.equal((await call(kitsApi, 'DELETE', admin, { id: out.id })).status, 409);
});
