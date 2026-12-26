// Small DOM and request helpers shared by the employee screens. Text always
// goes in as text nodes, never as HTML.

export class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function api(path, method = 'GET', body) {
  let response;
  try {
    response = await fetch('/api/' + path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError('No connection. Check your internet and try again.', 0);
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new ApiError(data.error || 'Something went wrong. Please try again.', response.status, data.code);
    if (response.status === 401 && path !== 'session') window.dispatchEvent(new Event('signed-out'));
    throw error;
  }
  return data;
}

// A 409 or 404 means the list on screen is out of date, so refresh it.
export async function saveOrRefresh(save, refresh) {
  try {
    return await save();
  } catch (err) {
    if (err.status === 409 || err.status === 404) await refresh();
    throw err;
  }
}

// h('button', { class: 'x', onclick: fn }, 'Label', childNode, ...)
export function h(tag, attributes = {}, ...children) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith('on')) element.addEventListener(key.slice(2), value);
    else if (key === 'value') element.value = value;
    else element.setAttribute(key, value === true ? '' : value);
  }
  element.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return element;
}

export function field(label, name, attributes = {}, hint) {
  const id = attributes.id ?? 'f-' + name;
  const control = h('input', { name, autocomplete: 'off', ...attributes, id });
  return h('div', { class: 'field' }, h('label', { for: id }, label), control, hint && h('small', {}, hint));
}

export function select(label, name, options, value) {
  const control = h('select', { name, id: 'f-' + name },
    options.map((option) => h('option', { value: option.value ?? option }, option.label ?? sentence(option))));
  control.value = value;
  return h('div', { class: 'field' }, h('label', { for: 'f-' + name }, label), control);
}

export const sentence = (text) => text.charAt(0).toUpperCase() + text.slice(1);

export function formatDate(value) {
  if (!value) return '';
  return new Date(value + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

let toastTimer;
export function toast(message) {
  const box = document.getElementById('toast');
  box.textContent = message;
  box.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.classList.remove('show'), 3500);
}

// Builds a form that disables its submit button while saving and shows errors
// in place. onsubmit receives the field values as an object.
export function form({ submit, onsubmit, extra = [] }, ...children) {
  const error = h('p', { class: 'error', role: 'alert' });
  const button = h('button', { class: 'primary', type: 'submit' }, submit);
  async function handle(event) {
    event.preventDefault();
    error.textContent = '';
    button.disabled = true;
    try {
      await onsubmit(Object.fromEntries(new FormData(event.target)));
    } catch (err) {
      error.textContent = err.message;
    } finally {
      button.disabled = false;
    }
  }
  return h('form', { onsubmit: handle }, ...children, error, h('div', { class: 'actions' }, button, ...extra));
}

export function openDialog(title, build) {
  const dialog = h('dialog', { 'aria-labelledby': 'dialog-title' });
  const close = () => dialog.close();
  dialog.append(
    h('div', { class: 'dialog-head' },
      h('h2', { id: 'dialog-title' }, title),
      h('button', { type: 'button', class: 'plain', onclick: close }, 'Close')),
    build(close)
  );
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
}
