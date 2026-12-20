const { createApp } = require('../server');
exports.PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
exports.start = async (o = {}) => {
  const app = createApp({ dbFile: ':memory:', uploadDir: require('os').tmpdir() + '/sp-test-uploads', rateMax: 100000, loginMax: 100000, secret: 'test-secret', ...o });
  await new Promise(r => app.listen(0, r)); const base = `http://127.0.0.1:${app.address().port}`;
  const api = async (method, path, token, body) => { const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body && method !== 'GET' ? JSON.stringify(body) : undefined });
    const ct = r.headers.get('content-type') || ''; return { status: r.status, body: ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()), text: null }; };
  const login = async u => (await api('POST', '/api/login', null, { username: u, password: 'demo123' })).body.token;
  const food = (o = {}) => ({ name: 'Veg meals', qty: 40, kind: 'cooked', diet: 'veg', address: 'Main Canteen', expires_at: Date.now() + 3 * 36e5, ...o });
  return { app, base, api, login, food, stop: () => new Promise(r => { app.closeAllConnections && app.closeAllConnections(); app.close(r); }) };
};
