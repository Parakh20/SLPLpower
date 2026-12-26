// Everyone who works here, and who can approve. Admins also manage logins here.

import { api, field, form, h, openDialog, saveOrRefresh, select, toast } from './ui.js';

const ROLES = [
  { value: 'employee', label: 'Employee: look things up' },
  { value: 'store', label: 'Store: issue passes and edit kits' },
  { value: 'admin', label: 'Admin: everything, including logins' },
];
const YES_NO = [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }];
const roleName = (role) => ROLES.find(({ value }) => value === role).label.split(':')[0];

function personForm(person, isSelf, onSaved) {
  openDialog(person ? 'Edit ' + person.name : 'Add an employee', (close) => {
    async function save(values) {
      const body = isSelf
        ? { id: person.id, version: person.version, name: values.name, role: person.role, active: true, can_approve: person.can_approve }
        : { ...values, id: person?.id, version: person?.version, active: values.active === 'yes', can_approve: values.can_approve === 'yes' };
      await saveOrRefresh(() => api('users', person ? 'PATCH' : 'POST', body), onSaved);
      close();
      toast(person ? 'Employee saved' : 'Employee added');
      await onSaved();
    }
    const password = field(person ? 'New temporary password' : 'Temporary password', 'password',
      { required: !person, minlength: 10, maxlength: 200 },
      person ? 'Leave blank to keep the current one.' : 'At least 10 characters. They choose their own when they first sign in.');
    return form({ submit: person ? 'Save employee' : 'Add employee', onsubmit: save },
      field('Name', 'name', { value: person?.name, required: true, maxlength: 100 }),
      !person && field('Login name', 'login', { required: true, minlength: 3, maxlength: 40, autocapitalize: 'none' }, 'Letters, numbers, dots or dashes'),
      !isSelf && select('Role', 'role', ROLES, person?.role ?? 'employee'),
      // Admins can always approve, so the choice matters for the other roles.
      !isSelf && select('Can approve gate passes', 'can_approve', YES_NO, person?.can_approve ? 'yes' : 'no'),
      !isSelf && password,
      person && !isSelf && select('Can sign in', 'active', YES_NO, person.active ? 'yes' : 'no'));
  });
}

const approves = (person) => (person.role === 'admin' || person.can_approve ? 'Can approve' : '');

async function showDirectory(main) {
  const { users } = await api('users');
  main.replaceChildren(
    h('div', { class: 'page-head' }, h('h1', {}, 'Employees')),
    h('table', { class: 'people' },
      h('thead', {}, h('tr', {}, ['Name', 'Role', 'Gate passes'].map((title) => h('th', { scope: 'col' }, title)))),
      h('tbody', {}, users.map((person) => h('tr', {},
        h('td', { class: 'what' }, h('strong', {}, person.name)), h('td', {}, roleName(person.role)), h('td', {}, approves(person)))))));
}

export async function showPeople(main, user) {
  if (user.role !== 'admin') return showDirectory(main);
  const list = h('tbody', {});
  const load = async () => {
    const { users } = await api('users');
    list.replaceChildren(...users.map((person) => h('tr', { class: person.active ? '' : 'off' },
      h('td', { class: 'what' }, h('strong', {}, person.name), h('span', {}, person.login)),
      h('td', {}, roleName(person.role), approves(person) && h('span', {}, approves(person))),
      h('td', {}, !person.active ? 'Cannot sign in' : person.must_change ? 'Temporary password' : 'Active'),
      h('td', {}, h('button', {
        type: 'button', 'aria-label': 'Edit ' + person.name,
        onclick: () => personForm(person, person.id === user.id, load),
      }, 'Edit')))));
  };
  await load();
  main.replaceChildren(
    h('div', { class: 'page-head' }, h('h1', {}, 'Employees'),
      h('button', { type: 'button', class: 'primary', onclick: () => personForm(null, false, load) }, 'Add employee')),
    h('table', { class: 'people' },
      h('thead', {}, h('tr', {}, ['Name', 'Role', 'Access', ''].map((title) => h('th', { scope: 'col' }, title)))), list));
}
