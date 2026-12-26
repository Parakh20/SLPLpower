// Employee logins. Everyone signed in can see who works here and who approves;
// logins and every change are admin only.

const db = require('./_lib/db');
const auth = require('./_lib/auth');
const { route, HttpError, requireId, isDuplicate } = require('./_lib/route');
const { readLogin, readName } = require('./_lib/people');

const FIELDS = 'id, login, name, role, active, must_change, can_approve, version';
const PUBLIC_FIELDS = "id, name, role, (can_approve OR role = 'admin') AS can_approve";
const ADMIN = ['admin'];

function readRole(value) {
  if (!auth.ROLES.includes(value)) throw new HttpError(400, 'Choose a role.');
  return value;
}

async function readPasswordHash(password) {
  const problem = auth.passwordProblem(password);
  if (problem) throw new HttpError(400, problem);
  return auth.hashPassword(password);
}

async function list({ user }) {
  if (user.role === 'admin') {
    return { users: await db.run(`SELECT ${FIELDS} FROM users ORDER BY active DESC, lower(name)`) };
  }
  return { users: await db.run(`SELECT ${PUBLIC_FIELDS} FROM users WHERE active ORDER BY lower(name)`) };
}

async function create({ body }) {
  const values = [readLogin(body.login), readName(body.name), readRole(body.role)];
  const hash = await readPasswordHash(body.password);
  try {
    const [user] = await db.run(
      `INSERT INTO users (login, name, role, password_hash, can_approve) VALUES ($1, $2, $3, $4, $5) RETURNING ${FIELDS}`,
      [...values, hash, body.can_approve === true]
    );
    return { user };
  } catch (err) {
    if (isDuplicate(err)) throw new HttpError(409, 'That login name is already taken.');
    throw err;
  }
}

// A blank password keeps the current one. A new one is temporary: the employee
// is signed out and must replace it.
async function update({ user: admin, body }) {
  const id = requireId(body.id);
  const name = readName(body.name);
  const role = readRole(body.role);
  const active = body.active === true;
  if (id === admin.id && (role !== 'admin' || !active || body.password)) {
    throw new HttpError(400, 'You cannot change your own role or access here.');
  }
  const hash = body.password ? await readPasswordHash(body.password) : null;
  const [user] = await db.run(
    `UPDATE users SET name = $2, role = $3, active = $4, can_approve = $7,
            password_hash = coalesce($5::text, password_hash),
            must_change = must_change OR $5::text IS NOT NULL,
            version = version + 1
      WHERE id = $1 AND version = $6 RETURNING ${FIELDS}`,
    [id, name, role, active, hash, requireId(body.version), body.can_approve === true]
  );
  if (!user) throw new HttpError(409, 'Someone else changed this employee. Close this and try again.');
  if (hash || !active) await auth.endAllSessions(id);
  return { user };
}

module.exports = route({
  GET: { roles: auth.ROLES, run: list },
  POST: { roles: ADMIN, run: create },
  PATCH: { roles: ADMIN, run: update },
});
