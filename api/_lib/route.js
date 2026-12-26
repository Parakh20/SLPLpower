// Request plumbing shared by the employee tools: method dispatch, JSON body
// parsing, sign-in and role checks, and error responses.

const db = require('./db');
const auth = require('./auth');
const { readBody } = require('./mail');

class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function parseBody(req) {
  // Cross-site forms cannot send JSON without a preflight, so this backs up
  // the SameSite cookie against request forgery.
  if (!String(req.headers?.['content-type'] || '').startsWith('application/json')) {
    throw new HttpError(415, 'Send JSON.');
  }
  const body = await Promise.resolve().then(() => readBody(req)).catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'Malformed request.');
  }
  return body;
}

async function authorise(req, roles) {
  const user = await auth.currentUser(req);
  if (!user) throw new HttpError(401, 'Please sign in.');
  if (user.must_change) throw new HttpError(403, 'Choose a new password first.', 'must_change');
  if (!roles.includes(user.role)) throw new HttpError(403, 'Your login does not allow this.');
  return user;
}

// methods: { GET: { roles?, run({ req, res, user, body }) -> JSON } }
// Leave out roles only for endpoints that do their own checks.
function route(methods) {
  return async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    const method = Object.hasOwn(methods, req.method) ? methods[req.method] : null;
    if (!method) {
      res.setHeader('Allow', Object.keys(methods).join(', '));
      return res.status(405).json({ error: 'Method not allowed.' });
    }
    if (!db.isConfigured()) {
      console.error('DATABASE_URL is not configured');
      return res.status(503).json({ error: 'The employee tools are not set up yet.' });
    }
    try {
      const user = method.roles ? await authorise(req, method.roles) : null;
      const body = req.method === 'GET' ? null : await parseBody(req);
      const result = await method.run({ req, res, user, body });
      // Endpoints that send a file answer for themselves and return nothing.
      return result === undefined ? undefined : res.status(200).json(result);
    } catch (err) {
      if (err instanceof HttpError) {
        return res.status(err.status).json({ error: err.message, code: err.code });
      }
      console.error('Employee tools request failed:', err);
      return res.status(500).json({ error: 'Something went wrong. Please try again.' });
    }
  };
}

function requireId(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id < 1 || id > 2147483647) throw new HttpError(400, 'Unknown record.');
  return id;
}

const isDuplicate = (err) => err?.code === '23505';

module.exports = { route, HttpError, requireId, isDuplicate };
