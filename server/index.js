const express = require('express'), bcrypt = require('bcryptjs'), path = require('path');
const { randomUUID } = require('crypto');
const { load, save } = require('./db');
const { sign, guard } = require('./auth');
let data;
const app = express(), user = guard(() => data), admin = guard(() => data, true);
const wrap = f => (req, res, next) => Promise.resolve(f(req, res, next)).catch(next);
app.set('trust proxy', 1);
app.use('/api/admin/playlists', express.json({ limit: '5mb' }));
app.use(express.json({ limit: '50kb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

let saveTimer = null;
function scheduleSave(delay = 15000) {
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; save().catch(console.error); }, delay);
}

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

const isHttp = s => {
  if (typeof s !== 'string' || !/^https?:\/\//i.test(s)) return false;
  try { const u = new URL(s); return u.protocol === 'http:' || u.protocol === 'https:'; } catch { return false; }
};
const validUrl = s => !s || isHttp(s);
const safeHost = s => { try { return new URL(s).hostname.toLowerCase(); } catch { return ''; } };
const parseEnvList = v => String(v || '').split(/[,;\n\r]+/).map(x => x.trim()).filter(Boolean);
const isIptvOrgUrl = url => /(^|\.)iptv-org\.github\.io$/i.test(safeHost(url)) || /iptv-org/i.test(String(url || ''));
const plain = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const stripProof = ({ proof, ...c }) => c;
const pubChannels = () => data.channels.filter(c => c.active && !c.refused);

// Endpoints publics rapides et paginés
app.get('/api/channels/home', (req, res) => {
  const list = pubChannels();
  const countries = [...new Set(list.map(c => c.country).filter(Boolean))].sort();
  if (!list.length) return res.json({ total: 0, countries, star: null, shelves: [] });

  let star = list[0];
  for (const c of list) {
    if (((c.status === 'ok') - (star.status === 'ok')) > 0 || (c.status === star.status && c.views > star.views)) star = c;
  }
  const byCat = new Map();
  for (const c of list) {
    const cat = c.category || 'Culture';
    let arr = byCat.get(cat);
    if (!arr) { arr = []; byCat.set(cat, arr); }
    arr.push(c);
  }
  const order = ['Actualités','Sports','Films et divertissement','Musique','Documentaires','Enfants','Culture','Religion'];
  const cats = [...new Set([...order, ...byCat.keys()])];
  const shelves = [];
  for (const cat of cats) {
    const arr = byCat.get(cat);
    if (!arr?.length) continue;
    arr.sort((a, b) => (b.status === 'ok') - (a.status === 'ok') || b.views - a.views);
    shelves.push({ category: cat, total: arr.length, items: arr.slice(0, 24).map(stripProof) });
  }
  res.json({ total: list.length, countries, star: stripProof(star), shelves });
});

app.post('/api/channels/browse', (req, res) => {
  const { tab = 'all', q = '', continent = '', country = '', category = '', ids = null, offset = 0, limit: lim = 60 } = req.body || {};
  const off = Math.max(0, Number(offset) || 0), max = Math.min(120, Math.max(1, Number(lim) || 60));
  const nq = plain(String(q).trim());
  let list = pubChannels();

  if (Array.isArray(ids)) {
    const map = new Map(list.map(c => [c.id, c]));
    list = tab === 'hist' ? ids.map(id => map.get(id)).filter(Boolean) : list.filter(c => ids.includes(c.id));
  }
  if (continent) list = list.filter(c => c.continent === continent);
  if (country) list = list.filter(c => c.country === country);
  if (category) list = list.filter(c => c.category === category);
  if (nq) list = list.filter(c => plain(c.name).includes(nq));

  if (tab === 'pop') list.sort((a, b) => b.views - a.views);
  else if (tab === 'recent') list.sort((a, b) => b.createdAt - a.createdAt);
  else if (nq) list.sort((a, b) => plain(b.name).startsWith(nq) - plain(a.name).startsWith(nq) || a.name.localeCompare(b.name));

  const items = list.slice(off, off + max).map(stripProof);
  res.json({ total: list.length, offset: off, hasMore: off + items.length < list.length, items });
});

app.get('/api/channels/:id', (req, res) => {
  const c = pubChannels().find(x => x.id === req.params.id);
  if (!c) return res.sendStatus(404);
  res.json(stripProof(c));
});

app.get('/api/channels', (req, res) => res.json(pubChannels().slice(0, 500).map(stripProof)));

app.post('/api/channels/:id/view', (req, res) => {
  const c = data.channels.find(x => x.id === req.params.id);
  if (c) { c.views++; scheduleSave(20000); }
  res.sendStatus(204);
});

// Vérification et diagnostic des flux (respecte CORS, géo-restrictions et DRM)
const get = (url, origin = 'https://example.com') =>
  fetch(url, { signal: AbortSignal.timeout(6000), headers: { Origin: origin } });

const hasDrmTag = text => /#EXT-X-(?:SESSION-)?KEY:[^\n]*(?:SAMPLE-AES|streamingkeydelivery|edef8ba9|playready)/i.test(text);

async function check(c, origin = 'https://example.com') {
  if (!c.url) { c.status = 'unknown'; c.statusReason = 'Lien de flux manquant.'; c.checkedAt = Date.now(); return { ok: false, kind: 'invalid', reason: c.statusReason, isHls: false, contentType: '' }; }
  if (!isHttp(c.url)) { c.status = 'down'; c.statusReason = 'URL invalide (http ou https requis).'; c.checkedAt = Date.now(); return { ok: false, kind: 'invalid', reason: c.statusReason, isHls: false, contentType: '' }; }
  c.status = 'down';
  c.statusReason = 'Source inaccessible.';
  let kind = 'network', isHls = false, contentType = '';
  try {
    let url = c.url;
    for (let depth = 0; depth < 3; depth++) {
      const r = await get(url, origin);
      if (!r.ok) {
        if (r.status === 401 || r.status === 403) { kind = 'denied'; c.statusReason = `Accès refusé par le fournisseur (HTTP ${r.status}).`; }
        else if (r.status === 451) { kind = 'geo'; c.statusReason = 'Contenu soumis à une restriction géographique (HTTP 451).'; }
        else if (r.status === 404 || r.status === 410) { kind = 'expired'; c.statusReason = `Flux expiré ou introuvable (HTTP ${r.status}).`; }
        else { kind = 'network'; c.statusReason = `Source inaccessible (HTTP ${r.status}).`; }
        await r.body?.cancel();
        break;
      }
      contentType = (r.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('text/html')) {
        kind = 'format'; c.statusReason = 'Le lien renvoie une page web et non un flux vidéo.';
        await r.body?.cancel(); break;
      }
      if (contentType.includes('dash+xml') || /\.mpd(\?|#|$)/i.test(url)) {
        kind = 'format'; c.statusReason = 'Format MPEG-DASH (.mpd) non pris en charge.';
        await r.body?.cancel(); break;
      }
      const isPlaylist = contentType.includes('mpegurl') || contentType.includes('text/plain') || /\.m3u8?(\?|#|$)/i.test(url);
      if (!isPlaylist) {
        c.status = 'ok'; c.statusReason = ''; kind = 'ok';
        await r.body?.cancel();
        break;
      }
      isHls = true;
      const acao = r.headers.get('access-control-allow-origin');
      if (!acao) {
        kind = 'cors'; c.statusReason = 'Flux bloqué par CORS (Access-Control-Allow-Origin absent).';
        await r.body?.cancel(); break;
      }
      const text = (await r.text()).replace(/^\uFEFF/, '').trimStart();
      if (!text.startsWith('#EXTM3U')) {
        kind = 'format'; c.statusReason = 'Manifeste HLS invalide (#EXTM3U absent).'; break;
      }
      if (hasDrmTag(text)) {
        kind = 'drm'; c.statusReason = 'Flux protégé par DRM (lecture impossible sans licence DRM autorisée).'; break;
      }
      const next = text.split(/\r?\n/).map(l => l.trim()).find(l => l && !l.startsWith('#'));
      if (!next) { kind = 'format'; c.statusReason = 'Playlist HLS vide.'; break; }
      url = new URL(next, r.url || url).href;
      if (text.includes('#EXTINF')) {
        const seg = await get(url, origin);
        if (seg.ok) { c.status = 'ok'; c.statusReason = ''; kind = 'ok'; }
        else if (seg.status === 403 || seg.status === 451) { kind = 'denied'; c.statusReason = `Segment vidéo refusé (HTTP ${seg.status}).`; }
        else if (seg.status === 404 || seg.status === 410) { kind = 'expired'; c.statusReason = `Segment vidéo expiré (HTTP ${seg.status}).`; }
        else { kind = 'network'; c.statusReason = `Segment vidéo inaccessible (HTTP ${seg.status}).`; }
        await seg.body?.cancel();
        break;
      }
    }
  } catch (e) {
    kind = 'network';
    c.statusReason = e?.name === 'TimeoutError' || e?.name === 'AbortError'
      ? 'Délai d’attente dépassé (source trop lente ou hors ligne).'
      : 'Source inaccessible (erreur réseau ou DNS).';
  }
  c.checkedAt = Date.now();
  return { ok: c.status === 'ok', status: c.status, kind, reason: c.statusReason || '', isHls, contentType };
}

app.post('/api/channels/:id/diagnose', wrap(async (req, res) => {
  const c = data.channels.find(x => x.id === req.params.id && x.active && !x.refused);
  if (!c) return res.sendStatus(404);
  const prevStatus = c.status;
  const result = await check(c, req.headers.origin || 'https://example.com');
  if (c.status !== prevStatus || !result.ok) scheduleSave(15000);
  res.json(result);
}));

// Vérification progressive : max 80 chaînes par cycle (priorité aux non vérifiées et aux plus anciennes)
let checkingAll = false;
async function checkAll() {
  if (checkingAll) return;
  checkingAll = true;
  try {
    const staleBefore = Date.now() - 6 * 3600e3;
    const due = data.channels
      .filter(x => x.active && (!x.checkedAt || x.status === 'unknown' || x.checkedAt < staleBefore))
      .sort((a, b) => (a.checkedAt || 0) - (b.checkedAt || 0))
      .slice(0, 80);
    for (let i = 0; i < due.length; i += 5) {
      await Promise.allSettled(due.slice(i, i + 5).map(c => check(c)));
    }
    if (due.length) await save();
  } finally { checkingAll = false; }
}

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
const codeOf = id => {
  const base = String(id || '').split('@')[0];
  if (!base.includes('.')) return '';
  const suffix = base.split('.').pop().toLowerCase();
  return /^[a-z]{2}$/.test(suffix) ? suffix : '';
};
const countryName = code => {
  if (!/^[a-z]{2}$/i.test(code)) return 'Non précisé';
  const iso = code.toLowerCase() === 'uk' ? 'GB' : code.toUpperCase();
  try { return regions.of(iso) || 'Non précisé'; } catch { return 'Non précisé'; }
};

function parseM3U(text, baseUrl = '') {
  const cleanText = String(text || '').replace(/^\uFEFF/, '');
  const lines = cleanText.split(/\r?\n/).map(l => l.trim());
  if (lines.some(l => /^#EXT-X-(STREAM-INF|TARGETDURATION|MEDIA-SEQUENCE)\b/i.test(l))) {
    return { type: 'hls-stream', entries: [] };
  }
  const out = [];
  let item = null;
  for (const line of lines) {
    if (line.startsWith('#EXTINF')) {
      const attr = k => {
        const m = line.match(new RegExp(k + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s,]+))', 'i'));
        return m ? (m[1] ?? m[2] ?? m[3] ?? '').trim() : '';
      };
      const rawName = line.replace(/^(?:[^",]|"[^"]*"|'[^']*')*,/, '').trim();
      item = {
        tvgId: attr('tvg-id'), logo: attr('tvg-logo'), group: attr('group-title'),
        name: rawName === line ? (attr('tvg-name') || '') : (rawName || attr('tvg-name')),
        restricted: /http-(referrer|user-agent)=/i.test(line)
      };
    } else if (item && line.startsWith('#EXTGRP:') && !item.group) {
      item.group = line.slice(8).trim();
    } else if (item && /^#EXTVLCOPT:http-/i.test(line)) {
      item.restricted = true;
    } else if (item && line && !line.startsWith('#')) {
      const pipeRestricted = /\|(?:Referer|User-Agent)=/i.test(line);
      const rawUrl = line.split('|')[0].trim();
      let resolvedUrl = rawUrl;
      if (baseUrl && !/^[a-z]+:/i.test(rawUrl)) { try { resolvedUrl = new URL(rawUrl, baseUrl).href; } catch {} }
      let resolvedLogo = item.logo;
      if (resolvedLogo && baseUrl && !/^[a-z]+:/i.test(resolvedLogo)) { try { resolvedLogo = new URL(resolvedLogo, baseUrl).href; } catch {} }
      out.push({
        ...item,
        logo: isHttp(resolvedLogo) ? resolvedLogo : '',
        url: resolvedUrl,
        urlValid: isHttp(resolvedUrl),
        restricted: item.restricted || pipeRestricted
      });
      item = null;
    }
  }
  return { type: 'playlist', entries: out };
}

function inspectAllowedConfig() {
  const ids = [], urls = [], invalid = [];
  for (const item of parseEnvList(process.env.IPTV_AUTORISEES)) {
    if (/^https?:\/\//i.test(item)) {
      if (isHttp(item)) urls.push(item);
      else invalid.push(`${item} : URL invalide`);
    } else if (/\s/.test(item) || /\.(m3u8?)$/i.test(item) || /[\\/]/.test(item)) {
      invalid.push(`${item} : identifiant invalide (utilisez un tvg-id ou une URL http/https complète)`);
    } else if (/^[a-z]{2}$/i.test(item)) {
      urls.push(`https://iptv-org.github.io/iptv/countries/${item.toLowerCase()}.m3u`);
    } else {
      ids.push(item);
    }
  }
  return { ids, urls, invalid };
}

const isAllowedId = (tvgId, ids) => {
  const cleanId = String(tvgId || '').trim();
  if (!cleanId) return false;
  const full = cleanId.toLowerCase(), base = full.split('@')[0];
  return ids.some(x => {
    const xl = String(x || '').trim().toLowerCase();
    return xl === full || (!xl.includes('@') && xl === base) || (!full.includes('@') && xl.split('@')[0] === base);
  });
};

let catalogue = { at: 0, list: [] };
async function loadCatalogue() {
  if (Date.now() - catalogue.at < 6 * 3600e3 && catalogue.list.length) return catalogue.list;
  const r = await fetch('https://iptv-org.github.io/iptv/index.m3u', { signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error('Catalogue IPTV-org inaccessible : HTTP ' + r.status);
  const seen = new Map();
  const parsed = parseM3U(await r.text(), 'https://iptv-org.github.io/iptv/index.m3u');
  for (const e of parsed.entries) {
    if (!e.tvgId || !e.urlValid || e.restricted) continue;
    const prev = seen.get(e.tvgId);
    if (!prev || (e.url.startsWith('https://') && !prev.url.startsWith('https://')))
      seen.set(e.tvgId, { tvgId: e.tvgId, name: e.name.slice(0, 200) || e.tvgId, group: e.group, url: e.url, logo: e.logo });
  }
  catalogue = { at: Date.now(), list: [...seen.values()] };
  return catalogue.list;
}

const MAX_REMOTE_M3U_BYTES = 25 * 1024 * 1024;
async function loadPlaylistPayload({ url = '', content = '', name = '' }) {
  let text = String(content || '');
  if (url) {
    if (!isHttp(url)) throw new Error('URL invalide : lien http:// ou https:// obligatoire.');
    let r;
    try { r = await fetch(url, { signal: AbortSignal.timeout(60000) }); }
    catch (e) { throw new Error(e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'Dépôt inaccessible : délai dépassé.' : 'Dépôt inaccessible : erreur réseau.'); }
    if (!r.ok) throw new Error(`Dépôt inaccessible : HTTP ${r.status}.`);
    text = await r.text();
  }
  text = text.replace(/^\uFEFF/, '');
  const maxLen = url ? MAX_REMOTE_M3U_BYTES : 4 * 1024 * 1024;
  if (text.length > maxLen) throw new Error(`Playlist trop volumineuse (${Math.round(maxLen / 1048576)} Mo maximum).`);
  if (!text.trimStart().startsWith('#EXTM3U')) throw new Error('Format M3U/M3U8 invalide : en-tête #EXTM3U manquant.');
  const parsed = parseM3U(text, url);
  let entries = parsed.entries;
  if (parsed.type === 'hls-stream') {
    if (!url) throw new Error('Ce fichier .m3u8 est un flux vidéo unique. Collez son lien http/https dans le champ URL.');
    entries = [{ tvgId: '', logo: '', group: '', name: name || safeHost(url) || 'Flux HLS', url, urlValid: true, restricted: false }];
  }
  if (!entries.length) throw new Error('Aucune chaîne détectée dans ce dépôt.');
  return { type: parsed.type, entries };
}

function synchronizeEntries(entries, { source = 'm3u', playlistId = '', active = true } = {}) {
  const stats = { total: entries.length, valid: 0, added: 0, updated: 0, activated: 0, duplicates: 0, skipped: 0 };
  const byUrl = new Map(), byTvgId = new Map();
  for (const c of data.channels) {
    if (c.url) byUrl.set(c.url, c);
    if (c.tvgId) byTvgId.set(c.tvgId, c);
  }
  const now = Date.now();
  for (const e of entries) {
    if (!e.urlValid || e.restricted) { stats.skipped++; continue; }
    stats.valid++;
    const old = byUrl.get(e.url) || (e.tvgId ? byTvgId.get(e.tvgId) : null);
    if (old) {
      let changed = false;
      if (e.tvgId && old.tvgId === e.tvgId && old.url !== e.url) {
        byUrl.delete(old.url);
        old.url = e.url; old.sourceUrl = e.url; old.status = 'unknown'; old.statusReason = '';
        byUrl.set(e.url, old);
        stats.updated++; changed = true;
      }
      if (active && !old.active && !old.refused) { old.active = true; stats.activated++; changed = true; }
      if (!changed) stats.duplicates++;
      continue;
    }
    const code = codeOf(e.tvgId);
    const continent = Object.keys(CONTINENTS).find(k => CONTINENTS[k].split(' ').includes(code)) || '';
    const ch = {
      id: randomUUID(), tvgId: e.tvgId || '', source, sourceUrl: e.url,
      ...(playlistId ? { playlistId } : {}),
      name: (e.name || 'Sans nom').slice(0, 200), url: e.url, logo: e.logo || '',
      country: countryName(code), continent,
      category: CATEGORIES[(e.group || '').split(';')[0].toLowerCase()] || 'Culture',
      active, status: 'unknown', statusReason: '', views: 0, createdAt: now
    };
    data.channels.push(ch);
    byUrl.set(ch.url, ch);
    if (ch.tvgId) byTvgId.set(ch.tvgId, ch);
    stats.added++;
  }
  return stats;
}

let syncing = false;
async function syncIPTV() {
  if (syncing) return data.syncStats || null;
  syncing = true;
  const stats = { startedAt: Date.now(), found: 0, added: 0, updated: 0, duplicates: 0, skipped: 0, deactivated: 0, errors: [] };
  try {
    const cfg = inspectAllowedConfig();
    stats.errors.push(...cfg.invalid);
    const entries = [], countryCodes = new Set(), fallbackIds = [];
    for (const id of cfg.ids) { const code = codeOf(id); if (code) countryCodes.add(code); else fallbackIds.push(id); }

    for (const code of countryCodes) {
      try {
        const r = await fetch(`https://iptv-org.github.io/iptv/countries/${code}.m3u`, { signal: AbortSignal.timeout(20000) });
        if (r.status === 404) { for (const id of cfg.ids) if (codeOf(id) === code) fallbackIds.push(id); continue; }
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const parsed = parseM3U(await r.text(), `https://iptv-org.github.io/iptv/countries/${code}.m3u`);
        entries.push(...parsed.entries.filter(e => isAllowedId(e.tvgId, cfg.ids)));
      } catch (e) { stats.errors.push(`Pays ${code} : ${e.message}`); }
    }
    if (fallbackIds.length) {
      try {
        for (const e of await loadCatalogue()) if (isAllowedId(e.tvgId, fallbackIds)) entries.push({ ...e, urlValid: isHttp(e.url), restricted: false });
      } catch (e) { stats.errors.push(`Catalogue global : ${e.message}`); }
    }
    for (const plUrl of cfg.urls) {
      try { entries.push(...(await loadPlaylistPayload({ url: plUrl })).entries); }
      catch (e) { stats.errors.push(`${plUrl} : ${e.message}`); }
    }
    for (const pl of (data.playlists || []).filter(p => p.url)) {
      try {
        const { entries: plEntries } = await loadPlaylistPayload({ url: pl.url, name: pl.name });
        const s = synchronizeEntries(plEntries, { source: isIptvOrgUrl(pl.url) ? 'iptv-org' : 'm3u', playlistId: pl.id, active: true });
        pl.lastSyncAt = Date.now(); pl.total = plEntries.length;
        stats.found += s.total; stats.added += s.added; stats.updated += s.updated; stats.duplicates += s.duplicates; stats.skipped += s.skipped;
      } catch (e) { stats.errors.push(`${pl.name} : ${e.message}`); }
    }
    if (entries.length) {
      data.ignored ||= [];
      const filtered = entries.filter(e => !(e.tvgId && data.ignored.includes(e.tvgId)));
      const s = synchronizeEntries(filtered, { source: 'iptv-org', active: false });
      stats.found += entries.length; stats.added += s.added; stats.updated += s.updated;
      stats.duplicates += s.duplicates; stats.skipped += s.skipped + (entries.length - filtered.length);
    }
    stats.finishedAt = Date.now();
    data.syncStats = stats;
    await save();
    return stats;
  } finally { syncing = false; }
}

// Administration IPTV & Catalogue
app.post('/api/admin/iptv/sync', admin, wrap(async (req, res) => {
  if (syncing) return res.status(409).json({ error: 'Synchronisation déjà en cours.' });
  res.json(await syncIPTV());
}));
app.get('/api/admin/iptv/stats', admin, (req, res) => {
  const cfg = inspectAllowedConfig();
  res.json({
    syncing, authorized: [...cfg.ids, ...cfg.urls], invalidConfig: cfg.invalid,
    last: data.syncStats || null, imported: data.channels.filter(c => c.source === 'iptv-org').length
  });
});
app.get('/api/admin/catalogue', admin, wrap(async (req, res) => {
  const q = String(req.query.q || '').toLowerCase().trim(), list = await loadCatalogue();
  const found = list.filter(e => q.length === 2 ? codeOf(e.tvgId) === q : e.name.toLowerCase().includes(q));
  res.json({ total: list.length, found: found.length, items: found.slice(0, 50) });
}));
app.post('/api/admin/catalogue', admin, wrap(async (req, res) => {
  const e = (await loadCatalogue()).find(x => x.tvgId === req.body.tvgId);
  if (!e) return res.status(404).json({ error: 'Chaîne introuvable.' });
  if (data.channels.some(c => c.tvgId === e.tvgId || c.url === e.url)) return res.status(409).json({ error: 'Déjà dans votre liste.' });
  const code = codeOf(e.tvgId), continent = Object.keys(CONTINENTS).find(k => CONTINENTS[k].split(' ').includes(code)) || '';
  data.channels.push({
    id: randomUUID(), tvgId: e.tvgId, source: 'iptv-org', sourceUrl: e.url, url: e.url, name: e.name, logo: e.logo,
    country: countryName(code), continent, category: CATEGORIES[e.group.split(';')[0].toLowerCase()] || 'Culture',
    active: req.body.active !== false, status: 'unknown', statusReason: '', views: 0, createdAt: Date.now()
  });
  await save(); res.sendStatus(201);
}));

// Playlists M3U / M3U8
app.get('/api/admin/playlists', admin, (req, res) => {
  const counts = new Map();
  for (const c of data.channels) if (c.playlistId) counts.set(c.playlistId, (counts.get(c.playlistId) || 0) + 1);
  res.json((data.playlists || []).map(p => ({ ...p, count: counts.get(p.id) || 0 })));
});
app.post('/api/admin/playlists/inspect', admin, wrap(async (req, res) => {
  const url = String(req.body.url || '').trim(), content = String(req.body.content || '');
  if (!url && !content.trim()) return res.status(400).json({ error: 'Fournissez un lien http/https ou un fichier .m3u / .m3u8.' });
  const { type, entries } = await loadPlaylistPayload({ url, content });
  const byUrl = new Set(data.channels.map(c => c.url).filter(Boolean));
  const byTvgId = new Set(data.channels.map(c => c.tvgId).filter(Boolean));
  let valid = 0, newCount = 0, existing = 0, skipped = 0;
  for (const e of entries) {
    if (!e.urlValid || e.restricted) { skipped++; continue; }
    valid++;
    if (byUrl.has(e.url) || (e.tvgId && byTvgId.has(e.tvgId))) existing++; else newCount++;
  }
  res.json({ type, total: entries.length, valid, newCount, existing, skipped });
}));
app.post('/api/admin/playlists', admin, wrap(async (req, res) => {
  const url = String(req.body.url || '').trim(), content = String(req.body.content || ''), wantActive = req.body.active !== false;
  if (!url && !content.trim()) return res.status(400).json({ error: 'Fournissez un lien http/https ou un fichier .m3u / .m3u8.' });
  const autoName = url ? (decodeURIComponent(new URL(url).pathname.split('/').pop() || '') || safeHost(url)) : 'Playlist M3U';
  const name = (String(req.body.name || '').trim() || autoName).slice(0, 80);
  const { entries } = await loadPlaylistPayload({ url, content, name });
  let playlist = url ? (data.playlists || []).find(p => p.url === url) : null;
  if (!playlist) { playlist = { id: randomUUID(), name, url: url || '', createdAt: Date.now() }; (data.playlists ||= []).push(playlist); }
  playlist.lastSyncAt = Date.now(); playlist.total = entries.length;
  const stats = synchronizeEntries(entries, { source: isIptvOrgUrl(url) ? 'iptv-org' : 'm3u', playlistId: playlist.id, active: wantActive });
  await save();
  res.json({ ...stats, playlistName: playlist.name });
}));
app.post('/api/admin/playlists/:id/sync', admin, wrap(async (req, res) => {
  const playlist = (data.playlists || []).find(p => p.id === req.params.id);
  if (!playlist) return res.sendStatus(404);
  if (!playlist.url) return res.status(400).json({ error: 'Cette playlist ne possède pas d’URL distante.' });
  const { entries } = await loadPlaylistPayload({ url: playlist.url, name: playlist.name });
  playlist.lastSyncAt = Date.now(); playlist.total = entries.length;
  const stats = synchronizeEntries(entries, { source: isIptvOrgUrl(playlist.url) ? 'iptv-org' : 'm3u', playlistId: playlist.id, active: true });
  await save();
  res.json(stats);
}));
app.delete('/api/admin/playlists/:id', admin, wrap(async (req, res) => {
  data.playlists = (data.playlists || []).filter(p => p.id !== req.params.id);
  data.channels = data.channels.filter(c => c.playlistId !== req.params.id);
  await save(); res.sendStatus(204);
}));

// Chaînes admin paginées
app.get('/api/admin/channels', admin, (req, res) => {
  if (req.query.paged !== '1') return res.json(data.channels);
  const q = plain(String(req.query.q || '').trim());
  const off = Math.max(0, Number(req.query.offset) || 0), lim = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
  const filtered = q
    ? data.channels.filter(c => plain(c.name).includes(q)).sort((a, b) => plain(b.name).startsWith(q) - plain(a.name).startsWith(q))
    : data.channels;
  const down = data.channels.filter(c => c.status === 'down').length;
  const items = filtered.slice(off, off + lim);
  res.json({ totalAll: data.channels.length, down, total: filtered.length, offset: off, hasMore: off + items.length < filtered.length, items });
});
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
  data.channels.push({ id: randomUUID(), logo: '', active: true, status: 'unknown', statusReason: '', views: 0, createdAt: Date.now(), ...c });
  await save(); res.sendStatus(201);
}));
app.put('/api/admin/channels/:id', admin, wrap(async (req, res) => {
  const c = data.channels.find(x => x.id === req.params.id), o = clean(req.body);
  if (!c) return res.sendStatus(404);
  if (!validUrl(o.url) || !validUrl(o.logo)) return res.status(400).json({ error: 'Liens http ou https seulement.' });
  if (o.url && o.url !== c.url) { c.status = 'unknown'; c.statusReason = ''; }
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
  await check(c); await save(); res.json({ status: c.status, statusReason: c.statusReason || '' });
}));
app.get('/api/admin/users', admin, (req, res) => res.json(data.users.map(u => ({ id: u.id, email: u.email, role: u.role }))));
app.delete('/api/admin/users/:id', admin, wrap(async (req, res) => {
  data.users = data.users.filter(u => u.id !== req.params.id || u.role === 'admin');
  await save(); res.sendStatus(204);
}));
app.use((err, req, res, next) => {
  console.error(err);
  const status = err.status || (err.message && !err.stack?.includes('TypeError') ? 400 : 500);
  res.status(status).json({ error: err.type === 'entity.too.large' ? 'Fichier trop volumineux pour le serveur.' : (err.message || 'Erreur du serveur.') });
});

(async () => {
  if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET manquant');
  data = await load();
  const email = process.env.ADMIN_EMAIL?.toLowerCase(), pw = process.env.ADMIN_PASSWORD;
  if (email && pw && !data.users.some(u => u.role === 'admin')) {
    data.users = data.users.filter(u => u.email !== email);
    data.users.push(await make(email, pw, 'admin')); await save();
  }
  app.listen(process.env.PORT || 3000, () => console.log('WORLD TV démarré'));
  const run = () => checkAll().catch(console.error);
  setTimeout(run, 20000); setInterval(run, 10 * 60e3);
  const sync = () => syncIPTV().catch(console.error);
  setTimeout(sync, 45000); setInterval(sync, 24 * 3600e3);
})();