// Sign in, sign out, first-time setup and password changes.
// SETUP_CODE (12+ characters, Vercel project settings) is needed once, to
// create the first admin.

const db = require('./_lib/db');
const auth = require('./_lib/auth');
const { clean } = require('./_lib/mail');
const { route, HttpError } = require('./_lib/route');
const { readLogin, readName } = require('./_lib/people');

const MIN_SETUP_CODE = 12;
const SETUP_KEY = '(setup)';

const publicUser = (user) => ({
  id: user.id, login: user.login, name: user.name, role: user.role, must_change: user.must_change,
  can_approve: auth.canApprove(user),
});

async function needsSetup() {
  const [row] = await db.run('SELECT EXISTS (SELECT 1 FROM users) AS found');
  return !row.found;
}

async function guardAttempts(key, ip) {
  if (await auth.isThrottled(key, ip)) {
    throw new HttpError(429, 'Too many attempts. Wait 15 minutes and try again.');
  }
}

async function setup({ req, res, body }) {
  const ip = auth.clientIp(req);
  await guardAttempts(SETUP_KEY, ip);
  const expected = process.env.SETUP_CODE || '';
  if (expected.length < MIN_SETUP_CODE) throw new HttpError(503, 'SETUP_CODE is not configured.');
  if (!auth.secretsMatch(body.code, expected)) throw new HttpError(403, 'That setup code is not right.');

  const login = readLogin(body.login);
  const name = readName(body.name);
  const problem = auth.passwordProblem(body.password);
  if (problem) throw new HttpError(400, problem);

  const [user] = await db.run(
    `INSERT INTO users (login, name, role, password_hash, must_change)
     SELECT $1, $2, 'admin', $3, false WHERE NOT EXISTS (SELECT 1 FROM users)
     RETURNING id, login, name, role, must_change`,
    [login, name, await auth.hashPassword(body.password)]
  );
  if (!user) throw new HttpError(409, 'Setup is already finished. Please sign in.');
  await auth.startSession(res, user.id);
  return { user: publicUser(user) };
}

async function login({ req, res, body }) {
  const name = clean(body.login, 60).toLowerCase();
  const password = typeof body.password === 'string' ? body.password.slice(0, 201) : '';
  const ip = auth.clientIp(req);
  await guardAttempts(name, ip);

  const [user] = await db.run('SELECT * FROM users WHERE login = $1 AND active', [name]);
  const matches = await auth.verifyPassword(password, user ? user.password_hash : auth.DUMMY_HASH);
  if (!user || !matches) throw new HttpError(401, 'Login name or password is not right.');

  await auth.clearAttempts(name, ip);
  await auth.startSession(res, user.id);
  return { user: publicUser(user) };
}

async function logout({ req, res }) {
  await auth.endSession(req, res);
  return { ok: true };
}

async function changePassword({ req, res, body }) {
  const session = await auth.currentUser(req);
  if (!session) throw new HttpError(401, 'Please sign in.');
  const ip = auth.clientIp(req);
  await guardAttempts(session.login, ip);

  const [user] = await db.run('SELECT password_hash FROM users WHERE id = $1', [session.id]);
  const current = typeof body.current === 'string' ? body.current.slice(0, 201) : '';
  if (!(await auth.verifyPassword(current, user.password_hash))) {
    throw new HttpError(403, 'Your current password is not right.');
  }
  const problem = auth.passwordProblem(body.password);
  if (problem) throw new HttpError(400, problem);
  if (body.password === current) throw new HttpError(400, 'Choose a password you have not just used.');

  // Matching the verified hash means an admin reset made meanwhile wins.
  const [changed] = await db.run(
    `UPDATE users SET password_hash = $2, must_change = false, version = version + 1
      WHERE id = $1 AND password_hash = $3 AND active RETURNING id`,
    [session.id, await auth.hashPassword(body.password), user.password_hash]
  );
  if (!changed) throw new HttpError(409, 'Your login was changed by an admin. Please sign in again.');
  await auth.endAllSessions(session.id);
  await auth.clearAttempts(session.login, ip);
  await auth.startSession(res, session.id);
  return { user: publicUser({ ...session, must_change: false }) };
}

const ACTIONS = new Map([
  ['setup', setup],
  ['login', login],
  ['logout', logout],
  ['password', changePassword],
]);

module.exports = route({
  GET: {
    async run({ req }) {
      const user = await auth.currentUser(req);
      return { user: user && publicUser(user), needsSetup: !user && (await needsSetup()) };
    },
  },
  POST: {
    async run(context) {
      const action = ACTIONS.get(context.body.action);
      if (!action) throw new HttpError(400, 'Unknown action.');
      return action(context);
    },
  },
});
