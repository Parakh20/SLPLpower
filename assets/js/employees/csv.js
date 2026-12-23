// Downloads a list as a CSV file that opens cleanly in Excel.

// Excel runs cells that start with these as formulas, so they get a leading quote.
const FORMULA_START = /^[=+\-@\t\r]/;
const PLAIN_NUMBER = /^[+-]?[\d\s-]+$/;

function cell(value) {
  const text = value === null || value === undefined ? '' : String(value);
  const safe = FORMULA_START.test(text) && !(PLAIN_NUMBER.test(text) && text.startsWith('+')) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

// columns: [[heading, key or function], ...]
export function toCsv(columns, rows) {
  const read = (row, source) => (typeof source === 'function' ? source(row) : row[source]);
  const lines = rows.map((row) => columns.map(([, source]) => cell(read(row, source))).join(','));
  return [columns.map(([heading]) => cell(heading)).join(','), ...lines].join('\r\n') + '\r\n';
}

export const todayStamp = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

export function saveFile(name, type, content) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadCsv(name, columns, rows) {
  // The byte order mark tells Excel the file is UTF-8.
  saveFile(name + '-' + todayStamp() + '.csv', 'text/csv', '\uFEFF' + toCsv(columns, rows));
}
