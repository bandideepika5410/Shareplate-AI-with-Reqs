// v2.2: distance in KM (Haversine, from real coordinates) + every food type visible to every nearby NGO
const { test, after, before } = require('node:test'), assert = require('node:assert/strict'), { start } = require('./helpers'), { km } = require('../lib/util');
let t, donor, asha, ann, bright; before(async () => { t = await start({ geocoder: async q => q.includes('fail') ? Promise.reject(new Error('offline')) : [{ label: 'Gachibowli, Hyderabad', lat: 17.44, lng: 78.35 }] });
  donor = await t.login('canteen'); asha = await t.login('asha'); ann = await t.login('annapurna'); bright = await t.login('bright'); }); after(() => t.stop());
const post = b => t.api('POST', '/api/donations', donor, t.food(b)), list = tok => t.api('GET', '/api/donations', tok).then(r => r.body);

test('Haversine: distance computed from coordinates, matches a known value', () => {
  const d = km({ lat: 17.44, lng: 78.3489 }, { lat: 17.448, lng: 78.355 }); assert.ok(d > 1.1 && d < 1.3, String(d));
  assert.equal(km({ lat: 10, lng: 10 }, { lat: 10, lng: 10 }), 0); assert.ok(Math.abs(km({ lat: 0, lng: 0 }, { lat: 0, lng: 1 }) - 111.19) < 0.5);
});
test('NGO sees donor location, NGO location and a real distance in KM - and no raw coordinates', async () => {
  const d = (await post({ name: 'Loc test' })).body, v = (await list(asha)).find(x => x.id === d.id);
  assert.equal(v.donor_location, 'Main Canteen'); assert.equal(v.ngo_location, 'Asha Seva Trust'); assert.equal(v.distance_km, +km({ lat: 17.448, lng: 78.355 }, { lat: 17.44, lng: 78.3489 }).toFixed(1));
  assert.equal(v.lat, undefined); assert.equal(v.lng, undefined); assert.equal(v.address, undefined);   // exact pickup point stays private before claiming
});
test('distance changes when the NGO location changes (not hard-coded)', async () => {
  const d = (await post({ name: 'Dist change' })).body, before1 = (await t.api('GET', `/api/donations/${d.id}`, asha)).body.distance_km;
  assert.equal((await t.api('PUT', '/api/me', asha, { address: 'New spot', lat: 17.46, lng: 78.37 })).status, 200);
  const after1 = (await t.api('GET', `/api/donations/${d.id}`, asha)).body; assert.notEqual(after1.distance_km, before1); assert.equal(after1.ngo_location, 'New spot');
  assert.equal((await t.api('PUT', '/api/me', asha, { address: 'Asha Seva Trust', lat: 17.448, lng: 78.355 })).status, 200);
});
test('nearby NGOs within 5 km of a point, sorted by distance, no coordinates/phones', async () => {
  const r = await t.api('GET', '/api/nearby-ngos?lat=17.44&lng=78.3489', donor); assert.equal(r.status, 200); assert.equal(r.body.radius_km, 5);
  const names = r.body.ngos.map(n => n.name); assert.deepEqual(names.sort(), ['Annapurna Foundation', 'Asha Seva Trust', 'Bright Future Orphanage']);   // all three seeded NGOs are within 5 km of the canteen
  assert.equal((await t.api('GET', '/api/nearby-ngos?lat=17.9&lng=79.5', donor)).body.ngos.length, 0);   // nothing near a far-away point
  assert.ok(r.body.ngos.every(n => n.distance_km <= 5 && n.lat === undefined && n.phone === undefined)); assert.deepEqual(r.body.ngos.map(n => n.distance_km), [...r.body.ngos.map(n => n.distance_km)].sort((a, b) => a - b));
  assert.equal((await t.api('GET', '/api/nearby-ngos?lat=abc&lng=1', donor)).status, 400); assert.equal((await t.api('GET', '/api/nearby-ngos', asha)).status, 403);
});
test('every food type and diet is visible to every nearby NGO, including the veg-only NGO, with a warning', async () => {
  const kinds = ['cooked', 'bakery', 'produce', 'packaged'], ids = [];
  for (const kind of kinds) for (const diet of ['veg', 'nonveg', 'vegan']) { const r = await post({ name: `${kind}-${diet}`, kind, diet, expires_at: Date.now() + 3 * 36e5 }); assert.equal(r.status, 201, r.body.error); ids.push(r.body.id); }
  for (const tok of [asha, ann, bright]) { const seen = new Set((await list(tok)).filter(x => x.status === 'listed').map(x => x.id)); const me = (await t.api('GET', '/api/me', tok)).body;
    for (const id of ids) { const d = (await t.api('GET', `/api/donations/${id}`, asha)).body; const inRange = km(me, { lat: 17.44, lng: 78.3489 }) <= 5; assert.equal(seen.has(id), inRange, `${me.name} #${d.name}`); } }
  const nonveg = (await list(ann)).find(x => x.name === 'cooked-nonveg'); assert.ok(nonveg); assert.equal(nonveg.match.diet.compatible, false); assert.equal(nonveg.match.diet.level, 'warning'); assert.equal(nonveg.diet, 'nonveg'); assert.ok(nonveg.kind && nonveg.expires_at && nonveg.qty && nonveg.donor_location);
  const veg = (await list(ann)).find(x => x.name === 'cooked-veg'); assert.equal(veg.match.diet.compatible, true);
  assert.equal((await t.api('GET', `/api/donations/${nonveg.id}`, ann)).status, 200);   // can open details
});
test('veg-only NGO can claim non-veg only after confirming the warning; claim lock, expiry, capacity still enforced', async () => {
  const d = (await post({ name: 'Biryani', diet: 'nonveg' })).body, c1 = await t.api('POST', `/api/donations/${d.id}/claim`, ann); assert.equal(c1.status, 409); assert.match(c1.body.error, /Dietary warning/);
  const c2 = await t.api('POST', `/api/donations/${d.id}/claim`, ann, { confirm_diet: true }); assert.equal(c2.status, 200); assert.match(c2.body.otp, /^\d{6}$/);
  assert.equal((await t.api('POST', `/api/donations/${d.id}/claim`, asha)).status, 409);   // first-claim lock
  const full = (await t.api('POST', '/api/register', null, { username: 'fullngo', password: 'password1', name: 'Full NGO', role: 'ngo', address: 'Near canteen', lat: 17.445, lng: 78.352, capacity: 0 })).body.token, big = (await post({ name: 'Capacity test' })).body, vis = (await t.api('GET', `/api/donations/${big.id}`, full)).body;
  assert.equal(vis.id, big.id); assert.equal(vis.match.ok, false); assert.equal(vis.match.reason, 'no remaining capacity');   // still visible, but cannot claim
  assert.equal((await t.api('POST', `/api/donations/${big.id}/claim`, full)).status, 422);
  const soon = (await post({ name: 'Short', expires_at: Date.now() + 31 * 60000 })).body; assert.equal(soon.status, 'listed');
});
test('new donation notifies all nearby NGOs (veg-only gets a warning) and is out of range for far NGOs', async () => {
  const far = (await t.api('POST', '/api/register', null, { username: 'farngo2', password: 'password1', name: 'Far NGO', role: 'ngo', address: 'Far away', lat: 17.7, lng: 78.6 })).body.token, r = await post({ name: 'Notify all', diet: 'nonveg' }); assert.equal(r.status, 201); assert.ok(r.body.notified >= 2);
  const an = (await t.api('GET', '/api/notifications', ann)).body.find(n => n.donation_id === r.body.id); assert.ok(an); assert.match(an.msg, /KM away/); assert.match(an.msg, /WARNING/);
  const as = (await t.api('GET', '/api/notifications', asha)).body.find(n => n.donation_id === r.body.id); assert.ok(as); assert.ok(!/WARNING/.test(as.msg));
  assert.equal((await t.api('GET', '/api/notifications', far)).body.find(n => n.donation_id === r.body.id), undefined); assert.equal((await list(far)).find(x => x.id === r.body.id), undefined); assert.equal((await t.api('GET', `/api/donations/${r.body.id}`, far)).status, 403);
});
test('address search: results with coordinates, graceful offline fallback, validation', async () => {
  const ok = await t.api('GET', '/api/geocode?q=Gachibowli', null); assert.equal(ok.status, 200); assert.equal(ok.body.online, true); assert.ok(ok.body.results[0].lat);
  const off = await t.api('GET', '/api/geocode?q=fail-please', null); assert.equal(off.status, 200); assert.equal(off.body.online, false); assert.match(off.body.note, /current location/);
  assert.equal((await t.api('GET', '/api/geocode?q=ab', null)).status, 400);
  const reg = await t.api('GET', '/api/geocode?q=Asha', asha); assert.ok(reg.body.results.some(x => x.source === 'registered place'));
  assert.ok(!(await t.api('GET', '/api/geocode?q=Asha', null)).body.results.some(x => x.source === 'registered place'));   // registry is not exposed to anonymous callers
});
test('donation without any location is rejected with a friendly message', async () => {
  const k = (await t.api('POST', '/api/register', null, { username: 'noloc', password: 'password1', name: 'No Loc', role: 'donor' })).body.token, r = await t.api('POST', '/api/donations', k, t.food());
  assert.equal(r.status, 400); assert.match(r.body.error, /current location|address/);
});
