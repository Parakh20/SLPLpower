// Prints one gate pass on A4 or 80 mm receipt paper, in the layout of the
// original Excel sheet.

import { api, h } from './ui.js';
import { barcode } from './barcode.js';

const MM_PER_PX = 25.4 / 96;
const MIN_RECEIPT_MM = 81;
const paper = document.getElementById('paper');
const query = new URLSearchParams(location.search);
const isReceipt = query.get('format') === 'receipt';

const inIndia = (options) => (value) => new Date(value).toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', ...options });
const timeOf = inIndia({ hour: '2-digit', minute: '2-digit', hour12: true });
const day = (value) => (value ? value.split('-').reverse().join('-') : 'Not set');
const logo = () => h('img', { class: 'logo', src: '/assets/img/logo_full.png', alt: 'SLPL' });
const taker = (pass) => [pass.issued_to, pass.designation].filter(Boolean).join(' - ');
// "Tan delta" is what it does; make and model is what the printed form asks for.
const model = (item) => item.make_model || item.name;
const isTransfer = (pass) => pass.kind === 'transfer';
const movedFrom = (pass) => [...new Set(pass.items.map((item) => item.from_site))].join('; ');
const approval = (pass) => pass.approved_by + ', ' + day(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(pass.approved_at)))
  + ' ' + timeOf(pass.approved_at);
const row = (tag, cells) => h('tr', {}, cells.map((cell) => h(tag, {}, cell)));

function receipt(pass) {
  const facts = [
    ['Gatepass No.', pass.number], ['Issued', day(pass.issued_on) + ' ' + timeOf(pass.issued_at)], ['Issued by', pass.issued_by],
    ['Issued to', taker(pass)], ['Contact No.', pass.contact],
    isTransfer(pass) && ['From', movedFrom(pass)], ['Site', pass.site_name], ['Location', pass.site_location],
    ['Expected return', day(pass.expected_return)], ['Purpose', pass.purpose],
    pass.approved_by && ['Approved by', approval(pass)],
  ].filter(Boolean);
  return [
    logo(), h('h1', {}, isTransfer(pass) ? 'SITE TRANSFER RECEIPT' : 'OUTWARD GATEPASS RECEIPT'),
    h('dl', {}, facts.map(([name, value]) => h('div', {}, h('dt', {}, name + ':'), h('dd', {}, value || '-')))),
    h('table', {}, h('thead', {}, row('th', ['No.', 'ID', 'Make & Model / Serial No.'])),
      h('tbody', {}, pass.items.map((item) => h('tr', {}, h('td', {}, String(item.sn)), h('td', {}, item.kit_number),
        h('td', {}, model(item), h('br'), (item.serial_number || '-') + (item.cond_out === 'good' ? '' : ' (' + item.cond_out.toUpperCase() + ')')))))),
    h('p', { class: 'tot' }, 'Total items: ' + pass.items.length),
    h('p', { class: 'sig' }, 'Receiver signature'), h('p', { class: 'sig' }, 'Store in-charge signature'),
    h('div', { class: 'code' }, barcode(pass.fy + '/' + pass.num), h('span', {}, pass.number)),
  ];
}

function a4(pass) {
  const line = (name, value) => h('tr', {}, h('th', {}, name), h('td', { colspan: 2 }, value || '-'));
  const sign = (role, name) => h('tr', {}, h('th', {}, role), h('td', {}, name || ''), h('td', {}));
  return [
    h('h1', {}, (isTransfer(pass) ? 'SITE TRANSFER' : 'OUTWARD') + ' GATE PASS – TESTING EQUIPMENT'),
    h('table', { class: 'meta' },
      h('colgroup', {}, h('col', { class: 'c1' }), h('col', { class: 'c2' }), h('col', { class: 'c3' })),
      h('tbody', {},
        h('tr', {}, h('th', {}, 'GATEPASS NO:'), h('td', { class: 'gp' }, pass.number), h('td', { rowspan: 3, class: 'lg' }, logo())),
        h('tr', {}, h('th', {}, 'DATE OF ISSUE:'), h('td', {}, day(pass.issued_on))),
        h('tr', {}, h('th', {}, 'TIME OF ISSUE:'), h('td', {}, timeOf(pass.issued_at))),
        line(isTransfer(pass) ? 'Sent By:' : 'Issued By (Store In-Charge Name):', pass.issued_by), line('Issued To (Name – Designation):', taker(pass)),
        line('Contact No.:', pass.contact),
        isTransfer(pass) && line('Moved From:', movedFrom(pass)), line('Project Site Name:', pass.site_name), line('Project Site Location:', pass.site_location),
        line('Expected Return Date (DD-MM-YYYY):', day(pass.expected_return)), line('Purpose of Movement:', pass.purpose),
        pass.approved_by && line('Approved By:', approval(pass)))),
    h('h2', {}, 'Equipment Details:'),
    h('table', { class: 'eq' }, h('thead', {}, row('th', ['S. No.', 'Equipment ID', 'Make & Model', 'Serial No.', 'Condition'])),
      h('tbody', {}, pass.items.map((item) =>
        row('td', [String(item.sn), item.kit_number, model(item), item.serial_number || '-', item.cond_out.toUpperCase()])))),
    h('p', { class: 'tot' }, 'Total items: ' + pass.items.length),
    h('div', { class: 'signs' }, h('h2', {}, 'Approvals & Signatures:'),
      h('table', { class: 'sg' }, h('tbody', {}, row('th', ['Role', 'Name', 'Signature']),
        sign('INVENTORY MANAGER', pass.sign_manager), sign('GENERAL MANAGER', pass.sign_gm),
        sign('OTHER APPROVALS (IF REQ)', pass.sign_other), sign('RECEIVED BY', taker(pass)))),
      h('div', { class: 'code' }, barcode(pass.fy + '/' + pass.num))),
  ];
}

// Match the page to the receipt, so the thermal printer does not feed blank paper.
function fitReceipt() {
  const height = Math.max(Math.ceil(paper.getBoundingClientRect().height * MM_PER_PX) + 6, MIN_RECEIPT_MM);
  const sheet = document.styleSheets[0];
  sheet.insertRule('@page{size:80mm ' + height + 'mm;margin:0}', sheet.cssRules.length);
}

async function start() {
  const hint = document.getElementById('hint');
  try {
    const { pass } = await api('passes?id=' + encodeURIComponent(query.get('id')));
    if (pass.approval !== 'approved') {
      hint.textContent = pass.number + (pass.cancelled_at ? ' was not approved.' : ' is waiting for approval. It can be printed once it is approved.');
      return;
    }
    document.title = pass.number.replaceAll('/', '-');
    document.body.className = isReceipt ? 'receipt' : 'a4';
    paper.replaceChildren(...(isReceipt ? receipt(pass) : a4(pass)), pass.cancelled_at ? h('div', { class: 'void' }, 'CANCELLED') : '');
    await Promise.all([...document.images].map((image) => image.decode().catch(() => null)));
    if (isReceipt) fitReceipt();
    hint.textContent = isReceipt ? 'Choose the thermal printer, 80 mm paper, scale 100%.' : 'A4, scale 100%.';
    const button = document.getElementById('print');
    button.hidden = false;
    button.addEventListener('click', () => window.print());
  } catch (err) {
    hint.textContent = err.status === 401 ? 'Sign in to the employee tools first, then open this page again.' : err.message;
  }
}

start();
