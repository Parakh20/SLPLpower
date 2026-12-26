// Where photo files live: a private Vercel Blob store, readable only through
// api/photos.js. Connecting a store to the project sets BLOB_STORE_ID or
// BLOB_READ_WRITE_TOKEN; until then photos are switched off.

const YEAR_SECONDS = 365 * 24 * 60 * 60;

const blobStore = {
  async put(name, content, contentType) {
    const { put } = require('@vercel/blob');
    const { pathname } = await put(name, content, {
      access: 'private', contentType, addRandomSuffix: false, cacheControlMaxAge: YEAR_SECONDS,
    });
    return pathname;
  },
  async get(name) {
    const { get } = require('@vercel/blob');
    const found = await get(name, { access: 'private' });
    return found?.statusCode === 200 ? Buffer.from(await new Response(found.stream).arrayBuffer()) : null;
  },
  async remove(names) {
    const { del } = require('@vercel/blob');
    await del(names);
  },
};

let custom = null;

// null when no store is connected.
function getStore() {
  if (custom) return custom;
  return process.env.BLOB_STORE_ID || process.env.BLOB_READ_WRITE_TOKEN ? blobStore : null;
}

// Tests and the local dev server supply their own store here.
function useStore(store) {
  custom = store;
}

module.exports = { getStore, useStore };
