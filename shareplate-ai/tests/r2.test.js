const { test, after, before } = require('node:test'), assert = require('node:assert/strict'), { spawnSync } = require('child_process'), { start } = require('./helpers');
let t, donor, asha, ann; before(async () => { t = await start(); donor = await t.login('canteen'); asha = await t.login('asha'); ann = await t.login('annapurna'); }); after(() => t.stop());
const py = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'), hasPy = spawnSync(py, ['-c', 'import pandas, sklearn']).status === 0;
const opt = { skip: hasPy ? false : 'Python with pandas+scikit-learn not installed (pip install -r requirements.txt)' };

test('R2 90-day history is processed and a model predicts with MAE', opt, async () => {
  const n = t.app.db.prepare('SELECT COUNT(DISTINCT date(created_at/1000,\'unixepoch\')) c FROM donations WHERE donor_id=1').get().c; assert.ok(n >= 85);
  const r = await t.api('GET', '/api/predict', donor); assert.equal(r.status, 200); assert.equal(r.body.ok, true);
  assert.ok(r.body.history_days >= 85 && r.body.mae >= 0 && r.body.next_day.predicted >= 0); assert.ok(r.body.test.length >= 5 && r.body.test.every(x => 'actual' in x && 'predicted' in x));
  assert.ok(Object.keys(r.body.mae_by_model).length === 3);
});
test('R2 insufficient history is explained', opt, async () => {
  const k = (await t.api('POST', '/api/register', null, { username: 'newdonor', password: 'password1', name: 'New', role: 'donor', lat: 17.44, lng: 78.35 })).body.token;
  const r = await t.api('GET', '/api/predict', k); assert.equal(r.body.ok, false); assert.match(r.body.error, /Insufficient history/);
});
test('R2 matching: weighted score, dietary compatibility, ranking', async () => {
  const d = (await t.api('POST', '/api/donations', donor, t.food({ name: 'Chicken biryani', diet: 'nonveg' }))).body;
  const m = (await t.api('GET', `/api/matches/${d.id}`, donor)).body, by = Object.fromEntries(m.map(x => [x.ngo_name, x]));
  // v2.2: dietary mismatch is a WARNING, not an exclusion - the veg-only NGO still sees and may claim (after confirming), with a lower score
  assert.equal(by['Annapurna Foundation'].visible, true); assert.equal(by['Annapurna Foundation'].diet.compatible, false); assert.equal(by['Annapurna Foundation'].diet.level, 'warning'); assert.equal(by['Annapurna Foundation'].parts.diet, 0);
  assert.ok(by['Asha Seva Trust'].ok && by['Asha Seva Trust'].pct > 0 && by['Asha Seva Trust'].diet.compatible); assert.ok(m[0].pct >= m[m.length - 1].pct);
  assert.equal((await t.api('POST', `/api/donations/${d.id}/claim`, ann)).status, 409);   // warning must be confirmed explicitly
  const sum = Object.values(by['Asha Seva Trust'].parts).reduce((a, b) => a + b, 0); assert.ok(Math.abs(sum - by['Asha Seva Trust'].pct) <= 1);
});
test('R2 NGO needs raise the match score', async () => {
  const a = (await t.api('POST', '/api/donations', donor, t.food({ name: 'Bakery', kind: 'bakery', diet: 'veg', expires_at: Date.now() + 5 * 36e5 }))).body, s1 = (await t.api('GET', `/api/matches/${a.id}`, asha)).body[0].pct;
  await t.api('POST', '/api/needs', asha, { category: 'bakery', qty: 40, diet: 'veg', urgency: 'high', needed_by: Date.now() + 864e5 });
  const s2 = (await t.api('GET', `/api/matches/${a.id}`, asha)).body[0].pct; assert.ok(s2 > s1, `${s1} -> ${s2}`);
});
test('R2 expiry: expired food cannot be claimed or delivered and is auto-expired', async () => {
  const d = (await t.api('POST', '/api/donations', donor, t.food())).body; t.app.db.prepare('UPDATE donations SET expires_at=? WHERE id=?').run(Date.now() - 1000, d.id);
  assert.equal((await t.api('POST', `/api/donations/${d.id}/claim`, asha)).status, 409); assert.equal(t.app.db.prepare('SELECT status FROM donations WHERE id=?').get(d.id).status, 'expired');
  const e = (await t.api('POST', '/api/donations', donor, t.food())).body, c = await t.api('POST', `/api/donations/${e.id}/claim`, asha); await t.api('POST', `/api/donations/${e.id}/assign`, asha, { volunteerId: 6 });
  const vol = await t.login('vol1'); await t.api('POST', `/api/donations/${e.id}/pickup`, vol, { otp: c.body.otp }); t.app.db.prepare('UPDATE donations SET expires_at=? WHERE id=?').run(Date.now() - 1000, e.id);
  assert.equal((await t.api('POST', `/api/donations/${e.id}/deliver`, vol, { photo: require('./helpers').PNG })).status, 409);
  assert.ok(!(await t.api('GET', '/api/donations?status=listed', asha)).body.some(x => x.id === d.id));
});
test('R2 simulation: 30 donations, FCFS vs intelligent, measured reduction', opt, async () => {
  const r = await t.api('GET', '/api/simulate?seed=42', asha), x = r.body.result; assert.equal(r.status, 200); assert.equal(x.donations, 30); assert.ok(x.fcfs_wasted >= x.smart_wasted);
  assert.equal(x.reduction_pct, +(100 * (x.fcfs_wasted - x.smart_wasted) / x.fcfs_wasted).toFixed(1)); assert.equal(r.body.target_met, x.reduction_pct >= 20); assert.deepEqual((await t.api('GET', '/api/simulate?seed=42', asha)).body, r.body);
  console.log(`# simulation seed 42: FCFS wasted ${x.fcfs_wasted}, intelligent wasted ${x.smart_wasted}, reduction ${x.reduction_pct}%, 20-seed mean ${r.body.robustness_20_seeds.mean_reduction_pct}%`);
});
