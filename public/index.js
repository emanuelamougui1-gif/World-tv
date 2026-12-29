const express = require('express'), bcrypt = require('bcryptjs'), path = require('path');
const { randomUUID } = require('crypto');
const { load, save } = require('./db');
const { sign, guard } = require('./auth');
let data;
const app = express(), user = guard(() => data), admin = guard(() => data, true);
const wrap = f => (req, res, next) => Promise.resolve(f(req, res, next)).catch(next);
app.set('trust proxy', 1);
app.use('/api/admin/playlists', express.json({ limit: '600kb' }));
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

app.get('/api/channels', (req, res) => res.json(data.channels.filter(c => c.active).map(({ proof, ...c }) => c)));
app.post('/api/channels/:id/view', wrap(async (req, res) => {
  const c = data.channels.find(x => x.id === req.params.id);
  if (c) { c.views++; await save(); }
  res.sendStatus(204);
}));

const isHttp = s => typeof s === 'string' && /^https?:\/\//i.test(s);
const validUrl = s => !s || isHttp(s);

// Vérification des flux : playlist HLS (+ premier segment) ou flux média HTTP/HTTPS
const get = url => fetch(url, { signal: AbortSignal.timeout(10000), headers: { Origin: 'https://example.com' } });
async function check(c) {
  if (!c.url) { c.status = 'unknown'; c.checkedAt = Date.now(); return; }
  c.status = 'down';
  try {
    let url = c.url;
    for (let depth = 0; depth < 3; depth++) {
      const r = await get(url);
      if (!r.ok) break;
      const ct = (r.headers.get('content-type') || '').toLowerCase();
      const isPlaylist = ct.includes('mpegurl') || ct.includes('text') || /\.m3u8?(\?|#|$)/i.test(url);
      if (!isPlaylist) {
        c.status = 'ok';
        await r.body?.cancel();
        break;
      }
      if (!r.headers.get('access-control-allow-origin')) {
        await r.body?.cancel();
        break;
      }
      const text = (await r.text()).replace(/^\uFEFF/, '').trimStart();
      const next = text.split('\n').map(l => l.trim()).find(l => l && !l.startsWith('#'));
      if (!text.startsWith('#EXTM3U') || !next) break;
      url = new URL(next, r.url || url).href;
      if (text.includes('#EXTINF')) {
        const seg = await get(url);
        if (seg.ok) c.status = 'ok';
        await seg.body?.cancel();
        break;
      }
    }
  } catch {}
  c.checkedAt = Date.now();
}
async function checkAll() {
  for (const c of data.channels.filter(x => x.active)) await check(c);
  await save();
}

// Synchronisation IPTV-org, limitée aux chaînes autorisées (variable IPTV_AUTORISEES)
const CONTINENTS = {
  Afrique: 'dz ao bj bw bf bi cm cv cf td km cg cd ci dj eg gq er sz et ga gm gh gn gw ke ls lr ly mg mw ml mr mu ma mz na ne ng rw st sn sc sl so za ss sd tz tg tn ug zm zw',
  Europe: 'al ad at by be ba bg hr cy cz dk ee fi fr de gr hu is ie it lv li lt lu mt md mc me nl mk no pl pt ro ru sm rs sk si es se ch ua uk va xk',
  'Amérique': 'ag ar bs bb bz bo br ca cl co cr cu dm do ec sv gd gt gy ht hn jm mx ni pa py pe kn lc vc sr tt us uy ve pr',
  Asie: 'af am az bd bt bn kh cn ge in id jp kz kg la my mv mn mm np kp pk ph sg kr lk tw tj th tl tm uz vn hk mo',
  'Moyen-Orient': 'bh ir iq il jo kw lb om ps qa sa sy tr ae ye',
  'Océanie': 'au fj ki mh fm nr nz pw pg ws sb to tv vu'
};
const CATEGORIES = { news: 'Actualités', sports: 'Sports', movies: 'Films et divertissement', entertainment: 'Films et divertissement',
  series: 'Films et divertissement', music: 'Musique', documentary: 'Documentaires', kids: 'Enfants', animation: 'Enfants', religious: 'Religion' };
const regions = new Intl.DisplayNames(['fr'], { type: 'region' });
const allowed = () => (process.env.IPTV_AUTORISEES || '').split(',').map(x => x.trim()).filter(Boolean);
const codeOf = id => id.split('@')[0].split('.').pop().toLowerCase();

function parseM3U(text) {
  const out = [];
  let item = null;
  for (const line of text.replace(/^\uFEFF/, '').split('\n').map(l => l.trim())) {
    if (line.startsWith('#EXTINF')) {
      const attr = k => {
        const m = line.match(new RegExp(k + '=(?:"([^"]*)"|\'([^\']*)\')', 'i'));
        return m ? (m[1] ?? m[2] ?? '') : '';
      };
      item = { tvgId: attr('tvg-id'), logo: attr('tvg-logo'), group: attr('group-title'),
        name: line.replace(/^(?:[^",]|"[^"]*")*,/, '').trim(), restricted: /http-(referrer|user-agent)=/i.test(line) };
    } else if (item && line.startsWith('#EXTGRP:') && !item.group) {
      item.group = line.slice(8).trim();
    } else if (item && /^#EXTVLCOPT:http-/i.test(line)) {
      item.restricted = true;
    } else if (item && line && !line.startsWith('#')) {
      out.push({ ...item, url: line });
      item = null;
    }
  }
  return out;
}

let syncing = false;
async function syncIPTV() {
  if (syncing) return data.syncStats || null;
  syncing = true;
  const stats = { startedAt: Date.now(), found: 0, added: 0, updated: 0, duplicates: 0, skipped: 0, deactivated: 0, errors: [] };
  try {
    const list = allowed(), isAllowed = id => list.includes(id) || list.includes(id.split('@')[0]);
    const entries = [];
    for (const code of new Set(list.map(codeOf))) {
      try {
        if (!/^[a-z]{2}$/.test(code)) throw new Error('identifiant invalide');
        const r = await fetch(`https://iptv-org.github.io/iptv/countries/${code}.m3u`, { signal: AbortSignal.timeout(20000) });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        entries.push(...parseM3U(await r.text()).filter(e => isAllowed(e.tvgId)));
      } catch (e) { stats.errors.push(`${code} : ${e.message}`); }
    }
    stats.found = entries.length;
    data.ignored ||= [];
    for (const e of entries) {
      if (!isHttp(e.url) || e.restricted || data.ignored.includes(e.tvgId)) { stats.skipped++; continue; }
      const old = data.channels.find(c => c.tvgId === e.tvgId || c.url === e.url);
      if (old) {
        if (old.source === 'iptv-org' && old.tvgId === e.tvgId && old.url === old.sourceUrl && old.url !== e.url) {
          Object.assign(old, { url: e.url, sourceUrl: e.url, status: 'unknown', active: false });
          stats.updated++;
        } else stats.duplicates++;
        continue;
      }
      const code = codeOf(e.tvgId), iso = code === 'uk' ? 'GB' : code.toUpperCase();
      data.channels.push({ id: randomUUID(), tvgId: e.tvgId, source: 'iptv-org', sourceUrl: e.url, countryCode: iso,
        name: e.name.slice(0, 200), url: e.url, logo: isHttp(e.logo) ? e.logo : '',
        country: regions.of(iso), continent: Object.keys(CONTINENTS).find(k => CONTINENTS[k].split(' ').includes(code)) || '',
        category: CATEGORIES[e.group.split(';')[0].toLowerCase()] || 'Culture',
        active: false, status: 'unknown', views: 0, createdAt: Date.now() });
      stats.added++;
    }
    for (const c of data.channels)
      if (c.source === 'iptv-org' && c.active && !isAllowed(c.tvgId)) { c.active = false; stats.deactivated++; }
    stats.finishedAt = Date.now();
    data.syncStats = stats;
    await save();
    return stats;
  } finally { syncing = false; }
}

// Administration
app.post('/api/admin/iptv/sync', admin, wrap(async (req, res) => {
  if (syncing) return res.status(409).json({ error: 'Synchronisation déjà en cours.' });
  res.json(await syncIPTV());
}));
app.get('/api/admin/iptv/stats', admin, (req, res) => res.json({ syncing, authorized: allowed(), last: data.syncStats || null,
  imported: data.channels.filter(c => c.source === 'iptv-org').length }));

// Catalogue IPTV-org : conserve les liens HTTP/HTTPS compatibles pour les chaînes retenues
let catalogue = { at: 0, list: [] };
async function loadCatalogue() {
  if (Date.now() - catalogue.at < 24 * 3600e3) return catalogue.list;
  const r = await fetch('https://iptv-org.github.io/iptv/index.m3u', { signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error('Catalogue inaccessible : HTTP ' + r.status);
  const seen = new Map();
  for (const e of parseM3U(await r.text())) {
    if (!e.tvgId || !isHttp(e.url) || e.restricted) continue;
    const prev = seen.get(e.tvgId);
    if (!prev || (e.url.startsWith('https://') && !prev.url.startsWith('https://')))
      seen.set(e.tvgId, { tvgId: e.tvgId, name: e.name.slice(0, 200), group: e.group, url: e.url, logo: isHttp(e.logo) ? e.logo : '' });
  }
  catalogue = { at: Date.now(), list: [...seen.values()] };
  return catalogue.list;
}
app.get('/api/admin/catalogue', admin, wrap(async (req, res) => {
  const q = String(req.query.q || '').toLowerCase(), list = await loadCatalogue();
  const found = list.filter(e => q.length === 2 ? codeOf(e.tvgId) === q : e.name.toLowerCase().includes(q));
  res.json({ total: list.length, found: found.length, items: found.slice(0, 50) });
}));
app.post('/api/admin/catalogue', admin, wrap(async (req, res) => {
  const e = (await loadCatalogue()).find(x => x.tvgId === req.body.tvgId);
  if (!e) return res.status(404).json({ error: 'Chaîne introuvable.' });
  if (data.channels.some(c => c.tvgId === e.tvgId || c.url === e.url)) return res.status(409).json({ error: 'Déjà dans votre liste.' });
  const code = codeOf(e.tvgId), continent = Object.keys(CONTINENTS).find(k => CONTINENTS[k].split(' ').includes(code)) || '';
  data.channels.push({ id: randomUUID(), tvgId: e.tvgId, source: 'm3u', url: e.url, name: e.name, logo: e.logo,
    country: continent ? regions.of(code === 'uk' ? 'GB' : code.toUpperCase()) : 'Non précisé', continent,
    category: CATEGORIES[e.group.split(';')[0].toLowerCase()] || 'Culture', active: false, status: 'unknown', views: 0, createdAt: Date.now() });
  await save(); res.sendStatus(201);
}));

// Playlists M3U / M3U8 : import direct sans exiger d'e-mail par chaîne
const MAX_PAR_PLAYLIST = 200;
app.get('/api/admin/playlists', admin, (req, res) => res.json(data.playlists || []));
app.post('/api/admin/playlists', admin, wrap(async (req, res) => {
  const fail = m => res.status(400).json({ error: m });
  const name = String(req.body.name || '').trim().slice(0, 80), url = String(req.body.url || '').trim();
  const active = req.body.active !== false;
  let text = String(req.body.content || '');
  if (!name) return fail('Donnez un nom à la playlist.');
  if (/iptv-org/i.test(url)) return fail('Le catalogue public IPTV-org n’est pas accepté : les droits ne sont pas établis.');
  if (url) {
    if (!isHttp(url)) return fail('Lien http ou https obligatoire.');
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(20000) });
      if (!r.ok) return fail('Lien inaccessible : HTTP ' + r.status);
      text = await r.text();
    } catch { return fail('Lien inaccessible ou trop lent.'); }
  }
  text = text.replace(/^\uFEFF/, '');
  if (text.length > 500000 || !text.trimStart().startsWith('#EXTM3U')) return fail('Fichier M3U invalide ou trop gros.');
  const entries = parseM3U(text);
  if (entries.length > MAX_PAR_PLAYLIST) return fail(`Maximum ${MAX_PAR_PLAYLIST} chaînes par playlist.`);
  const playlist = { id: randomUUID(), name, createdAt: Date.now() }, stats = { added: 0, duplicates: 0, skipped: 0 };
  for (const e of entries) {
    if (!isHttp(e.url) || e.restricted) { stats.skipped++; continue; }
    if (data.channels.some(c => c.url === e.url || (e.tvgId && c.tvgId === e.tvgId))) { stats.duplicates++; continue; }
    const code = e.tvgId ? codeOf(e.tvgId) : '';
    const continent = Object.keys(CONTINENTS).find(k => CONTINENTS[k].split(' ').includes(code)) || '';
    data.channels.push({ id: randomUUID(), tvgId: e.tvgId, source: 'm3u', playlistId: playlist.id,
      name: e.name.slice(0, 200) || 'Sans nom', url: e.url, logo: isHttp(e.logo) ? e.logo : '',
      country: continent ? regions.of(code === 'uk' ? 'GB' : code.toUpperCase()) : 'Non précisé', continent,
      category: CATEGORIES[e.group.split(';')[0].toLowerCase()] || 'Culture',
      active, status: 'unknown', views: 0, createdAt: Date.now() });
    stats.added++;
  }
  (data.playlists ||= []).push(playlist);
  await save(); res.json(stats);
}));
app.delete('/api/admin/playlists/:id', admin, wrap(async (req, res) => {
  data.playlists = (data.playlists || []).filter(p => p.id !== req.params.id);
  data.channels = data.channels.filter(c => c.playlistId !== req.params.id);
  await save(); res.sendStatus(204);
}));

app.get('/api/admin/channels', admin, (req, res) => res.json(data.channels));
const clean = b => {
  const o = {};
  for (const k of ['name', 'country', 'continent', 'category', 'url', 'logo', 'proof'])
    if (typeof b[k] === 'string') o[k] = b[k].trim().slice(0, 500);
  if (typeof b.active === 'boolean') o.active = b.active;
  if (typeof b.refused === 'boolean') o.refused = b.refused;
  return o;
};
app.post('/api/admin/channels', admin, wrap(async (req, res) => {
  const c = clean(req.body);
  if (!c.name || !c.url || !validUrl(c.url) || !validUrl(c.logo)) return res.status(400).json({ error: 'Nom et lien http/https obligatoires.' });
  data.channels.push({ id: randomUUID(), logo: '', active: true, status: 'unknown', views: 0, createdAt: Date.now(), ...c });
  await save(); res.sendStatus(201);
}));
app.put('/api/admin/channels/:id', admin, wrap(async (req, res) => {
  const c = data.channels.find(x => x.id === req.params.id), o = clean(req.body);
  if (!c) return res.sendStatus(404);
  if (!validUrl(o.url) || !validUrl(o.logo)) return res.status(400).json({ error: 'Liens http ou https seulement.' });
  if (o.url && o.url !== c.url) c.status = 'unknown';
  if (o.refused) Object.assign(o, { active: false });
  if (o.active === true) {
    if (!(o.url ?? c.url)) return res.status(400).json({ error: 'Publication impossible : lien de flux manquant. Cliquez sur "Modifier" pour ajouter une URL.' });
    if (o.refused ?? c.refused) return res.status(400).json({ error: 'Publication impossible : chaîne refusée. Cliquez d’abord sur "Réexaminer".' });
  }
  Object.assign(c, o); await save(); res.sendStatus(204);
}));
app.delete('/api/admin/channels/:id', admin, wrap(async (req, res) => {
  const gone = data.channels.find(x => x.id === req.params.id);
  if (gone?.tvgId) data.ignored = [...new Set([...(data.ignored || []), gone.tvgId])];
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
  const sync = () => syncIPTV().catch(console.error);
  sync(); setInterval(sync, 24 * 3600e3);
  app.listen(process.env.PORT || 3000, () => console.log('WORLD TV démarré'));
})();
