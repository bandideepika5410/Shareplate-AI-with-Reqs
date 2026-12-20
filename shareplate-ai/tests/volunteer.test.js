// v2.2.1: assigned volunteer sees the pickup with full details, live; NGO can tell volunteers apart
const { test, after, before } = require('node:test'), assert = require('node:assert/strict'), { start } = require('./helpers');
let t, donor, asha, vol1, vol2, other; before(async () => { t = await start(); donor = await t.login('canteen'); asha = await t.login('asha'); vol1 = await t.login('vol1'); vol2 = await t.login('vol2');
  other = (await t.api('POST', '/api/register', null, { username: 'ravi_new', password: 'password1', name: 'Ravi', role: 'volunteer', address: 'Near campus', lat: 17.45, lng: 78.36 })).body.token; }); after(() => t.stop());
const sse = (tok, sink) => { const c = new AbortController(); fetch(t.base + '/api/events?token=' + tok, { signal: c.signal }).then(async r => { const rd = r.body.getReader(); for (;;) { const { value, done } = await rd.read(); if (done) break; sink.push(Buffer.from(value).toString()); } }).catch(() => { }); return c; };
test('NGO can tell volunteers apart: username, workload, distance to the pickup', async () => {
  const d = (await t.api('POST', '/api/donations', donor, t.food())).body, v = (await t.api('GET', `/api/volunteers?donationId=${d.id}`, asha)).body;
  assert.ok(v.length >= 3); assert.ok(v.every(x => x.username && typeof x.active_pickups === 'number')); assert.equal(v.filter(x => x.name.startsWith('Ravi')).length, 2);
  assert.equal(v.find(x => x.username === 'ravi_new').distance_km > 0, true); assert.equal((await t.api('GET', '/api/volunteers', vol1)).status, 403);
});
test('assigned volunteer sees the pickup with details, a personal notification and a live event; others do not', async () => {
  const d = (await t.api('POST', '/api/donations', donor, t.food({ name: 'Rice meals', address: 'Main Canteen, Gate 2' }))).body; await t.api('POST', `/api/donations/${d.id}/claim`, asha);
  const ev1 = [], ev2 = [], c1 = sse(vol1, ev1), c2 = sse(vol2, ev2); await new Promise(r => setTimeout(r, 150));
  const vid = (await t.api('GET', '/api/volunteers', asha)).body.find(x => x.username === 'vol1').id; assert.equal((await t.api('POST', `/api/donations/${d.id}/assign`, asha, { volunteerId: vid })).status, 200); await new Promise(r => setTimeout(r, 200));
  const mine = (await t.api('GET', '/api/donations', vol1)).body.find(x => x.id === d.id); assert.ok(mine); assert.equal(mine.status, 'claimed'); assert.equal(mine.address, 'Main Canteen, Gate 2'); assert.equal(mine.ngo_name, 'Asha Seva Trust'); assert.ok(mine.donor_phone && mine.ngo_phone); assert.equal(typeof mine.distance_km, 'number'); assert.equal(mine.volunteer_username, 'vol1');
  const n = (await t.api('GET', '/api/notifications', vol1)).body.find(x => x.donation_id === d.id); assert.match(n.msg, /^You have been assigned/); assert.match(n.msg, /Rice meals/);
  assert.ok(ev1.join('').includes('volunteer_assigned')); assert.ok(!ev2.join('').includes('volunteer_assigned')); assert.equal((await t.api('GET', '/api/donations', vol2)).body.some(x => x.id === d.id), false);
  assert.equal((await t.api('GET', '/api/donations', other)).body.length, 0);   // a different account that is also called "Ravi" correctly sees nothing
  // re-assign: old volunteer is told, new one sees it
  const v2 = (await t.api('GET', '/api/volunteers', asha)).body.find(x => x.username === 'vol2').id; await t.api('POST', `/api/donations/${d.id}/assign`, asha, { volunteerId: v2 }); await new Promise(r => setTimeout(r, 200));
  assert.ok(ev1.join('').includes('volunteer_unassigned')); assert.match((await t.api('GET', '/api/notifications', vol1)).body[0].msg, /no longer assigned/); assert.equal((await t.api('GET', '/api/donations', vol1)).body.some(x => x.id === d.id), false);
  assert.ok((await t.api('GET', '/api/donations', vol2)).body.some(x => x.id === d.id)); c1.abort(); c2.abort();
});
