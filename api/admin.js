// Backup pages and reminder settings. Admin only.

const db = require('./_lib/db');
const { clean, isEmail } = require('./_lib/mail');
const { route, HttpError } = require('./_lib/route');
const { TABLES, readPage } = require('./_lib/backup');
const { sendReminder } = require('./_lib/reminders');

const ADMIN = ['admin'];

async function read({ req }) {
  const { table, after } = req.query || {};
  if (table === undefined) {
    const [settings] = await db.run('SELECT reminder_email FROM pass_settings');
    return { settings, tables: TABLES };
  }
  const start = Number(after || 0);
  if (!TABLES.includes(table) || !Number.isInteger(start) || start < 0) throw new HttpError(400, 'Unknown backup page.');
  return readPage(table, start);
}

async function saveSettings(body) {
  const email = clean(body.reminder_email, 200);
  if (email && !isEmail(email)) throw new HttpError(400, 'Enter a valid email address.');
  const [settings] = await db.run('UPDATE pass_settings SET reminder_email = $1 RETURNING reminder_email', [email]);
  return { settings };
}

async function remind() {
  const [{ reminder_email: to }] = await db.run('SELECT reminder_email FROM pass_settings');
  if (!to) throw new HttpError(400, 'Save an email address first.');
  if (!process.env.RESEND_API_KEY) throw new HttpError(503, 'Email is not configured here.');
  try {
    return await sendReminder();
  } catch (err) {
    console.error('Reminder failed:', err.message);
    throw new HttpError(502, 'The email could not be sent. Please try again.');
  }
}

module.exports = route({
  GET: { roles: ADMIN, run: read },
  POST: {
    roles: ADMIN,
    async run({ body }) {
      if (body.action === 'settings') return saveSettings(body);
      if (body.action === 'remind') return remind();
      throw new HttpError(400, 'Unknown action.');
    },
  },
});
