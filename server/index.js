const express = require('express'), bcrypt = require('bcryptjs'), path = require('path');
const { randomUUID } = require('crypto');
const { load, save } = require('./db');
const { sign, guard } = require('./auth');
let data;
const app = express(), user = guard(() => data), admin = guard(() => data, true);
const wrap = f => (req, res, next) => Promise.resolve(f(req, res, next)).catch(next);
app.set('trust proxy', 1);
app.use(express.json({ limit: '20kb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

const hits = new Map();
setInterval(() => hits.clear(), 15 * 60e3);
const limit = (req, res, next) => {
  const n = (hits.get(req.ip) || 0) + 1; hits.set(req.ip, n);
  n > 30 ? res.status(429).json({ error: 'Trop d’essais. Réessayez plus tard.' }) : next();
};
const pub = u => ({ email: u.email, role: u.role, favorites: u.favorites, history: u.history });
const make = async (email, password, role = 'user') => ({ id: randomUUID(), email, role,
  hash: await bcrypt.hash(password, 10), favorites: [], history: [] });

app.post('/api/register', limit, wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase(), pw = String(req.body.password || '');
  if (!/^\S+@\S+\.\S+$/.test(email) || pw.length < 8) return res.status(400).json({ error: 'E-mail valide et mot de passe de 8 caractères minimum.' });
  if (data.users.some(u => u.email === email)) return res.status(409).json({ error: 'Ce compte existe déjà.' });
  const u = await make(email, pw); data.users.push(u); await save();
  res.json({ token: sign(u), user: pub(u) });
}));
app.post('/api/login', limit, wrap(async (req, res) => {
  const u = data.users.find(x => x.email === String(req.body.email || '').trim().toLowerCase());
  if (!u || !await bcrypt.compare(String(req.body.password || ''), u.hash)) return res.status(401).json({ error: 'Identifiants incorrects.' });
  res.json({ token: sign(u), user: pub(u) });
}));
app.get('/api/me', user, (req, res) => res.json(pub(req.user)));
app.put('/api/me', user, wrap(async (req, res) => {
  for (const k of ['favorites', 'history'])
    if (Array.isArray(req.body[k])) req.user[k] = req.body[k].slice(0, 100).map(String);
  await save(); res.json(pub(req.user));
}));

app.get('/api/channels', (req, res) => res.json(data.channels.filter(c => c.active)));
app.post('/api/channels/:id/view', wrap(async (req, res) => {
  const c = data.channels.find(x => x.id === req.params.id);
  if (c) { c.views++; await save(); }
  res.sendStatus(204);
}));

// Vérification des flux
async function check(c) {
  try {
    const r = await fetch(c.url, { signal: AbortSignal.timeout(8000), headers: { Origin: 'https://example.com' } });
    const ok = r.ok && r.headers.get('access-control-allow-origin') && (await r.text()).startsWith('#EXTM3U');
    c.status = ok ? 'ok' : 'down';
  } catch { c.status = 'down'; }
  c.checkedAt = Date.now();
}
async function checkAll() {
  for (const c of data.channels.filter(x => x.active)) await check(c);
  await save();
}

// Administration
app.get('/api/admin/channels', admin, (req, res) => res.json(data.channels));
const clean = b => {
  const o = {};
  for (const k of ['name', 'country', 'continent', 'category', 'url', 'logo'])
    if (typeof b[k] === 'string') o[k] = b[k].trim().slice(0, 500);
  if (typeof b.active === 'boolean') o.active = b.active;
  return o;
};
const https = s => !s || s.startsWith('https://');
app.post('/api/admin/channels', admin, wrap(async (req, res) => {
  const c = clean(req.body);
  if (!c.name || !c.url || !https(c.url) || !https(c.logo)) return res.status(400).json({ error: 'Nom et lien https obligatoires.' });
  data.channels.push({ id: randomUUID(), logo: '', active: true, status: 'unknown', views: 0, createdAt: Date.now(), ...c });
  await save(); res.sendStatus(201);
}));
app.put('/api/admin/channels/:id', admin, wrap(async (req, res) => {
  const c = data.channels.find(x => x.id === req.params.id), o = clean(req.body);
  if (!c) return res.sendStatus(404);
  if (!https(o.url) || !https(o.logo)) return res.status(400).json({ error: 'Liens https seulement.' });
  if (o.url && o.url !== c.url) c.status = 'unknown';
  Object.assign(c, o); await save(); res.sendStatus(204);
}));
app.delete('/api/admin/channels/:id', admin, wrap(async (req, res) => {
  data.channels = data.channels.filter(x => x.id !== req.params.id);
  await save(); res.sendStatus(204);
}));
app.post('/api/admin/channels/:id/check', admin, wrap(async (req, res) => {
  const c = data.channels.find(x => x.id === req.params.id);
  if (!c) return res.sendStatus(404);
  await check(c); await save(); res.json({ status: c.status });
}));
app.get('/api/admin/users', admin, (req, res) => res.json(data.users.map(u => ({ id: u.id, email: u.email, role: u.role }))));
app.delete('/api/admin/users/:id', admin, wrap(async (req, res) => {
  data.users = data.users.filter(u => u.id !== req.params.id || u.role === 'admin');
  await save(); res.sendStatus(204);
}));
app.use((err, req, res, next) => { console.error(err); res.status(err.status || 500).json({ error: 'Erreur du serveur.' }); });

(async () => {
  if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET manquant');
  data = await load();
  const email = process.env.ADMIN_EMAIL?.toLowerCase(), pw = process.env.ADMIN_PASSWORD;
  if (email && pw && !data.users.some(u => u.role === 'admin')) {
    data.users = data.users.filter(u => u.email !== email);
    data.users.push(await make(email, pw, 'admin')); await save();
  }
  const run = () => checkAll().catch(console.error);
  run(); setInterval(run, 10 * 60e3);
  app.listen(process.env.PORT || 3000, () => console.log('WORLD TV démarré'));
})();
