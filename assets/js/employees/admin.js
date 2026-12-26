// Backup download and the weekly reminder email. Only admins reach this screen.

import { saveFile, todayStamp } from './csv.js';
import { api, field, form, h, toast } from './ui.js';

// Fetches every table a page at a time, so the backup can outgrow one response.
async function collectBackup(tables, onProgress) {
  const data = {};
  for (const table of tables) {
    const rows = [];
    let after = 0;
    while (after !== null) {
      const page = await api('admin?table=' + table + '&after=' + after);
      rows.push(...page.rows);
      after = page.next;
      onProgress(table);
    }
    data[table] = rows;
  }
  return data;
}

function backupPanel(tables) {
  const status = h('p', { role: 'status', class: 'quiet' });
  const download = async () => {
    const data = await collectBackup(tables, (table) => { status.textContent = 'Reading ' + table.replaceAll('_', ' ') + '…'; });
    const file = { app: 'slpl-employee-tools', version: 1, taken_at: new Date().toISOString(), tables: data };
    saveFile('slpl-backup-' + todayStamp() + '.json', 'application/json', JSON.stringify(file));
    status.textContent = 'Downloaded ' + data.kits.length + ' kits and ' + data.passes.length + ' gate passes.';
  };
  return h('section', { class: 'panel' }, h('h2', {}, 'Backup'),
    h('p', {}, 'One file with every kit, gate pass and its history. It leaves out passwords and the photo files, which stay in the photo storage. Download it every week and keep it somewhere private, because it has names and phone numbers.'),
    form({ submit: 'Download backup', onsubmit: download }), status);
}

function reminderPanel(settings) {
  const send = h('button', {
    type: 'button',
    onclick: async () => {
      send.disabled = true;
      try {
        const { sent, to } = await api('admin', 'POST', { action: 'remind' });
        toast(sent ? 'Reminder sent to ' + to : 'Nothing is due, so no email was sent');
      } catch (err) {
        toast(err.message);
      } finally {
        send.disabled = false;
      }
    },
  }, 'Send it now');
  return h('section', { class: 'panel' }, h('h2', {}, 'Weekly reminder'),
    h('p', {}, 'Every Monday morning this email lists kits whose calibration is overdue or due within 30 days, and gate passes that are late. If nothing is due, nothing is sent.'),
    form({
      submit: 'Save email', extra: [send],
      onsubmit: async (values) => {
        await api('admin', 'POST', { action: 'settings', ...values });
        toast(values.reminder_email ? 'Reminder email saved' : 'Reminders turned off');
      },
    }, field('Send to', 'reminder_email', { type: 'email', maxlength: 200, value: settings.reminder_email }, 'Leave blank to turn reminders off')));
}

export async function showAdmin(main) {
  const { settings, tables } = await api('admin');
  main.replaceChildren(h('div', { class: 'page-head' }, h('h1', {}, 'Backup and reminders')), backupPanel(tables), reminderPanel(settings));
}
