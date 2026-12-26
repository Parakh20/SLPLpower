// Validation for gate passes. Dates and financial years follow India time.

const { clean } = require('./mail');
const { HttpError } = require('./route');
const { CONDITIONS, choice, readDate } = require('./kit-fields');

const KINDS = ['issue', 'transfer'];
const PURPOSES = ['TESTING', 'CALIBRATION', 'OTHER'];
const CONTACT = /^\+?[0-9][0-9 -]{8,16}$/;
const MAX_KITS = 100;
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

const today = () => new Date(Date.now() + IST_OFFSET_MS).toISOString().slice(0, 10);

// April to March: 2026-12-23 is in 26-27.
function financialYear(date) {
  const [year, month] = date.split('-').map(Number);
  const start = month < 4 ? year - 1 : year;
  return [start, start + 1].map((y) => String(y % 100).padStart(2, '0')).join('-');
}

function required(value, limit, message) {
  const text = clean(value, limit);
  if (!text) throw new HttpError(400, message);
  return text;
}

function readPurpose(body) {
  const purpose = choice(body.purpose, PURPOSES, 'Choose the purpose of movement.');
  if (purpose !== 'OTHER') return purpose;
  return 'OTHER: ' + required(body.purpose_other, 100, 'Write what the other purpose is.');
}

function readContact(value, isOld) {
  const contact = clean(value, 20);
  if (isOld && !contact) return '';
  if (!CONTACT.test(contact)) throw new HttpError(400, 'Enter a contact number with at least 10 digits.');
  return contact;
}

function readKits(list) {
  if (!Array.isArray(list) || !list.length) throw new HttpError(400, 'Add at least one kit.');
  if (list.length > MAX_KITS) throw new HttpError(400, 'A gate pass can list up to ' + MAX_KITS + ' kits.');
  const kits = list.map((kit, index) => ({
    sn: index + 1,
    id: Number.isInteger(kit?.id) ? kit.id : 0,
    condition: choice(kit?.condition, CONDITIONS, 'Choose a condition for each kit.'),
  }));
  if (new Set(kits.map(({ id }) => id)).size !== kits.length) {
    throw new HttpError(400, 'The same kit is on the list twice.');
  }
  return kits;
}

// An old paper pass keeps its own number, date and time.
function readOldPass(body) {
  const date = readDate(body.issued_date, 'Date of issue');
  const time = clean(body.issued_time, 5) || '00:00';
  if (!date || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new HttpError(400, 'Enter the issue date on the old gate pass.');
  const issuedAt = date + 'T' + time + ':00+05:30';
  if (new Date(issuedAt) > new Date()) throw new HttpError(400, 'The old gate pass cannot be dated in the future.');
  const num = Number(body.num);
  if (!Number.isInteger(num) || num < 1 || num > 999999) throw new HttpError(400, 'Enter the number on the old gate pass.');
  return { num, issuedAt, issuedOn: date };
}

function readPass(body) {
  const isOld = body.old === true;
  const kind = choice(body.kind ?? 'issue', KINDS, 'Choose a gate pass or a transfer.');
  if (isOld && kind === 'transfer') throw new HttpError(400, 'An old paper pass cannot be a transfer.');
  const issue = isOld ? readOldPass(body) : { num: null, issuedAt: new Date().toISOString(), issuedOn: today() };
  const expected = readDate(body.expected_return, 'Expected return');
  if (!expected && !isOld) throw new HttpError(400, 'Enter the expected return date.');
  if (expected && expected < issue.issuedOn) {
    throw new HttpError(400, 'The expected return date cannot be before the issue date.');
  }
  return {
    ...issue,
    isOld,
    kind,
    fy: financialYear(issue.issuedOn),
    issuedBy: required(body.issued_by, 80, 'Enter who is issuing.'),
    issuedTo: required(body.issued_to, 80, 'Enter who is taking the kits.'),
    designation: clean(body.designation, 80),
    contact: readContact(body.contact, isOld),
    siteName: required(body.site_name, 200, 'Enter the project site name.'),
    siteLocation: required(body.site_location, 200, 'Enter the project site location.'),
    expected,
    purpose: readPurpose(body),
    signOther: clean(body.sign_other, 80),
    kits: readKits(body.kits),
  };
}

// Kits coming back to the store, or arriving at a site. isOpen(item) tells
// which lines can still be ticked.
function readReturn(body, pass, isOpen) {
  const date = readDate(body.returned_on, 'Received on');
  if (!date || date > today() || date < pass.issued_on) {
    throw new HttpError(400, 'The date must be between the issue date and today.');
  }
  const open = new Set(pass.items.filter(isOpen).map((item) => item.id));
  const items = Array.isArray(body.items) ? body.items : [];
  if (!items.length) throw new HttpError(400, 'Tick at least one kit.');
  if (new Set(items.map((item) => item?.id)).size !== items.length || !items.every((item) => open.has(item?.id))) {
    throw new HttpError(409, 'One of those kits has already been received. Reopen the gate pass.');
  }
  return {
    date,
    items: items.map((item) => ({
      id: item.id,
      condition: choice(item.condition, CONDITIONS, 'Choose a condition for each kit.'),
      note: clean(item.note, 200),
    })),
  };
}

module.exports = { today, financialYear, required, readPass, readReturn };
