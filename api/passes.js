// Gate passes. Everyone signed in can look them up; store and admin issue,
// receive and extend; only admin cancels or changes settings.
//
// Each write is one SQL statement, so a pass, its lines and the kits it moves
// always change together. Writes to an existing pass start by bumping its
// version, and do nothing if someone else got there first.

const db = require('./_lib/db');
const auth = require('./_lib/auth');
const { clean } = require('./_lib/mail');
const { route, HttpError, requireId, isDuplicate } = require('./_lib/route');
const { readDate } = require('./_lib/kit-fields');
const { today, financialYear, required, readPass, readReturn } = require('./_lib/pass-fields');

const MAX_PASSES = 1000;
const PREFIX = 'SLPL';
const CONFLICT = 'Someone else changed this gate pass. Reopen it to see the latest details.';

const SELECT_PASS = `SELECT p.id, p.fy, p.num, p.number, p.issued_at, p.issued_by, p.issued_to, p.designation,
    p.contact, p.site_name, p.site_location, p.expected_return::text AS expected_return, p.purpose,
    p.sign_manager, p.sign_gm, p.sign_other, p.created_by, p.cancelled_at, p.cancelled_by, p.cancel_reason, p.version,
    (p.issued_at AT TIME ZONE 'Asia/Kolkata')::date::text AS issued_on,
    (now() AT TIME ZONE 'Asia/Kolkata')::date - p.expected_return AS days_late,
    (SELECT jsonb_agg(jsonb_build_object('id', i.id, 'sn', i.sn, 'kit_number', i.kit_number, 'name', i.name,
        'make_model', i.make_model, 'serial_number', i.serial_number, 'cond_out', i.cond_out,
        'returned_on', i.returned_on, 'cond_in', i.cond_in, 'received_by', i.received_by,
        'return_note', i.return_note) ORDER BY i.sn)
       FROM pass_items i WHERE i.pass_id = p.id) AS items
  FROM passes p`;

async function getPass(id) {
  const [pass] = await db.run(SELECT_PASS + ' WHERE p.id = $1', [requireId(id)]);
  if (!pass) throw new HttpError(404, 'There is no such gate pass.');
  return pass;
}

async function getSettings() {
  const fy = financialYear(today());
  const [settings] = await db.run(
    `SELECT store_name, manager_name, gm_name,
            coalesce((SELECT next FROM pass_numbers WHERE fy = $1), 1) AS next
       FROM pass_settings`,
    [fy]
  );
  return { ...settings, fy, next_number: `${PREFIX}/${fy}/GP/${settings.next}` };
}

async function read({ req }) {
  if (req.query?.id !== undefined) {
    const pass = await getPass(req.query.id);
    const events = await db.run('SELECT id, user_name, detail, at FROM pass_events WHERE pass_id = $1 ORDER BY id DESC', [pass.id]);
    return { pass, events };
  }
  // The newest passes, plus every older one with kits still out.
  const [passes, settings] = await Promise.all([
    db.run(`${SELECT_PASS}
      WHERE p.id IN (SELECT id FROM passes ORDER BY issued_at DESC, id DESC LIMIT ${MAX_PASSES})
         OR (p.cancelled_at IS NULL AND EXISTS (SELECT 1 FROM pass_items i WHERE i.pass_id = p.id AND i.returned_on IS NULL))
      ORDER BY p.issued_at DESC, p.id DESC`),
    getSettings(),
  ]);
  return { passes, settings };
}

// Explains why an issue changed nothing: some kit was not free.
async function blockedKit(ids) {
  const [kit] = await db.run(
    `SELECT kit_number, holder, status, pass_id FROM kits
      WHERE id = ANY ($1::int[]) AND (pass_id IS NOT NULL OR status IN ('under repair', 'retired'))`,
    [ids]
  );
  if (!kit) return 'One of those kits is no longer in the register.';
  if (kit.pass_id) return `${kit.kit_number} is already out with ${kit.holder}. Receive it first.`;
  return `${kit.kit_number} is marked ${kit.status}.`;
}

const NEXT_NUMBER = `INSERT INTO pass_numbers (fy, next) SELECT $2, 2 FROM ready
  ON CONFLICT (fy) DO UPDATE SET next = pass_numbers.next + 1 RETURNING next - 1 AS num`;

const issueStatement = (numberSource) => `
  WITH wanted AS (
    SELECT * FROM jsonb_to_recordset($1::text::jsonb) AS w (sn int, id int, condition text)
  ), free AS (
    SELECT k.* FROM kits k
     WHERE k.id IN (SELECT id FROM wanted) AND k.pass_id IS NULL AND k.status NOT IN ('under repair', 'retired')
     ORDER BY k.id FOR UPDATE
  ), ready AS (
    SELECT 1 AS yes WHERE (SELECT count(*) FROM free) = (SELECT count(*) FROM wanted)
  ), numbered AS (${numberSource}
  ), pass AS (
    INSERT INTO passes (fy, num, number, issued_at, issued_by, issued_to, designation, contact, site_name,
        site_location, expected_return, purpose, sign_other, created_by, sign_manager, sign_gm)
    SELECT $2, n.num, '${PREFIX}/' || $2::text || '/GP/' || n.num, $3::timestamptz, $4, $5, $6, $7, $8, $9,
        $10::date, $11, $12, $13, s.manager_name, s.gm_name
      FROM numbered n, pass_settings s
    RETURNING id, number, issued_to, site_name
  ), lines AS (
    INSERT INTO pass_items (pass_id, sn, kit_id, kit_number, name, make_model, serial_number, cond_out)
    SELECT p.id, w.sn, f.id, f.kit_number, f.name, f.make_model, f.serial_number, w.condition
      FROM pass p, free f JOIN wanted w ON w.id = f.id
  ), moved AS (
    UPDATE kits k SET pass_id = p.id, status = 'in use', holder = p.issued_to, condition = w.condition,
        version = k.version + 1, updated_at = now()
      FROM pass p, wanted w WHERE k.id = w.id
    RETURNING k.id, k.kit_number
  ), logged AS (
    INSERT INTO kit_events (kit_id, kit_number, user_name, action, changes)
    SELECT m.id, m.kit_number, $13, 'issued', jsonb_build_array(
        jsonb_build_object('label', 'Gate pass', 'from', '', 'to', p.number),
        jsonb_build_object('label', 'With', 'from', '', 'to', p.issued_to || ', ' || p.site_name))
      FROM moved m, pass p
  ), noted AS (
    INSERT INTO pass_events (pass_id, user_name, detail) SELECT id, $13, $14 FROM pass
  )
  SELECT id FROM pass`;

async function issue({ user, body }) {
  const pass = readPass(body);
  if (pass.isOld && pass.fy === financialYear(today())) {
    const { next } = await getSettings();
    if (pass.num >= next) {
      throw new HttpError(400, `New passes start at ${next}, so an old pass needs a lower number. An admin can change this in Settings.`);
    }
  }
  const params = [
    JSON.stringify(pass.kits), pass.fy, pass.issuedAt, pass.issuedBy, pass.issuedTo, pass.designation, pass.contact,
    pass.siteName, pass.siteLocation, pass.expected, pass.purpose, pass.signOther, user.name,
    pass.isOld ? 'Entered this old paper pass' : 'Issued this gate pass',
  ];
  try {
    const [saved] = pass.isOld
      ? await db.run(issueStatement('SELECT $15::int AS num FROM ready'), [...params, pass.num])
      : await db.run(issueStatement(NEXT_NUMBER), params);
    if (!saved) throw new HttpError(409, await blockedKit(pass.kits.map(({ id }) => id)));
    return { pass: await getPass(saved.id) };
  } catch (err) {
    if (isDuplicate(err)) throw new HttpError(409, 'That gate pass number is already in the register.');
    throw err;
  }
}

async function openPass(body) {
  const pass = await getPass(body.id);
  if (pass.version !== body.version) throw new HttpError(409, CONFLICT);
  if (pass.cancelled_at) throw new HttpError(409, 'This gate pass is cancelled.');
  return pass;
}

async function finish(rows, id) {
  if (!rows.length) throw new HttpError(409, CONFLICT);
  return { pass: await getPass(id) };
}

const BUMP = 'version = version + 1 WHERE id = $1 AND version = $2 AND cancelled_at IS NULL RETURNING id, number';

async function receive({ user, body }) {
  const pass = await openPass(body);
  const { date, items } = readReturn(body, pass);
  const detail = `Received ${items.length} ${items.length === 1 ? 'kit' : 'kits'}`;
  const rows = await db.run(
    `WITH pass AS (UPDATE passes SET ${BUMP}
     ), came AS (
       SELECT * FROM jsonb_to_recordset($3::text::jsonb) AS c (id int, condition text, note text)
     ), back AS (
       UPDATE pass_items i SET returned_on = $4::date, cond_in = c.condition, received_by = $5, return_note = c.note
         FROM came c, pass p WHERE i.id = c.id AND i.pass_id = p.id AND i.returned_on IS NULL
       RETURNING i.kit_id, i.cond_in, i.return_note
     ), moved AS (
       UPDATE kits k SET pass_id = NULL, status = 'available', holder = '', condition = b.cond_in,
           version = k.version + 1, updated_at = now()
         FROM back b, pass p WHERE k.id = b.kit_id AND k.pass_id = p.id
       RETURNING k.id, k.kit_number, b.cond_in, b.return_note
     ), logged AS (
       INSERT INTO kit_events (kit_id, kit_number, user_name, action, changes)
       SELECT m.id, m.kit_number, $5, 'received', jsonb_build_array(
           jsonb_build_object('label', 'Gate pass', 'from', '', 'to', p.number),
           jsonb_build_object('label', 'Returned', 'from', '', 'to', concat_ws(', ', m.cond_in, nullif(m.return_note, ''))))
         FROM moved m, pass p
     ), noted AS (
       INSERT INTO pass_events (pass_id, user_name, detail) SELECT id, $5, $6 FROM pass
     )
     SELECT id FROM pass`,
    [pass.id, pass.version, JSON.stringify(items), date, user.name, detail]
  );
  return finish(rows, pass.id);
}

async function extend({ user, body }) {
  const pass = await openPass(body);
  if (pass.items.every((item) => item.returned_on)) throw new HttpError(409, 'Everything on this gate pass is already back.');
  const date = readDate(body.expected_return, 'Expected return');
  if (!date || date < today()) throw new HttpError(400, 'Choose today or a later date.');
  const rows = await db.run(
    `WITH pass AS (UPDATE passes SET expected_return = $3::date, ${BUMP}
     ), noted AS (INSERT INTO pass_events (pass_id, user_name, detail) SELECT id, $4, $5 FROM pass)
     SELECT id FROM pass`,
    [pass.id, pass.version, date, user.name, `Changed the expected return from ${pass.expected_return || 'not set'} to ${date}`]
  );
  return finish(rows, pass.id);
}

function requireAdmin(user) {
  if (user.role !== 'admin') throw new HttpError(403, 'Only an admin can do this.');
}

async function cancel({ user, body }) {
  requireAdmin(user);
  const reason = required(body.reason, 200, 'Give a reason for cancelling.');
  const pass = await openPass(body);
  if (pass.items.some((item) => item.returned_on)) {
    throw new HttpError(409, 'Kits have already been received on this gate pass, so it cannot be cancelled.');
  }
  const rows = await db.run(
    `WITH pass AS (UPDATE passes SET cancelled_at = now(), cancelled_by = $3, cancel_reason = $4, ${BUMP}
     ), moved AS (
       UPDATE kits k SET pass_id = NULL, status = 'available', holder = '', version = k.version + 1, updated_at = now()
         FROM pass p WHERE k.pass_id = p.id RETURNING k.id, k.kit_number
     ), logged AS (
       INSERT INTO kit_events (kit_id, kit_number, user_name, action, changes)
       SELECT m.id, m.kit_number, $3, 'returned to stock',
           jsonb_build_array(jsonb_build_object('label', 'Gate pass cancelled', 'from', '', 'to', p.number))
         FROM moved m, pass p
     ), noted AS (INSERT INTO pass_events (pass_id, user_name, detail) SELECT id, $3, $5 FROM pass)
     SELECT id FROM pass`,
    [pass.id, pass.version, user.name, reason, 'Cancelled this gate pass: ' + reason]
  );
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

async function saveSettings({ user, body }) {
  requireAdmin(user);
  const [next, seen] = [Number(body.next), Number(body.seen)];
  const isNumber = (value) => Number.isInteger(value) && value >= 1 && value <= 999999;
  if (!isNumber(next) || !isNumber(seen)) throw new HttpError(400, 'The next number must be a whole number.');
  if (next !== seen) await changeNextNumber(next, seen);
  await db.run('UPDATE pass_settings SET store_name = $1, manager_name = $2, gm_name = $3', [
    clean(body.store_name, 80), clean(body.manager_name, 80), clean(body.gm_name, 80),
  ]);
  return { settings: await getSettings() };
}

const ACTIONS = new Map([
  ['issue', issue],
  ['receive', receive],
  ['extend', extend],
  ['cancel', cancel],
  ['settings', saveSettings],
]);

module.exports = route({
  GET: { roles: auth.ROLES, run: read },
  POST: {
    roles: ['store', 'admin'],
    async run(context) {
      const action = ACTIONS.get(context.body.action);
      if (!action) throw new HttpError(400, 'Unknown action.');
      return action(context);
    },
  },
});
