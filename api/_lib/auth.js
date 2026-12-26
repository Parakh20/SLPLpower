// Passwords, sessions, sign-in throttling and roles for the employee tools.

const crypto = require('node:crypto');
const { promisify } = require('node:util');
const db = require('./db');

const scrypt = promisify(crypto.scrypt);

const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const KEY_LENGTH = 32;
const COOKIE = '__Host-slpl_session';
const SESSION_SECONDS = 7 * 24 * 60 * 60;
const MIN_PASSWORD = 10;
const MAX_PASSWORD = 200;

const ROLES = ['employee', 'store', 'admin'];

// Attempts allowed per 15 minutes. Each address counts at most sameLoginAndIp
// times towards sameLogin, so one stranger cannot lock a colleague out.
const LIMITS = { sameLoginAndIp: 8, sameIp: 30, sameLogin: 160 };

const sha256 = (value) => crypto.createHash('sha256').update(value).digest();

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, KEY_LENGTH, SCRYPT);
  return salt.toString('hex') + ':' + key.toString('hex');
}

async function verifyPassword(password, stored) {
  const [salt, key] = stored.split(':').map((part) => Buffer.from(part, 'hex'));
  return crypto.timingSafeEqual(await scrypt(password, salt, KEY_LENGTH, SCRYPT), key);
}

// Compared when the login is unknown, so timing does not reveal which logins exist.
const DUMMY_HASH = '00'.repeat(16) + ':' + '00'.repeat(KEY_LENGTH);

function passwordProblem(password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) {
    return 'Use a password of at least ' + MIN_PASSWORD + ' characters.';
  }
  if (password.length > MAX_PASSWORD) return 'That password is too long.';
  return null;
}

function secretsMatch(given, expected) {
  return typeof given === 'string' && crypto.timingSafeEqual(sha256(given), sha256(expected));
}

function readToken(req) {
  const pairs = String(req.headers?.cookie || '').split(';').map((pair) => pair.trim());
  const match = pairs.find((pair) => pair.startsWith(COOKIE + '='));
  return match ? match.slice(COOKIE.length + 1) : '';
}

function setCookie(res, value, maxAge) {
  res.setHeader(
    'Set-Cookie',
    COOKIE + '=' + value + '; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=' + maxAge
  );
}

async function startSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  await db.run('DELETE FROM sessions WHERE expires_at < now()');
  await db.run(
    "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + $3::int * interval '1 second')",
    [sha256(token).toString('hex'), userId, SESSION_SECONDS]
  );
  setCookie(res, token, SESSION_SECONDS);
}

async function endSession(req, res) {
  await db.run('DELETE FROM sessions WHERE token_hash = $1', [sha256(readToken(req)).toString('hex')]);
  setCookie(res, '', 0);
}

async function endAllSessions(userId) {
  await db.run('DELETE FROM sessions WHERE user_id = $1', [userId]);
}

// Admins can always approve, so a pass is never stuck without an approver.
const canApprove = (user) => user.role === 'admin' || user.can_approve === true;

async function currentUser(req) {
  const token = readToken(req);
  if (!token) return null;
  const [user] = await db.run(
    `SELECT u.id, u.login, u.name, u.role, u.must_change, u.can_approve
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now() AND u.active`,
    [sha256(token).toString('hex')]
  );
  return user || null;
}

function clientIp(req) {
  const forwarded = req.headers?.['x-real-ip'] || req.headers?.['x-forwarded-for'] || '';
  return String(forwarded).split(',')[0].trim() || 'unknown';
}

// Records the attempt before checking it, so parallel guesses still count.
async function isThrottled(login, ip) {
  await db.run("DELETE FROM login_attempts WHERE at < now() - interval '15 minutes'");
  await db.run('INSERT INTO login_attempts (login, ip) VALUES ($1, $2)', [login, ip]);
  const [seen] = await db.run(
    `SELECT count(*) FILTER (WHERE login = $1 AND ip = $2)::int AS pair,
            count(*) FILTER (WHERE ip = $2)::int AS ip,
            (SELECT coalesce(sum(least(n, $3::int)), 0)::int
               FROM (SELECT count(*) AS n FROM login_attempts WHERE login = $1 GROUP BY ip) per_ip) AS login
       FROM login_attempts`,
    [login, ip, LIMITS.sameLoginAndIp]
  );
  return seen.pair > LIMITS.sameLoginAndIp || seen.ip > LIMITS.sameIp || seen.login > LIMITS.sameLogin;
}

async function clearAttempts(login, ip) {
  await db.run('DELETE FROM login_attempts WHERE login = $1 AND ip = $2', [login, ip]);
}

module.exports = {
  ROLES,
  DUMMY_HASH,
  hashPassword,
  verifyPassword,
  passwordProblem,
  secretsMatch,
  startSession,
  endSession,
  endAllSessions,
  currentUser,
  canApprove,
  clientIp,
  isThrottled,
  clearAttempts,
};
