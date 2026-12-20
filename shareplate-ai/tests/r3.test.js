const { test, after, before } = require('node:test'), assert = require('node:assert/strict'), { spawnSync } = require('child_process'), { start, PNG } = require('./helpers');
let t, donor, asha, vol, ann; before(async () => { t = await start(); donor = await t.login('canteen'); asha = await t.login('asha'); vol = await t.login('vol1'); ann = await t.login('annapurna'); }); after(() => t.stop());
const py = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'), opt = { skip: spawnSync(py, ['-c', 'import pandas, sklearn']).status === 0 ? false : 'Python not set up' };
const spots = [[17.455, 78.37], [17.43, 78.335], [17.46, 78.34], [17.425, 78.365], [17.45, 78.33]];

test('R3 route optimisation: multi-stop, time windows, <3 s, distance comparison', opt, async () => {
  const ids = []; for (const [i, [lat, lng]] of spots.entries()) { const d = (await t.api('POST', '/api/donations', donor, t.food({ name: 'Stop ' + (i + 1), qty: 20, lat, lng, address: 'Stop ' + (i + 1) }))).body; assert.equal((await t.api('POST', `/api/donations/${d.id}/claim`, asha)).status, 200); ids.push(d.id); }
  const t0 = Date.now(), r = await t.api('POST', '/api/route', asha, { donationIds: ids, capacity: 500 }); const ms = Date.now() - t0; assert.equal(r.status, 200); assert.ok(ms < 3000, `${ms} ms`);
  const b = r.body; assert.equal(b.route.length, 5); assert.ok(b.optimized_km <= b.posting_km); assert.equal(b.meets_15pct, b.reduction_pct >= 15); assert.ok(b.feasible);
  for (const s of b.route) { assert.ok(s.arrive_min <= s.window[1]); assert.ok(s.name && s.leg_km >= 0); }
  console.log(`# route (${b.engine}): optimised ${b.optimized_km} km vs posting-order ${b.posting_km} km = ${b.reduction_pct}% shorter, meets 15%: ${b.meets_15pct}, ${ms} ms incl. process start`);
  assert.equal((await t.api('POST', '/api/route', asha, { donationIds: ids, capacity: 40 })).body.route.length, 2);     // vehicle capacity respected
  assert.equal((await t.api('POST', '/api/route', ann, { donationIds: ids })).status, 403);                           // not your donations
  assert.equal((await t.api('POST', '/api/route', donor, { donationIds: ids })).status, 403);
});
test('R3 impact dashboard is computed from real delivered records', async () => {
  const s0 = (await t.api('GET', '/api/stats', asha)).body, direct = t.app.db.prepare("SELECT COALESCE(SUM(qty),0) m,COUNT(*) c FROM donations WHERE status='delivered'").get();
  assert.equal(s0.meals_rescued, direct.m); assert.equal(s0.total_donations, direct.c);
  const d = (await t.api('POST', '/api/donations', donor, t.food({ qty: 25 }))).body, c = await t.api('POST', `/api/donations/${d.id}/claim`, asha); await t.api('POST', `/api/donations/${d.id}/assign`, asha, { volunteerId: 6 });
  await t.api('POST', `/api/donations/${d.id}/pickup`, vol, { otp: c.body.otp }); let s1 = (await t.api('GET', '/api/stats', asha)).body; assert.equal(s1.meals_rescued, s0.meals_rescued);      // not counted until delivered
  await t.api('POST', `/api/donations/${d.id}/deliver`, vol, { photo: PNG }); s1 = (await t.api('GET', '/api/stats', asha)).body;
  assert.equal(s1.meals_rescued, s0.meals_rescued + 25); assert.equal(s1.total_donations, s0.total_donations + 1); assert.equal(s1.kg_saved, +(s1.meals_rescued * 0.4).toFixed(1)); assert.equal(s1.co2e_saved_kg, +(s1.meals_rescued * 0.4 * 2.5).toFixed(1));
  const fresh = (await t.api('GET', '/api/stats?exclude_seed=1', asha)).body; assert.equal(fresh.meals_rescued, 25); assert.ok(s1.weekly.length && s1.monthly.length && s1.per_ngo.length && s1.ngos_participating >= 1); assert.ok(s1.formulas.kg);
});
test('R3 NGO need board: create / read / update / delete, ownership enforced', async () => {
  const n = { category: 'cooked', qty: 80, diet: 'any', urgency: 'high', needed_by: Date.now() + 864e5 }, c = await t.api('POST', '/api/needs', asha, n); assert.equal(c.status, 201);
  assert.ok((await t.api('GET', '/api/needs', donor)).body.some(x => x.id === c.body.id && x.ngo_name === 'Asha Seva Trust'));      // donors can view the board
  assert.equal((await t.api('POST', '/api/needs', donor, n)).status, 403); assert.equal((await t.api('POST', '/api/needs', asha, { ...n, urgency: 'asap' })).status, 400); assert.equal((await t.api('PUT', `/api/needs/${c.body.id}`, ann, { qty: 1 })).status, 403);
  assert.equal((await t.api('PUT', `/api/needs/${c.body.id}`, asha, { qty: 120, urgency: 'low' })).body.qty, 120); assert.equal((await t.api('DELETE', `/api/needs/${c.body.id}`, asha)).status, 200);
  assert.ok(!(await t.api('GET', '/api/needs', donor)).body.some(x => x.id === c.body.id));
});
