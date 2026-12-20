const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const base = path.join(__dirname, '..', 'public');
const read = l => JSON.parse(fs.readFileSync(path.join(base, 'i18n', `${l}.json`), 'utf8'));
test('English, Telugu and Hindi dictionaries share the same translation keys', () => {
  const en = read('en'), te = read('te'), hi = read('hi');
  assert.deepEqual(Object.keys(te).sort(), Object.keys(en).sort());
  assert.deepEqual(Object.keys(hi).sort(), Object.keys(en).sort());
  assert.equal(te['Sign in'], 'లాగిన్');
  assert.equal(hi['Sign in'], 'साइन इन');
  assert.equal(en['Sign in'], 'Sign in');
});
test('all four role navigation and core workflows have Telugu and Hindi labels', () => {
  const html = fs.readFileSync(path.join(base, 'index.html'), 'utf8');
  const te = read('te'), hi = read('hi');
  for (const phrase of ['Dashboard', 'List Food', 'My Donations', 'Need Board', 'My Pickups', 'Users & Roles', 'NGO Need Board', 'Surplus prediction', 'Pickup route optimisation', 'Live impact dashboard', 'Profile & settings']) {
    assert.ok(html.includes(phrase), `source UI phrase missing: ${phrase}`);
    assert.ok(te[phrase] && te[phrase] !== phrase, `Telugu translation missing: ${phrase}`);
    assert.ok(hi[phrase] && hi[phrase] !== phrase, `Hindi translation missing: ${phrase}`);
  }
});
