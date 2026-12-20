// SharePlate AI backend - Node 22 (http + built-in SQLite). Run: npm start
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto'), { spawn } = require('child_process');
const U = require('./lib/util'); U.loadEnv(path.join(__dirname, '.env'));
const { km, hashPw, checkPw, sign, verify, validate, limiter } = U;
const { pdf } = require('./lib/pdf'), { score, dietInfo, SAFE_MAX_H, RANGE } = require('./lib/match'), { openDb } = require('./db');
const KG_PER_MEAL = 0.4, CO2_PER_KG = 2.5, KINDS = Object.keys(SAFE_MAX_H), DIETS = ['veg', 'nonveg', 'vegan'];
const E = (s, m) => Object.assign(new Error(m), { status: s });
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8' };

function persistSecret(dbFile) { // without JWT_SECRET, keep one generated secret next to the database so tokens and OTP hashes survive restarts
  if (dbFile === ':memory:') return crypto.randomBytes(32).toString('hex'); const f = path.join(path.dirname(path.resolve(dbFile)), '.jwt_secret');
  try { return fs.readFileSync(f, 'utf8').trim(); } catch { const x = crypto.randomBytes(32).toString('hex'); fs.writeFileSync(f, x, { mode: 0o600 }); return x; }
}
function createApp(o = {}) {
  const dbFile = o.dbFile || process.env.DB_FILE || 'data/shareplate.db', db = openDb(dbFile), secret = o.secret || process.env.JWT_SECRET || persistSecret(dbFile);
  const upDir = path.resolve(o.uploadDir || process.env.UPLOAD_DIR || 'uploads'), py = o.python || process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const rl = limiter(o.rateMax || +process.env.RATE_MAX || 120, 60000), rlLogin = limiter(o.loginMax || +process.env.LOGIN_MAX || 10, 60000);
  fs.mkdirSync(upDir, { recursive: true });
  const all = (s, ...a) => db.prepare(s).all(...a), one = (s, ...a) => db.prepare(s).get(...a), run = (s, ...a) => db.prepare(s).run(...a), now = () => Date.now();
  const clients = new Map(); // userId -> {role, conns:Set(res)}   (Server-Sent Events)
  const push = (uid, ev, data) => { const c = clients.get(uid); if (c) for (const r of c.conns) r.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`); };
  const notify = (uid, did, msg) => { run('INSERT INTO notifications(user_id,donation_id,msg,at) VALUES(?,?,?,?)', uid, did, msg, now()); push(uid, 'notification', { donation_id: did, msg, at: now() }); };
  // One call after every status change: live 'donation-status' to the donation's parties + admins (not to everyone), and a stored + live notification to the other parties.
  const statusEv = (d, event, actor, msg) => {
    const ev = { id: d.id, status: d.status, event, at: now(), msg: msg || null }, parties = new Set([d.donor_id, d.ngo_id, d.volunteer_id].filter(Boolean));
    for (const a of all("SELECT id FROM users WHERE role='admin'")) parties.add(a.id);
    for (const uid of parties) push(uid, 'donation-status', ev);
    if (['listed', 'claimed', 'cancelled', 'expired'].includes(d.status)) for (const [uid, c] of clients) if (c.role === 'ngo' && !parties.has(uid)) push(uid, 'donation-status', { id: d.id, status: d.status, event, at: ev.at });   // NGO lists refresh
    if (msg) for (const uid of new Set([d.donor_id, d.ngo_id, d.volunteer_id].filter(Boolean))) if (!actor || uid !== actor.id) notify(uid, d.id, typeof msg === 'function' ? msg(uid) : msg);   // msg may be a function so each party gets wording that fits them
  };
  const audit = (u, action, rid) => run('INSERT INTO audit_log(user_id,role,action,record_id,at) VALUES(?,?,?,?,?)', u ? u.id : null, u ? u.role : null, action, rid == null ? null : String(rid), now());
  const hist = (id, st, uid, note) => run('INSERT INTO status_history(donation_id,status,at,user_id,note) VALUES(?,?,?,?,?)', id, st, now(), uid ?? null, note ?? null);
  const pub = (u, own) => ({ id: u.id, username: u.username, role: u.role, name: u.name, address: u.address || null, lat: u.lat, lng: u.lng, diet: u.diet, capacity: u.capacity, active: !!u.active, ...(own ? { phone: u.phone } : {}) });
  const otpHash = (salt, otp) => crypto.createHmac('sha256', secret).update(salt + otp).digest('hex');

  const expireDue = () => { for (const d of all("SELECT id,name FROM donations WHERE status IN('listed','claimed','picked_up') AND expires_at<=?", now())) { run("UPDATE donations SET status='expired' WHERE id=?", d.id); hist(d.id, 'expired', null, 'safe-until time passed'); statusEv(getDon(d.id), 'expired', null, `"${d.name}" expired (safe-until time passed)`); } };
  const ctx = n => ({ load: one("SELECT COALESCE(SUM(qty),0) s FROM donations WHERE ngo_id=? AND status IN('claimed','picked_up','delivered') AND claimed_at>?", n.id, now() - 864e5).s, needs: all('SELECT * FROM needs WHERE ngo_id=? AND active=1', n.id) });
  const match = (n, d) => score(n, d, ctx(n), now());

  // Location shown to people = place names + distance in KM (Haversine on the stored coordinates; never typed in by users)
  const places = (d, u, claimNgo) => { const ref = u.role === 'ngo' ? u : claimNgo, donor = one('SELECT name,address FROM users WHERE id=?', d.donor_id);
    return { donor_location: donor.address || donor.name, ngo_location: ref ? (ref.address || ref.name) : null, distance_km: ref && ref.lat != null && ref.lng != null ? +km(ref, d).toFixed(1) : null, ...(u.role === 'volunteer' && u.lat != null && u.lng != null ? { my_distance_km: +km(u, d).toFixed(1) } : {}) }; };
  // ---- views: private contact data and secrets never leave here unless the viewer is a party to the donation
  const view = (d, u) => {
    const donor = one('SELECT name,phone,address FROM users WHERE id=?', d.donor_id), party = u.role === 'admin' || [d.donor_id, d.ngo_id, d.volunteer_id].includes(u.id);
    const ngo = d.ngo_id ? one('SELECT name,phone,address,lat,lng FROM users WHERE id=?', d.ngo_id) : null, vol = d.volunteer_id ? one('SELECT name,phone,username FROM users WHERE id=?', d.volunteer_id) : null;
    const otp_status = d.picked_at || ['picked_up', 'delivered'].includes(d.status) ? 'verified' : d.status === 'claimed' ? (d.otp_tries >= 5 ? 'locked' : 'pending') : d.ngo_id ? 'expired' : 'not generated';   // never the OTP itself
    const o = { id: d.id, name: d.name, qty: d.qty, kind: d.kind, diet: d.diet, description: d.description, expires_at: d.expires_at, status: d.status, created_at: d.created_at, claimed_at: d.claimed_at, picked_at: d.picked_at, delivered_at: d.delivered_at,
      donor_id: d.donor_id, donor_name: donor.name, ngo_id: d.ngo_id, ngo_name: ngo && ngo.name, volunteer_id: d.volunteer_id, volunteer_name: vol && vol.name, volunteer_username: vol && vol.username, has_photo: !!d.photo, otp_status, ...places(d, u, ngo) };
    if (party) Object.assign(o, { address: d.address, lat: d.lat, lng: d.lng, donor_phone: donor.phone, ngo_phone: ngo && ngo.phone, volunteer_phone: vol && vol.phone, photo_size: d.photo_size || null, photo_sha256: d.photo_sha256 || null, ...(d.status === 'claimed' ? { otp_attempts_left: Math.max(0, 5 - d.otp_tries) } : {}) });
    return o;   // non-parties (e.g. nearby NGOs) never receive raw coordinates or the exact pickup address - only the donor's area label and the distance in km
  };
  const getDon = id => { const d = one('SELECT * FROM donations WHERE id=?', +id); if (!d) throw E(404, 'Donation not found'); return d; };
  const canSee = (d, u) => u.role === 'admin' || [d.donor_id, d.ngo_id, d.volunteer_id].includes(u.id) || (u.role === 'ngo' && d.status === 'listed' && match(u, d).visible);   // visibility = within 5 km only; food type / diet never hides a donation

  const runPy = input => new Promise((res, rej) => {
    let out = '', done = false; const fin = (f, v) => { if (!done) { done = true; clearTimeout(tm); f(v); } };
    const p = spawn(py, [path.join(__dirname, 'ml', 'ml.py')], { stdio: ['pipe', 'pipe', 'pipe'] }), tm = setTimeout(() => { p.kill(); fin(rej, E(504, 'ML service timed out')); }, 30000);
    p.stdout.on('data', c => out += c); p.on('error', () => fin(rej, E(503, `Python ML service unavailable. Install Python and run: pip install -r requirements.txt (command used: ${py})`)));
    p.on('close', () => { try { fin(res, JSON.parse(out)); } catch { fin(rej, E(503, 'ML service returned no valid output. Check that pandas and scikit-learn are installed.')); } });
    p.stdin.on('error', () => { }); p.stdin.end(JSON.stringify(input));
  });

  const R = [], route = (m, re, roles, fn) => R.push({ m, re: new RegExp('^' + re + '$'), roles, fn });
  const D = ['donor'], N = ['ngo'], V = ['volunteer'], A = ['admin'], ANY = ['*'];
  const body = (b, schema) => { const r = validate(b, schema); if (!r.ok) throw E(400, r.err.join('; ')); return r.v; };

  // ================= auth & profile (R4)
  route('GET', '/api/health', null, () => ({ ok: true, time: now() }));
  route('POST', '/api/register', null, ({ b }) => {
    const v = body(b, { username: { t: 'str', req: 1, min: 3, max: 32 }, password: { t: 'str', req: 1, min: 8, max: 100 }, name: { t: 'str', req: 1, max: 80 }, role: { t: 'str', req: 1, in: ['donor', 'ngo', 'volunteer'] }, phone: { t: 'str', max: 20 }, address: { t: 'str', max: 200 }, lat: { t: 'num', min: -90, max: 90 }, lng: { t: 'num', min: -180, max: 180 }, diet: { t: 'str', in: ['any', 'veg'] }, capacity: { t: 'int', min: 0, max: 100000 } });
    if (!/^[a-z0-9_]{3,32}$/i.test(v.username)) throw E(400, 'username may contain letters, digits and underscore only');
    if (one('SELECT 1 FROM users WHERE username=?', v.username.toLowerCase())) throw E(409, 'Username already taken');
    const r = run('INSERT INTO users(username,pw,role,name,phone,address,lat,lng,diet,capacity,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)', v.username.toLowerCase(), hashPw(v.password), v.role, v.name, v.phone ?? null, v.address ?? null, v.lat ?? null, v.lng ?? null, v.diet || 'any', v.capacity ?? 100, now());
    const u = one('SELECT * FROM users WHERE id=?', r.lastInsertRowid); audit(u, 'user.register', u.id);
    return { code: 201, token: sign({ id: u.id }, secret), user: pub(u, true) };
  });
  route('POST', '/api/login', null, ({ b }) => {
    const v = body(b, { username: { t: 'str', req: 1 }, password: { t: 'str', req: 1, max: 100 } }), u = one('SELECT * FROM users WHERE username=?', v.username.toLowerCase());
    if (!u || !u.active || !checkPw(v.password, u.pw)) { audit(null, 'user.login_failed', v.username.slice(0, 32)); throw E(401, 'Invalid username or password'); }
    audit(u, 'user.login', u.id); return { token: sign({ id: u.id }, secret), user: pub(u, true) };
  });
  route('GET', '/api/me', ANY, ({ u }) => pub(u, true));
  route('PUT', '/api/me', ANY, ({ u, b }) => {
    const v = body(b, { name: { t: 'str', max: 80 }, phone: { t: 'str', max: 20 }, address: { t: 'str', max: 200 }, lat: { t: 'num', min: -90, max: 90 }, lng: { t: 'num', min: -180, max: 180 }, diet: { t: 'str', in: ['any', 'veg'] }, capacity: { t: 'int', min: 0, max: 100000 } });
    run('UPDATE users SET name=COALESCE(?,name),phone=COALESCE(?,phone),address=COALESCE(?,address),lat=COALESCE(?,lat),lng=COALESCE(?,lng),diet=COALESCE(?,diet),capacity=COALESCE(?,capacity) WHERE id=?', v.name ?? null, v.phone ?? null, v.address ?? null, v.lat ?? null, v.lng ?? null, v.diet ?? null, v.capacity ?? null, u.id);
    audit(u, 'user.profile_update', u.id); return pub(one('SELECT * FROM users WHERE id=?', u.id), true);
  });
  route('GET', '/api/volunteers', ['ngo', 'admin'], ({ url }) => {   // enough detail to tell volunteers apart (username, location, current workload, distance to the pickup)
    const did = +url.searchParams.get('donationId'), d = did ? one('SELECT lat,lng FROM donations WHERE id=?', did) : null;
    return all("SELECT id,name,username,address,lat,lng FROM users WHERE role='volunteer' AND active=1 ORDER BY name").map(v => ({ id: v.id, name: v.name, username: v.username, location: v.address || null,
      active_pickups: one("SELECT COUNT(*) n FROM donations WHERE volunteer_id=? AND status IN('claimed','picked_up')", v.id).n, distance_km: d && v.lat != null && v.lng != null ? +km(v, d).toFixed(1) : null }));
  });

  // ================= R1: donations
  route('GET', '/api/donations', ANY, ({ u, url }) => {
    let rows;
    if (u.role === 'donor') rows = all('SELECT * FROM donations WHERE donor_id=? ORDER BY created_at DESC LIMIT 300', u.id);
    else if (u.role === 'volunteer') rows = all('SELECT * FROM donations WHERE volunteer_id=? ORDER BY created_at DESC LIMIT 300', u.id);
    else if (u.role === 'admin') rows = all('SELECT * FROM donations ORDER BY created_at DESC LIMIT 500');
    else rows = [...all("SELECT * FROM donations WHERE status='listed' ORDER BY created_at DESC LIMIT 300").filter(d => match(u, d).visible), ...all('SELECT * FROM donations WHERE ngo_id=? ORDER BY created_at DESC LIMIT 300', u.id)];
    const st = url.searchParams.get('status'); if (st) rows = rows.filter(d => d.status === st);
    return rows.map(d => ({ ...view(d, u), ...(u.role === 'ngo' && d.status === 'listed' ? { match: match(u, d) } : {}) }));
  });
  route('POST', '/api/donations', D, ({ u, b }) => {
    const v = body(b, { name: { t: 'str', req: 1, max: 100 }, qty: { t: 'int', req: 1, min: 1, max: 5000 }, kind: { t: 'str', req: 1, in: KINDS }, diet: { t: 'str', req: 1, in: DIETS }, address: { t: 'str', req: 1, max: 200 }, description: { t: 'str', max: 500 },
      lat: { t: 'num', min: -90, max: 90 }, lng: { t: 'num', min: -180, max: 180 }, expires_at: { t: 'date', req: 1 } });
    const lat = v.lat ?? u.lat, lng = v.lng ?? u.lng; if (lat == null || lng == null) throw E(400, 'Pickup location is required: use your current location or search an address');
    const t = now(); if (v.expires_at <= t) throw E(400, 'Rejected: food is already past its safe-until time');
    if (v.expires_at < t + 30 * 60000) throw E(400, 'Rejected: less than 30 minutes of safe time left - too little to collect and deliver');
    if (v.expires_at > t + SAFE_MAX_H[v.kind] * 36e5) throw E(400, `Rejected as unsafe: ${v.kind} food cannot be listed with more than ${SAFE_MAX_H[v.kind]} hours of safe time`);
    const r = run('INSERT INTO donations(donor_id,name,qty,kind,diet,address,lat,lng,description,expires_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)', u.id, v.name, v.qty, v.kind, v.diet, v.address, lat, lng, v.description ?? null, v.expires_at, t);
    const d = getDon(r.lastInsertRowid); hist(d.id, 'listed', u.id); audit(u, 'donation.create', d.id);
    // Notify every NGO within 5 km that can actually claim it - regardless of food type or dietary preference (a diet mismatch is shown as a warning inside the message).
    let notified = 0, nearby = 0;
    for (const n of all("SELECT * FROM users WHERE role='ngo' AND active=1 AND lat IS NOT NULL")) { const m = match(n, d); if (m.visible) nearby++; if (!m.ok) continue; notified++;
      const msg = `New ${d.qty} meals of ${d.name} (${d.kind}, ${d.diet}) ${(+m.km).toFixed(1)} KM away (match ${m.pct}%)${m.diet.compatible ? '' : ' - WARNING: ' + m.diet.message}`;
      run('INSERT INTO notifications(user_id,donation_id,msg,at) VALUES(?,?,?,?)', n.id, d.id, msg, now()); push(n.id, 'notification', { donation_id: d.id, msg, km: m.km, pct: m.pct, diet_warning: !m.diet.compatible, at: now() }); }
    statusEv(d, 'listed', u); return { code: 201, ...view(d, u), notified, nearby_ngos: nearby };
  });
  route('GET', '/api/donations/(\\d+)', ANY, ({ u, p }) => { const d = getDon(p[0]); if (!canSee(d, u)) throw E(403, 'Forbidden'); return { ...view(d, u), ...(u.role === 'ngo' && d.status === 'listed' ? { match: match(u, d) } : {}), history: all('SELECT h.status,h.at,h.note,x.name by_name FROM status_history h LEFT JOIN users x ON x.id=h.user_id WHERE donation_id=? ORDER BY h.id', d.id) }; });
  route('DELETE', '/api/donations/(\\d+)', D, ({ u, p }) => { const d = getDon(p[0]); if (d.donor_id !== u.id) throw E(403, 'Forbidden'); if (d.status !== 'listed') throw E(409, 'Only unclaimed listings can be cancelled');
    run("UPDATE donations SET status='cancelled' WHERE id=? AND status='listed'", d.id); hist(d.id, 'cancelled', u.id); audit(u, 'donation.cancel', d.id); statusEv(getDon(d.id), 'cancelled', u); return { ok: true }; });
  route('GET', '/api/matches/(\\d+)', ['donor', 'admin', 'ngo'], ({ u, p }) => {
    const d = getDon(p[0]); if (u.role === 'donor' && d.donor_id !== u.id) throw E(403, 'Forbidden');
    let ns = all("SELECT * FROM users WHERE role='ngo' AND active=1 AND lat IS NOT NULL"); if (u.role === 'ngo') ns = ns.filter(n => n.id === u.id);
    return ns.map(n => ({ ngo_id: n.id, ngo_name: n.name, ...match(n, d) })).sort((a, b) => b.pct - a.pct);
  });
  // NGOs within 5 km of a point (donor's current / chosen location). Distance = Haversine on stored coordinates. No phone numbers, no coordinates returned.
  route('GET', '/api/nearby-ngos', ['donor', 'admin'], ({ u, url }) => {
    const q = url.searchParams, lat = q.get('lat') !== null ? Number(q.get('lat')) : u.lat, lng = q.get('lng') !== null ? Number(q.get('lng')) : u.lng;
    if (lat == null || lng == null || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw E(400, 'Location required: use your current location or search an address first');
    const here = { lat, lng };
    return { radius_km: RANGE, ngos: all("SELECT id,name,address,diet,capacity,lat,lng FROM users WHERE role='ngo' AND active=1 AND lat IS NOT NULL").map(n => ({ id: n.id, name: n.name, location: n.address || n.name, diet: n.diet, distance_km: +km(here, n).toFixed(1) })).filter(n => n.distance_km <= RANGE).sort((a, b) => a.distance_km - b.distance_km) };
  });
  // Address search -> candidate places with coordinates (kept internal by the UI). Order: registered places (signed-in users only), then an online geocoder (OpenStreetMap Nominatim, server-side).
  const rlGeo = limiter(30, 60000);
  const nominatim = async q => { const r = await fetch(`${process.env.GEOCODER_URL || 'https://nominatim.openstreetmap.org/search'}?format=jsonv2&limit=5&q=${encodeURIComponent(q)}`, { headers: { 'User-Agent': 'SharePlateAI/2.2 (food rescue demo)', 'Accept-Language': 'en' }, signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error('geocoder HTTP ' + r.status); return (await r.json()).map(x => ({ label: String(x.display_name).slice(0, 160), lat: +x.lat, lng: +x.lon })); };
  const geocoder = o.geocoder || nominatim;
  route('GET', '/api/geocode', null, async ({ url, req }) => {
    const q = (url.searchParams.get('q') || '').trim(); if (q.length < 3 || q.length > 120) throw E(400, 'Type at least 3 characters of an address or place name');
    if (!rlGeo(req.socket.remoteAddress)) throw E(429, 'Too many address searches - wait a minute');
    const pl = verify((req.headers.authorization || '').replace(/^Bearer /, ''), secret), results = [];
    if (pl) { const like = '%' + q.replace(/[%_]/g, '') + '%'; for (const x of all("SELECT name,address,lat,lng FROM users WHERE active=1 AND role IN('donor','ngo') AND lat IS NOT NULL AND (address LIKE ? OR name LIKE ?) LIMIT 5", like, like)) results.push({ label: x.address || x.name, lat: x.lat, lng: x.lng, source: 'registered place' }); }
    let online = true; try { for (const x of await geocoder(q)) if (Number.isFinite(x.lat) && Number.isFinite(x.lng)) results.push({ ...x, source: 'map search' }); } catch { online = false; }
    return { results, online, note: online ? null : 'Online address search is unavailable right now. Use "Use my current location" instead.' };
  });
  const gen = () => { const otp = String(crypto.randomInt(100000, 1000000)), salt = crypto.randomBytes(8).toString('hex'); return { otp, salt, hash: otpHash(salt, otp) }; };   // CSPRNG 6 digits; only the salted HMAC is stored
  route('POST', '/api/donations/(\\d+)/claim', N, ({ u, p, b }) => {
    const d = getDon(p[0]); if (d.status !== 'listed') throw E(409, 'Donation is no longer available'); const m = match(u, d); if (!m.ok) throw E(422, `Not eligible: ${m.reason}`);
    if (!m.diet.compatible && !(b && b.confirm_diet === true)) throw E(409, `Dietary warning: ${m.diet.message} Send confirm_diet=true to claim anyway.`);   // a warning that needs an explicit confirmation - not a filter
    const g = gen();
    // atomic first-claim lock: the WHERE clause lets exactly one UPDATE succeed
    const r = run("UPDATE donations SET status='claimed',ngo_id=?,claimed_at=?,otp_salt=?,otp_hash=?,otp_tries=0 WHERE id=? AND status='listed' AND expires_at>?", u.id, now(), g.salt, g.hash, d.id, now());
    if (r.changes !== 1) throw E(409, 'Another NGO already claimed this donation');
    hist(d.id, 'claimed', u.id); audit(u, 'donation.claim', d.id); statusEv(getDon(d.id), 'claimed', u, `${u.name} claimed "${d.name}"`);
    return { donation: view(getDon(d.id), u), otp: g.otp, note: 'Share this OTP with your assigned volunteer. It is shown only now; you can generate a new one at any time before pickup.' };
  });
  route('POST', '/api/donations/(\\d+)/otp', N, ({ u, p }) => {   // regenerate (lost OTP or locked after 5 wrong tries)
    const d = getDon(p[0]); if (d.ngo_id !== u.id) throw E(403, 'Only the claiming NGO can generate the pickup OTP'); if (d.status !== 'claimed') throw E(409, `OTP can only be generated before pickup (donation is ${d.status})`);
    const g = gen(); run("UPDATE donations SET otp_salt=?,otp_hash=?,otp_tries=0 WHERE id=? AND status='claimed'", g.salt, g.hash, d.id); hist(d.id, 'otp_regenerated', u.id, 'new OTP issued, attempts reset'); audit(u, 'donation.otp_regenerate', d.id);
    return { otp: g.otp, note: 'New OTP issued; the previous one no longer works and the attempt counter was reset.' };
  });
  route('POST', '/api/donations/(\\d+)/assign', N, ({ u, p, b }) => {
    const d = getDon(p[0]), v = body(b, { volunteerId: { t: 'int', req: 1 } }); if (d.ngo_id !== u.id) throw E(403, 'Forbidden'); if (!['claimed', 'picked_up'].includes(d.status)) throw E(409, `Cannot assign a volunteer: donation is ${d.status}`);
    const vol = one("SELECT id,name FROM users WHERE id=? AND role='volunteer' AND active=1", v.volunteerId); if (!vol) throw E(400, 'Unknown volunteer');
    const prev = d.volunteer_id && d.volunteer_id !== vol.id ? d.volunteer_id : null;
    run('UPDATE donations SET volunteer_id=? WHERE id=?', vol.id, d.id); hist(d.id, 'volunteer_assigned', u.id, vol.name); audit(u, 'donation.assign', d.id);
    statusEv(getDon(d.id), 'volunteer_assigned', u, uid => uid === vol.id ? `You have been assigned to pick up "${d.name}" (${d.qty} meals) from ${d.address || 'the donor'} for ${u.name}. Ask ${u.name} for the pickup OTP.` : `${vol.name} assigned to pick up "${d.name}"`);
    if (prev) { push(prev, 'donation-status', { id: d.id, status: d.status, event: 'volunteer_unassigned', at: now() }); notify(prev, d.id, `You are no longer assigned to pick up "${d.name}" (${u.name} chose another volunteer)`); }   // the earlier volunteer's screen updates too
    return view(getDon(d.id), u);
  });
  const mine = (d, u) => { if (d.volunteer_id !== u.id) throw E(403, 'Only the volunteer assigned to this donation can do this'); };
  route('POST', '/api/donations/(\\d+)/pickup', V, ({ u, p, b }) => {
    const d = getDon(p[0]), v = body(b, { otp: { t: 'str', req: 1, min: 6, max: 6 } }); mine(d, u); if (d.status !== 'claimed') throw E(409, `Pickup not possible: donation is ${d.status}`);
    if (!/^\d{6}$/.test(v.otp)) throw E(400, 'OTP must be 6 digits'); if (d.otp_tries >= 5) throw E(423, 'OTP locked after 5 incorrect attempts. Ask the NGO to generate a new OTP.');
    const a = Buffer.from(otpHash(d.otp_salt, v.otp)), c = Buffer.from(d.otp_hash || '');
    if (a.length !== c.length || !crypto.timingSafeEqual(a, c)) {
      run('UPDATE donations SET otp_tries=otp_tries+1 WHERE id=?', d.id); audit(u, 'donation.pickup_failed', d.id); const left = 4 - d.otp_tries;
      if (left <= 0) { audit(u, 'donation.otp_locked', d.id); throw E(423, 'Incorrect OTP. OTP is now locked after 5 incorrect attempts. Ask the NGO to generate a new OTP.'); } throw E(400, `Incorrect OTP. ${left} attempt${left === 1 ? '' : 's'} left`);
    }
    const r = run("UPDATE donations SET status='picked_up',picked_at=?,otp_hash=NULL,otp_salt=NULL WHERE id=? AND status='claimed'", now(), d.id); if (r.changes !== 1) throw E(409, 'Pickup already processed');
    hist(d.id, 'picked_up', u.id, 'OTP verified'); audit(u, 'donation.pickup', d.id); statusEv(getDon(d.id), 'picked_up', u, `PICKED UP: ${u.name} verified the OTP and collected "${d.name}"`); return view(getDon(d.id), u);
  });
  route('POST', '/api/donations/(\\d+)/deliver', V, ({ u, p, b }) => {   // body: raw image bytes (Content-Type image/jpeg|image/png) or JSON {photo: base64}
    const d = getDon(p[0]); mine(d, u); if (d.status !== 'picked_up') throw E(409, d.status === 'claimed' ? 'Delivery rejected: pickup has not been verified with the OTP yet' : `Delivery not possible: donation is ${d.status}`);
    let buf = b._raw; if (!buf) buf = Buffer.from(body(b, { photo: { t: 'str', req: 1, max: 3200000 } }).photo.replace(/^data:[^,]*,/, ''), 'base64');
    if (!buf.length) throw E(400, 'photo is required'); if (buf.length > 2 * 1024 * 1024) throw E(413, 'Photo larger than 2 MB');
    const ext = buf.length > 3 && buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF ? '.jpg' : buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])) ? '.png' : null;
    if (!ext) throw E(400, 'Photo must be a valid JPEG or PNG image');    // checked by file signature, not by file name
    const f = crypto.randomBytes(16).toString('hex') + ext, sha = crypto.createHash('sha256').update(buf).digest('hex'); fs.writeFileSync(path.join(upDir, f), buf, { mode: 0o600 });
    const r = run("UPDATE donations SET status='delivered',delivered_at=?,photo=?,photo_sha256=?,photo_size=? WHERE id=? AND status='picked_up'", now(), f, sha, buf.length, d.id);
    if (r.changes !== 1) { fs.rmSync(path.join(upDir, f), { force: true }); throw E(409, 'Delivery already processed'); }
    hist(d.id, 'delivered', u.id, 'photo verified'); audit(u, 'donation.deliver', d.id); statusEv(getDon(d.id), 'delivered', u, `DELIVERED: "${d.name}" - delivery photo uploaded by ${u.name}`); return view(getDon(d.id), u);
  });
  route('GET', '/api/donations/(\\d+)/photo', ANY, ({ u, p, res }) => {   // donor, claiming NGO, assigned volunteer, admin only
    const d = getDon(p[0]); if (!d.photo) throw E(404, 'No delivery photo for this donation'); if (![d.donor_id, d.ngo_id, d.volunteer_id].includes(u.id) && u.role !== 'admin') throw E(403, 'Forbidden');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(d.photo)], 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' }); res.end(fs.readFileSync(path.join(upDir, path.basename(d.photo))));
  });
  // monthly receipts
  const monthRange = m => { if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m || '')) throw E(400, 'month must be YYYY-MM'); const [y, mo] = m.split('-').map(Number); return [Date.UTC(y, mo - 1, 1), Date.UTC(y, mo, 1)]; };
  route('GET', '/api/receipts', D, ({ u }) => all("SELECT strftime('%Y-%m',created_at/1000,'unixepoch') month,COUNT(*) donations,SUM(qty) meals FROM donations WHERE donor_id=? GROUP BY month ORDER BY month DESC", u.id));
  route('GET', '/api/receipt', D, ({ u, url, res }) => {
    const mo = url.searchParams.get('month') || new Date().toISOString().slice(0, 7), [a, z] = monthRange(mo), rows = all('SELECT d.*,n.name ngo FROM donations d LEFT JOIN users n ON n.id=d.ngo_id WHERE d.donor_id=? AND d.created_at>=? AND d.created_at<? ORDER BY d.created_at', u.id, a, z);
    const iso = t => t ? new Date(t).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : '-', L = ['SharePlate AI - Monthly Donation Receipt', `Donor: ${u.name}`, `Month: ${mo}`, `Generated: ${iso(now())}`, ''];
    for (const d of rows) L.push(`#${d.id} ${iso(d.created_at)}  ${d.name} (${d.kind}, ${d.diet})  qty: ${d.qty} meals`, `    Recipient NGO: ${d.ngo || 'not claimed'}`, `    Pickup: ${d.picked_at ? 'Picked up ' + iso(d.picked_at) : 'Not picked up'}   Delivery: ${d.status === 'delivered' ? 'Delivered ' + iso(d.delivered_at) : 'Not delivered (' + d.status + ')'}`);
    const del = rows.filter(d => d.status === 'delivered'), meals = del.reduce((s, d) => s + d.qty, 0);
    L.push('', `Donations listed: ${rows.length}`, `Delivered: ${del.length}`, `Meals delivered: ${meals}`, `Food saved: ${(meals * KG_PER_MEAL).toFixed(1)} kg`, `CO2e avoided: ${(meals * KG_PER_MEAL * CO2_PER_KG).toFixed(1)} kg`);
    audit(u, 'receipt.download', mo); res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="receipt-${mo}.pdf"` }); res.end(pdf(L));
  });

  // ================= R2: prediction + simulation
  route('GET', '/api/predict', ['donor', 'admin'], async ({ u, url }) => {
    const id = u.role === 'admin' ? +(url.searchParams.get('donorId') || 1) : u.id;
    const rows = all("SELECT date(created_at/1000,'unixepoch') date,SUM(qty) qty FROM donations WHERE donor_id=? AND status!='cancelled' AND created_at>=? GROUP BY date ORDER BY date", id, now() - 90 * 864e5);
    return { donor_id: id, ...await runPy({ cmd: 'predict', rows }) };
  });
  route('GET', '/api/simulate', ANY, async ({ url }) => runPy({ cmd: 'simulate', seed: Math.max(0, Math.min(1e6, parseInt(url.searchParams.get('seed')) || 42)) }));

  // ================= R3: routes, impact, needs
  route('POST', '/api/route', ['ngo', 'volunteer', 'admin'], async ({ u, b }) => {
    const v = body(b, { capacity: { t: 'int', min: 1, max: 100000 } }), ids = Array.isArray(b && b.donationIds) ? b.donationIds.map(Number).filter(Number.isInteger).slice(0, 25) : [];
    if (!ids.length) throw E(400, 'donationIds (array) is required');
    const ds = ids.map(getDon).filter(d => ['claimed', 'picked_up'].includes(d.status) && (u.role === 'admin' || d.ngo_id === u.id || d.volunteer_id === u.id));
    if (!ds.length) throw E(403, 'No selected donations are claimed by / assigned to you');
    const base = u.role === 'ngo' ? u : one('SELECT * FROM users WHERE id=?', ds[0].ngo_id), depot = { lat: u.lat ?? base.lat, lng: u.lng ?? base.lng };
    if (depot.lat == null) throw E(400, 'Set your location in Profile first');
    const r = await runPy({ cmd: 'route', depot, capacity: v.capacity, stops: ds.map(d => ({ id: d.id, lat: d.lat, lng: d.lng, qty: d.qty, ready: 0, due: Math.max(1, (d.expires_at - now()) / 60000 - 10), posted: d.created_at })) });
    if (!r.ok) throw E(400, r.error); const nm = Object.fromEntries(ds.map(d => [d.id, d.name])); r.route.forEach(s => s.name = nm[s.id]); return r;
  });
  route('GET', '/api/stats', ANY, ({ url }) => {   // every number derived from delivered records
    const w = url.searchParams.get('exclude_seed') === '1' ? ' AND seeded=0' : '', base = `FROM donations WHERE status='delivered'${w}`, t = one(`SELECT COUNT(*) donations,COALESCE(SUM(qty),0) meals,COUNT(DISTINCT ngo_id) ngos,COUNT(DISTINCT donor_id) donors ${base}`);
    const round = x => +x.toFixed(1), kg = t.meals * KG_PER_MEAL;
    return { total_donations: t.donations, meals_rescued: t.meals, kg_saved: round(kg), co2e_saved_kg: round(kg * CO2_PER_KG), ngos_participating: t.ngos, donors_participating: t.donors,
      per_ngo: all(`SELECT u.name,COUNT(*) donations,SUM(d.qty) meals FROM donations d JOIN users u ON u.id=d.ngo_id WHERE d.status='delivered'${w.replace('seeded', 'd.seeded')} GROUP BY u.id ORDER BY meals DESC`),
      weekly: all(`SELECT strftime('%Y-W%W',delivered_at/1000,'unixepoch') period,SUM(qty) meals,COUNT(*) donations ${base} AND delivered_at>? GROUP BY period ORDER BY period`, now() - 84 * 864e5),
      monthly: all(`SELECT strftime('%Y-%m',delivered_at/1000,'unixepoch') period,SUM(qty) meals,COUNT(*) donations ${base} AND delivered_at>? GROUP BY period ORDER BY period`, now() - 366 * 864e5),
      formulas: { meals: 'sum of quantity (meals) of donations with status=delivered', kg: `meals x ${KG_PER_MEAL} kg per meal (assumption)`, co2e: `kg x ${CO2_PER_KG} kg CO2e per kg of food waste avoided (assumption; landfill methane + production emissions)`, seed: 'Demo seed data (seeded=1) is included unless exclude_seed=1' } };
  });
  const needSchema = { category: { t: 'str', req: 1, in: KINDS }, qty: { t: 'int', req: 1, min: 1, max: 100000 }, diet: { t: 'str', req: 1, in: ['any', 'veg', 'nonveg'] }, urgency: { t: 'str', req: 1, in: ['low', 'medium', 'high'] }, needed_by: { t: 'date', req: 1 } };
  route('GET', '/api/needs', ANY, () => all('SELECT n.id,n.ngo_id,u.name ngo_name,n.category,n.qty,n.diet,n.urgency,n.needed_by,n.active FROM needs n JOIN users u ON u.id=n.ngo_id WHERE n.active=1 ORDER BY CASE n.urgency WHEN \'high\' THEN 0 WHEN \'medium\' THEN 1 ELSE 2 END, n.needed_by'));
  route('POST', '/api/needs', N, ({ u, b }) => { const v = body(b, needSchema), r = run('INSERT INTO needs(ngo_id,category,qty,diet,urgency,needed_by,created_at) VALUES(?,?,?,?,?,?,?)', u.id, v.category, v.qty, v.diet, v.urgency, v.needed_by, now()); audit(u, 'need.create', r.lastInsertRowid); return { code: 201, id: Number(r.lastInsertRowid), ...v }; });
  const ownNeed = (u, id) => { const n = one('SELECT * FROM needs WHERE id=? AND active=1', +id); if (!n) throw E(404, 'Need not found'); if (n.ngo_id !== u.id) throw E(403, 'Forbidden'); return n; };
  route('PUT', '/api/needs/(\\d+)', N, ({ u, p, b }) => { ownNeed(u, p[0]); const s = {}; for (const k in needSchema) s[k] = { ...needSchema[k], req: 0 }; const v = body(b, s);
    run('UPDATE needs SET category=COALESCE(?,category),qty=COALESCE(?,qty),diet=COALESCE(?,diet),urgency=COALESCE(?,urgency),needed_by=COALESCE(?,needed_by) WHERE id=?', v.category ?? null, v.qty ?? null, v.diet ?? null, v.urgency ?? null, v.needed_by ?? null, +p[0]); audit(u, 'need.update', p[0]); return one('SELECT * FROM needs WHERE id=?', +p[0]); });
  route('DELETE', '/api/needs/(\\d+)', N, ({ u, p }) => { ownNeed(u, p[0]); run('DELETE FROM needs WHERE id=?', +p[0]); audit(u, 'need.delete', p[0]); return { ok: true }; });

  // ================= notifications + live events
  route('GET', '/api/notifications', ANY, ({ u }) => all('SELECT id,donation_id,msg,at,read FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 50', u.id));
  route('POST', '/api/notifications/read', ANY, ({ u }) => { run('UPDATE notifications SET read=1 WHERE user_id=?', u.id); return { ok: true }; });
  route('GET', '/api/events', ANY, ({ u, req, res }) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' }); res.write('retry: 3000\n\nevent: ready\ndata: {}\n\n');
    let c = clients.get(u.id); if (!c) { c = { role: u.role, conns: new Set() }; clients.set(u.id, c); } c.conns.add(res); const hb = setInterval(() => res.write(': hb\n\n'), 25000);
    req.on('close', () => { clearInterval(hb); c.conns.delete(res); if (!c.conns.size && clients.get(u.id) === c) clients.delete(u.id); });
  });

  // ================= R4: admin
  route('GET', '/api/admin/users', A, () => all('SELECT id,username,role,name,active,created_at FROM users ORDER BY id'));
  route('PUT', '/api/admin/users/(\\d+)', A, ({ u, p, b }) => {
    const v = body(b, { role: { t: 'str', in: ['donor', 'ngo', 'volunteer', 'admin'] }, active: { t: 'int', min: 0, max: 1 } }), t = one('SELECT * FROM users WHERE id=?', +p[0]); if (!t) throw E(404, 'User not found');
    if (t.id === u.id) throw E(400, 'Admins cannot change their own role or status');
    run('UPDATE users SET role=COALESCE(?,role),active=COALESCE(?,active) WHERE id=?', v.role ?? null, v.active ?? null, t.id); audit(u, 'user.update', `${t.id}:${v.role ?? ''}${v.active ?? ''}`); return pub(one('SELECT * FROM users WHERE id=?', t.id));
  });
  route('GET', '/api/admin/audit', A, ({ url }) => all('SELECT a.id,a.user_id,a.role,a.action,a.record_id,a.at,u.username FROM audit_log a LEFT JOIN users u ON u.id=a.user_id ORDER BY a.id DESC LIMIT ?', Math.min(500, parseInt(url.searchParams.get('limit')) || 100)));
  route('GET', '/api/admin/overview', A, () => ({ users: all('SELECT role,COUNT(*) n FROM users GROUP BY role'), donations: all('SELECT status,COUNT(*) n FROM donations GROUP BY status'), audit_events: one('SELECT COUNT(*) n FROM audit_log').n, live_connections: [...clients.values()].reduce((s, x) => s + x.conns.size, 0) }));

  const send = (res, code, o) => { const s = JSON.stringify(o); res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(s); };
  const srv = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x'), p = url.pathname;
      res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('X-Frame-Options', 'DENY'); res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline' https://unpkg.com https://cdn.jsdelivr.net; style-src 'self' 'unsafe-inline' https://unpkg.com; img-src 'self' data: blob: https://*.tile.openstreetmap.org https://unpkg.com; connect-src 'self'");
      const origin = o.corsOrigin || process.env.CORS_ORIGIN; if (origin) { res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization'); res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE'); }
      if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
      if (!p.startsWith('/api/')) { // static frontend
        const f = path.normalize(path.join(__dirname, 'public', p === '/' ? 'index.html' : p)); if (!f.startsWith(path.join(__dirname, 'public')) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-cache' }); return res.end(fs.readFileSync(f));
      }
      const ip = req.socket.remoteAddress; if (!rl(ip)) throw E(429, 'Too many requests - slow down');
      if (p === '/api/login' && !rlLogin(ip)) throw E(429, 'Too many login attempts - try again in a minute');
      expireDue(); let hit, m; for (const r of R) if (r.m === req.method && (m = p.match(r.re))) { hit = r; break; }
      if (!hit) throw E(404, 'Not found');
      let u = null;
      if (hit.roles) {
        const tok = (req.headers.authorization || '').replace(/^Bearer /, '') || (p === '/api/events' ? url.searchParams.get('token') : ''), pl = verify(tok, secret);
        u = pl && one('SELECT * FROM users WHERE id=?', pl.id); if (!u || !u.active) throw E(401, 'Authentication required');
        if (!hit.roles.includes('*') && !hit.roles.includes(u.role)) throw E(403, 'Your role is not allowed to perform this action');
      }
      let b = {}; if (req.method === 'POST' || req.method === 'PUT') {
        const ct = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
        if (ct === 'image/jpeg' || ct === 'image/png') {   // real file upload: raw image bytes
          if (!/\/deliver$/.test(p)) throw E(415, 'Unsupported media type'); const ch = []; let n = 0; for await (const c of req) { n += c.length; if (n > 10e6) throw E(413, 'Photo larger than 2 MB'); if (n <= 2 * 1024 * 1024) ch.push(c); }
          if (n > 2 * 1024 * 1024) throw E(413, 'Photo larger than 2 MB'); b = { _raw: Buffer.concat(ch) };
        } else { let s = '', n = 0; for await (const c of req) { n += c.length; if (n > 4e6) throw E(413, 'Request too large'); s += c; } try { b = s ? JSON.parse(s) : {}; } catch { throw E(400, 'Invalid JSON'); } }
      }
      const out = await hit.fn({ u, b, p: m.slice(1), url, req, res }); if (res.headersSent || res.writableEnded) return;
      const code = out && out.code || 200; if (out && out.code) delete out.code; send(res, code, out);
    } catch (e) { if (res.headersSent) return res.end(); if (e.status) return send(res, e.status, { error: e.message }); console.error('Unhandled error:', e.message); send(res, 500, { error: 'Internal server error' }); }
  });
  const timer = setInterval(expireDue, 30000); timer.unref(); srv.on('close', () => { clearInterval(timer); db.close(); });
  srv.db = db; return srv;
}
module.exports = { createApp };
if (require.main === module) { const port = process.env.PORT || 3000; createApp().listen(port, () => console.log(`SharePlate AI running at http://localhost:${port}`)); }
