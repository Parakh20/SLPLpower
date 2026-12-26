// Rules for photos. A photo is uploaded first, on its own, and belongs to
// nothing until a kit or gate pass is saved with its id.

const db = require('./db');
const { getStore } = require('./photo-store');
const { HttpError } = require('./route');

const MAX_PHOTOS = 20;

// SQL for claiming uploaded photos. ids is the placeholder of an int[] parameter.
const ATTACH_WHERE = (ids) => `photos.id = ANY (${ids}::int[]) AND photos.kit_id IS NULL AND photos.pass_id IS NULL`;

// Photos cannot be compulsory before there is somewhere to keep them.
async function photoRules() {
  const available = Boolean(getStore());
  const [settings] = await db.run('SELECT photos_required FROM pass_settings');
  return { available, required: available && settings.photos_required };
}

async function readPhotoIds(list, user, isRequired) {
  const ids = list ?? [];
  if (!Array.isArray(ids) || !ids.every((id) => Number.isInteger(id) && id > 0 && id <= 2147483647)) {
    throw new HttpError(400, 'Those photos are not valid.');
  }
  if (isRequired && !ids.length) throw new HttpError(400, 'Add at least one photo.');
  if (ids.length > MAX_PHOTOS) throw new HttpError(400, 'Add up to ' + MAX_PHOTOS + ' photos at a time.');
  if (!ids.length) return [];
  const [{ found }] = await db.run(
    `SELECT count(*)::int AS found FROM photos WHERE ${ATTACH_WHERE('$1')} AND owner_id = $2`, [ids, user.id]);
  if (found !== ids.length) throw new HttpError(409, 'A photo has expired or was already used. Add the photos again.');
  return ids;
}

module.exports = { ATTACH_WHERE, photoRules, readPhotoIds };
