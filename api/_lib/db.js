// Database access for the employee tools. Uses Neon's HTTP driver, so there is
// no connection pool to manage between function invocations.
// Required environment variable: DATABASE_URL (set by the Neon integration).

const SCHEMA_LOCK = 72015;

// One DO block is one statement, so the driver can send it in a single request.
// The advisory lock stops two cold starts from creating tables at once.
const SCHEMA = `DO $schema$ BEGIN
PERFORM pg_advisory_xact_lock(${SCHEMA_LOCK});
CREATE TABLE IF NOT EXISTS users (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  login text NOT NULL UNIQUE,
  name text NOT NULL,
  role text NOT NULL CHECK (role IN ('employee', 'store', 'admin')),
  password_hash text NOT NULL,
  must_change boolean NOT NULL DEFAULT true,
  active boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users (id),
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id);
CREATE TABLE IF NOT EXISTS login_attempts (
  login text NOT NULL,
  ip text NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS login_attempts_at_idx ON login_attempts (at);
CREATE TABLE IF NOT EXISTS kits (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kit_number text NOT NULL,
  name text NOT NULL,
  make_model text NOT NULL DEFAULT '',
  serial_number text NOT NULL DEFAULT '',
  location text NOT NULL DEFAULT '',
  holder text NOT NULL DEFAULT '',
  status text NOT NULL,
  condition text NOT NULL,
  cal_last date,
  cal_due date,
  cal_certificate text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '',
  items jsonb NOT NULL DEFAULT '[]',
  version integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS kits_number_idx ON kits (lower(kit_number));
CREATE TABLE IF NOT EXISTS kit_events (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kit_id integer NOT NULL,
  kit_number text NOT NULL,
  user_name text NOT NULL,
  action text NOT NULL,
  changes jsonb NOT NULL DEFAULT '[]',
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS kit_events_kit_idx ON kit_events (kit_id, id DESC);
ALTER TABLE kits ADD COLUMN IF NOT EXISTS assigned_to text NOT NULL DEFAULT '';
ALTER TABLE kits ADD COLUMN IF NOT EXISTS pass_id integer;
CREATE TABLE IF NOT EXISTS passes (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  fy text NOT NULL,
  num integer NOT NULL,
  number text NOT NULL UNIQUE,
  issued_at timestamptz NOT NULL,
  issued_by text NOT NULL,
  issued_to text NOT NULL,
  designation text NOT NULL,
  contact text NOT NULL,
  site_name text NOT NULL,
  site_location text NOT NULL,
  expected_return date,
  purpose text NOT NULL,
  sign_manager text NOT NULL,
  sign_gm text NOT NULL,
  sign_other text NOT NULL,
  created_by text NOT NULL,
  cancelled_at timestamptz,
  cancelled_by text,
  cancel_reason text,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (fy, num)
);
CREATE TABLE IF NOT EXISTS pass_items (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pass_id integer NOT NULL REFERENCES passes (id),
  sn integer NOT NULL,
  kit_id integer NOT NULL,
  kit_number text NOT NULL,
  name text NOT NULL,
  make_model text NOT NULL,
  serial_number text NOT NULL,
  cond_out text NOT NULL,
  returned_on date,
  cond_in text,
  received_by text,
  return_note text
);
CREATE INDEX IF NOT EXISTS pass_items_pass_idx ON pass_items (pass_id);
CREATE TABLE IF NOT EXISTS pass_events (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pass_id integer NOT NULL REFERENCES passes (id),
  user_name text NOT NULL,
  detail text NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pass_events_pass_idx ON pass_events (pass_id);
CREATE TABLE IF NOT EXISTS pass_numbers (fy text PRIMARY KEY, next integer NOT NULL);
CREATE TABLE IF NOT EXISTS pass_settings (
  id integer PRIMARY KEY CHECK (id = 1),
  store_name text NOT NULL DEFAULT '',
  manager_name text NOT NULL DEFAULT '',
  gm_name text NOT NULL DEFAULT ''
);
INSERT INTO pass_settings (id) VALUES (1) ON CONFLICT DO NOTHING;
ALTER TABLE pass_settings ADD COLUMN IF NOT EXISTS reminder_email text NOT NULL DEFAULT '';
ALTER TABLE pass_settings ADD COLUMN IF NOT EXISTS reminded_on date;
ALTER TABLE pass_settings ADD COLUMN IF NOT EXISTS approval_required boolean NOT NULL DEFAULT true;
ALTER TABLE pass_settings ADD COLUMN IF NOT EXISTS photos_required boolean NOT NULL DEFAULT true;
ALTER TABLE users ADD COLUMN IF NOT EXISTS can_approve boolean NOT NULL DEFAULT false;
-- Passes made before approvals existed count as approved.
ALTER TABLE passes ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'issue';
ALTER TABLE passes ADD COLUMN IF NOT EXISTS approval text NOT NULL DEFAULT 'approved';
ALTER TABLE passes ADD COLUMN IF NOT EXISTS approved_by text;
ALTER TABLE passes ADD COLUMN IF NOT EXISTS approved_at timestamptz;
ALTER TABLE pass_items ADD COLUMN IF NOT EXISTS from_site text NOT NULL DEFAULT '';
ALTER TABLE pass_items ADD COLUMN IF NOT EXISTS moved_to integer;
ALTER TABLE pass_items ADD COLUMN IF NOT EXISTS arrived_on date;
ALTER TABLE pass_items ADD COLUMN IF NOT EXISTS cond_arrived text;
ALTER TABLE pass_items ADD COLUMN IF NOT EXISTS arrived_by text;
ALTER TABLE pass_items ADD COLUMN IF NOT EXISTS arrive_note text;
-- transfer_id: the transfer waiting for approval that will move this kit.
ALTER TABLE kits ADD COLUMN IF NOT EXISTS transfer_id integer;
CREATE TABLE IF NOT EXISTS photos (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  path text NOT NULL UNIQUE,
  type text NOT NULL,
  owner_id integer NOT NULL,
  uploaded_by text NOT NULL,
  at timestamptz NOT NULL DEFAULT now(),
  kit_id integer,
  pass_id integer,
  stage text
);
CREATE INDEX IF NOT EXISTS photos_kit_idx ON photos (kit_id);
CREATE INDEX IF NOT EXISTS photos_pass_idx ON photos (pass_id);
END $schema$`;

let query = null;
let ready = null;

function connect() {
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!url) return null;
  const { neon } = require('@neondatabase/serverless');
  const sql = neon(url);
  return (text, params) => sql.query(text, params);
}

function isConfigured() {
  if (!query) query = connect();
  return Boolean(query);
}

// run(text, params) -> rows. Creates the tables on the first call per instance.
async function run(text, params = []) {
  if (!isConfigured()) throw new Error('DATABASE_URL is not configured');
  if (!ready) {
    ready = query(SCHEMA, []).catch((err) => {
      ready = null;
      throw err;
    });
  }
  await ready;
  return query(text, params);
}

// Tests and the local dev server supply their own database here.
function useDatabase(queryFunction) {
  query = queryFunction;
  ready = null;
}

module.exports = { run, isConfigured, useDatabase };
