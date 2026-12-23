// Employee logins. Only admins reach this screen.

import { api, field, form, h, openDialog, saveOrRefresh, select, toast } from './ui.js';

const ROLES = [
  { value: 'employee', label: 'Employee: look things up' },
  { value: 'store', label: 'Store: issue passes and edit kits' },
  { value: 'admin', label: 'Admin: everything, including logins' },
];
const roleName = (role) => ROLES.find(({ value }) => value === role).label.split(':')[0];

function personForm(person, isSelf, onSaved) {
  openDialog(person ? 'Edit ' + person.name : 'Add an employee', (close) => {
    async function save(values) {
      const body = isSelf
        ? { id: person.id, version: person.version, name: values.name, role: person.role, active: true }
        : { ...values, id: person?.id, version: person?.version, active: values.active === 'yes' };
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
      !isSelf && password,
      person && !isSelf && select('Can sign in', 'active', [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }], person.active ? 'yes' : 'no'));
  });
}

export async function showPeople(main, user) {
  const list = h('tbody', {});
  const load = async () => {
    const { users } = await api('users');
    list.replaceChildren(...users.map((person) => h('tr', { class: person.active ? '' : 'off' },
      h('td', { class: 'what' }, h('strong', {}, person.name), h('span', {}, person.login)),
      h('td', {}, roleName(person.role)),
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
