// Kits register. Everyone signed in can read it; store and admin can add and
// edit; only admin can delete. Every write also lands in kit_events, in the
// same statement, so the history cannot drift from the record.

const db = require('./_lib/db');
const auth = require('./_lib/auth');
const { route, HttpError, requireId, isDuplicate } = require('./_lib/route');
const { readKit, changesBetween } = require('./_lib/kit-fields');
const { ATTACH_WHERE, photoRules, readPhotoIds } = require('./_lib/photos');

const EDITORS = ['store', 'admin'];
const MAX_KITS = 2000;
const MAX_EVENTS = 100;

const COLUMNS = `id, pass_id, assigned_to, kit_number, name, make_model, serial_number, location, holder, status,
  condition, cal_last::text AS cal_last, cal_due::text AS cal_due, cal_certificate, notes,
  items, version, cal_due - (now() AT TIME ZONE 'Asia/Kolkata')::date AS cal_days,
  (SELECT p.number FROM passes p WHERE p.id = pass_id) AS pass_number,
  (SELECT p.site_name FROM passes p WHERE p.id = pass_id) AS pass_site,
  coalesce((SELECT p.approval = 'waiting' FROM passes p WHERE p.id = pass_id), false) AS pass_waiting,
  (SELECT p.number FROM passes p WHERE p.id = transfer_id) AS transfer_number,
  (SELECT coalesce(jsonb_agg(f.id ORDER BY f.id), '[]') FROM photos f WHERE f.kit_id = kits.id) AS photos`;

const CONFLICT = 'Someone else changed this kit. Reopen it to see the latest details.';

// Matches the $1 to $14 order in the statements below.
const toParams = (kit) => [
  kit.kit_number, kit.name, kit.make_model, kit.serial_number, kit.location, kit.holder,
  kit.status, kit.condition, kit.cal_last, kit.cal_due, kit.cal_certificate, kit.notes,
  JSON.stringify(kit.items), kit.assigned_to,
];

async function getKit(id) {
  const [kit] = await db.run(`SELECT ${COLUMNS} FROM kits WHERE id = $1`, [id]);
  return kit;
}

const attachPhotos = (ids) =>
  `UPDATE photos SET kit_id = saved.id, stage = 'kit' FROM saved WHERE ${ATTACH_WHERE(ids)}`;

// Reads the kit back afterwards, so that it includes photos just attached.
async function saveKit(text, params) {
  try {
    const [saved] = await db.run(text, params);
    return saved && (await getKit(saved.id));
  } catch (err) {
    if (isDuplicate(err)) throw new HttpError(409, 'That kit number is already in the register.');
    throw err;
  }
}

async function read({ req }) {
  if (req.query?.history === undefined) {
    const [kits, photos] = await Promise.all([
      db.run(`SELECT ${COLUMNS} FROM kits ORDER BY lower(kit_number) LIMIT ${MAX_KITS}`),
      photoRules(),
    ]);
    return { kits, photos };
  }
  const events = await db.run(
    `SELECT id, user_name, action, changes, at FROM kit_events WHERE kit_id = $1
      ORDER BY id DESC LIMIT ${MAX_EVENTS}`,
    [requireId(req.query.history)]
  );
  return { events };
}

async function create({ user, body }) {
  const wanted = readKit(body);
  const photos = await readPhotoIds(body.new_photos, user, (await photoRules()).required);
  const kit = await saveKit(
    `WITH saved AS (
       INSERT INTO kits (kit_number, name, make_model, serial_number, location, holder, status,
         condition, cal_last, cal_due, cal_certificate, notes, items, assigned_to)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::date, $10::date, $11, $12, $13::text::jsonb, $14)
       RETURNING *
     ), logged AS (
       INSERT INTO kit_events (kit_id, kit_number, user_name, action)
       SELECT id, kit_number, $15, 'added' FROM saved
     ), attached AS (${attachPhotos('$16')})
     SELECT id FROM saved`,
    [...toParams(wanted), user.name, photos]
  );
  return { kit };
}

async function update({ user, body }) {
  const id = requireId(body.id);
  const wanted = readKit(body);
  const photos = await readPhotoIds(body.new_photos, user, false);
  const current = await getKit(id);
  if (!current) throw new HttpError(404, 'That kit is no longer in the register.');
  if (current.version !== body.version) throw new HttpError(409, CONFLICT);
  // While a kit is out, only its gate pass decides who has it.
  const next = current.pass_id ? { ...wanted, status: current.status, holder: current.holder } : wanted;
  const added = photos.length ? [{ label: 'Photos added', from: '', to: String(photos.length) }] : [];
  const changes = [...changesBetween(current, next), ...added];
  if (!changes.length) return { kit: current };

  const kit = await saveKit(
    `WITH saved AS (
       UPDATE kits SET kit_number = $1, name = $2, make_model = $3, serial_number = $4,
         location = $5, holder = $6, status = $7, condition = $8, cal_last = $9::date,
         cal_due = $10::date, cal_certificate = $11, notes = $12, items = $13::text::jsonb,
         assigned_to = $14,
         version = version + 1, updated_at = now()
       WHERE id = $15 AND version = $16 RETURNING *
     ), logged AS (
       INSERT INTO kit_events (kit_id, kit_number, user_name, action, changes)
       SELECT id, kit_number, $17, 'changed', $18::text::jsonb FROM saved
     ), attached AS (${attachPhotos('$19')})
     SELECT id FROM saved`,
    [...toParams(next), id, current.version, user.name, JSON.stringify(changes), photos]
  );
  if (!kit) throw new HttpError(409, CONFLICT);
  return { kit };
}

async function remove({ user, body }) {
  const [gone] = await db.run(
    `WITH gone AS (DELETE FROM kits WHERE id = $1 AND pass_id IS NULL RETURNING id, kit_number),
     loose AS (UPDATE photos SET kit_id = NULL FROM gone WHERE photos.kit_id = gone.id)
     INSERT INTO kit_events (kit_id, kit_number, user_name, action)
     SELECT id, kit_number, $2, 'deleted' FROM gone RETURNING kit_id`,
    [requireId(body.id), user.name]
  );
  if (!gone) throw new HttpError(409, 'That kit is out on a gate pass, or is no longer in the register.');
  return { ok: true };
}

module.exports = route({
  GET: { roles: auth.ROLES, run: read },
  POST: { roles: EDITORS, run: create },
  PATCH: { roles: EDITORS, run: update },
  DELETE: { roles: ['admin'], run: remove },
});
