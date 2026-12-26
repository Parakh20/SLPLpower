// The statements behind gate passes. Each write is one SQL statement, so a
// pass, its lines and the kits it moves always change together. Writes to an
// existing pass start by bumping its version, and do nothing if someone else
// got there first.
//
// kits.pass_id is the pass a kit is on. A transfer that waits for approval only
// marks its kits with transfer_id; they stay on their old pass until approval.

const { ATTACH_WHERE } = require('./photos');

const PREFIX = 'SLPL';
const TODAY = "(now() AT TIME ZONE 'Asia/Kolkata')::date";

const SELECT_PASS = `SELECT p.id, p.fy, p.num, p.number, p.issued_at, p.issued_by, p.issued_to, p.designation,
    p.contact, p.site_name, p.site_location, p.expected_return::text AS expected_return, p.purpose,
    p.sign_manager, p.sign_gm, p.sign_other, p.created_by, p.cancelled_at, p.cancelled_by, p.cancel_reason, p.version,
    p.kind, p.approval, p.approved_by, p.approved_at,
    (p.issued_at AT TIME ZONE 'Asia/Kolkata')::date::text AS issued_on,
    ${TODAY} - p.expected_return AS days_late,
    (SELECT jsonb_agg(jsonb_build_object('id', i.id, 'sn', i.sn, 'kit_number', i.kit_number, 'name', i.name,
        'make_model', i.make_model, 'serial_number', i.serial_number, 'cond_out', i.cond_out,
        'returned_on', i.returned_on, 'cond_in', i.cond_in, 'received_by', i.received_by,
        'return_note', i.return_note, 'from_site', i.from_site, 'arrived_on', i.arrived_on,
        'cond_arrived', i.cond_arrived, 'arrived_by', i.arrived_by, 'arrive_note', i.arrive_note,
        'moved_to', (SELECT m.number || ', ' || m.site_name FROM passes m WHERE m.id = i.moved_to),
        'held_by', (SELECT t.number FROM kits k JOIN passes t ON t.id = k.transfer_id
                     WHERE k.id = i.kit_id AND k.pass_id = i.pass_id AND i.returned_on IS NULL)) ORDER BY i.sn)
       FROM pass_items i WHERE i.pass_id = p.id) AS items
  FROM passes p`;

const NEXT_NUMBER = `INSERT INTO pass_numbers (fy, next) SELECT $2, 2 FROM ready
  ON CONFLICT (fy) DO UPDATE SET next = pass_numbers.next + 1 RETURNING next - 1 AS num`;
const GIVEN_NUMBER = 'SELECT $18::int AS num FROM ready';

const FREE = {
  // From the store: not on any pass, and usable.
  issue: `SELECT k.*, '' AS from_site FROM kits k
     WHERE k.id IN (SELECT id FROM wanted) AND k.pass_id IS NULL AND k.status NOT IN ('under repair', 'retired')
     ORDER BY k.id FOR UPDATE`,
  // From a site: out on an approved pass, with no other transfer waiting.
  transfer: `SELECT k.*, s.site_name || ', ' || s.site_location AS from_site
      FROM kits k JOIN passes s ON s.id = k.pass_id
     WHERE k.id IN (SELECT id FROM wanted) AND k.transfer_id IS NULL AND s.approval = 'approved'
     ORDER BY k.id FOR UPDATE OF k`,
};

const MOVE = {
  issue: `moved AS (
    UPDATE kits k SET pass_id = p.id, status = 'in use', holder = p.issued_to, condition = w.condition,
        version = k.version + 1, updated_at = now()
      FROM pass p, wanted w WHERE k.id = w.id
    RETURNING k.id, k.kit_number
  )`,
  transfer: `moved AS (
    UPDATE kits k SET condition = w.condition, version = k.version + 1, updated_at = now(),
        transfer_id = CASE WHEN $15::boolean THEN NULL ELSE p.id END,
        pass_id = CASE WHEN $15::boolean THEN p.id ELSE k.pass_id END,
        holder = CASE WHEN $15::boolean THEN p.issued_to ELSE k.holder END
      FROM pass p, wanted w WHERE k.id = w.id
    RETURNING k.id, k.kit_number
  ), closed AS (
    UPDATE pass_items i SET returned_on = ${TODAY}, cond_in = w.condition, received_by = $13, moved_to = p.id
      FROM pass p, free f JOIN wanted w ON w.id = f.id
     WHERE $15::boolean AND i.pass_id = f.pass_id AND i.kit_id = f.id AND i.returned_on IS NULL
  ), touched AS (
    UPDATE passes SET version = version + 1 WHERE id IN (SELECT f.pass_id FROM free f, pass)
  )`,
};

// $1 kits, $2 to $12 the pass, $13 user, $14 note, $15 approved, $16 action for
// the kit history, $17 photo ids, $18 the number of an old paper pass.
const issueStatement = (kind, numberSource) => `
  WITH wanted AS (
    SELECT * FROM jsonb_to_recordset($1::text::jsonb) AS w (sn int, id int, condition text)
  ), free AS (${FREE[kind]}
  ), ready AS (
    SELECT 1 AS yes WHERE (SELECT count(*) FROM free) = (SELECT count(*) FROM wanted)
  ), numbered AS (${numberSource}
  ), pass AS (
    INSERT INTO passes (fy, num, number, issued_at, issued_by, issued_to, designation, contact, site_name,
        site_location, expected_return, purpose, sign_other, created_by, sign_manager, sign_gm, kind, approval)
    SELECT $2, n.num, '${PREFIX}/' || $2::text || '/GP/' || n.num, $3::timestamptz, $4, $5, $6, $7, $8, $9,
        $10::date, $11, $12, $13, s.manager_name, s.gm_name, '${kind}',
        CASE WHEN $15::boolean THEN 'approved' ELSE 'waiting' END
      FROM numbered n, pass_settings s
    RETURNING id, number, issued_to, site_name
  ), lines AS (
    INSERT INTO pass_items (pass_id, sn, kit_id, kit_number, name, make_model, serial_number, cond_out, from_site)
    SELECT p.id, w.sn, f.id, f.kit_number, f.name, f.make_model, f.serial_number, w.condition, f.from_site
      FROM pass p, free f JOIN wanted w ON w.id = f.id
  ), ${MOVE[kind]}, logged AS (
    INSERT INTO kit_events (kit_id, kit_number, user_name, action, changes)
    SELECT m.id, m.kit_number, $13, $16, jsonb_build_array(
        jsonb_build_object('label', 'Gate pass', 'from', '', 'to', p.number),
        jsonb_build_object('label', 'With', 'from', '', 'to', p.issued_to || ', ' || p.site_name))
      FROM moved m, pass p
  ), noted AS (
    INSERT INTO pass_events (pass_id, user_name, detail) SELECT id, $13, $14 FROM pass
  ), attached AS (
    UPDATE photos SET pass_id = p.id, stage = 'out' FROM pass p WHERE ${ATTACH_WHERE('$17')}
  )
  SELECT id FROM pass`;

const BUMP = 'version = version + 1 WHERE id = $1 AND version = $2 AND cancelled_at IS NULL';

// $3 user, $4 note. A transfer moves its kits off their old passes here.
const APPROVE = `
  WITH pass AS (
    UPDATE passes SET approval = 'approved', approved_by = $3, approved_at = now(), ${BUMP} AND approval = 'waiting'
    RETURNING id, number, kind, issued_to, site_name
  ), closed AS (
    UPDATE pass_items i SET returned_on = ${TODAY}, cond_in = n.cond_out, received_by = $3, moved_to = p.id
      FROM pass p, pass_items n, kits k
     WHERE n.pass_id = p.id AND k.id = n.kit_id AND k.transfer_id = p.id
       AND i.pass_id = k.pass_id AND i.kit_id = k.id AND i.returned_on IS NULL
    RETURNING i.pass_id
  ), touched AS (
    UPDATE passes SET version = version + 1 WHERE id IN (SELECT pass_id FROM closed)
  ), moved AS (
    UPDATE kits k SET pass_id = p.id, transfer_id = NULL, holder = p.issued_to,
        version = k.version + 1, updated_at = now()
      FROM pass p WHERE k.transfer_id = p.id
  ), logged AS (
    INSERT INTO kit_events (kit_id, kit_number, user_name, action, changes)
    SELECT i.kit_id, i.kit_number, $3, CASE p.kind WHEN 'transfer' THEN 'approved the transfer of' ELSE 'approved the issue of' END,
        jsonb_build_array(jsonb_build_object('label', 'Gate pass', 'from', '', 'to', p.number),
          jsonb_build_object('label', 'With', 'from', '', 'to', p.issued_to || ', ' || p.site_name))
      FROM pass p JOIN pass_items i ON i.pass_id = p.id
  ), noted AS (INSERT INTO pass_events (pass_id, user_name, detail) SELECT id, $3, $4 FROM pass)
  SELECT id FROM pass`;

// $3 items, $4 date, $5 user, $6 note, $7 photo ids.
const RECEIVE = `
  WITH pass AS (UPDATE passes SET ${BUMP} RETURNING id, number
  ), came AS (
    SELECT * FROM jsonb_to_recordset($3::text::jsonb) AS c (id int, condition text, note text)
  ), back AS (
    UPDATE pass_items i SET returned_on = $4::date, cond_in = c.condition, received_by = $5, return_note = c.note
      FROM came c, pass p WHERE i.id = c.id AND i.pass_id = p.id AND i.returned_on IS NULL
    RETURNING i.kit_id, i.cond_in, i.return_note
  ), moved AS (
    UPDATE kits k SET pass_id = NULL, status = 'available', holder = '', condition = b.cond_in,
        version = k.version + 1, updated_at = now()
      FROM back b, pass p WHERE k.id = b.kit_id AND k.pass_id = p.id
    RETURNING k.id, k.kit_number, b.cond_in, b.return_note
  ), logged AS (
    INSERT INTO kit_events (kit_id, kit_number, user_name, action, changes)
    SELECT m.id, m.kit_number, $5, 'received', jsonb_build_array(
        jsonb_build_object('label', 'Gate pass', 'from', '', 'to', p.number),
        jsonb_build_object('label', 'Returned', 'from', '', 'to', concat_ws(', ', m.cond_in, nullif(m.return_note, ''))))
      FROM moved m, pass p
  ), noted AS (INSERT INTO pass_events (pass_id, user_name, detail) SELECT id, $5, $6 FROM pass
  ), attached AS (
    UPDATE photos SET pass_id = p.id, stage = 'back' FROM pass p WHERE ${ATTACH_WHERE('$7')}
  )
  SELECT id FROM pass`;

// Same parameters as RECEIVE. The kits stay on the transfer, now at its site.
const ARRIVE = `
  WITH pass AS (UPDATE passes SET ${BUMP} RETURNING id, number, site_name
  ), came AS (
    SELECT * FROM jsonb_to_recordset($3::text::jsonb) AS c (id int, condition text, note text)
  ), here AS (
    UPDATE pass_items i SET arrived_on = $4::date, cond_arrived = c.condition, arrived_by = $5, arrive_note = c.note
      FROM came c, pass p WHERE i.id = c.id AND i.pass_id = p.id AND i.returned_on IS NULL AND i.arrived_on IS NULL
    RETURNING i.kit_id, i.cond_arrived, i.arrive_note
  ), moved AS (
    UPDATE kits k SET condition = h.cond_arrived, version = k.version + 1, updated_at = now()
      FROM here h, pass p WHERE k.id = h.kit_id AND k.pass_id = p.id
    RETURNING k.id, k.kit_number, h.cond_arrived, h.arrive_note
  ), logged AS (
    INSERT INTO kit_events (kit_id, kit_number, user_name, action, changes)
    SELECT m.id, m.kit_number, $5, 'confirmed arrival of', jsonb_build_array(
        jsonb_build_object('label', 'Gate pass', 'from', '', 'to', p.number),
        jsonb_build_object('label', 'Arrived', 'from', '', 'to', concat_ws(', ', p.site_name, m.cond_arrived, nullif(m.arrive_note, ''))))
      FROM moved m, pass p
  ), noted AS (INSERT INTO pass_events (pass_id, user_name, detail) SELECT id, $5, $6 FROM pass
  ), attached AS (
    UPDATE photos SET pass_id = p.id, stage = 'arrived' FROM pass p WHERE ${ATTACH_WHERE('$7')}
  )
  SELECT id FROM pass`;

const EXTEND = `
  WITH pass AS (UPDATE passes SET expected_return = $3::date, ${BUMP} RETURNING id
  ), noted AS (INSERT INTO pass_events (pass_id, user_name, detail) SELECT id, $4, $5 FROM pass)
  SELECT id FROM pass`;

// $3 user, $4 reason, $5 note, $6 the approval state to leave, $7 history label.
// Kits held for a transfer simply stay where they are.
const CANCEL = `
  WITH pass AS (
    UPDATE passes SET cancelled_at = now(), cancelled_by = $3, cancel_reason = $4, approval = $6, ${BUMP}
    RETURNING id, number
  ), moved AS (
    UPDATE kits k SET pass_id = NULL, status = 'available', holder = '', version = k.version + 1, updated_at = now()
      FROM pass p WHERE k.pass_id = p.id RETURNING k.id, k.kit_number, 'returned to stock' AS action
  ), released AS (
    UPDATE kits k SET transfer_id = NULL, version = k.version + 1, updated_at = now()
      FROM pass p WHERE k.transfer_id = p.id RETURNING k.id, k.kit_number, 'stopped the transfer of' AS action
  ), logged AS (
    INSERT INTO kit_events (kit_id, kit_number, user_name, action, changes)
    SELECT m.id, m.kit_number, $3, m.action, jsonb_build_array(jsonb_build_object('label', $7::text, 'from', '', 'to', p.number))
      FROM (SELECT * FROM moved UNION ALL SELECT * FROM released) m, pass p
  ), noted AS (INSERT INTO pass_events (pass_id, user_name, detail) SELECT id, $3, $5 FROM pass)
  SELECT id FROM pass`;

module.exports = {
  PREFIX, SELECT_PASS, NEXT_NUMBER, GIVEN_NUMBER, issueStatement, APPROVE, RECEIVE, ARRIVE, EXTEND, CANCEL,
};
