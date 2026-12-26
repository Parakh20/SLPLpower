// Issue a gate pass, transfer kits between sites, or enter an old paper pass.

import { photoPicker } from './photos.js';
import { api, field, form, h, openDialog, select, toast } from './ui.js';

const MAX_HITS = 8;
const PURPOSES = [
  { value: 'TESTING', label: 'Testing' }, { value: 'CALIBRATION', label: 'Calibration' }, { value: 'OTHER', label: 'Other' },
];
export const CONDITIONS = ['good', 'faulty', 'damaged'];

// India's date, whatever the device is set to.
export const todayInIndia = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

export const conditionSelect = (label, value, attributes = {}) => h('select', { 'aria-label': label, ...attributes },
  CONDITIONS.map((name) => h('option', { value: name, selected: name === value }, name[0].toUpperCase() + name.slice(1))));

const isHeld = (kit) => kit.pass_waiting || Boolean(kit.transfer_number);
const HELD = 'Held for a pass that is waiting for approval';
const details = (kit) => [kit.make_model, kit.serial_number].filter(Boolean).join(' · ');

// Which kits can be picked, why the others cannot, and what to show for each.
const FROM_STORE = {
  isFree: (kit) => !kit.pass_id && !['under repair', 'retired'].includes(kit.status),
  whyNot: (kit) => (isHeld(kit) ? HELD : kit.pass_id ? 'Out with ' + kit.holder : 'Marked ' + kit.status),
  details,
};
const FROM_SITE = {
  isFree: (kit) => Boolean(kit.pass_id) && !isHeld(kit),
  whyNot: (kit) => (isHeld(kit) ? HELD : 'Not out on a gate pass, so issue it from the store'),
  details: (kit) => ['At ' + kit.pass_site + ' with ' + kit.holder, details(kit)].filter(Boolean).join(' · '),
};
const kitText = (kit) => [kit.kit_number, kit.name, kit.make_model, kit.serial_number].join(' ').toLowerCase();

// Search box that also takes a barcode scanner, which types an ID and presses Enter.
function kitPicker(kits, startWith, { isFree, whyNot, details: detailsOf }) {
  const chosen = new Map();
  const message = h('p', { role: 'status', class: 'quiet' });
  const hits = h('ul', { class: 'hits' });
  const lines = h('ol', { class: 'lines' });
  const search = h('input', {
    type: 'text', id: 'pick', autocomplete: 'off', placeholder: 'Scan a sticker, or type an ID, name or serial number',
    oninput: () => showHits(), onkeydown: (event) => { if (event.key === 'Enter') { event.preventDefault(); takeFirst(); } },
  });

  function add(kit, condition = kit.condition) {
    search.value = '';
    hits.replaceChildren();
    if (chosen.has(kit.id)) { message.textContent = kit.kit_number + ' is already on the list.'; return; }
    if (!isFree(kit)) { message.textContent = kit.kit_number + ': ' + whyNot(kit) + '.'; return; }
    const state = conditionSelect('Condition of ' + kit.kit_number, condition);
    const remove = () => { chosen.delete(kit.id); line.remove(); count(); };
    const line = h('li', {},
      h('div', {}, h('strong', {}, kit.kit_number + ' · ' + kit.name), h('small', {}, detailsOf(kit))),
      state, h('button', { type: 'button', class: 'plain', onclick: remove }, 'Remove'));
    chosen.set(kit.id, state);
    lines.append(line);
    count();
  }
  const count = () => { message.textContent = chosen.size + (chosen.size === 1 ? ' kit' : ' kits') + ' on this pass.'; };

  function matches() {
    const words = search.value.toLowerCase().replace(/[()*]/g, ' ').split(/\s+/).filter(Boolean);
    return words.length ? kits.filter((kit) => kit.status !== 'retired' && words.every((word) => kitText(kit).includes(word))) : [];
  }
  function showHits() {
    hits.replaceChildren(...matches().slice(0, MAX_HITS).map((kit) => h('li', {},
      h('button', { type: 'button', onclick: () => { add(kit); search.focus(); } }, kit.kit_number + ' · ' + kit.name,
        h('small', {}, isFree(kit) ? detailsOf(kit) : whyNot(kit))))));
  }
  function takeFirst() {
    const typed = search.value.trim().replace(/^[(*]+|[)*]+$/g, '').toLowerCase();
    const found = matches();
    const exact = kits.find((kit) => kit.kit_number.toLowerCase() === typed);
    if (exact || found.length === 1) add(exact || found[0]);
    else if (typed) message.textContent = found.length ? 'Several kits match. Choose one.' : 'No kit matches ' + typed + '.';
  }
  // Copying an earlier pass: name every kit that could not come along.
  const skipped = startWith.filter(({ kit_number: number, cond_out: condition }) => {
    const kit = kits.find((option) => option.kit_number === number);
    if (kit && isFree(kit)) add(kit, condition);
    return !kit || !isFree(kit);
  });
  const warning = skipped.length > 0 && h('p', { class: 'error', role: 'alert' },
    'Not added, because they are out, not usable or no longer listed: ' + skipped.map((item) => item.kit_number).join(', ') + '.');
  return {
    element: h('fieldset', {}, h('legend', {}, 'Kits'), warning, h('label', { for: 'pick' }, 'Add a kit'), search, hits, message, lines),
    read: () => [...chosen].map(([id, state]) => ({ id, condition: state.value })),
  };
}

const datalist = (id, values) => h('datalist', { id }, [...new Set(values)].map((value) => h('option', { value })));

function dateFields(isOld) {
  if (!isOld) return null;
  return h('div', { class: 'grid' },
    field('Gate pass number', 'num', { type: 'number', min: 1, required: true }, 'Only the last part, such as 160'),
    field('Date of issue', 'issued_date', { type: 'date', required: true, max: todayInIndia() }),
    field('Time of issue', 'issued_time', { type: 'time' }));
}

function purposeFields(purpose = 'TESTING') {
  const isOther = purpose.startsWith('OTHER: ');
  const other = field('What for?', 'purpose_other', { maxlength: 100, value: isOther ? purpose.slice(7) : '' });
  const choice = select('Purpose of movement', 'purpose', PURPOSES, isOther ? 'OTHER' : purpose);
  const sync = () => { other.hidden = choice.querySelector('select').value !== 'OTHER'; };
  choice.addEventListener('change', sync);
  sync();
  return [choice, other];
}

const TITLES = { old: 'Enter an old paper pass', transfer: 'New site transfer', issue: 'New gate pass' };

function submitLabel(isOld, isTransfer, settings, user) {
  if (settings.approval_required && !(isOld && user.can_approve)) return 'Send for approval';
  if (isOld) return 'Save old pass';
  return isTransfer ? 'Issue transfer' : 'Issue gate pass';
}

// from: an earlier pass to copy, for a corrected one.
export function passForm({ passes, settings, user, isOld = false, isTransfer = false, from, onSaved }) {
  return api('kits').then(({ kits }) => openDialog(TITLES[isOld ? 'old' : isTransfer ? 'transfer' : 'issue'], (close) => {
    const picker = kitPicker(kits, from?.items || [], isTransfer ? FROM_SITE : FROM_STORE);
    const photos = photoPicker('Photos of the kits', isOld ? { available: false } : settings.photos, 'Show their condition as they leave.');
    const site = field(isTransfer ? 'New site name' : 'Project site name', 'site_name', { required: true, maxlength: 200, list: 'sites', value: from?.site_name });
    const place = field(isTransfer ? 'New site location' : 'Project site location', 'site_location', { required: true, maxlength: 200, value: from?.site_location });
    const person = field('Issued to', 'issued_to', { required: true, maxlength: 80, list: 'takers', value: from?.issued_to });
    const designation = field('Designation', 'designation', { maxlength: 80, value: from?.designation });
    const contact = field('Contact number', 'contact', { type: 'tel', required: !isOld, maxlength: 17, value: from?.contact });
    const input = (box) => box.querySelector('input');
    // Choosing a known person or site fills in the rest.
    person.addEventListener('change', () => {
      const known = passes.find((pass) => pass.issued_to.toLowerCase() === input(person).value.trim().toLowerCase());
      if (!known) return;
      input(designation).value = known.designation;
      input(contact).value = known.contact;
    });
    site.addEventListener('change', () => {
      const known = passes.find((pass) => pass.site_name.toLowerCase() === input(site).value.trim().toLowerCase());
      if (known) input(place).value = known.site_location;
    });
    async function save(values) {
      const body = {
        action: 'issue', ...values, kind: isTransfer ? 'transfer' : 'issue', old: isOld, num: Number(values.num),
        kits: picker.read(), photos: await photos.upload(),
      };
      const { pass } = await api('passes', 'POST', body);
      close();
      toast(pass.number + (pass.approval === 'waiting' ? ' sent for approval' : ' saved'));
      await onSaved(pass);
    }
    return form({ submit: submitLabel(isOld, isTransfer, settings, user), onsubmit: save },
      datalist('takers', passes.map((pass) => pass.issued_to)), datalist('sites', passes.map((pass) => pass.site_name)),
      isOld ? dateFields(true) : h('p', { class: 'number' }, settings.next_number),
      h('div', { class: 'grid' }, person, designation, contact,
        field(isTransfer ? 'Sent by' : 'Issued by (store in-charge)', 'issued_by',
          { required: true, maxlength: 80, value: from?.issued_by || (isTransfer ? '' : settings.store_name) }),
        site, place,
        field('Expected return', 'expected_return', { type: 'date', required: !isOld, min: isOld ? null : todayInIndia() }),
        purposeFields(from?.purpose)),
      picker.element,
      photos.element,
      field('Other approval, if required', 'sign_other', { maxlength: 80, value: from?.sign_other }, 'Name printed on the third signature line'));
  })).catch((err) => toast(err.message));
}
