// Tests for approvals, site transfers and photos, against an in-memory Postgres.

const test = require('node:test');
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');

const db = require('../api/_lib/db');
const auth = require('../api/_lib/auth');
const { useStore } = require('../api/_lib/photo-store');
const { restore } = require('../api/_lib/backup');
const kitsApi = require('../api/kits');
const passesApi = require('../api/passes');
const photosApi = require('../api/photos');
const usersApi = require('../api/users');
const sessionApi = require('../api/session');
const { today } = require('../api/_lib/pass-fields');

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const later = new Date(Date.parse(today()) + 7 * 864e5).toISOString().slice(0, 10);

function mockRes() {
  return {
    headers: {},
    setHeader(k, v) { this.headers[k] = v; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
    end(content) { this.content = content; return this; },
  };
}

async function call(handler, method, cookie, body, query = {}) {
  const res = mockRes();
  await handler({ method, body, query, headers: { cookie, 'content-type': 'application/json' } }, res);
  return { status: res.statusCode, body: res.body, content: res.content, headers: res.headers };
}

function openDatabase(t) {
  const pg = new PGlite();
  t.after(async () => { db.useDatabase(null); useStore(null); await pg.close(); });
  const query = async (text, params) => (await pg.query(text, params)).rows;
  db.useDatabase(query);
  return query;
}

async function signedIn(login, role = login, canApprove = false) {
  const [user] = await db.run(
    `INSERT INTO users (login, name, role, password_hash, must_change, can_approve)
     VALUES ($1, $1, $2, 'x', false, $3) RETURNING id`, [login, role, canApprove]);
  const res = mockRes();
  await auth.startSession(res, user.id);
  return res.headers['Set-Cookie'].split(';')[0];
}

function memoryStore() {
  const files = new Map();
  useStore({
    put: async (name, content) => { files.set(name, content); return name; },
    get: async (name) => files.get(name) || null,
    remove: async (names) => names.forEach((name) => files.delete(name)),
  });
  return files;
}

async function setUp(t) {
  openDatabase(t);
  const people = {
    admin: await signedIn('admin'), store: await signedIn('store'),
    employee: await signedIn('employee'), approver: await signedIn('approver', 'employee', true),
  };
  const kits = [];
  for (const number of ['1001', '1002', '1003']) {
    const made = await call(kitsApi, 'POST', people.store, { kit_number: number, name: 'Kit', status: 'available', condition: 'good' });
    assert.equal(made.status, 200, made.body.error);
    kits.push(made.body.kit);
  }
  const act = (cookie, action, body) => call(passesApi, 'POST', cookie, { action, ...body });
  const kit = async (id) => (await call(kitsApi, 'GET', people.store)).body.kits.find((k) => k.id === id);
  const pass = async (id) => (await call(passesApi, 'GET', people.store, null, { id: String(id) })).body.pass;
  const approve = async (made) => {
    const done = await act(people.approver, 'approve', { id: made.id, version: made.version });
    assert.equal(done.status, 200, done.body.error);
    return done.body.pass;
  };
  const issued = async (list, extra) => {
    const made = await act(people.store, 'issue', request(list, extra));
    assert.equal(made.status, 200, made.body.error);
    return made.body.pass;
  };
  return { ...people, kits, act, kit, pass, approve, issued };
}

const request = (kits, extra = {}) => ({
  issued_by: 'Keeper', issued_to: 'Ravi', designation: '', contact: '9876543210', site_name: 'Site A',
  site_location: 'Vadodara', expected_return: later, purpose: 'TESTING',
  kits: kits.map(({ id }) => ({ id, condition: 'good' })), ...extra,
});
const toSiteB = { kind: 'transfer', issued_to: 'Meena', site_name: 'Site B', site_location: 'Surat' };

test('a new pass waits, holds its kits and is out only once approved', async (t) => {
  const { store, employee, approver, kits, act, kit, issued, approve } = await setUp(t);
  const made = await issued([kits[0]]);
  assert.equal(made.approval, 'waiting');
  assert.equal((await kit(kits[0].id)).pass_waiting, true);
  const again = await act(store, 'issue', request([kits[0]]));
  assert.equal(again.status, 409);
  assert.match(again.body.error, /waiting for approval/);
  const line = { id: made.id, version: 1, returned_on: today(), items: [{ id: made.items[0].id, condition: 'good' }] };
  assert.equal((await act(store, 'receive', line)).status, 409);
  assert.equal((await act(store, 'extend', { id: made.id, version: 1, expected_return: later })).status, 409);
  for (const cookie of [store, employee]) {
    assert.equal((await act(cookie, 'approve', { id: made.id, version: 1 })).status, 403);
    assert.equal((await act(cookie, 'reject', { id: made.id, version: 1, reason: 'x' })).status, 403);
  }
  const done = await approve(made);
  assert.deepEqual([done.approval, done.approved_by], ['approved', 'approver']);
  assert.equal((await kit(kits[0].id)).pass_waiting, false);
  assert.equal((await act(approver, 'approve', { id: made.id, version: 2 })).status, 409);
  assert.equal((await act(approver, 'issue', request([kits[1]]))).status, 403);
});

test('rejecting needs a reason and frees the kits', async (t) => {
  const { approver, kits, act, kit, issued } = await setUp(t);
  const made = await issued([kits[0]]);
  assert.equal((await act(approver, 'reject', { id: made.id, version: 1 })).status, 400);
  const done = await act(approver, 'reject', { id: made.id, version: 1, reason: 'Wrong kit' });
  assert.deepEqual([done.body.pass.approval, done.body.pass.cancel_reason], ['rejected', 'Wrong kit']);
  const freed = await kit(kits[0].id);
  assert.deepEqual([freed.status, freed.pass_id], ['available', null]);
  assert.equal((await act(approver, 'approve', { id: made.id, version: 2 })).status, 409);
});

test('the store can withdraw a waiting pass but not an approved one', async (t) => {
  const { store, admin, kits, act, issued, approve } = await setUp(t);
  const first = await issued([kits[0]]);
  assert.equal((await act(store, 'cancel', { id: first.id, version: 1, reason: 'Typo' })).status, 200);
  const second = await approve(await issued([kits[0]]));
  assert.equal((await act(store, 'cancel', { id: second.id, version: 2, reason: 'Typo' })).status, 403);
  assert.equal((await act(admin, 'cancel', { id: second.id, version: 2, reason: 'Typo' })).status, 200);
});

test('admins can approve without the tick, and approval can be switched off', async (t) => {
  const { admin, store, kits, act, issued } = await setUp(t);
  const made = await issued([kits[0]]);
  assert.equal((await act(admin, 'approve', { id: made.id, version: 1 })).status, 200);
  assert.equal((await act(store, 'settings', { next: 2, seen: 2 })).status, 403);
  const saved = await act(admin, 'settings', { next: 2, seen: 2, approval_required: 'no' });
  assert.equal(saved.body.settings.approval_required, false);
  assert.equal((await issued([kits[1]])).approval, 'approved');
  const kept = await act(admin, 'settings', { next: 3, seen: 3 });
  assert.equal(kept.body.settings.approval_required, false);
});

test('an old paper pass is approved at once only when an approver enters it', async (t) => {
  const { admin, kits, act, issued, kit } = await setUp(t);
  await act(admin, 'settings', { next: 50, seen: 1 });
  const old = { old: true, num: 7, issued_date: today() };
  const byStore = await issued([kits[0]], old);
  assert.equal(byStore.approval, 'waiting');
  assert.equal((await kit(kits[0].id)).pass_waiting, true);
  const lastYear = await issued([kits[2]], { ...old, issued_date: '2025-05-01', expected_return: '' });
  assert.equal(lastYear.approval, 'waiting');
  const byAdmin = await act(admin, 'issue', request([kits[1]], { ...old, num: 9 }));
  assert.equal(byAdmin.body.pass.approval, 'approved');
  const refused = await act(admin, 'issue', request([kits[1]], { old: true, num: 8, issued_date: today(), kind: 'transfer' }));
  assert.equal(refused.status, 400);
});

test('a transfer moves kits between sites only when approved', async (t) => {
  const { store, employee, kits, act, kit, pass, issued, approve } = await setUp(t);
  const first = await approve(await issued(kits.slice(0, 2)));
  const moving = await issued([kits[0]], toSiteB);
  const held = await kit(kits[0].id);
  assert.deepEqual([held.pass_site, held.holder, held.transfer_number], ['Site A', 'Ravi', moving.number]);

  const old = await pass(first.id);
  assert.equal(old.items[0].held_by, moving.number);
  const back = { id: old.id, version: old.version, returned_on: today(), items: [{ id: old.items[0].id, condition: 'good' }] };
  assert.match((await act(store, 'receive', back)).body.error, /is held for/);
  assert.equal((await act(store, 'issue', request([kits[0]], toSiteB))).status, 409);

  const moved = await approve(moving);
  const now = await kit(kits[0].id);
  assert.deepEqual([now.pass_site, now.holder, now.transfer_number, now.status], ['Site B', 'Meena', null, 'in use']);
  assert.equal(moved.items[0].from_site, 'Site A, Vadodara');
  const source = await pass(first.id);
  assert.equal(source.items[0].moved_to, moved.number + ', Site B');
  assert.deepEqual([source.items[0].returned_on, source.items[1].returned_on], [today(), null]);
  assert.equal((await act(store, 'receive', back)).status, 409);

  const line = { id: moved.id, version: 2, returned_on: today(), items: [{ id: moved.items[0].id, condition: 'damaged', note: 'Dent' }] };
  const here = await act(employee, 'arrive', line);
  assert.equal(here.status, 200, here.body.error);
  assert.deepEqual([here.body.pass.items[0].arrived_by, here.body.pass.items[0].returned_on], ['employee', null]);
  assert.equal((await kit(kits[0].id)).condition, 'damaged');
  assert.equal((await act(employee, 'arrive', { ...line, version: 3 })).status, 409);
  assert.equal((await act(employee, 'receive', { ...line, version: 3 })).status, 403);
  assert.equal((await act(store, 'receive', { ...line, version: 3 })).status, 200);
  assert.equal((await kit(kits[0].id)).status, 'available');
});

test('stopping a transfer leaves the kits at their site', async (t) => {
  const { store, admin, approver, kits, act, kit, pass, issued, approve } = await setUp(t);
  const first = await approve(await issued([kits[0]]));
  const moving = await issued([kits[0]], toSiteB);
  const old = await pass(first.id);
  assert.equal((await act(admin, 'cancel', { id: old.id, version: old.version, reason: 'x' })).status, 409);
  assert.equal((await act(approver, 'reject', { id: moving.id, version: 1, reason: 'Stay' })).status, 200);
  const stayed = await kit(kits[0].id);
  assert.deepEqual([stayed.pass_site, stayed.transfer_number, stayed.status], ['Site A', null, 'in use']);
  const next = await approve(await issued([kits[0]], toSiteB));
  assert.equal((await act(admin, 'cancel', { id: next.id, version: 2, reason: 'x' })).status, 409);
  assert.match((await act(store, 'issue', request([kits[1]], toSiteB))).body.error, /not out on a gate pass/);
});

test('a transfer without approval moves at once, from several passes', async (t) => {
  const { store, admin, kits, act, kit, pass, issued } = await setUp(t);
  await act(admin, 'settings', { next: 1, seen: 1, approval_required: 'no' });
  const one = await issued([kits[0]]);
  const two = await issued([kits[1]], { site_name: 'Site C' });
  const moved = await issued(kits.slice(0, 2), toSiteB);
  assert.deepEqual(moved.items.map((i) => i.from_site), ['Site A, Vadodara', 'Site C, Vadodara']);
  for (const { id } of [one, two]) {
    const source = await pass(id);
    assert.deepEqual([source.version, source.items[0].returned_on], [2, today()]);
  }
  assert.equal((await kit(kits[1].id)).pass_id, moved.id);
  const wrong = { id: one.id, version: 2, returned_on: today(), items: [{ id: 1, condition: 'good' }] };
  assert.equal((await act(store, 'arrive', wrong)).status, 409);
});

test('without storage photos are off and nothing is blocked', async (t) => {
  const { store } = await setUp(t);
  assert.equal((await call(photosApi, 'POST', store, { data: JPEG.toString('base64') })).status, 503);
  const { settings } = (await call(passesApi, 'GET', store)).body;
  assert.deepEqual([settings.photos_required, settings.photos], [true, { available: false, required: false }]);
});

test('photos are checked, private and used once', async (t) => {
  const { store, employee, admin, kits, act, issued } = await setUp(t);
  const files = memoryStore();
  const upload = (cookie, data = JPEG.toString('base64')) => call(photosApi, 'POST', cookie, { data });
  assert.equal((await upload('', undefined)).status, 401);
  assert.equal((await upload(store, Buffer.from('<svg>').toString('base64'))).status, 400);
  assert.equal((await upload(store, '')).status, 400);
  assert.equal((await upload(store, 'A'.repeat(3 * 1024 * 1024))).status, 413);

  assert.match((await act(store, 'issue', request([kits[0]]))).body.error, /at least one photo/);
  const { id } = (await upload(store)).body.photo;
  assert.equal((await act(admin, 'issue', request([kits[0]], { photos: [id] }))).status, 409);
  assert.equal((await act(store, 'issue', request([kits[0]], { photos: ['1'] }))).status, 400);
  assert.equal((await call(photosApi, 'GET', employee, null, { id: String(id) })).status, 404);

  const made = await issued([kits[0]], { photos: [id] });
  assert.equal((await act(store, 'issue', request([kits[1]], { photos: [id] }))).status, 409);
  const { photos } = (await call(passesApi, 'GET', employee, null, { id: String(made.id) })).body;
  assert.deepEqual(photos.map((p) => [p.id, p.stage, p.uploaded_by]), [[id, 'out', 'store']]);
  const seen = await call(photosApi, 'GET', employee, null, { id: String(id) });
  assert.deepEqual([seen.status, seen.headers['Content-Type'], seen.content], [200, 'image/jpeg', JPEG]);
  assert.equal((await call(photosApi, 'GET', '', null, { id: String(id) })).status, 401);
  assert.equal((await call(photosApi, 'DELETE', store, { id })).status, 404);

  await db.run("INSERT INTO photos (path, type, owner_id, uploaded_by, at) VALUES ('old', 'image/jpeg', 1, 'x', now() - interval '2 days')");
  files.set('old', JPEG);
  await upload(store);
  assert.equal(files.has('old'), false);
});

test('photos are compulsory on receiving and arrival, unless switched off', async (t) => {
  const { store, admin, kits, act, issued, approve } = await setUp(t);
  const first = await approve(await issued([kits[0]]));
  const moved = await approve(await issued([kits[0]], toSiteB));
  memoryStore();
  const line = { id: moved.id, version: 2, returned_on: today(), items: [{ id: moved.items[0].id, condition: 'good' }] };
  for (const action of ['arrive', 'receive']) assert.equal((await act(store, action, line)).status, 400);
  const { id } = (await call(photosApi, 'POST', store, { data: JPEG.toString('base64') })).body.photo;
  assert.equal((await act(store, 'arrive', { ...line, photos: [id] })).status, 200);
  await act(admin, 'settings', { next: 3, seen: 3, photos_required: 'no' });
  assert.equal((await act(store, 'receive', { ...line, version: 3 })).status, 200);
  assert.ok(first.id);
});

test('kits take photos when added and later', async (t) => {
  const { store, admin, employee } = await setUp(t);
  memoryStore();
  const upload = async () => (await call(photosApi, 'POST', store, { data: JPEG.toString('base64') })).body.photo.id;
  const blank = { kit_number: 'P1', name: 'Kit', status: 'available', condition: 'good' };
  assert.equal((await call(kitsApi, 'POST', store, blank)).status, 400);
  const first = await upload();
  const { kit } = (await call(kitsApi, 'POST', store, { ...blank, new_photos: [first] })).body;
  assert.deepEqual(kit.photos, [first]);
  const second = await upload();
  const edited = await call(kitsApi, 'PATCH', store, { ...kit, new_photos: [second] });
  assert.deepEqual([edited.body.kit.photos, edited.body.kit.version], [[first, second], 2]);
  assert.equal((await call(photosApi, 'DELETE', employee, { id: first })).status, 403);
  assert.equal((await call(photosApi, 'DELETE', store, { id: first })).status, 200);
  const { events } = (await call(kitsApi, 'GET', store, null, { history: String(kit.id) })).body;
  assert.deepEqual(events.map((e) => e.changes[0]?.label), ['Photo removed', 'Photos added', undefined]);
  assert.equal((await call(kitsApi, 'DELETE', admin, { id: kit.id })).status, 200);
  const [left] = await db.run('SELECT kit_id FROM photos WHERE id = $1', [second]);
  assert.equal(left.kit_id, null);
});

test('admins choose who approves', async (t) => {
  const { admin, employee } = await setUp(t);
  const list = (await call(usersApi, 'GET', admin)).body.users;
  const person = list.find((user) => user.login === 'employee');
  assert.equal(person.can_approve, false);
  const saved = await call(usersApi, 'PATCH', admin, { ...person, can_approve: true });
  assert.equal(saved.body.user.can_approve, true);
  assert.equal((await call(sessionApi, 'GET', employee)).body.user.can_approve, true);
  assert.equal((await call(usersApi, 'PATCH', employee, person)).status, 403);
});

test('a backup from before approvals still restores', async (t) => {
  openDatabase(t);
  const pass = {
    id: 1, fy: '26-27', num: 1, number: 'SLPL/26-27/GP/1', issued_at: '2026-12-01T00:00:00Z', issued_by: 'S', issued_to: 'R',
    designation: '', contact: '', site_name: 'A', site_location: 'B', purpose: 'TESTING', sign_manager: '', sign_gm: '',
    sign_other: '', created_by: 'S', version: 1,
  };
  const item = { id: 1, pass_id: 1, sn: 1, kit_id: 1, kit_number: 'K', name: 'Kit', make_model: '', serial_number: '', cond_out: 'good' };
  await restore({ passes: [pass], pass_items: [item], pass_settings: [{ id: 1, store_name: 'S', manager_name: '', gm_name: '', reminder_email: '' }] });
  assert.deepEqual(await db.run('SELECT kind, approval FROM passes'), [{ kind: 'issue', approval: 'approved' }]);
  assert.deepEqual(await db.run('SELECT approval_required FROM pass_settings'), [{ approval_required: true }]);
});
