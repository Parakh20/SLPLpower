// Employee tools: works out who is signed in and shows the right screen.
// To add a tool, write a show function like showKits and list it in TOOLS.

import { api, field, form, h, openDialog, toast } from './ui.js';
import { showKits } from './kits.js';
import { showPasses } from './passes.js';
import { showAdmin } from './admin.js';
import { showPeople } from './people.js';

const TOOLS = [
  { id: 'passes', label: 'Gate passes', show: showPasses, roles: ['employee', 'store', 'admin'] },
  { id: 'kits', label: 'Kits', show: showKits, roles: ['employee', 'store', 'admin'] },
  { id: 'people', label: 'Employees', show: showPeople, roles: ['employee', 'store', 'admin'] },
  { id: 'admin', label: 'Backup and reminders', show: showAdmin, roles: ['admin'] },
];

const main = document.getElementById('main');
const tabs = document.getElementById('tabs');
const account = document.getElementById('account');
let user = null;

const NEW_PASSWORD = { type: 'password', required: true, minlength: 10, maxlength: 200, autocomplete: 'new-password' };

function gate(title, intro, content) {
  tabs.replaceChildren();
  main.replaceChildren(h('section', { class: 'gate' }, h('h1', {}, title), intro && h('p', {}, intro), content));
}

async function signedIn(result) {
  user = result.user;
  await render();
}

function showSignIn(message) {
  user = null;
  account.replaceChildren();
  gate('Sign in', message, form(
    { submit: 'Sign in', onsubmit: async (values) => signedIn(await api('session', 'POST', { action: 'login', ...values })) },
    field('Login name', 'login', { required: true, autocomplete: 'username', autocapitalize: 'none' }),
    field('Password', 'password', { type: 'password', required: true, autocomplete: 'current-password' })));
}

function showSetup() {
  gate('Set up employee tools', 'This creates the first admin login. You need the setup code from the Vercel project settings.', form(
    { submit: 'Create admin login', onsubmit: async (values) => signedIn(await api('session', 'POST', { action: 'setup', ...values })) },
    field('Setup code', 'code', { type: 'password', required: true }),
    field('Your name', 'name', { required: true, maxlength: 100, autocomplete: 'name' }),
    field('Login name', 'login', { required: true, minlength: 3, maxlength: 40, autocomplete: 'username', autocapitalize: 'none' }),
    field('Password', 'password', NEW_PASSWORD, 'At least 10 characters')));
}

const passwordForm = (onDone) => form(
  {
    submit: 'Change password',
    onsubmit: async (values) => onDone(await api('session', 'POST', { action: 'password', ...values })),
  },
  field('Current password', 'current', { type: 'password', required: true, autocomplete: 'current-password' }),
  field('New password', 'password', NEW_PASSWORD, 'At least 10 characters'));

function changePassword() {
  openDialog('Change password', (close) => passwordForm(() => { close(); toast('Password changed'); }));
}

async function signOut() {
  try {
    await api('session', 'POST', { action: 'logout' });
    showSignIn();
  } catch (err) {
    toast(err.message);
  }
}

function drawAccount() {
  account.replaceChildren(
    h('span', {}, user.name),
    !user.must_change && h('button', { type: 'button', onclick: changePassword }, 'Password'),
    h('button', { type: 'button', onclick: signOut }, 'Sign out'));
}

async function render() {
  if (!user) return;
  drawAccount();
  if (user.must_change) {
    gate('Choose your password', 'You signed in with a temporary password. Replace it to continue.', passwordForm(signedIn));
    return;
  }
  const allowed = TOOLS.filter((tool) => tool.roles.includes(user.role));
  const current = allowed.find((tool) => '#' + tool.id === location.hash) || allowed[0];
  tabs.replaceChildren(...allowed.map((tool) =>
    h('a', { href: '#' + tool.id, 'aria-current': tool === current ? 'page' : null }, tool.label)));
  try {
    await current.show(main, user);
  } catch (err) {
    if (err.status === 401) return;
    main.replaceChildren(h('p', { class: 'empty' }, err.message),
      h('button', { type: 'button', onclick: render }, 'Try again'));
  }
}

window.addEventListener('hashchange', render);
window.addEventListener('signed-out', () => {
  document.querySelectorAll('dialog').forEach((dialog) => dialog.close());
  showSignIn('Your session has ended. Please sign in again.');
});

try {
  const state = await api('session');
  if (state.user) await signedIn(state);
  else if (state.needsSetup) showSetup();
  else showSignIn();
} catch (err) {
  main.replaceChildren(h('p', { class: 'empty' }, err.message));
}
