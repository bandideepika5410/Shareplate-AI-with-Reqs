// R1: "Pickup is confirmed by OTP and delivery by photo" - end-to-end scenarios against the real API + database.
const { test, after, before } = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto'), { start, PNG } = require('./helpers');
const JPEG = Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0, 16, 0x4A, 0x46, 0x49, 0x46, 0, 1, 1]), crypto.randomBytes(2000), Buffer.from([0xFF, 0xD9])]);
const upDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-up-')); let t, tok = {}, logs = [];
const orig = {}; for (const k of ['log', 'error', 'warn', 'info']) { orig[k] = console[k]; console[k] = (...a) => { logs.push(a.join(' ')); }; }   // capture everything the server logs
before(async () => { t = await start({ uploadDir: upDir }); for (const u of ['canteen', 'hostel', 'asha', 'annapurna', 'bright', 'vol1', 'vol2', 'admin']) tok[u] = await t.login(u); });
after(async () => { await t.stop(); Object.assign(console, orig); });
const raw = (id, token, body, type = 'image/jpeg') => fetch(`${t.base}/api/donations/${id}/deliver`, { method: 'POST', headers: { 'Content-Type': type, Authorization: 'Bearer ' + token }, body }).then(async r => ({ status: r.status, body: await r.json() }));
const row = id => t.app.db.prepare('SELECT * FROM donations WHERE id=?').get(id);
let id, otp, other;

test('Test 1: donor creates a donation', async () => {
  const r = await t.api('POST', '/api/donations', tok.canteen, t.food({ name: 'Rice and dal', qty: 12 })); assert.equal(r.status, 201); id = r.body.id; assert.equal(r.body.status, 'listed'); assert.equal(r.body.otp_status, 'not generated');
  assert.equal(row(id).status, 'listed'); assert.equal(row(id).otp_hash, null);
});
test('Test 2: NGO claims and receives a 6-digit OTP, stored only as a hash', async () => {
  assert.equal((await t.api('POST', `/api/donations/${id}/claim`, tok.vol1)).status, 403);          // volunteer cannot claim
  assert.equal((await t.api('POST', `/api/donations/${id}/claim`, tok.canteen)).status, 403);       // donor cannot claim
  const c = await t.api('POST', `/api/donations/${id}/claim`, tok.asha); assert.equal(c.status, 200); otp = c.body.otp; assert.match(otp, /^\d{6}$/); assert.equal(c.body.donation.status, 'claimed'); assert.equal(c.body.donation.otp_status, 'pending'); assert.equal(c.body.donation.otp_attempts_left, 5);
  assert.equal((await t.api('POST', `/api/donations/${id}/claim`, tok.bright)).status, 409);        // second NGO is locked out
  const r = row(id); assert.match(r.otp_hash, /^[0-9a-f]{64}$/); assert.ok(Object.values(r).every(v => String(v) !== otp), 'plain OTP must not be stored');
  for (const [who, rr] of [['donor', await t.api('GET', `/api/donations/${id}`, tok.canteen)], ['ngo', await t.api('GET', `/api/donations/${id}`, tok.asha)], ['admin', await t.api('GET', '/api/donations', tok.admin)], ['list', await t.api('GET', '/api/donations', tok.asha)]]) assert.ok(!JSON.stringify(rr.body).includes(otp) && !JSON.stringify(rr.body).includes('otp_hash'), 'OTP leaked to ' + who);
  assert.equal((await t.api('POST', `/api/donations/${id}/otp`, tok.bright)).status, 403);          // only the claiming NGO can (re)generate
});
test('Test 3: NGO assigns a volunteer; only that volunteer can act', async () => {
  assert.equal((await t.api('POST', `/api/donations/${id}/assign`, tok.bright, { volunteerId: 6 })).status, 403);
  assert.equal((await t.api('POST', `/api/donations/${id}/assign`, tok.asha, { volunteerId: 3 })).status, 400);            // user 3 is not a volunteer
  const a = await t.api('POST', `/api/donations/${id}/assign`, tok.asha, { volunteerId: 6 }); assert.equal(a.status, 200); assert.equal(a.body.volunteer_name, 'Ravi (Volunteer)'); assert.equal(row(id).volunteer_id, 6);
  assert.equal((await t.api('GET', '/api/donations', tok.vol1)).body.some(d => d.id === id), true); assert.equal((await t.api('GET', '/api/donations', tok.vol2)).body.some(d => d.id === id), false);
  assert.equal((await t.api('POST', `/api/donations/${id}/pickup`, tok.vol2, { otp })).status, 403);   // another volunteer, even with the right OTP
  assert.equal((await t.api('POST', `/api/donations/${id}/pickup`, tok.asha, { otp })).status, 403);   // the NGO itself cannot confirm pickup
  assert.equal((await t.api('GET', `/api/donations/${id}`, tok.vol2)).status, 403);
});
test('Test 4: incorrect OTP fails, status unchanged, attempts counted', async () => {
  const wrong = otp === '000000' ? '111111' : '000000', r = await t.api('POST', `/api/donations/${id}/pickup`, tok.vol1, { otp: wrong }); assert.equal(r.status, 400); assert.match(r.body.error, /4 attempts left/);
  assert.equal(row(id).status, 'claimed'); assert.equal(row(id).picked_at, null); assert.equal(row(id).otp_tries, 1);
  assert.equal((await t.api('POST', `/api/donations/${id}/pickup`, tok.vol1, { otp: 'abc' })).status, 400); assert.equal((await t.api('POST', `/api/donations/${id}/pickup`, tok.vol1, {})).status, 400);
  const early = await raw(id, tok.vol1, JPEG); assert.equal(early.status, 409); assert.match(early.body.error, /pickup has not been verified/); assert.equal(row(id).status, 'claimed');   // no delivery before pickup
});
test('Test 5: correct OTP -> PICKED_UP with pickup time saved', async () => {
  const before = Date.now(), r = await t.api('POST', `/api/donations/${id}/pickup`, tok.vol1, { otp }); assert.equal(r.status, 200); assert.equal(r.body.status, 'picked_up'); assert.equal(r.body.otp_status, 'verified');
  const d = row(id); assert.equal(d.status, 'picked_up'); assert.ok(d.picked_at >= before && d.picked_at <= Date.now()); assert.equal(d.otp_hash, null);
  assert.equal((await t.api('POST', `/api/donations/${id}/pickup`, tok.vol1, { otp })).status, 409);   // cannot replay
});
test('Test 6: invalid uploads are rejected and nothing is stored', async () => {
  const files = () => fs.readdirSync(upDir).length, n0 = files();
  assert.equal((await raw(id, tok.vol1, Buffer.from('this is not an image'))).status, 400);
  assert.equal((await raw(id, tok.vol1, Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(100)]))).status, 400);              // GIF is not allowed
  assert.equal((await raw(id, tok.vol1, Buffer.concat([Buffer.from('<svg/>'), Buffer.alloc(50)]), 'image/png')).status, 400);    // declared PNG but wrong signature
  assert.equal((await raw(id, tok.vol1, Buffer.alloc(0))).status, 400);
  const big = await raw(id, tok.vol1, Buffer.concat([JPEG, Buffer.alloc(2 * 1024 * 1024)])); assert.equal(big.status, 413); assert.match(big.body.error, /2 MB/);
  assert.equal((await t.api('POST', `/api/donations/${id}/deliver`, tok.vol1, { photo: Buffer.from('not an image').toString('base64') })).status, 400);   // JSON route validated too
  assert.equal((await t.api('POST', `/api/donations/${id}/deliver`, tok.vol1, {})).status, 400);
  assert.equal((await raw(id, tok.vol2, JPEG)).status, 403); assert.equal((await raw(id, tok.asha, JPEG)).status, 403);       // not the assigned volunteer
  assert.equal(files(), n0); assert.equal(row(id).status, 'picked_up'); assert.equal(row(id).photo, null);
});
test('Test 7: valid JPEG upload -> DELIVERED with photo stored on disk and referenced in the database', async () => {
  const before = Date.now(), r = await raw(id, tok.vol1, JPEG); assert.equal(r.status, 200); assert.equal(r.body.status, 'delivered'); assert.equal(r.body.has_photo, true);
  const d = row(id); assert.equal(d.status, 'delivered'); assert.ok(d.delivered_at >= before); assert.match(d.photo, /^[0-9a-f]{32}\.jpg$/); const f = path.join(upDir, d.photo); assert.ok(fs.existsSync(f)); assert.ok(fs.readFileSync(f).equals(JPEG));
  assert.equal(d.photo_sha256, crypto.createHash('sha256').update(JPEG).digest('hex')); assert.equal(d.photo_size, JPEG.length); assert.equal((await raw(id, tok.vol1, JPEG)).status, 409);   // no second delivery
  const png = (await t.api('POST', '/api/donations', tok.canteen, t.food({ qty: 5 }))).body; const c = await t.api('POST', `/api/donations/${png.id}/claim`, tok.asha); await t.api('POST', `/api/donations/${png.id}/assign`, tok.asha, { volunteerId: 6 }); other = png.id;
  await t.api('POST', `/api/donations/${png.id}/pickup`, tok.vol1, { otp: c.body.otp }); assert.equal((await t.api('POST', `/api/donations/${png.id}/deliver`, tok.vol1, { photo: PNG })).status, 200);   // PNG via JSON also works
  assert.match(row(png.id).photo, /\.png$/);
});
test('Test 8: donor, NGO, volunteer and admin can view the delivery photo', async () => {
  for (const u of ['canteen', 'asha', 'vol1', 'admin']) { const rr = await fetch(`${t.base}/api/donations/${id}/photo`, { headers: { Authorization: 'Bearer ' + tok[u] } }); assert.equal(rr.status, 200, u); assert.equal(rr.headers.get('content-type'), 'image/jpeg'); assert.ok(Buffer.from(await rr.arrayBuffer()).equals(JPEG)); }
  const d = (await t.api('GET', `/api/donations/${id}`, tok.canteen)).body; assert.equal(d.has_photo, true); assert.equal(d.status, 'delivered'); assert.ok(d.picked_at && d.delivered_at && d.ngo_name && d.volunteer_name);
});
test('Test 9: unauthorised users cannot view the delivery photo', async () => {
  assert.equal((await fetch(`${t.base}/api/donations/${id}/photo`)).status, 401);
  for (const u of ['hostel', 'annapurna', 'bright', 'vol2']) assert.equal((await t.api('GET', `/api/donations/${id}/photo`, tok[u])).status, 403, u);   // other donor / NGOs / volunteer
  assert.equal((await t.api('GET', `/api/donations/${id}/photo`, tok.canteen)).status, 200); assert.equal((await t.api('GET', '/api/donations/9999/photo', tok.admin)).status, 404);
});
test('Test 10: every status change is in the database history and the audit log', async () => {
  const h = (await t.api('GET', `/api/donations/${id}`, tok.admin)).body.history; assert.deepEqual(h.map(x => x.status), ['listed', 'claimed', 'volunteer_assigned', 'picked_up', 'delivered']); assert.ok(h.every(x => x.at > 0));
  const au = t.app.db.prepare('SELECT a.*,u.username FROM audit_log a LEFT JOIN users u ON u.id=a.user_id WHERE record_id=? ORDER BY a.id').all(String(id));
  const want = [['donation.create', 'donor', 'canteen'], ['donation.claim', 'ngo', 'asha'], ['donation.assign', 'ngo', 'asha'], ['donation.pickup_failed', 'volunteer', 'vol1'], ['donation.pickup', 'volunteer', 'vol1'], ['donation.deliver', 'volunteer', 'vol1']];
  for (const [a, role, user] of want) assert.ok(au.some(x => x.action === a && x.role === role && x.username === user && x.at > 0), 'audit missing ' + a);
  assert.ok((await t.api('GET', '/api/admin/audit?limit=300', tok.admin)).body.some(x => x.action === 'donation.deliver' && x.record_id === String(id)));
  assert.equal((await t.api('GET', '/api/admin/audit', tok.vol1)).status, 403);
  const n = t.app.db.prepare('SELECT user_id,msg FROM notifications WHERE donation_id=?').all(id); for (const [uid, w] of [[1, 'PICKED UP'], [3, 'PICKED UP'], [1, 'DELIVERED'], [3, 'DELIVERED']]) assert.ok(n.some(x => x.user_id === uid && x.msg.includes(w)), `notification ${w} for user ${uid}`);
});
test('OTP locks after 5 wrong attempts; the NGO regenerates a new OTP; the old one is dead', async () => {
  const d = (await t.api('POST', '/api/donations', tok.canteen, t.food({ qty: 5 }))).body, c = await t.api('POST', `/api/donations/${d.id}/claim`, tok.asha); await t.api('POST', `/api/donations/${d.id}/assign`, tok.asha, { volunteerId: 6 });
  const wrong = c.body.otp === '123456' ? '654321' : '123456', codes = []; for (let i = 0; i < 5; i++) codes.push((await t.api('POST', `/api/donations/${d.id}/pickup`, tok.vol1, { otp: wrong })).status);
  assert.deepEqual(codes, [400, 400, 400, 400, 423]); assert.equal((await t.api('POST', `/api/donations/${d.id}/pickup`, tok.vol1, { otp: c.body.otp })).status, 423); assert.equal((await t.api('GET', `/api/donations/${d.id}`, tok.asha)).body.otp_status, 'locked');
  const r = await t.api('POST', `/api/donations/${d.id}/otp`, tok.asha); assert.equal(r.status, 200); assert.match(r.body.otp, /^\d{6}$/); assert.equal((await t.api('GET', `/api/donations/${d.id}`, tok.asha)).body.otp_status, 'pending');
  if (r.body.otp !== c.body.otp) assert.equal((await t.api('POST', `/api/donations/${d.id}/pickup`, tok.vol1, { otp: c.body.otp })).status, 400);
  assert.equal((await t.api('POST', `/api/donations/${d.id}/pickup`, tok.vol1, { otp: r.body.otp })).status, 200);
  assert.ok(t.app.db.prepare("SELECT 1 FROM audit_log WHERE record_id=? AND action='donation.otp_locked'").get(String(d.id)));
});
test('Real-time: pickup and delivery reach donor, NGO and admin over SSE - and not unrelated users', async () => {
  const listen = async token => { const ac = new AbortController(), ev = []; let buf = ''; const res = await fetch(`${t.base}/api/events?token=${token}`, { signal: ac.signal }), rd = res.body.getReader();
    (async () => { try { for (; ;) { const { value, done } = await rd.read(); if (done) break; buf += Buffer.from(value).toString(); let i; while ((i = buf.indexOf('\n\n')) >= 0) { const b = buf.slice(0, i); buf = buf.slice(i + 2); const e = /event: (\S+)/.exec(b), d = /data: (.*)/.exec(b); if (e && d) ev.push({ event: e[1], data: JSON.parse(d[1]) }); } } } catch { } })();
    const wait = async (f, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { const x = ev.find(f); if (x) return x; await new Promise(r => setTimeout(r, 25)); } return null; };
    await wait(e => e.event === 'ready'); return { ev, wait, close: () => ac.abort() }; };
  const L = { donor: await listen(tok.canteen), ngo: await listen(tok.asha), admin: await listen(tok.admin), vol: await listen(tok.vol1), stranger: await listen(tok.bright), otherDonor: await listen(tok.hostel) };
  const d = (await t.api('POST', '/api/donations', tok.canteen, t.food({ name: 'Live demo meal', qty: 5 }))).body, c = await t.api('POST', `/api/donations/${d.id}/claim`, tok.asha); await t.api('POST', `/api/donations/${d.id}/assign`, tok.asha, { volunteerId: 6 });
  assert.ok(await L.vol.wait(e => e.event === 'notification' && e.data.msg.includes('assigned')), 'volunteer told about assignment'); assert.ok(await L.donor.wait(e => e.event === 'donation-status' && e.data.event === 'volunteer_assigned'));
  await t.api('POST', `/api/donations/${d.id}/pickup`, tok.vol1, { otp: c.body.otp });
  for (const k of ['donor', 'ngo', 'admin']) { assert.ok(await L[k].wait(e => e.event === 'donation-status' && e.data.id === d.id && e.data.status === 'picked_up'), k + ' status event PICKED_UP'); }
  for (const k of ['donor', 'ngo']) assert.ok(await L[k].wait(e => e.event === 'notification' && e.data.donation_id === d.id && e.data.msg.startsWith('PICKED UP')), k + ' notified of pickup');
  await raw(d.id, tok.vol1, JPEG);
  for (const k of ['donor', 'ngo', 'admin']) assert.ok(await L[k].wait(e => e.event === 'donation-status' && e.data.id === d.id && e.data.status === 'delivered'), k + ' status event DELIVERED');
  for (const k of ['donor', 'ngo']) assert.ok(await L[k].wait(e => e.event === 'notification' && e.data.msg.startsWith('DELIVERED')), k + ' notified of delivery');
  await new Promise(r => setTimeout(r, 150));
  for (const k of ['stranger', 'otherDonor']) assert.ok(!L[k].ev.some(e => e.data.id === d.id && ['picked_up', 'delivered'].includes(e.data.status)) && !L[k].ev.some(e => e.event === 'notification' && /PICKED UP|DELIVERED|assigned/.test(e.data.msg)), k + ' must not see pickup/delivery of this donation');
  assert.ok(L.stranger.ev.some(e => e.event === 'notification' && e.data.donation_id === d.id), 'nearby eligible NGO still got the normal new-food alert');
  assert.ok(!JSON.stringify([L.donor.ev, L.ngo.ev, L.admin.ev, L.stranger.ev]).includes(c.body.otp + '"'), 'OTP must never be pushed over SSE'); Object.values(L).forEach(x => x.close());
});
test('Persistence: status, OTP hash, photo and notifications survive a server restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-restart-')), f = path.join(dir, 'db.sqlite'), ups = path.join(dir, 'up'); delete process.env.JWT_SECRET;
  let a = await start({ dbFile: f, uploadDir: ups, secret: undefined }); const T = async u => a.login(u); let tk = { canteen: await T('canteen'), asha: await T('asha'), vol1: await T('vol1') };
  const mk = async () => (await a.api('POST', '/api/donations', tk.canteen, a.food({ qty: 5 }))).body.id, mid = await mk(), done = await mk();
  const c1 = await a.api('POST', `/api/donations/${mid}/claim`, tk.asha), c2 = await a.api('POST', `/api/donations/${done}/claim`, tk.asha); for (const x of [mid, done]) await a.api('POST', `/api/donations/${x}/assign`, tk.asha, { volunteerId: 6 });
  await a.api('POST', `/api/donations/${done}/pickup`, tk.vol1, { otp: c2.body.otp }); await fetch(`${a.base}/api/donations/${done}/deliver`, { method: 'POST', headers: { 'Content-Type': 'image/png', Authorization: 'Bearer ' + tk.vol1 }, body: Buffer.from(PNG, 'base64') });
  await a.stop();                                                                                           // ---- restart: new process state, same files
  a = await start({ dbFile: f, uploadDir: ups, secret: undefined });
  try {
    const me = await a.api('GET', '/api/me', tk.canteen); assert.equal(me.status, 200, 'old login token still valid after restart (secret persisted)');
    const d = (await a.api('GET', `/api/donations/${done}`, tk.canteen)).body; assert.equal(d.status, 'delivered'); assert.ok(d.picked_at && d.delivered_at); const ph = await fetch(`${a.base}/api/donations/${done}/photo`, { headers: { Authorization: 'Bearer ' + tk.canteen } }); assert.equal(ph.status, 200); assert.ok(Buffer.from(await ph.arrayBuffer()).equals(Buffer.from(PNG, 'base64')));
    assert.equal((await a.api('GET', `/api/donations/${done}`, tk.canteen)).body.history.length, 5); assert.ok((await a.api('GET', '/api/notifications', tk.canteen)).body.some(n => n.msg.startsWith('DELIVERED')));
    assert.equal((await a.api('POST', `/api/donations/${mid}/pickup`, tk.vol1, { otp: c1.body.otp })).body.status, 'picked_up');   // an OTP issued before the restart still verifies
  } finally { await a.stop(); }
});
test('No OTP appears in server logs, audit log, history or notifications', async () => {
  const dump = JSON.stringify(t.app.db.prepare('SELECT * FROM audit_log').all()) + JSON.stringify(t.app.db.prepare('SELECT * FROM status_history').all()) + JSON.stringify(t.app.db.prepare('SELECT msg FROM notifications').all());
  const d = (await t.api('POST', '/api/donations', tok.canteen, t.food({ qty: 5 }))).body, c = await t.api('POST', `/api/donations/${d.id}/claim`, tok.asha); await t.api('POST', `/api/donations/${d.id}/assign`, tok.asha, { volunteerId: 6 }); await t.api('POST', `/api/donations/${d.id}/pickup`, tok.vol1, { otp: c.body.otp });
  const after = JSON.stringify(t.app.db.prepare('SELECT * FROM audit_log WHERE record_id=?').all(String(d.id))) + JSON.stringify(t.app.db.prepare('SELECT * FROM status_history WHERE donation_id=?').all(d.id)) + JSON.stringify(t.app.db.prepare('SELECT msg FROM notifications WHERE donation_id=?').all(d.id));
  assert.ok(!after.includes(c.body.otp) && !logs.join('\n').includes(c.body.otp), 'OTP found in a log'); assert.ok(dump.length > 0);
});
