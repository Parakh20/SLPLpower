// Field checks shared by first-time setup and employee management.

const { clean } = require('./mail');
const { HttpError } = require('./route');

const LOGIN = /^[a-z0-9][a-z0-9._-]{2,39}$/;

function readLogin(value) {
  const login = clean(value, 60).toLowerCase();
  if (!LOGIN.test(login)) {
    throw new HttpError(400, 'Login names use 3 to 40 letters, numbers, dots or dashes.');
  }
  return login;
}

function readName(value) {
  const name = clean(value, 100);
  if (!name) throw new HttpError(400, 'Enter a name.');
  return name;
}

module.exports = { readLogin, readName };
