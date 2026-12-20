const crypto = require('crypto'), fs = require('fs');
const rad = x => x * Math.PI / 180;
const km = (a, b) => { const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2; return 12742 * Math.asin(Math.sqrt(h)); };
// Passwords: scrypt (memory-hard, per-user salt)
const hashPw = pw => { const s = crypto.randomBytes(16).toString('hex'); return `scrypt$${s}$${crypto.scryptSync(pw, s, 64).toString('hex')}`; };
const checkPw = (pw, h) => { const [a, s, k] = String(h).split('$'); if (a !== 'scrypt') return false; const d = crypto.scryptSync(pw, s, 64), kb = Buffer.from(k, 'hex'); return d.length === kb.length && crypto.timingSafeEqual(d, kb); };
// JWT (HS256)
const b64 = x => Buffer.from(x).toString('base64url');
const sign = (p, secret, ttl = 8 * 3600) => { const h = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' })), b = b64(JSON.stringify({ ...p, exp: Math.floor(Date.now() / 1000) + ttl })); return `${h}.${b}.${crypto.createHmac('sha256', secret).update(h + '.' + b).digest('base64url')}`; };
const verify = (t, secret) => { try { const [h, b, s] = String(t).split('.'), e = crypto.createHmac('sha256', secret).update(h + '.' + b).digest(), g = Buffer.from(s, 'base64url'); if (g.length !== e.length || !crypto.timingSafeEqual(g, e)) return null; const p = JSON.parse(Buffer.from(b, 'base64url')); return p.exp > Date.now() / 1000 ? p : null; } catch { return null; } };
// Input validation. schema: {field:{t:'str'|'num'|'int'|'date', req, min, max, in:[...]}}
function validate(o, schema) {
  const out = {}, err = []; o = o && typeof o === 'object' ? o : {};
  for (const [k, r] of Object.entries(schema)) {
    let v = o[k];
    if (v === undefined || v === null || v === '') { if (r.req) err.push(`${k} is required`); continue; }
    if (r.t === 'str') { if (typeof v !== 'string' || v.trim().length < (r.min || 1) || v.length > (r.max || 200)) { err.push(`${k} is invalid`); continue; } v = v.trim(); }
    else if (r.t === 'num' || r.t === 'int') { v = Number(v); if (!Number.isFinite(v) || (r.t === 'int' && !Number.isInteger(v)) || v < (r.min ?? -1e9) || v > (r.max ?? 1e9)) { err.push(`${k} is invalid`); continue; } }
    else if (r.t === 'date') { const t = typeof v === 'number' ? v : Date.parse(v); if (!Number.isFinite(t)) { err.push(`${k} must be a date`); continue; } v = t; }
    if (r.in && !r.in.includes(v)) { err.push(`${k} must be one of: ${r.in.join(', ')}`); continue; }
    out[k] = v;
  }
  return { ok: !err.length, err, v: out };
}
// Sliding-window rate limiter: returns true while under the limit
const limiter = (max, win) => { const m = new Map(); return k => { const n = Date.now(), a = (m.get(k) || []).filter(t => n - t < win); a.push(n); m.set(k, a); if (m.size > 5000) for (const [x, v] of m) if (!v.some(t => n - t < win)) m.delete(x); return a.length <= max; }; };
const loadEnv = f => { try { for (const l of fs.readFileSync(f, 'utf8').split(/\r?\n/)) { const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/); if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, ''); } } catch { } };
module.exports = { km, hashPw, checkPw, sign, verify, validate, limiter, loadEnv };
