// Gate passes and site transfers. Everyone signed in can look them up and
// confirm that a transfer arrived; store and admin issue, receive and extend;
// approvers approve or reject; only admin cancels an approved pass or changes
// settings. The statements themselves are in _lib/pass-sql.js.

const db = require('./_lib/db');
const auth = require('./_lib/auth');
const { clean } = require('./_lib/mail');
const { route, HttpError, requireId, isDuplicate } = require('./_lib/route');
const { readDate } = require('./_lib/kit-fields');
const { today, financialYear, required, readPass, readReturn } = require('./_lib/pass-fields');
const { photoRules, readPhotoIds } = require('./_lib/photos');
const sql = require('./_lib/pass-sql');

const MAX_PASSES = 1000;
const CONFLICT = 'Someone else changed this gate pass. Reopen it to see the latest details.';

async function getPass(id) {
  const [pass] = await db.run(sql.SELECT_PASS + ' WHERE p.id = $1', [requireId(id)]);
  if (!pass) throw new HttpError(404, 'There is no such gate pass.');
  return pass;
}

async function getSettings() {
  const fy = financialYear(today());
  const [[settings], photos] = await Promise.all([
    db.run(
      `SELECT store_name, manager_name, gm_name, approval_required, photos_required,
              coalesce((SELECT next FROM pass_numbers WHERE fy = $1), 1) AS next
         FROM pass_settings`,
      [fy]
    ),
    photoRules(),
  ]);
  return { ...settings, photos, fy, next_number: `${sql.PREFIX}/${fy}/GP/${settings.next}` };
}

async function read({ req }) {
  if (req.query?.id !== undefined) {
    const pass = await getPass(req.query.id);
    const [events, photos] = await Promise.all([
      db.run('SELECT id, user_name, detail, at FROM pass_events WHERE pass_id = $1 ORDER BY id DESC', [pass.id]),
      db.run('SELECT id, stage, uploaded_by, at FROM photos WHERE pass_id = $1 ORDER BY id', [pass.id]),
    ]);
    return { pass, events, photos };
  }
  // The newest passes, plus every older one with kits still out.
  const [passes, settings] = await Promise.all([
    db.run(`${sql.SELECT_PASS}
      WHERE p.id IN (SELECT id FROM passes ORDER BY issued_at DESC, id DESC LIMIT ${MAX_PASSES})
         OR (p.cancelled_at IS NULL AND EXISTS (SELECT 1 FROM pass_items i WHERE i.pass_id = p.id AND i.returned_on IS NULL))
      ORDER BY p.issued_at DESC, p.id DESC`),
    getSettings(),
  ]);
  return { passes, settings };
}

// These explain why an issue changed nothing: some kit was not free.
async function blockedKit(ids) {
  const [kit] = await db.run(
    `SELECT k.kit_number, k.holder, k.status, p.number, p.approval FROM kits k LEFT JOIN passes p ON p.id = k.pass_id
      WHERE k.id = ANY ($1::int[]) AND (k.pass_id IS NOT NULL OR k.status IN ('under repair', 'retired'))`,
    [ids]
  );
  if (!kit) return 'One of those kits is no longer in the register.';
  if (kit.approval === 'waiting') return `${kit.kit_number} is held for ${kit.number}, which is waiting for approval.`;
  if (kit.number) return `${kit.kit_number} is already out with ${kit.holder}. Receive it first, or make a transfer.`;
  return `${kit.kit_number} is marked ${kit.status}.`;
}

async function blockedTransfer(ids) {
  const [kit] = await db.run(
    `SELECT k.kit_number, k.pass_id, p.number, t.number AS transfer FROM kits k
       LEFT JOIN passes p ON p.id = k.pass_id LEFT JOIN passes t ON t.id = k.transfer_id
      WHERE k.id = ANY ($1::int[]) AND (k.pass_id IS NULL OR k.transfer_id IS NOT NULL OR p.approval <> 'approved')`,
    [ids]
  );
  if (!kit) return 'One of those kits is no longer in the register.';
  if (!kit.pass_id) return `${kit.kit_number} is not out on a gate pass. Issue it from the store instead.`;
  return `${kit.kit_number} is held for ${kit.transfer || kit.number}, which is waiting for approval.`;
}

function describeIssue(pass, isApproved) {
  if (pass.isOld) return { note: 'Entered this old paper pass', action: isApproved ? 'issued' : 'asked to issue' };
  const isTransfer = pass.kind === 'transfer';
  if (!isApproved) {
    return isTransfer
      ? { note: 'Asked for approval of this transfer', action: 'asked to transfer' }
      : { note: 'Asked for approval of this gate pass', action: 'asked to issue' };
  }
  return isTransfer
    ? { note: 'Issued this transfer', action: 'transferred' }
    : { note: 'Issued this gate pass', action: 'issued' };
}

async function issue({ user, body }) {
  const pass = readPass(body);
  const settings = await getSettings();
  if (pass.isOld && pass.fy === settings.fy && pass.num >= settings.next) {
    throw new HttpError(400, `New passes start at ${settings.next}, so an old pass needs a lower number. An admin can change this in Settings.`);
  }
  const photos = await readPhotoIds(body.photos, user, settings.photos.required && !pass.isOld);
  // Only an approver can vouch that an old paper pass was really signed.
  // Otherwise calling a new pass old would get round approval.
  const isApproved = !settings.approval_required || (pass.isOld && auth.canApprove(user));
  const { note, action } = describeIssue(pass, isApproved);
  const params = [
    JSON.stringify(pass.kits), pass.fy, pass.issuedAt, pass.issuedBy, pass.issuedTo, pass.designation, pass.contact,
    pass.siteName, pass.siteLocation, pass.expected, pass.purpose, pass.signOther, user.name, note, isApproved, action, photos,
  ];
  try {
    const [saved] = pass.isOld
      ? await db.run(sql.issueStatement(pass.kind, sql.GIVEN_NUMBER), [...params, pass.num])
      : await db.run(sql.issueStatement(pass.kind, sql.NEXT_NUMBER), params);
    if (!saved) {
      const ids = pass.kits.map(({ id }) => id);
      throw new HttpError(409, await (pass.kind === 'transfer' ? blockedTransfer(ids) : blockedKit(ids)));
    }
    return { pass: await getPass(saved.id) };
  } catch (err) {
    if (isDuplicate(err)) throw new HttpError(409, 'That gate pass number is already in the register.');
    throw err;
  }
}

async function currentPass(body) {
  const pass = await getPass(body.id);
  if (pass.version !== body.version) throw new HttpError(409, CONFLICT);
  if (pass.cancelled_at) throw new HttpError(409, 'This gate pass is cancelled.');
  return pass;
}

async function approvedPass(body) {
  const pass = await currentPass(body);
  if (pass.approval !== 'approved') throw new HttpError(409, 'This gate pass is still waiting for approval.');
  return pass;
}

async function waitingPass(body) {
  const pass = await currentPass(body);
  if (pass.approval !== 'waiting') throw new HttpError(409, 'This gate pass is already approved.');
  return pass;
}

async function finish(rows, id) {
  if (!rows.length) throw new HttpError(409, CONFLICT);
  return { pass: await getPass(id) };
}

async function approve({ user, body }) {
  const pass = await waitingPass(body);
  return finish(await db.run(sql.APPROVE, [pass.id, pass.version, user.name, 'Approved this gate pass']), pass.id);
}

async function reject({ user, body }) {
  const reason = required(body.reason, 200, 'Give a reason for rejecting.');
  const pass = await waitingPass(body);
  const rows = await db.run(sql.CANCEL,
    [pass.id, pass.version, user.name, reason, 'Rejected this gate pass: ' + reason, 'rejected', 'Gate pass rejected']);
  return finish(rows, pass.id);
}

const kitCount = (count) => `${count} ${count === 1 ? 'kit' : 'kits'}`;

async function receive({ user, body }) {
  const pass = await approvedPass(body);
  const { date, items } = readReturn(body, pass, (item) => !item.returned_on);
  const held = pass.items.find((item) => item.held_by && items.some(({ id }) => id === item.id));
  if (held) throw new HttpError(409, `${held.kit_number} is held for ${held.held_by}. Cancel that transfer first.`);
  const photos = await readPhotoIds(body.photos, user, (await photoRules()).required);
  const rows = await db.run(sql.RECEIVE,
    [pass.id, pass.version, JSON.stringify(items), date, user.name, 'Received ' + kitCount(items.length), photos]);
  return finish(rows, pass.id);
}

async function arrive({ user, body }) {
  const pass = await approvedPass(body);
  if (pass.kind !== 'transfer') throw new HttpError(409, 'Only a transfer is confirmed at the site.');
  const { date, items } = readReturn(body, pass, (item) => !item.returned_on && !item.arrived_on);
  const photos = await readPhotoIds(body.photos, user, (await photoRules()).required);
  const note = `Confirmed ${kitCount(items.length)} arrived at ${pass.site_name}`;
  const rows = await db.run(sql.ARRIVE, [pass.id, pass.version, JSON.stringify(items), date, user.name, note, photos]);
  return finish(rows, pass.id);
}

async function extend({ user, body }) {
  const pass = await approvedPass(body);
  if (pass.items.every((item) => item.returned_on)) throw new HttpError(409, 'Everything on this gate pass is already back.');
  const date = readDate(body.expected_return, 'Expected return');
  if (!date || date < today()) throw new HttpError(400, 'Choose today or a later date.');
  const note = `Changed the expected return from ${pass.expected_return || 'not set'} to ${date}`;
  return finish(await db.run(sql.EXTEND, [pass.id, pass.version, date, user.name, note]), pass.id);
}

// The store can withdraw its own request, but not a pass someone approved.
async function cancel({ user, body }) {
  const reason = required(body.reason, 200, 'Give a reason for cancelling.');
  const pass = await currentPass(body);
  const isApproved = pass.approval === 'approved';
  if (isApproved && user.role !== 'admin') throw new HttpError(403, 'Only an admin can cancel an approved gate pass.');
  if (isApproved && pass.kind === 'transfer') {
    throw new HttpError(409, 'These kits have already left their old site. Transfer them back, or receive them at the store.');
  }
  if (pass.items.some((item) => item.returned_on)) {
    throw new HttpError(409, 'Kits have already been received on this gate pass, so it cannot be cancelled.');
  }
  const held = pass.items.find((item) => item.held_by);
  if (held) throw new HttpError(409, `${held.kit_number} is held for ${held.held_by}. Cancel that transfer first.`);
  const rows = await db.run(sql.CANCEL,
    [pass.id, pass.version, user.name, reason, 'Cancelled this gate pass: ' + reason, pass.approval, 'Gate pass cancelled']);
  return finish(rows, pass.id);
}

// seen is the next number the admin was shown. The counter moves only if the
// admin changed it and nobody has issued a pass since, so it never goes back.
async function changeNextNumber(next, seen) {
  const [saved] = await db.run(
    `WITH fits AS (
       SELECT 1 AS yes WHERE NOT EXISTS (SELECT 1 FROM passes WHERE fy = $1 AND num >= $2::int)
     )
     INSERT INTO pass_numbers (fy, next) SELECT $1, $2::int FROM fits
     ON CONFLICT (fy) DO UPDATE SET next = excluded.next WHERE pass_numbers.next = $3::int RETURNING next`,
    [financialYear(today()), next, seen]
  );
  if (!saved) throw new HttpError(409, 'That number is already used, or a gate pass was just issued. Reopen Settings and check it.');
}

// true or false from a yes/no answer, null to leave the setting as it is.
const readChoice = (value) => (value === 'yes' ? true : value === 'no' ? false : null);

async function saveSettings({ body }) {
  const [next, seen] = [Number(body.next), Number(body.seen)];
  const isNumber = (value) => Number.isInteger(value) && value >= 1 && value <= 999999;
  if (!isNumber(next) || !isNumber(seen)) throw new HttpError(400, 'The next number must be a whole number.');
  if (next !== seen) await changeNextNumber(next, seen);
  await db.run(
    `UPDATE pass_settings SET store_name = $1, manager_name = $2, gm_name = $3,
       approval_required = coalesce($4::boolean, approval_required), photos_required = coalesce($5::boolean, photos_required)`,
    [clean(body.store_name, 80), clean(body.manager_name, 80), clean(body.gm_name, 80),
      readChoice(body.approval_required), readChoice(body.photos_required)]
  );
  return { settings: await getSettings() };
}

const isStore = (user) => user.role === 'store' || user.role === 'admin';
const isAdmin = (user) => user.role === 'admin';

const ACTIONS = new Map([
  ['issue', { run: issue, allows: isStore }],
  ['approve', { run: approve, allows: auth.canApprove }],
  ['reject', { run: reject, allows: auth.canApprove }],
  ['receive', { run: receive, allows: isStore }],
  // Whoever is at the site can confirm; their name goes on the record.
  ['arrive', { run: arrive, allows: () => true }],
  ['extend', { run: extend, allows: isStore }],
  ['cancel', { run: cancel, allows: isStore }],
  ['settings', { run: saveSettings, allows: isAdmin }],
]);

module.exports = route({
  GET: { roles: auth.ROLES, run: read },
  POST: {
    roles: auth.ROLES,
    async run(context) {
      const action = ACTIONS.get(context.body.action);
      if (!action) throw new HttpError(400, 'Unknown action.');
      if (!action.allows(context.user)) throw new HttpError(403, 'Your login does not allow this.');
      return action.run(context);
    },
  },
});
