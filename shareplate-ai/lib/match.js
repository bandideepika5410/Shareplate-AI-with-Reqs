// R2 weighted matching (max 100): distance 30 + capacity 20 + dietary 20 + safe-time 15 + NGO need 15.
// v2.2: dietary type is NO LONGER a visibility filter. Every active donation within 5 km is VISIBLE to the NGO;
// a dietary mismatch only lowers the score (diet part = 0) and produces a warning. Hard limits that still apply to CLAIMING:
// not enough safe time, no remaining capacity. Outside 5 km the donation is neither visible nor claimable.
const { km } = require('./util');
const SPEED = 30, RANGE = 5, W = { dist: 30, cap: 20, diet: 20, time: 15, need: 15 };
const SAFE_MAX_H = { cooked: 6, bakery: 24, produce: 48, packaged: 168 }; // longest safe window accepted per food type
const URG = { high: 1, medium: .8, low: .6 };
const dietOk = (ngoDiet, d) => !(ngoDiet === 'veg' && d === 'nonveg');
// Dietary compatibility as a recommendation / warning (never hides a donation)
const dietInfo = (ngoDiet, d) => dietOk(ngoDiet, d)
  ? { compatible: true, level: 'ok', message: ngoDiet === 'veg' ? 'Matches your vegetarian-only preference' : 'Compatible with your dietary preference' }
  : { compatible: false, level: 'warning', message: 'Non-vegetarian food - your organisation is registered as vegetarian only. Claim only if you can handle it appropriately.' };
const needOk = (n, d) => n.category === d.kind && (n.diet === 'any' || n.diet === d.diet || (n.diet === 'veg' && d.diet === 'vegan'));
function score(ngo, d, ctx = {}, now = Date.now()) {
  const dist = km(ngo, d), eta = Math.round(dist / SPEED * 60) + 5, left = (d.expires_at - now) / 60000, rem = (ngo.capacity || 0) - (ctx.load || 0), diet = dietInfo(ngo.diet, d.diet);
  const base = { km: +dist.toFixed(2), eta, pct: 0, ok: false, visible: dist <= RANGE, diet, parts: {} };
  if (dist > RANGE) return { ...base, reason: 'outside 5 km radius' };
  if (left <= eta) return { ...base, reason: 'not enough safe time left' };
  if (rem <= 0) return { ...base, reason: 'no remaining capacity' };
  const ns = (ctx.needs || []).filter(n => needOk(n, d) && n.needed_by >= now - 864e5);
  const nb = ns.length ? Math.max(...ns.map(n => URG[n.urgency] * Math.min(1, n.qty / d.qty))) : 0;
  const parts = { dist: W.dist * Math.max(0, 1 - dist / RANGE), cap: W.cap * Math.min(1, rem / d.qty), diet: diet.compatible ? W.diet : 0, time: W.time * Math.min(1, (left - eta) / 60), need: W.need * nb };
  return { ...base, ok: true, pct: Math.round(Object.values(parts).reduce((a, b) => a + b, 0)), parts: Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, +v.toFixed(1)])) };
}
module.exports = { score, dietInfo, SAFE_MAX_H, RANGE, W };
