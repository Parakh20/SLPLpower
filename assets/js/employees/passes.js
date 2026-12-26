// Gate passes: approvals, what is out, the register, and receiving kits back.

import { downloadCsv } from './csv.js';
import { photoLink, photoPicker } from './photos.js';
import { api, field, form, formatDate, h, openDialog, saveOrRefresh, select, toast } from './ui.js';
import { conditionSelect, passForm, todayInIndia } from './pass-form.js';

const isWaiting = (pass) => pass.approval === 'waiting' && !pass.cancelled_at;
const isTransfer = (pass) => pass.kind === 'transfer';
const stillOut = (pass) => (pass.cancelled_at || isWaiting(pass) ? [] : pass.items.filter((item) => !item.returned_on));
const isLate = (pass) => stillOut(pass).length > 0 && pass.days_late > 0;

function status(pass) {
  if (pass.cancelled_at) return ['void', pass.approval === 'rejected' ? 'Rejected' : 'Cancelled'];
  if (isWaiting(pass)) return ['wait', 'Waiting for approval'];
  const out = stillOut(pass).length;
  if (!out) return ['done', pass.items.some((item) => item.moved_to) ? 'Closed' : 'Returned'];
  if (isLate(pass)) return ['late', pass.days_late + (pass.days_late === 1 ? ' day late' : ' days late')];
  return ['out', out < pass.items.length ? 'Part returned' : 'Out'];
}

const FILTERS = [
  { label: 'To approve', test: isWaiting },
  { label: 'Out now', test: (pass) => stillOut(pass).length > 0 },
  { label: 'Late', test: isLate },
  { label: 'Returned', test: (pass) => status(pass)[0] === 'done' },
  { label: 'Cancelled or rejected', test: (pass) => Boolean(pass.cancelled_at) },
  { label: 'All passes', test: () => true },
];

const [TO_APPROVE, OUT_NOW] = FILTERS;

const searchText = (pass) => [pass.number, pass.fy + '/' + pass.num, pass.issued_to, pass.contact, pass.site_name, pass.site_location,
  ...pass.items.flatMap((item) => [item.kit_number, item.name, item.make_model, item.serial_number])].join(' ').toLowerCase();
const dateTime = (value) => new Date(value).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' });
const itemText = (item) => [item.name, item.make_model].filter(Boolean).join(' · ');

const CSV_COLUMNS = [
  ['Gate pass', 'number'], ['Type', (row) => (isTransfer(row) ? 'Transfer' : 'Gate pass')], ['Status', 'state'], ['Approved by', 'approved_by'], ['Issued on', 'issued_on'], ['Issued by', 'issued_by'], ['Issued to', 'issued_to'],
  ['Designation', 'designation'], ['Contact', 'contact'], ['Site', 'site_name'], ['Location', 'site_location'], ['Purpose', 'purpose'],
  ['Due back', 'expected_return'], ['Equipment ID', 'kit_number'], ['Name', 'name'], ['Make and model', 'make_model'],
  ['Serial number', 'serial_number'], ['Condition out', 'cond_out'], ['Returned on', 'returned_on'], ['Condition in', 'cond_in'],
  ['Received by', 'received_by'], ['Return note', 'return_note'], ['Moved from', 'from_site'], ['Moved on to', 'moved_to'],
  ['Arrived on', 'arrived_on'], ['Arrival confirmed by', 'arrived_by'], ['Cancel reason', 'cancel_reason'],
];

function slip(pass, open) {
  const [state, label] = status(pass);
  const items = stillOut(pass).length ? stillOut(pass) : pass.items;
  return h('section', { class: 'slip ' + state },
    h('div', {},
      h('button', { type: 'button', class: 'link', onclick: open }, pass.number), ' ', h('span', { class: 'tag' }, (isTransfer(pass) ? 'Transfer · ' : '') + label),
      h('div', {}, h('strong', {}, pass.issued_to), ' ', pass.contact),
      h('p', {}, pass.site_name + ', ' + pass.site_location),
      h('p', {}, 'Due back ' + (formatDate(pass.expected_return) || 'not set'))),
    h('ul', {}, items.map((item) => h('li', {}, h('b', {}, item.kit_number), itemText(item)))));
}

function returnedText(item) {
  if (item.moved_to) return 'Moved ' + formatDate(item.returned_on) + ' on ' + item.moved_to;
  if (!item.returned_on) return 'Not back yet';
  return ['Back ' + formatDate(item.returned_on), item.cond_in, 'received by ' + item.received_by, item.return_note].filter(Boolean).join(', ');
}

const itemHead = (item) => h('div', {}, h('strong', {}, item.kit_number + ' · ' + item.name),
  h('small', {}, [item.make_model, item.serial_number, item.from_site && 'from ' + item.from_site, 'went out ' + item.cond_out,
    item.arrived_on && 'arrived ' + [formatDate(item.arrived_on), item.cond_arrived, item.arrived_by, item.arrive_note].filter(Boolean).join(', '),
    item.held_by && 'held for ' + item.held_by].filter(Boolean).join(' · ')));

const RECEIVE = { action: 'receive', title: 'Receive kits at the store', submit: 'Receive ticked kits', date: 'Received on', done: 'Kits received' };
const ARRIVE = { action: 'arrive', title: 'Confirm arrival at the site', submit: 'Confirm ticked kits arrived', date: 'Arrived on', done: 'Arrival confirmed' };

// Ticks off kits that came back to the store, or that reached a new site.
function handoverForm(pass, items, words, photoRules, act) {
  const photos = photoPicker('Photos of the kits', photoRules, 'Show their condition now.');
  const rows = items.map((item) => {
    const tick = h('input', { type: 'checkbox', 'aria-label': item.kit_number + ' is here' });
    const condition = conditionSelect('Condition of ' + item.kit_number + ' now', item.cond_arrived || item.cond_out);
    const note = h('input', { 'aria-label': 'Note for ' + item.kit_number, placeholder: 'Note, if any', maxlength: 200 });
    return {
      element: h('li', {}, h('label', {}, tick, itemHead(item)), condition, note),
      tick, read: () => ({ id: item.id, condition: condition.value, note: note.value }),
    };
  });
  const tickAll = h('button', { type: 'button', onclick: () => rows.forEach(({ tick }) => { tick.checked = true; }) }, 'Tick all');
  return form({
    submit: words.submit, extra: [tickAll],
    onsubmit: async ({ returned_on }) => {
      const ticked = rows.filter(({ tick }) => tick.checked).map(({ read }) => read());
      if (!ticked.length) throw new Error('Tick at least one kit.');
      await act({ action: words.action, returned_on, items: ticked, photos: await photos.upload() }, words.done);
    },
  }, h('h3', {}, words.title), h('ol', { class: 'lines back' }, rows.map(({ element }) => element)),
  photos.element,
  field(words.date, 'returned_on',
    { type: 'date', id: 'f-' + words.action, required: true, value: todayInIndia(), min: pass.issued_on, max: todayInIndia() }));
}

function approvalPanel(act) {
  return h('section', { class: 'approval' },
    form({ submit: 'Approve', onsubmit: () => act({ action: 'approve' }, 'Approved. It can be printed now.') },
      h('h3', {}, 'Your approval'), h('p', {}, 'Check the details, kits and photos below first.')),
    h('details', {}, h('summary', {}, 'Reject'),
      form({ submit: 'Reject gate pass', onsubmit: (values) => act({ action: 'reject', ...values }, 'Gate pass rejected') },
        field('Reason', 'reason', { id: 'f-reject', required: true, maxlength: 200 }))));
}

const STAGES = [['out', 'Photos when sent'], ['arrived', 'Photos on arrival at the site'], ['back', 'Photos when received at the store']];

function photoSections(photos) {
  return STAGES.map(([stage, title]) => [title, photos.filter((photo) => photo.stage === stage)])
    .filter(([, list]) => list.length)
    .flatMap(([title, list]) => [h('h3', {}, title), h('ul', { class: 'photos' }, list.map((photo) => h('li', {},
      photoLink(photo.id, title), h('small', {}, photo.uploaded_by + ', ' + dateTime(photo.at)))))]);
}

function moreActions(pass, user, act) {
  const extend = stillOut(pass).length > 0 && h('details', {}, h('summary', {}, 'Change the expected return date'),
    form({ submit: 'Save date', onsubmit: (values) => act({ action: 'extend', ...values }, 'Date changed') },
      field('New expected return', 'expected_return', { type: 'date', required: true, min: todayInIndia(), value: pass.expected_return })));
  const mayCancel = isWaiting(pass) || (user.role === 'admin' && !isTransfer(pass));
  const canCancel = mayCancel && pass.items.every((item) => !item.returned_on);
  const cancel = canCancel && h('details', {}, h('summary', {}, 'Cancel this gate pass'),
    form({ submit: 'Cancel gate pass', onsubmit: (values) => act({ action: 'cancel', ...values }, 'Gate pass cancelled') },
      h('p', { class: 'quiet' }, 'The number stays in the register. ' + (isTransfer(pass) ? 'The kits stay at their current site.' : 'Its kits go back to stock.')),
      field('Reason', 'reason', { required: true, maxlength: 200 })));
  return [extend, cancel];
}

const printLink = (pass, format, label) =>
  h('a', { class: 'button', target: '_blank', rel: 'noopener', href: '/employees/print.html?id=' + pass.id + '&format=' + format }, label);

async function showPass(id, user, context) {
  const { pass, events, photos } = await api('passes?id=' + id);
  const canEdit = user.role !== 'employee' && !pass.cancelled_at;
  const facts = [
    ['Issued to', [pass.issued_to, pass.designation].filter(Boolean).join(', ')], ['Contact', pass.contact],
    ['Site', pass.site_name], ['Location', pass.site_location], ['Issued', dateTime(pass.issued_at)], ['Issued by', pass.issued_by],
    ['Due back', formatDate(pass.expected_return)], ['Purpose', pass.purpose],
    pass.approved_by && ['Approved', pass.approved_by + ', ' + dateTime(pass.approved_at)],
    pass.cancelled_at && [status(pass)[1], pass.cancelled_by + ', ' + dateTime(pass.cancelled_at) + ': ' + pass.cancel_reason],
  ].filter(Boolean);
  const [state, label] = status(pass);
  openDialog(pass.number, (close) => {
    const act = async (body, message) => {
      await saveOrRefresh(() => api('passes', 'POST', { ...body, id: pass.id, version: pass.version }), context.reload);
      close();
      toast(message);
      await context.reload();
    };
    const correct = () => { close(); context.issue({ from: pass, isTransfer: isTransfer(pass) }); };
    const out = stillOut(pass);
    const settled = canEdit && out.length ? pass.items.filter((item) => item.returned_on || item.held_by) : pass.items;
    const onTheWay = isTransfer(pass) ? out.filter((item) => !item.arrived_on) : [];
    const returnable = out.filter((item) => !item.held_by);
    return h('div', {},
      h('span', { class: 'tag ' + state }, (isTransfer(pass) ? 'Transfer · ' : '') + label),
      isWaiting(pass) && (user.can_approve ? approvalPanel(act) : h('p', { class: 'quiet' }, 'It can be printed once it is approved.')),
      h('div', { class: 'actions' },
        pass.approval === 'approved' && [printLink(pass, 'a4', 'Print A4'), printLink(pass, 'receipt', 'Print receipt')],
        user.role !== 'employee' && pass.cancelled_at && h('button', { type: 'button', onclick: correct }, 'Issue a corrected pass')),
      h('dl', { class: 'facts' }, facts.map(([name, value]) => h('div', {}, h('dt', {}, name), h('dd', {}, value || 'Not recorded')))),
      onTheWay.length > 0 && handoverForm(pass, onTheWay, ARRIVE, context.photoRules(), act),
      canEdit && returnable.length > 0 && handoverForm(pass, returnable, RECEIVE, context.photoRules(), act),
      settled.length > 0 && [h('h3', {}, canEdit && out.length ? 'Held, back or moved' : 'Kits'),
        h('ul', { class: 'contents' }, settled.map((item) => h('li', { class: 'ok' }, itemHead(item), !pass.cancelled_at && !isWaiting(pass) && h('span', {}, returnedText(item)))))],
      photoSections(photos),
      canEdit && moreActions(pass, user, act),
      h('h3', {}, 'History'),
      h('ol', { class: 'history' }, events.map((event) => h('li', {}, h('strong', {}, event.user_name), h('time', {}, dateTime(event.at)), h('p', {}, event.detail)))));
  });
}

const YES_NO = [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }];

function settingsForm(settings, reload) {
  openDialog('Gate pass settings', (close) => form({
    submit: 'Save settings',
    onsubmit: async (values) => {
      await saveOrRefresh(() => api('passes', 'POST', { action: 'settings', ...values, seen: settings.next }), reload);
      close();
      toast('Settings saved');
      await reload();
    },
  },
  field('Next gate pass number', 'next', { type: 'number', min: 1, required: true, value: String(settings.next) }, 'For financial year ' + settings.fy),
  field('Store in-charge', 'store_name', { maxlength: 80, value: settings.store_name }),
  field('Inventory manager', 'manager_name', { maxlength: 80, value: settings.manager_name }, 'Printed for signature'),
  field('General manager', 'gm_name', { maxlength: 80, value: settings.gm_name }, 'Printed for signature'),
  select('Gate passes need approval before printing', 'approval_required', YES_NO, settings.approval_required ? 'yes' : 'no'),
  select('Photos are compulsory', 'photos_required', YES_NO, settings.photos_required ? 'yes' : 'no'),
  !settings.photos.available && h('p', { class: 'quiet' }, 'Photos are off until photo storage is connected in the Vercel project.')));
}

export async function showPasses(main, user) {
  let passes = [];
  let settings = {};
  let filter = OUT_NOW;
  let shown = [];
  const canEdit = user.role !== 'employee';
  const filters = h('div', { class: 'filters', role: 'group', 'aria-label': 'Show' });
  const results = h('div', {});
  const search = h('input', { type: 'search', 'aria-label': 'Search gate passes', placeholder: 'Search pass, person, site or kit', oninput: () => draw() });

  const reload = async () => {
    ({ passes, settings } = await api('passes'));
    draw();
  };
  const open = (id) => showPass(id, user, { reload, issue, photoRules: () => settings.photos }).catch((err) => toast(err.message));
  const issue = (options = {}) => passForm({
    passes, settings, user, ...options, onSaved: async (pass) => { await reload(); await open(pass.id); },
  });

  function draw() {
    const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
    // A search looks through every pass, not only the ones out now.
    shown = passes.filter((pass) => (words.length ? words.every((word) => searchText(pass).includes(word)) : filter.test(pass)));
    filters.replaceChildren(...FILTERS.map((option) => h('button', {
      type: 'button', 'aria-pressed': String(option === filter && !words.length),
      onclick: () => { filter = option; search.value = ''; draw(); },
    }, option.label, h('b', {}, String(passes.filter(option.test).length)))));
    const empty = words.length ? 'No gate passes match.' : filter === OUT_NOW ? 'Nothing is out on a gate pass.' : filter === TO_APPROVE ? 'Nothing is waiting for approval.' : 'No gate passes here.';
    results.replaceChildren(...(shown.length ? shown.map((pass) => slip(pass, () => open(pass.id))) : [h('p', { class: 'empty' }, empty)]));
  }

  // One line per kit, as in the old Excel sheet.
  const download = () => downloadCsv('slpl-gate-passes', CSV_COLUMNS,
    shown.flatMap((pass) => pass.items.map((item) => ({ ...pass, ...item, state: status(pass)[1] }))));

  await reload();
  // An approver starts with what is waiting for them.
  if (user.can_approve && passes.some(isWaiting)) {
    filter = TO_APPROVE;
    draw();
  }
  main.replaceChildren(
    h('div', { class: 'page-head' }, h('h1', {}, 'Gate passes'),
      canEdit && h('div', { class: 'head-actions' },
        h('button', { type: 'button', onclick: () => issue({ isTransfer: true }) }, 'New site transfer'),
        h('button', { type: 'button', class: 'primary', onclick: () => issue() }, 'New gate pass'))),
    search, filters, results,
    h('div', { class: 'actions' },
      canEdit && h('button', { type: 'button', onclick: () => issue({ isOld: true }) }, 'Enter an old paper pass'),
      h('button', { type: 'button', onclick: download }, 'Download this list for Excel'),
      user.role === 'admin' && h('button', { type: 'button', onclick: () => settingsForm(settings, reload) }, 'Settings')));
}
