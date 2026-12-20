const { test, after, before } = require('node:test'), assert = require('node:assert/strict'), { start, PNG } = require('./helpers');
let t, donor, asha, ann, vol; before(async () => { t = await start(); donor = await t.login('canteen'); asha = await t.login('asha'); ann = await t.login('annapurna'); vol = await t.login('vol1'); }); after(() => t.stop());
const post = (tok, b) => t.api('POST', '/api/donations', tok, b);

test('R1 listing validation: required fields, bounds, expired and unsafe food rejected', async () => {
  assert.equal((await post(donor, {})).status, 400);
  assert.equal((await post(donor, t.food({ qty: 0 }))).status, 400);
  assert.equal((await post(donor, t.food({ kind: 'sushi' }))).status, 400);
  const exp = await post(donor, t.food({ expires_at: Date.now() - 1000 })); assert.equal(exp.status, 400); assert.match(exp.body.error, /past its safe-until/);
  assert.equal((await post(donor, t.food({ expires_at: Date.now() + 10 * 60000 }))).status, 400);                    // < 30 min left
  const unsafe = await post(donor, t.food({ expires_at: Date.now() + 10 * 36e5 })); assert.equal(unsafe.status, 400); assert.match(unsafe.body.error, /unsafe/);   // cooked > 6 h
  assert.equal((await post(donor, t.food())).status, 201);
});
test('R1 notification radius (5 km) and timing (<10 s)', async () => {
  const far = await t.api('POST', '/api/register', null, { username: 'farngo', password: 'password1', name: 'Far NGO', role: 'ngo', lat: 17.6, lng: 78.5 }); assert.equal(far.status, 201);
  const t0 = Date.now(), r = await post(donor, t.food({ name: 'Radius test' })); const dt = Date.now() - t0; assert.equal(r.status, 201); assert.ok(dt < 10000, `took ${dt} ms`);
  assert.ok((await t.api('GET', '/api/notifications', asha)).body.some(n => n.donation_id === r.body.id), 'near NGO notified');
  assert.ok(!(await t.api('GET', '/api/notifications', far.body.token)).body.some(n => n.donation_id === r.body.id), 'NGO beyond 5 km not notified');
  assert.equal((await t.api('POST', `/api/donations/${r.body.id}/claim`, far.body.token)).status, 422);
  assert.ok(r.body.notified >= 2);
});
test('R1 live notification arrives over SSE', async () => {
  const ac = new AbortController(), res = await fetch(`${t.base}/api/events?token=${asha}`, { signal: ac.signal }), rd = res.body.getReader(); let buf = '';
  await new Promise(r => setTimeout(r, 100)); await post(donor, t.food({ name: 'SSE meal' }));
  const dead = Date.now() + 5000; while (Date.now() < dead && !buf.includes('SSE meal')) { const { value } = await Promise.race([rd.read(), new Promise(r => setTimeout(() => r({}), 500))]); if (value) buf += Buffer.from(value).toString(); }
  ac.abort(); assert.ok(buf.includes('event: notification') && buf.includes('SSE meal'));
});
test('R1 concurrent claims: exactly one NGO wins, others get 409', async () => {
  const b = await t.api('POST', '/api/register', null, { username: 'ngo_b', password: 'password1', name: 'NGO B', role: 'ngo', lat: 17.445, lng: 78.352, capacity: 500 });
  const d = (await post(donor, t.food({ name: 'Race' }))).body, rs = await Promise.all([asha, ann, b.body.token, asha, b.body.token].map(k => t.api('POST', `/api/donations/${d.id}/claim`, k)));
  assert.equal(rs.filter(r => r.status === 200).length, 1); assert.equal(rs.filter(r => r.status === 409).length, 4);
  assert.equal(t.app.db.prepare('SELECT COUNT(*) c FROM status_history WHERE donation_id=? AND status=\'claimed\'').get(d.id).c, 1);
});
test('R1 full cycle: claim -> OTP pickup -> photo delivery -> history -> PDF receipt', async () => {
  const d = (await post(donor, t.food({ name: 'Cycle meal', qty: 33 }))).body, id = d.id;
  assert.equal((await t.api('POST', `/api/donations/${id}/claim`, vol)).status, 403);                         // volunteers cannot claim
  const c = await t.api('POST', `/api/donations/${id}/claim`, asha); assert.equal(c.status, 200); assert.match(c.body.otp, /^\d{6}$/);
  assert.equal((await t.api('POST', `/api/donations/${id}/assign`, asha, { volunteerId: 6 })).status, 200);
  const bad = c.body.otp === '000000' ? '111111' : '000000'; assert.equal((await t.api('POST', `/api/donations/${id}/pickup`, vol, { otp: bad })).status, 400);
  assert.equal((await t.api('POST', `/api/donations/${id}/deliver`, vol, { photo: PNG })).status, 409);       // cannot deliver before pickup
  const pk = await t.api('POST', `/api/donations/${id}/pickup`, vol, { otp: c.body.otp }); assert.equal(pk.status, 200); assert.equal(pk.body.status, 'picked_up'); assert.ok(pk.body.picked_at);
  assert.equal((await t.api('POST', `/api/donations/${id}/deliver`, vol, { photo: Buffer.from('not an image').toString('base64') })).status, 400);   // photo validation
  assert.equal(t.app.db.prepare('SELECT status FROM donations WHERE id=?').get(id).status, 'picked_up');       // still not delivered
  const dl = await t.api('POST', `/api/donations/${id}/deliver`, vol, { photo: PNG }); assert.equal(dl.status, 200); assert.equal(dl.body.status, 'delivered');
  const photo = await t.api('GET', `/api/donations/${id}/photo`, donor); assert.equal(photo.status, 200); assert.equal((await t.api('GET', `/api/donations/${id}/photo`, ann)).status, 403);
  const det = await t.api('GET', `/api/donations/${id}`, donor); assert.deepEqual(det.body.history.map(h => h.status), ['listed', 'claimed', 'volunteer_assigned', 'picked_up', 'delivered']);
  const m = new Date().toISOString().slice(0, 7), rc = await t.api('GET', `/api/receipt?month=${m}`, donor); assert.equal(rc.status, 200);
  const txt = rc.body.toString('latin1'); assert.ok(txt.startsWith('%PDF')); assert.ok(txt.includes('Cycle meal') && txt.includes('Asha Seva Trust') && txt.includes('Delivered'));
  assert.ok((await t.api('GET', '/api/receipts', donor)).body.some(r => r.month === m)); assert.equal((await t.api('GET', '/api/receipt?month=2026-13', donor)).status, 400);
  assert.equal((await t.api('GET', '/api/receipt', asha)).status, 403);                                          // donor-only
});
test('R1 OTP locks after 5 wrong attempts', async () => {
  const d = (await post(donor, t.food())).body, c = await t.api('POST', `/api/donations/${d.id}/claim`, asha); await t.api('POST', `/api/donations/${d.id}/assign`, asha, { volunteerId: 6 });
  const wrong = c.body.otp === '123456' ? '654321' : '123456'; for (let i = 0; i < 5; i++) await t.api('POST', `/api/donations/${d.id}/pickup`, vol, { otp: wrong });
  assert.equal((await t.api('POST', `/api/donations/${d.id}/pickup`, vol, { otp: c.body.otp })).status, 423);
});
