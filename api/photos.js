// Upload and view photos. Files are private: they are only ever sent to
// someone signed in, and looked up by id, never by a path from the request.

const crypto = require('node:crypto');
const db = require('./_lib/db');
const auth = require('./_lib/auth');
const { route, HttpError, requireId } = require('./_lib/route');
const { getStore } = require('./_lib/photo-store');

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_UNUSED = 60;
const CLEAN_UP_BATCH = 50;
const JPEG_START = Buffer.from([0xff, 0xd8, 0xff]);

function requireStore() {
  const store = getStore();
  if (!store) throw new HttpError(503, 'Photo storage is not set up yet.');
  return store;
}

// The page always sends JPEG, whatever the camera made.
function readJpeg(value) {
  if (typeof value !== 'string' || !value) throw new HttpError(400, 'Choose a photo.');
  if (value.length > Math.ceil(MAX_BYTES / 3) * 4) throw new HttpError(413, 'That photo is too large.');
  const content = Buffer.from(value, 'base64');
  if (!content.subarray(0, JPEG_START.length).equals(JPEG_START)) throw new HttpError(400, 'That file is not a photo.');
  return content;
}

async function removeFiles(store, paths) {
  try {
    await store.remove(paths);
  } catch (err) {
    console.error('Deleted photos are still in storage:', err.message);
  }
}

// Photos uploaded for a form that was never saved. The rows go first, so a
// photo claimed at the same moment is left alone.
async function cleanUp(store) {
  const gone = await db.run(
    `DELETE FROM photos WHERE kit_id IS NULL AND pass_id IS NULL AND id IN (
       SELECT id FROM photos WHERE kit_id IS NULL AND pass_id IS NULL AND at < now() - interval '1 day'
        LIMIT ${CLEAN_UP_BATCH}) RETURNING path`);
  if (gone.length) await removeFiles(store, gone.map(({ path }) => path));
}

async function upload({ user, body }) {
  const store = requireStore();
  const content = readJpeg(body.data);
  await cleanUp(store);
  const [{ unused }] = await db.run(
    'SELECT count(*)::int AS unused FROM photos WHERE owner_id = $1 AND kit_id IS NULL AND pass_id IS NULL', [user.id]);
  if (unused >= MAX_UNUSED) throw new HttpError(429, 'Too many unsaved photos. Try again tomorrow.');
  const path = await store.put('photos/' + crypto.randomUUID() + '.jpg', content, 'image/jpeg');
  const [photo] = await db.run(
    "INSERT INTO photos (path, type, owner_id, uploaded_by) VALUES ($1, 'image/jpeg', $2, $3) RETURNING id",
    [path, user.id, user.name]);
  return { photo };
}

async function view({ req, res, user }) {
  const store = requireStore();
  const [photo] = await db.run(
    'SELECT path, type FROM photos WHERE id = $1 AND (kit_id IS NOT NULL OR pass_id IS NOT NULL OR owner_id = $2)',
    [requireId(req.query?.id), user.id]);
  const content = photo && (await store.get(photo.path));
  if (!content) throw new HttpError(404, 'There is no such photo.');
  res.setHeader('Content-Type', photo.type);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.status(200).end(content);
}

// Only register photos. Gate pass photos are a record of a handover and stay.
async function remove({ user, body }) {
  const store = requireStore();
  const [gone] = await db.run(
    `WITH gone AS (DELETE FROM photos WHERE id = $1 AND kit_id IS NOT NULL RETURNING path, kit_id
     ), logged AS (
       INSERT INTO kit_events (kit_id, kit_number, user_name, action, changes)
       SELECT k.id, k.kit_number, $2, 'changed', '[{"label": "Photo removed", "from": "", "to": "1"}]'
         FROM gone JOIN kits k ON k.id = gone.kit_id
     )
     SELECT path FROM gone`,
    [requireId(body.id), user.name]);
  if (!gone) throw new HttpError(404, 'There is no such photo.');
  await removeFiles(store, [gone.path]);
  return { ok: true };
}

module.exports = route({
  GET: { roles: auth.ROLES, run: view },
  POST: { roles: auth.ROLES, run: upload },
  DELETE: { roles: ['store', 'admin'], run: remove },
});
