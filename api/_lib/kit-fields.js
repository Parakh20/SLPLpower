// Validation for kit records, and the comparison behind the change history.

const { clean, cleanText } = require('./mail');
const { HttpError } = require('./route');

const STATUSES = ['available', 'in use', 'under repair', 'retired'];
const CONDITIONS = ['good', 'faulty', 'damaged'];
const ITEM_STATES = ['ok', 'missing', 'damaged'];
const MAX_ITEMS = 100;
const MAX_QUANTITY = 9999;

const LABELS = {
  kit_number: 'Kit number',
  name: 'Name',
  make_model: 'Make and model',
  serial_number: 'Serial number',
  location: 'Location',
  assigned_to: 'Assigned to',
  holder: 'With',
  status: 'Status',
  condition: 'Condition',
  cal_last: 'Last calibrated',
  cal_due: 'Calibration due',
  cal_certificate: 'Certificate number',
  notes: 'Notes',
  items: 'Contents',
};

function choice(value, options, message) {
  if (!options.includes(value)) throw new HttpError(400, message);
  return value;
}

// Shared with gate passes.
function readDate(value, label) {
  if (value === null || value === undefined || value === '') return null;
  const isDate = typeof value === 'string' && /^(19|20)\d\d-\d\d-\d\d$/.test(value);
  const parsed = isDate ? new Date(value + 'T00:00:00Z') : null;
  if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new HttpError(400, label + ' is not a valid date.');
  }
  return value;
}

function readItem(item) {
  const name = clean(item?.name, 120);
  const qty = Number(item?.qty);
  if (!name) throw new HttpError(400, 'Every item in the kit needs a name.');
  if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QUANTITY) {
    throw new HttpError(400, 'Check the quantity for ' + name + '.');
  }
  return { name, qty, state: choice(item.state, ITEM_STATES, 'Choose a state for ' + name + '.') };
}

function readKit(body) {
  const items = body.items ?? [];
  if (!Array.isArray(items) || items.length > MAX_ITEMS) {
    throw new HttpError(400, 'A kit can list up to ' + MAX_ITEMS + ' items.');
  }
  const kit = {
    kit_number: clean(body.kit_number, 40),
    name: clean(body.name, 120),
    make_model: clean(body.make_model, 120),
    serial_number: clean(body.serial_number, 80),
    location: clean(body.location, 120),
    assigned_to: clean(body.assigned_to, 120),
    holder: clean(body.holder, 120),
    status: choice(body.status, STATUSES, 'Choose a status.'),
    condition: choice(body.condition, CONDITIONS, 'Choose a condition.'),
    cal_last: readDate(body.cal_last, 'Last calibrated'),
    cal_due: readDate(body.cal_due, 'Calibration due'),
    cal_certificate: clean(body.cal_certificate, 120),
    notes: cleanText(body.notes, 2000),
    items: items.map(readItem),
  };
  if (!kit.kit_number) throw new HttpError(400, 'Enter a kit number.');
  if (!kit.name) throw new HttpError(400, 'Enter a kit name.');
  if (kit.cal_last && kit.cal_due && kit.cal_due < kit.cal_last) {
    throw new HttpError(400, 'Calibration due is before the last calibration.');
  }
  return kit;
}

const describeItem = ({ name, qty, state }) => qty + ' x ' + name + (state === 'ok' ? '' : ' (' + state + ')');
const describe = (value) => (Array.isArray(value) ? value.map(describeItem).join(', ') : value || '');

// Compares stored values, not the descriptions: an item named "Lead (damaged)"
// reads the same as a damaged "Lead".
const comparable = (value) =>
  Array.isArray(value) ? JSON.stringify(value.map(({ name, qty, state }) => [name, qty, state])) : value || '';

function changesBetween(before, after) {
  return Object.keys(LABELS)
    .filter((field) => comparable(before[field]) !== comparable(after[field]))
    .map((field) => ({ label: LABELS[field], from: describe(before[field]), to: describe(after[field]) }));
}

module.exports = { CONDITIONS, choice, readDate, readKit, changesBetween };
