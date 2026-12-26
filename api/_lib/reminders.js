// The weekly email about calibration and late gate passes.

const db = require('./db');
const { escapeHtml, renderText, renderHtml, sendMail } = require('./mail');

const DUE_WITHIN_DAYS = 30;
const LINK = 'https://www.slplpower.com/employees';
const TODAY = "(now() AT TIME ZONE 'Asia/Kolkata')::date";

const plural = (count, word) => count + ' ' + word + (count === 1 ? '' : word.endsWith('s') ? 'es' : 's');

async function findDue() {
  const kits = await db.run(
    `SELECT kit_number, name, make_model, cal_due::text AS due, cal_due - ${TODAY} AS days FROM kits
      WHERE status <> 'retired' AND cal_due <= ${TODAY} + ${DUE_WITHIN_DAYS} ORDER BY cal_due, kit_number`
  );
  const passes = await db.run(
    `SELECT p.number, p.issued_to, p.contact, p.site_name, ${TODAY} - p.expected_return AS days, count(*)::int AS kits
       FROM passes p JOIN pass_items i ON i.pass_id = p.id AND i.returned_on IS NULL
      WHERE p.cancelled_at IS NULL AND p.approval = 'approved' AND p.expected_return < ${TODAY}
      GROUP BY p.id ORDER BY p.expected_return`
  );
  return { kits, passes };
}

function kitRow({ kit_number: number, name, make_model: model, due, days }) {
  const when = days < 0 ? `calibration overdue by ${plural(-days, 'day')}` : `calibration due ${due}`;
  return [number, [name, model].filter(Boolean).join(', ') + ': ' + when];
}

const passRow = (pass) => [
  pass.number,
  `${plural(pass.kits, 'kit')} with ${pass.issued_to} (${pass.contact || 'no number'}) at ${pass.site_name}, ${plural(pass.days, 'day')} late`,
];

function compose({ kits, passes }, to) {
  const rows = [...kits.map(kitRow), ...passes.map(passRow)];
  const summary = [kits.length && plural(kits.length, 'kit') + ' for calibration', passes.length && plural(passes.length, 'late gate pass')];
  const title = summary.filter(Boolean).join(', ');
  return {
    to,
    subject: 'SLPL equipment: ' + title,
    text: renderText(rows, 'Open the register', LINK),
    // renderHtml escapes the values but not the labels.
    html: renderHtml(title, rows.map(([label, value]) => [escapeHtml(label), value]), 'Open the register', LINK),
  };
}

// Returns { sent, to }. Sends nothing when nothing is due.
async function sendReminder() {
  const [{ reminder_email: to }] = await db.run('SELECT reminder_email FROM pass_settings');
  if (!to) return { sent: false, to: '' };
  const due = await findDue();
  if (!due.kits.length && !due.passes.length) return { sent: false, to };
  await sendMail(compose(due, to));
  return { sent: true, to };
}

// The scheduler may deliver a run twice, so the first one claims the day.
async function sendScheduledReminder() {
  const [claimed] = await db.run(
    `UPDATE pass_settings SET reminded_on = ${TODAY} WHERE reminded_on IS DISTINCT FROM ${TODAY} RETURNING id`
  );
  if (!claimed) return { sent: false, to: '' };
  try {
    return await sendReminder();
  } catch (err) {
    await db.run('UPDATE pass_settings SET reminded_on = NULL');
    throw err;
  }
}

module.exports = { sendReminder, sendScheduledReminder };
