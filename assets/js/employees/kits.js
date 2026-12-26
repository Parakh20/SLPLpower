// Kits register: list, search, details with history, and the edit form.

import { downloadCsv } from './csv.js';
import { photoLink, photoPicker } from './photos.js';
import { api, field, form, formatDate, h, openDialog, saveOrRefresh, select, sentence, toast } from './ui.js';

const DUE_SOON_DAYS = 30;
const STATUSES = ['available', 'in use', 'under repair', 'retired'];
const CONDITIONS = ['good', 'faulty', 'damaged'];
const ITEM_STATES = ['ok', 'missing', 'damaged'];
const BLANK = {
  kit_number: '', name: '', make_model: '', serial_number: '', location: '', assigned_to: '', holder: '',
  status: 'available', condition: 'good', cal_last: '', cal_due: '', cal_certificate: '', notes: '', items: [],
};

const CSV_COLUMNS = [
  ['ID', 'kit_number'], ['Name', 'name'], ['Make and model', 'make_model'], ['Serial number', 'serial_number'],
  ['Status', (kit) => statusText(kit)], ['Condition', 'condition'], ['Location', 'location'], ['Assigned to', 'assigned_to'],
  ['With', 'holder'], ['Gate pass', 'pass_number'], ['Site', 'pass_site'], ['Last calibrated', 'cal_last'],
  ['Calibration due', 'cal_due'], ['Certificate number', 'cal_certificate'],
  ['Contents', (kit) => kit.items.map((item) => item.qty + ' x ' + item.name + (item.state === 'ok' ? '' : ' (' + item.state + ')')).join('; ')],
  ['Notes', 'notes'],
];

const isActive = (kit) => kit.status !== 'retired';
const statusText = (kit) => (kit.pass_waiting ? 'Held, waiting for approval' : sentence(kit.status));
const hasFault = (kit) => kit.condition !== 'good' || kit.items.some((item) => item.state !== 'ok');
const calState = ({ cal_days: days }) => {
  if (days === null) return 'none';
  if (days < 0) return 'overdue';
  return days <= DUE_SOON_DAYS ? 'soon' : 'ok';
};

const FILTERS = [
  { label: 'All kits', test: isActive },
  { label: 'Available', test: (kit) => kit.status === 'available' },
  { label: 'In use', test: (kit) => kit.status === 'in use' && !kit.pass_waiting },
  { label: 'Waiting for approval', test: (kit) => kit.pass_waiting || Boolean(kit.transfer_number) },
  { label: 'Calibration overdue', test: (kit) => isActive(kit) && calState(kit) === 'overdue' },
  { label: 'Due in ' + DUE_SOON_DAYS + ' days', test: (kit) => isActive(kit) && calState(kit) === 'soon' },
  { label: 'Missing or damaged', test: (kit) => isActive(kit) && hasFault(kit) },
  { label: 'Retired', test: (kit) => !isActive(kit) },
];

// Drawn like the calibration sticker on the instrument itself.
function sticker(kit) {
  const state = calState(kit);
  if (state === 'none') return h('span', { class: 'sticker none' }, h('small', {}, 'Calibration'), 'No date');
  const heading = { overdue: 'Overdue', soon: 'Due soon', ok: 'Cal due' }[state];
  return h('span', { class: 'sticker ' + state }, h('small', {}, heading), formatDate(kit.cal_due));
}

const searchText = (kit) =>
  [kit.kit_number, kit.name, kit.make_model, kit.serial_number, kit.location, kit.holder, kit.assigned_to,
    kit.pass_number, kit.pass_site, kit.cal_certificate, ...kit.items.map((item) => item.name)].join(' ').toLowerCase();

function itemRow(item) {
  const row = h('div', { class: 'item-row' },
    h('input', { 'aria-label': 'Item name', 'data-key': 'name', value: item.name, maxlength: 120, placeholder: 'HV lead, 10 m' }),
    h('input', { 'aria-label': 'Quantity', 'data-key': 'qty', type: 'number', min: 1, max: 9999, value: String(item.qty) }),
    h('select', { 'aria-label': 'Item state', 'data-key': 'state' },
      ITEM_STATES.map((state) => h('option', { value: state, selected: state === item.state }, state === 'ok' ? 'OK' : sentence(state)))),
    h('button', { type: 'button', class: 'plain', onclick: () => row.remove() }, 'Remove'));
  return row;
}

const readItems = (list) => [...list.children].map((row) =>
  Object.fromEntries([...row.querySelectorAll('[data-key]')].map((input) => [input.dataset.key, input.value])));

function kitForm(kit, photoRules, onSaved) {
  const isNew = !kit.id;
  const isOut = Boolean(kit.pass_id);
  openDialog(isNew ? 'Add a kit' : 'Edit ' + kit.kit_number, (close) => {
    const items = h('div', { class: 'items' }, kit.items.map(itemRow));
    const addItem = () => {
      items.append(itemRow({ name: '', qty: 1, state: 'ok' }));
      items.lastElementChild.querySelector('input').focus();
    };
    const photos = photoPicker(isNew ? 'Photos' : 'Add photos', { ...photoRules, required: isNew && photoRules.required });
    async function save(values) {
      const new_photos = await photos.upload();
      const body = { new_photos, status: kit.status, holder: kit.holder, ...values, items: readItems(items), id: kit.id, version: kit.version };
      await saveOrRefresh(() => api('kits', isNew ? 'POST' : 'PATCH', body), onSaved);
      close();
      toast(isNew ? 'Kit added' : 'Kit saved');
      await onSaved();
    }
    return form({ submit: isNew ? 'Add kit' : 'Save kit', onsubmit: save },
      h('div', { class: 'grid' },
        field('Kit number', 'kit_number', { value: kit.kit_number, required: true, maxlength: 40 }),
        field('Name', 'name', { value: kit.name, required: true, maxlength: 120 }),
        field('Make and model', 'make_model', { value: kit.make_model, maxlength: 120 }),
        field('Serial number', 'serial_number', { value: kit.serial_number, maxlength: 80 }),
        !isOut && select('Status', 'status', STATUSES, kit.status),
        select('Condition', 'condition', CONDITIONS, kit.condition),
        field('Location', 'location', { value: kit.location, maxlength: 120 }, 'Store shelf or site name'),
        field('Assigned to', 'assigned_to', { value: kit.assigned_to, maxlength: 120 }, 'The person or kit it normally stays with'),
        !isOut && field('With', 'holder', { value: kit.holder, maxlength: 120 }, 'Only if it left without a gate pass')),
      h('fieldset', {}, h('legend', {}, 'Calibration'),
        h('div', { class: 'grid' },
          field('Last calibrated', 'cal_last', { type: 'date', value: kit.cal_last }),
          field('Due', 'cal_due', { type: 'date', value: kit.cal_due }),
          field('Certificate number', 'cal_certificate', { value: kit.cal_certificate, maxlength: 120 }))),
      h('fieldset', {}, h('legend', {}, 'What is in the kit'), items,
        h('button', { type: 'button', onclick: addItem }, 'Add item')),
      h('div', { class: 'field' }, h('label', { for: 'f-notes' }, 'Notes'),
        h('textarea', { name: 'notes', id: 'f-notes', rows: 3, maxlength: 2000, value: kit.notes })),
      photos.element);
  });
}

function describeChange({ label, from, to }) {
  if (!from) return label + ': ' + to;
  return to ? label + ': ' + from + ' changed to ' + to : label + ': ' + from + ' removed';
}

async function loadHistory(kit, list) {
  try {
    const { events } = await api('kits?history=' + kit.id);
    list.replaceChildren(...events.map((event) => h('li', {},
      h('strong', {}, event.user_name + ' ' + event.action + ' this kit'),
      h('time', {}, new Date(event.at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })),
      event.changes.map((change) => h('p', {}, describeChange(change))))));
  } catch (err) {
    list.replaceChildren(h('li', {}, err.message));
  }
}

function deleteKit(kit, close, onSaved) {
  openDialog('Delete ' + kit.kit_number + '?', (closeConfirm) =>
    form({
      submit: 'Delete kit',
      onsubmit: async () => {
        await api('kits', 'DELETE', { id: kit.id });
        closeConfirm();
        close();
        toast('Kit deleted');
        await onSaved();
      },
    }, h('p', {}, 'This removes ' + kit.name + ' from the register for good. If the kit is only out of service, set its status to Retired instead.')));
}

// Removing asks twice, because the file is gone for good.
function kitPhoto(kit, id, canEdit, onSaved) {
  const line = h('li', {}, photoLink(id, 'Photo of ' + kit.kit_number));
  const remove = h('button', {
    type: 'button', class: 'plain',
    onclick: async () => {
      if (remove.textContent === 'Remove') { remove.textContent = 'Remove for good?'; return; }
      remove.disabled = true;
      try {
        await api('photos', 'DELETE', { id });
        line.remove();
        await onSaved();
      } catch (err) {
        remove.disabled = false;
        toast(err.message);
      }
    },
  }, 'Remove');
  if (canEdit) line.append(remove);
  return line;
}

function showKit(kit, user, photoRules, onSaved) {
  const facts = [
    ['Make and model', kit.make_model], ['Serial number', kit.serial_number], ['Status', statusText(kit)],
    ['Condition', sentence(kit.condition)], ['Location', kit.location], ['Assigned to', kit.assigned_to],
    ['With', kit.holder], ['Gate pass', kit.pass_number], ['Site', kit.pass_site], kit.transfer_number && ['Transfer waiting for approval', kit.transfer_number],
    ['Last calibrated', formatDate(kit.cal_last)], ['Certificate number', kit.cal_certificate], ['Notes', kit.notes],
  ].filter(Boolean);
  openDialog(kit.kit_number + ' · ' + kit.name, (close) => {
    const history = h('ol', { class: 'history' }, h('li', {}, 'Loading…'));
    loadHistory(kit, history);
    const edit = () => { close(); kitForm(kit, photoRules, onSaved); };
    return h('div', {},
      sticker(kit),
      h('dl', { class: 'facts' }, facts.map(([label, value]) => h('div', {}, h('dt', {}, label), h('dd', {}, value || 'Not recorded')))),
      photoRules.available && kit.photos.length > 0 && [h('h3', {}, 'Photos'),
        h('ul', { class: 'photos' }, kit.photos.map((id) => kitPhoto(kit, id, user.role !== 'employee', onSaved)))],
      h('h3', {}, 'What is in the kit'),
      kit.items.length
        ? h('ul', { class: 'contents' }, kit.items.map((item) =>
          h('li', { class: item.state }, item.qty + ' × ' + item.name, item.state !== 'ok' && h('b', {}, sentence(item.state)))))
        : h('p', { class: 'quiet' }, 'No items listed.'),
      h('h3', {}, 'History'), history,
      user.role !== 'employee' && h('div', { class: 'actions' },
        h('button', { type: 'button', class: 'primary', onclick: edit }, 'Edit kit'),
        user.role === 'admin' && !kit.pass_id && h('button', { type: 'button', class: 'danger', onclick: () => deleteKit(kit, close, onSaved) }, 'Delete')));
  });
}

function kitRow(kit, open) {
  const faults = kit.items.filter((item) => item.state !== 'ok').length;
  return h('tr', {},
    h('td', { class: 'id' }, h('button', { type: 'button', class: 'link', onclick: open }, kit.kit_number)),
    h('td', { class: 'what' }, h('strong', {}, kit.name),
      h('span', {}, [kit.make_model, kit.serial_number && 'S/N ' + kit.serial_number].filter(Boolean).join(' · '))),
    h('td', { class: 'where' }, h('strong', {}, statusText(kit)),
      h('span', {}, [kit.holder, kit.pass_site || kit.location, kit.assigned_to && 'Assigned to ' + kit.assigned_to].filter(Boolean).join(' · '))),
    h('td', { class: 'state' + (hasFault(kit) ? ' fault' : '') }, sentence(kit.condition),
      faults > 0 && h('span', {}, faults + (faults === 1 ? ' item' : ' items') + ' missing or damaged')),
    h('td', { class: 'cal' }, sticker(kit)));
}

export async function showKits(main, user) {
  let kits = [];
  let photoRules = { available: false, required: false };
  let filter = FILTERS[0];
  let shown = [];
  const canEdit = user.role !== 'employee';
  const search = h('input', { type: 'search', 'aria-label': 'Search kits', placeholder: 'Search number, name, serial, person or site', oninput: () => draw() });
  const filters = h('div', { class: 'filters', role: 'group', 'aria-label': 'Show' });
  const results = h('div', {});

  const load = async () => {
    ({ kits, photos: photoRules } = await api('kits'));
    draw();
  };

  function draw() {
    const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
    shown = kits.filter((kit) => filter.test(kit) && words.every((word) => searchText(kit).includes(word)));
    filters.replaceChildren(...FILTERS.map((option) => h('button', {
      type: 'button', 'aria-pressed': String(option === filter), onclick: () => { filter = option; draw(); },
    }, option.label, h('b', {}, String(kits.filter(option.test).length)))));
    if (!shown.length) {
      const message = kits.length ? 'No kits match.' : canEdit ? 'No kits yet. Add the first one.' : 'No kits have been added yet.';
      results.replaceChildren(h('p', { class: 'empty' }, message));
      return;
    }
    results.replaceChildren(h('table', { class: 'register' },
      h('thead', {}, h('tr', {}, ['Kit', 'Instrument', 'Where', 'Condition', 'Calibration'].map((title) => h('th', { scope: 'col' }, title)))),
      h('tbody', {}, shown.map((kit) => kitRow(kit, () => showKit(kit, user, photoRules, load))))));
  }

  const download = () => downloadCsv('slpl-kits', CSV_COLUMNS, shown);
  const stickers = () => window.open('/employees/stickers.html?ids=' + shown.map((kit) => kit.id).join(','), '_blank', 'noopener');

  await load();
  main.replaceChildren(
    h('div', { class: 'page-head' }, h('h1', {}, 'Kits'),
      canEdit && h('button', { type: 'button', class: 'primary', onclick: () => kitForm(BLANK, photoRules, load) }, 'Add kit')),
    search, filters, results,
    h('div', { class: 'actions' },
      h('button', { type: 'button', onclick: download }, 'Download this list for Excel'),
      canEdit && h('button', { type: 'button', onclick: stickers }, 'Print stickers for this list')));
}
