const { test, after, before } = require('node:test'), assert = require('node:assert/strict'), { start, PNG } = require('./helpers');
let t, tok = {}; before(async () => { t = await start(); for (const u of ['canteen', 'asha', 'vol1', 'admin']) tok[u] = await t.login(u); }); after(() => t.stop());

test('R4 login, JWT validation, 401 for missing/invalid/tampered tokens', async () => {
  assert.equal((await t.api('POST', '/api/login', null, { username: 'asha', password: 'wrong' })).status, 401); assert.equal((await t.api('POST', '/api/login', null, {})).status, 400);
  for (const [m, p] of [['GET', '/api/me'], ['GET', '/api/donations'], ['POST', '/api/donations'], ['GET', '/api/admin/audit'], ['GET', '/api/stats'], ['GET', '/api/needs']]) assert.equal((await t.api(m, p, null)).status, 401, p);
  assert.equal((await t.api('GET', '/api/me', tok.asha.slice(0, -2) + 'xx')).status, 401); assert.equal((await t.api('GET', '/api/me', 'garbage')).status, 401);
  const me = await t.api('GET', '/api/me', tok.asha); assert.equal(me.status, 200); assert.equal(me.body.role, 'ngo');
});
test('R4 role permissions: four roles, 403 for the wrong role', async () => {
  const d = (await t.api('POST', '/api/donations', tok.canteen, t.food())).body;
  const cases = [['donor', 'POST', '/api/donations/1/claim', ['canteen']], ['ngo', 'POST', '/api/donations', ['asha']], ['volunteer', 'POST', '/api/needs', ['vol1']], ['volunteer', 'GET', '/api/receipt', ['vol1']], ['ngo', 'GET', '/api/admin/users', ['asha']],
    ['donor', 'GET', '/api/admin/audit', ['canteen']], ['volunteer', 'GET', '/api/admin/audit', ['vol1']], ['ngo', 'GET', '/api/predict', ['asha']], ['donor', 'POST', '/api/route', ['canteen']], ['donor', 'PUT', '/api/admin/users/2', ['canteen']]];
  for (const [, m, p, [u]] of cases) assert.equal((await t.api(m, p, tok[u], {})).status, 403, `${u} ${m} ${p}`);
  assert.equal((await t.api('GET', '/api/admin/audit', tok.admin)).status, 200); assert.equal((await t.api('GET', '/api/receipts', tok.canteen)).status, 200); assert.equal((await t.api('GET', '/api/donations', tok.vol1)).status, 200);
  assert.equal((await t.api('POST', `/api/donations/${d.id}/claim`, tok.asha)).status, 200);
  assert.equal((await t.api('GET', `/api/donations/${d.id}`, tok.vol1)).status, 403);                                  // unrelated volunteer cannot read it
  assert.equal((await t.api('POST', `/api/donations/${d.id}/pickup`, tok.vol1, { otp: '123456' })).status, 403);       // volunteer not assigned
  const other = await t.api('POST', '/api/register', null, { username: 'donor2', password: 'password1', name: 'D2', role: 'donor' }); assert.equal((await t.api('DELETE', `/api/donations/${d.id}`, other.body.token)).status, 403);
  assert.equal((await t.api('POST', '/api/register', null, { username: 'sneaky', password: 'password1', name: 'S', role: 'admin' })).status, 400);   // cannot self-register as admin
});
test('R4 rate limiting returns 429', async () => {
  const lim = await start({ rateMax: 5, loginMax: 3 }); try { const codes = []; for (let i = 0; i < 8; i++) codes.push((await lim.api('GET', '/api/health')).status);
    assert.deepEqual(codes.slice(0, 5), [200, 200, 200, 200, 200]); assert.ok(codes.slice(5).every(c => c === 429)); } finally { await lim.stop(); }
  const l2 = await start({ rateMax: 1000, loginMax: 3 }); try { const c = []; for (let i = 0; i < 5; i++) c.push((await l2.api('POST', '/api/login', null, { username: 'x', password: 'y' })).status); assert.equal(c[3], 429); } finally { await l2.stop(); }
});
test('R4 input validation', async () => {
  const bad = [{ name: '' }, { name: 'x', qty: 'many' }, t.food({ qty: -5 }), t.food({ expires_at: 'tomorrow-ish' }), t.food({ lat: 999 }), t.food({ diet: 'meat' }), t.food({ name: 'x'.repeat(500) })];
  for (const b of bad) assert.equal((await t.api('POST', '/api/donations', tok.canteen, b)).status, 400, JSON.stringify(b).slice(0, 60));
  assert.equal((await t.api('POST', '/api/register', null, { username: 'a b', password: 'password1', name: 'x', role: 'donor' })).status, 400); assert.equal((await t.api('POST', '/api/register', null, { username: 'okname', password: 'short', name: 'x', role: 'donor' })).status, 400);
  assert.equal((await fetch(t.base + '/api/login', { method: 'POST', body: '{bad json' })).status, 400); assert.equal((await t.api('GET', '/api/donations/99999', tok.admin)).status, 404);
});
test('R4 passwords are hashed; secrets and private contacts are never exposed', async () => {
  const rows = t.app.db.prepare('SELECT pw FROM users').all(); assert.ok(rows.every(r => r.pw.startsWith('scrypt$') && !r.pw.includes('demo123')) && new Set(rows.map(r => r.pw)).size === rows.length);   // unique salts
  const d = (await t.api('POST', '/api/donations', tok.canteen, t.food())).body, list = await t.api('GET', '/api/donations', tok.asha), mine = list.body.find(x => x.id === d.id);
  assert.ok(mine && !('donor_phone' in mine) && !('address' in mine)); assert.ok(list.body.filter(x => x.status === 'listed').every(x => !('donor_phone' in x) && !('address' in x)));                                  // contact hidden before claim
  const c = await t.api('POST', `/api/donations/${d.id}/claim`, tok.asha); const after = await t.api('GET', `/api/donations/${d.id}`, tok.asha); assert.equal(after.body.donor_phone, '+91 90000 00001');
  const dump = JSON.stringify([c.body.donation, after.body, (await t.api('GET', '/api/me', tok.asha)).body, (await t.api('GET', '/api/admin/users', tok.admin)).body, (await t.api('GET', '/api/donations', tok.admin)).body, (await t.api('GET', '/api/admin/audit', tok.admin)).body]);
  for (const bad of ['otp_hash', 'otp_salt', '"pw"', 'scrypt$', c.body.otp + '"']) assert.ok(!dump.includes(bad), 'leaked: ' + bad);
  const others = JSON.stringify((await t.api('GET', '/api/admin/users', tok.admin)).body); assert.ok(!others.includes('90000'));
  const hdr = await fetch(t.base + '/api/health'); assert.equal(hdr.headers.get('x-content-type-options'), 'nosniff'); assert.equal(hdr.headers.get('x-frame-options'), 'DENY'); assert.ok(hdr.headers.get('content-security-policy'));
});
test('R4 audit trail: recorded events, admin-only access, user/role management', async () => {
  const d = (await t.api('POST', '/api/donations', tok.canteen, t.food())).body, c = await t.api('POST', `/api/donations/${d.id}/claim`, tok.asha); await t.api('POST', `/api/donations/${d.id}/assign`, tok.asha, { volunteerId: 6 });
  await t.api('POST', `/api/donations/${d.id}/pickup`, tok.vol1, { otp: c.body.otp }); await t.api('POST', `/api/donations/${d.id}/deliver`, tok.vol1, { photo: PNG });
  const nu = await t.api('POST', '/api/register', null, { username: 'promote_me', password: 'password1', name: 'P', role: 'volunteer' }), up = await t.api('PUT', `/api/admin/users/${nu.body.user.id}`, tok.admin, { role: 'ngo' }); assert.equal(up.body.role, 'ngo');
  assert.equal((await t.api('PUT', '/api/admin/users/8', tok.admin, { role: 'donor' })).status, 400);                      // admin cannot demote self
  assert.equal((await t.api('PUT', `/api/admin/users/${nu.body.user.id}`, tok.admin, { active: 0 })).status, 200); assert.equal((await t.api('POST', '/api/login', null, { username: 'promote_me', password: 'password1' })).status, 401);   // deactivated
  assert.equal((await t.api('GET', '/api/admin/audit', tok.asha)).status, 403); assert.equal((await t.api('GET', '/api/admin/audit', tok.canteen)).status, 403);
  const log = (await t.api('GET', '/api/admin/audit?limit=200', tok.admin)).body, acts = new Set(log.map(l => l.action));
  for (const a of ['user.login', 'donation.create', 'donation.claim', 'donation.pickup', 'donation.deliver', 'user.update']) assert.ok(acts.has(a), 'missing audit action ' + a);
  const rec = log.find(l => l.action === 'donation.claim' && l.record_id === String(d.id)); assert.ok(rec.user_id === 3 && rec.role === 'ngo' && rec.at > 0);
  assert.ok((await t.api('GET', '/api/admin/overview', tok.admin)).body.audit_events > 5);
});
