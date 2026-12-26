// Local preview of the site and the employee tools: npm run dev
// Uses an in-memory Postgres, so everything is forgotten when it stops.

const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const db = require('../api/_lib/db');
const { useStore } = require('../api/_lib/photo-store');
const { headers: headerRules } = require('../vercel.json');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.PORT) || 3000;
const ROUTES = ['session', 'users', 'kits', 'passes', 'admin', 'photos'];
const TYPES = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png',
  '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json',
};

process.env.SETUP_CODE ||= 'local-setup-code';
const pg = new PGlite();
db.useDatabase(async (text, params) => (await pg.query(text, params)).rows);

const files = new Map();
useStore({
  put: async (name, content) => { files.set(name, content); return name; },
  get: async (name) => files.get(name) || null,
  remove: async (names) => names.forEach((name) => files.delete(name)),
});

const withHelpers = (res) => Object.assign(res, {
  status(code) { res.statusCode = code; return res; },
  json(value) { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); return res; },
});

async function serveFile(pathname, res) {
  const wanted = path.join(ROOT, path.normalize(pathname));
  if (!wanted.startsWith(ROOT)) return res.writeHead(403).end();
  const file = path.extname(wanted) ? wanted : path.join(wanted, 'index.html');
  // Only site files: never .env, .git or anything else hidden.
  const isHidden = path.relative(ROOT, file).split(path.sep).some((part) => part.startsWith('.'));
  if (isHidden || !TYPES[path.extname(file)]) return res.writeHead(404).end('Not found');
  try {
    const content = await fs.readFile(file);
    res.setHeader('Content-Type', TYPES[path.extname(file)]);
    return res.end(content);
  } catch {
    return res.writeHead(404).end('Not found');
  }
}

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const name = url.pathname.replace('/api/', '');
  if (ROUTES.includes(name)) {
    req.query = Object.fromEntries(url.searchParams);
    return require('../api/' + name)(req, withHelpers(res));
  }
  if (url.pathname.startsWith('/employees')) {
    headerRules[0].headers.forEach(({ key, value }) => res.setHeader(key, value));
  }
  return serveFile(url.pathname, res);
}).listen(PORT, '127.0.0.1', () => {
  process.stdout.write(`http://localhost:${PORT}/employees  setup code: ${process.env.SETUP_CODE}\n`);
});
