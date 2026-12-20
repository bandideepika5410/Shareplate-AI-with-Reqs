// SQLite persistence (node:sqlite, built into Node 22). Schema + deterministic demo seed.
const { DatabaseSync } = require('node:sqlite'), fs = require('fs'), path = require('path');
const { hashPw } = require('./lib/util');
const SCHEMA = `
PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, pw TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN('donor','ngo','volunteer','admin')), name TEXT NOT NULL, phone TEXT, address TEXT, lat REAL, lng REAL, diet TEXT DEFAULT 'any', capacity INTEGER DEFAULT 100, active INTEGER DEFAULT 1, created_at INTEGER);
CREATE TABLE IF NOT EXISTS donations(id INTEGER PRIMARY KEY, donor_id INTEGER NOT NULL REFERENCES users(id), name TEXT NOT NULL, qty INTEGER NOT NULL CHECK(qty>0), kind TEXT NOT NULL, diet TEXT NOT NULL, address TEXT, lat REAL NOT NULL, lng REAL NOT NULL, description TEXT, expires_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'listed', ngo_id INTEGER, volunteer_id INTEGER, otp_hash TEXT, otp_salt TEXT, otp_tries INTEGER DEFAULT 0, photo TEXT, created_at INTEGER NOT NULL, claimed_at INTEGER, picked_at INTEGER, delivered_at INTEGER, seeded INTEGER DEFAULT 0);
CREATE INDEX IF NOT EXISTS ix_don_status ON donations(status);
CREATE INDEX IF NOT EXISTS ix_don_donor ON donations(donor_id, created_at);
CREATE TABLE IF NOT EXISTS status_history(id INTEGER PRIMARY KEY, donation_id INTEGER NOT NULL, status TEXT NOT NULL, at INTEGER NOT NULL, user_id INTEGER, note TEXT);
CREATE TABLE IF NOT EXISTS needs(id INTEGER PRIMARY KEY, ngo_id INTEGER NOT NULL, category TEXT NOT NULL, qty INTEGER NOT NULL, diet TEXT NOT NULL, urgency TEXT NOT NULL, needed_by INTEGER NOT NULL, active INTEGER DEFAULT 1, created_at INTEGER);
CREATE TABLE IF NOT EXISTS audit_log(id INTEGER PRIMARY KEY, user_id INTEGER, role TEXT, action TEXT NOT NULL, record_id TEXT, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS notifications(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, donation_id INTEGER, msg TEXT, at INTEGER NOT NULL, read INTEGER DEFAULT 0);`;
const rng = a => () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
function seed(db) {
  const t = Date.now(), u = db.prepare('INSERT INTO users(username,pw,role,name,phone,address,lat,lng,diet,capacity,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)');
  [['canteen', 'donor', 'Main Canteen', '+91 90000 00001', 17.44, 78.3489, 'any', 0], ['hostel', 'donor', 'Hostel Mess', '+91 90000 00006', 17.452, 78.362, 'any', 0],
   ['asha', 'ngo', 'Asha Seva Trust', '+91 90000 00002', 17.448, 78.355, 'any', 150], ['annapurna', 'ngo', 'Annapurna Foundation', '+91 90000 00003', 17.47, 78.375, 'veg', 200],
   ['bright', 'ngo', 'Bright Future Orphanage', '+91 90000 00004', 17.42, 78.33, 'any', 120], ['vol1', 'volunteer', 'Ravi (Volunteer)', '+91 90000 00005', 17.445, 78.352, 'any', 0],
   ['vol2', 'volunteer', 'Sita (Volunteer)', '+91 90000 00007', 17.43, 78.34, 'any', 0], ['admin', 'admin', 'Admin', null, null, null, 'any', 0]]
    .forEach(x => u.run(x[0], hashPw('demo123'), x[1], x[2], x[3], x[2], x[4], x[5], x[6], x[7], t));   // address = place name (coordinates stay internal)
  // 90 days of historical delivered donations for the canteen (weekday pattern + noise, fixed seed) -> input for the ML model. Flagged seeded=1.
  const r = rng(7), base = [12, 45, 45, 45, 45, 55, 30], d0 = Date.UTC(new Date(t).getUTCFullYear(), new Date(t).getUTCMonth(), new Date(t).getUTCDate());
  const ins = db.prepare("INSERT INTO donations(donor_id,name,qty,kind,diet,address,lat,lng,description,expires_at,status,ngo_id,volunteer_id,created_at,claimed_at,picked_at,delivered_at,seeded) VALUES(1,'Canteen surplus',?,'cooked','any','Main Canteen',17.44,78.3489,'historical seed',?,'delivered',?,6,?,?,?,?,1)");
  for (let i = 90; i >= 1; i--) { const day = d0 - i * 864e5, c = day + 12 * 36e5, q = Math.max(5, Math.round(base[new Date(day).getUTCDay()] + (r() - .5) * 16)); ins.run(q, c + 4 * 36e5, 3 + i % 3, c, c + 6e4, c + 9e5, c + 36e5 * 2); }
  const n = db.prepare('INSERT INTO needs(ngo_id,category,qty,diet,urgency,needed_by,created_at) VALUES(?,?,?,?,?,?,?)');
  n.run(3, 'cooked', 60, 'any', 'high', t + 864e5, t); n.run(5, 'bakery', 40, 'veg', 'medium', t + 2 * 864e5, t);
}
function openDb(file = 'data/shareplate.db') {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new DatabaseSync(file); db.exec(SCHEMA);
  const cols = db.prepare('PRAGMA table_info(donations)').all().map(c => c.name);   // migration for databases created by v2.0
  for (const [n, t] of [['photo_sha256', 'TEXT'], ['photo_size', 'INTEGER']]) if (!cols.includes(n)) db.exec(`ALTER TABLE donations ADD COLUMN ${n} ${t}`);
  const ucols = db.prepare('PRAGMA table_info(users)').all().map(c => c.name);   // migration for databases created before v2.2 (human-readable location)
  if (!ucols.includes('address')) { db.exec('ALTER TABLE users ADD COLUMN address TEXT'); db.exec("UPDATE users SET address=name WHERE address IS NULL AND lat IS NOT NULL"); }
  if (!db.prepare('SELECT COUNT(*) c FROM users').get().c) seed(db);
  return db;
}
module.exports = { openDb };
