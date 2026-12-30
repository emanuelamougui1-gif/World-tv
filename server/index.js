const express = require('express'), bcrypt = require('bcryptjs'), path = require('path');
const { randomUUID } = require('crypto');
const { load, save } = require('./db');
const { sign, guard } = require('./auth');
let data;
const app = express(), user = guard(() => data), admin = guard(() => data, true);
const wrap = f => (req, res, next) => Promise.resolve(f(req, res, next)).catch(next);
app.set('trust proxy', 1);
app.use('/api/admin/playlists', express.json({ limit: '2mb' }));
app.use(express.json({ limit: '40kb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

const hits = new Map();
setInterval(() => hits.clear(), 15 * 60e3);
const limit = (req, res, next) => {
  const n = (hits.get(req.ip) || 0) + 1; hits.set(req.ip, n);
  n > 30 ? res.status(429).json({ error: 'Trop d’essais. Réessayez plus tard.' }) : next();
};
const pub = u => ({ email: u.email, role: u.role, favorites: u.favorites, history: u.history });
const make = async (email, password, role = 'user') => ({
  id: randomUUID(), email, role,
  hash: await bcrypt.hash(password, 10), favorites: [], history: []
});

function parseHttpUrl(s) {
  if (typeof s !== 'string') return null;
  const trimmed = s.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (!u.hostname) return null;
    return u;
  } catch {
    return null;
  }
}
const isHttp = s => Boolean(parseHttpUrl(s));
const validUrl = s => !s || isHttp(s);

// Helpers d'autorisation et de normalisation IPTV
const parseList = val => String(val || '').split(/[,;\r\n]+/).map(x => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
const envAllowed = () => parseList(process.env.IPTV_AUTORISEES);
const customAllowed = () => Array.isArray(data?.authorizedChannels) ? data.authorizedChannels : [];
const allowed = () => [...new Set([...envAllowed(), ...customAllowed()])];

const normalizeDomain = raw => {
  const s = String(raw || '').trim().toLowerCase().replace(/^["']|["']$/g, '');
  if (!s) return '';
  const u = parseHttpUrl(s);
  if (u) return u.hostname.toLowerCase();
  const cleanHost = s.replace(/^\.+|\.+$/g, '').split('/')[0];
  return /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(cleanHost) ? cleanHost : '';
};
const envDomains = () => parseList(process.env.IPTV_DOMAINES_AUTORISES).map(normalizeDomain).filter(Boolean);
const customDomains = () => (Array.isArray(data?.authorizedDomains) ? data.authorizedDomains : []).map(normalizeDomain).filter(Boolean);
const allowedDomains = () => [...new Set([...envDomains(), ...customDomains()])];

const isIptvOrgUrl = url => /iptv-org/i.test(String(url || ''));
const isValidTvgId = id => /^[a-z0-9._-]+(@[a-z0-9._-]+)?$/i.test(String(id || '').trim()) && !/\.(m3u8?|ts|mp4)$/i.test(String(id || '').trim());

const codeOf = id => {
  const base = String(id || '').trim().split('@')[0];
  if (!base.includes('.')) return '';
  const last = base.split('.').pop().toLowerCase();
  return /^[a-z]{2}$/.test(last) ? last : '';
};

const CONTINENTS = {
  Afrique: 'dz ao bj bw bf bi cm cv cf td km cg cd ci dj eg gq er sz et ga gm gh gn gw ke ls lr ly mg mw ml mr mu ma mz na ne ng rw st sn sc sl so za ss sd tz tg tn ug zm zw',
  Europe: 'al ad at by be ba bg hr cy cz dk ee fi fr de gr hu is ie it lv li lt lu mt md mc me nl mk no pl pt ro ru sm rs sk si es se ch ua uk va xk',
  'Amérique': 'ag ar bs bb bz bo br ca cl co cr cu dm do ec sv gd gt gy ht hn jm mx ni pa py pe kn lc vc sr tt us uy ve pr',
  Asie: 'af am az bd bt bn kh cn ge in id jp kz kg la my mv mn mm np kp pk ph sg kr lk tw tj th tl tm uz vn hk mo',
  'Moyen-Orient': 'bh ir iq il jo kw lb om ps qa sa sy tr ae ye',
  'Océanie': 'au fj ki mh fm nr nz pw pg ws sb to tv vu'
};
const CATEGORIES = {
  news: 'Actualités', sports: 'Sports', movies: 'Films et divertissement', entertainment: 'Films et divertissement',
  series: 'Films et divertissement', music: 'Musique', documentary: 'Documentaires', kids: 'Enfants', animation: 'Enfants', religious: 'Religion'
};
const regions = new Intl.DisplayNames(['fr'], { type: 'region' });

function countryFromCode(code) {
  if (!code || !/^[a-z]{2}$/i.test(code)) return 'Non précisé';
  const iso = code.toLowerCase() === 'uk' ? 'GB' : code.toUpperCase();
  try {
    return regions.of(iso) || 'Non précisé';
  } catch {
    return 'Non précisé';
  }
}
const continentFromCode = code => code ? (Object.keys(CONTINENTS).find(k => CONTINENTS[k].split(' ').includes(code.toLowerCase())) || '') : '';

function isAllowedChannelId(tvgId) {
  const norm = String(tvgId || '').trim().toLowerCase();
  if (!norm) return false;
  const base = norm.split('@')[0];
  for (const rule of allowed()) {
    if (parseHttpUrl(rule) || !isValidTvgId(rule)) continue;
    const r = rule.trim().toLowerCase();
    if (r.includes('@') ? r === norm : r === base) return true;
  }
  return false;
}

function matchedAllowedDomain(streamUrl) {
  const u = parseHttpUrl(streamUrl);
  if (!u) return '';
  const host = u.hostname.toLowerCase();
  return allowedDomains().find(d => host === d || host.endsWith('.' + d)) || '';
}

function verifyIptvOrgRights(tvgId, streamUrl) {
  if (isAllowedChannelId(tvgId)) {
    return { ok: true, proof: `Chaîne autorisée (${tvgId})` };
  }
  const dom = matchedAllowedDomain(streamUrl);
  if (dom) {
    return { ok: true, proof: `Domaine diffuseur autorisé (${dom})` };
  }
  return {
    ok: false,
    reason: 'Droits de diffusion/redistribution non vérifiés (ajoutez le tvg-id ou le domaine aux sources autorisées)'
  };
}

function isChannelPlayable(c) {
  if (!c || !c.active || c.refused || !isHttp(c.url)) return false;
  if (c.source === 'iptv-org' || c.source === 'm3u') {
    return Boolean((c.proof || '').trim()) || (c.source === 'iptv-org' && verifyIptvOrgRights(c.tvgId, c.url).ok);
  }
  return true;
}

// Routes utilisateurs & lecture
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

app.get('/api/channels', (req, res) => res.json(data.channels.filter(isChannelPlayable).map(({ proof, ...c }) => c)));
app.post('/api/channels/:id/view', wrap(async (req, res) => {
  const c = data.channels.find(x => x.id === req.params.id && isChannelPlayable(x));
  if (c) { c.views++; await save(); }
  res.sendStatus(204);
}));

// Vérification des flux : playlist HLS (+ premier segment) ou flux média HTTP/HTTPS
const get = url => fetch(url, { signal: AbortSignal.timeout(10000), headers: { Origin: 'https://example.com' } });
async function check(c) {
  if (!c.url) { c.status = 'unknown'; c.statusReason = 'URL manquante'; c.checkedAt = Date.now(); return; }
  if (!isHttp(c.url)) { c.status = 'down'; c.statusReason = 'URL http/https invalide'; c.checkedAt = Date.now(); return; }
  c.status = 'down';
  c.statusReason = 'Flux inaccessible';
  try {
    let url = c.url;
    for (let depth = 0; depth < 3; depth++) {
      const r = await get(url);
      if (!r.ok) {
        c.statusReason = `Serveur inaccessible (HTTP ${r.status})`;
        await r.body?.cancel();
        break;
      }
      const ct = (r.headers.get('content-type') || '').toLowerCase();
      const isPlaylist = ct.includes('mpegurl') || ct.includes('text') || /\.m3u8?(\?|#|$)/i.test(url);
      if (!isPlaylist) {
        c.status = 'ok';
        c.statusReason = '';
        await r.body?.cancel();
        break;
      }
      if (!r.headers.get('access-control-allow-origin')) {
        c.statusReason = 'En-tête CORS manquant (lecture navigateur bloquée)';
        await r.body?.cancel();
        break;
      }
      const text = (await r.text()).replace(/^\uFEFF/, '').trimStart();
      const next = text.split(/\r?\n/).map(l => l.trim()).find(l => l && !l.startsWith('#'));
      if (!text.startsWith('#EXTM3U') || !next) {
        c.statusReason = 'Manifeste HLS (#EXTM3U) invalide ou vide';
        break;
      }
      url = new URL(next, r.url || url).href;
      if (text.includes('#EXTINF')) {
        const seg = await get(url);
        if (seg.ok) {
          c.status = 'ok';
          c.statusReason = '';
        } else {
          c.statusReason = `Segment média inaccessible (HTTP ${seg.status})`;
        }
        await seg.body?.cancel();
        break;
      }
    }
  } catch (err) {
    c.statusReason = err?.name === 'TimeoutError'
      ? 'Délai d’attente dépassé (10 s)'
      : `Erreur réseau (${err?.cause?.code || err?.message || 'inconnue'})`;
  }
  c.checkedAt = Date.now();
}
async function checkAll() {
  for (const c of data.channels.filter(x => x.active)) await check(c);
  await save();
}

// Parsing M3U / M3U8 robuste
function parseExtInfName(line) {
  let inSingle = false, inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === ',' && !inSingle && !inDouble) return line.slice(i + 1).trim();
  }
  return '';
}

function parseM3U(text, baseUrl = '') {
  const out = [];
  let item = null;
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/).map(l => l.trim())) {
    if (line.startsWith('#EXTINF')) {
      const attr = k => {
        const m = line.match(new RegExp(`(?:^|\\s)${k}=(?:"([^"]*)"|'([^']*)'|([^\\s,]+))`, 'i'));
        return (m ? (m[1] ?? m[2] ?? m[3] ?? '') : '').trim();
      };
      const rawName = parseExtInfName(line) || attr('tvg-name');
      item = {
        tvgId: attr('tvg-id'),
        logo: attr('tvg-logo'),
        group: attr('group-title'),
        name: rawName,
        restricted: /http-(referrer|user-agent)=/i.test(line)
      };
    } else if (item && line.startsWith('#EXTGRP:') && !item.group) {
      item.group = line.slice(8).trim();
    } else if (item && /^#EXTVLCOPT:http-/i.test(line)) {
      item.restricted = true;
    } else if (item && line && !line.startsWith('#')) {
      let resolvedUrl = line;
      if (baseUrl && !/^[a-z][a-z0-9+.-]*:\/\//i.test(line)) {
        try { resolvedUrl = new URL(line, baseUrl).href; } catch {}
      }
      out.push({ ...item, url: resolvedUrl });
      item = null;
    }
  }
  return out;
}

const isHlsMediaOrMaster = text => /#EXT-X-(STREAM-INF|TARGETDURATION|MEDIA-SEQUENCE)\b/i.test(text);

// Catalogue IPTV-org (cache 24h)
let catalogue = { at: 0, list: [] };
async function loadCatalogue() {
  if (Date.now() - catalogue.at < 24 * 3600e3) return catalogue.list;
  const r = await fetch('https://iptv-org.github.io/iptv/index.m3u', { signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error('Catalogue inaccessible : HTTP ' + r.status);
  const seen = new Map();
  for (const e of parseM3U(await r.text(), 'https://iptv-org.github.io/iptv/index.m3u')) {
    if (!e.tvgId || !isHttp(e.url) || e.restricted) continue;
    const prev = seen.get(e.tvgId);
    if (!prev || (e.url.startsWith('https://') && !prev.url.startsWith('https://')))
      seen.set(e.tvgId, { tvgId: e.tvgId, name: e.name.slice(0, 200) || e.tvgId, group: e.group, url: e.url, logo: isHttp(e.logo) ? e.logo : '' });
  }
  catalogue = { at: Date.now(), list: [...seen.values()] };
  return catalogue.list;
}

// Synchronisation IPTV-org et playlists autorisées (avec vérification individuelle des droits)
let syncing = false;
async function syncIPTV() {
  if (syncing) return data.syncStats || null;
  syncing = true;
  const stats = { startedAt: Date.now(), found: 0, added: 0, updated: 0, duplicates: 0, skipped: 0, deactivated: 0, errors: [] };
  const pushErr = msg => { if (stats.errors.length < 30 && !stats.errors.includes(msg)) stats.errors.push(msg); };
  try {
    const rules = allowed();
    const domains = allowedDomains();
    const countryCodes = new Set();
    const lookupIds = [];
    const authorizedUrls = [];

    for (const raw of rules) {
      if (parseHttpUrl(raw)) {
        if (isIptvOrgUrl(raw)) {
          authorizedUrls.push({ url: raw, iptvOrg: true });
        } else {
          authorizedUrls.push({ url: raw, iptvOrg: false });
        }
        continue;
      }
      if (!isValidTvgId(raw)) {
        pushErr(`Identifiant ignoré (« ${raw} ») : indiquez un tvg-id valide (ex. France24.fr) ou une URL http(s) complète.`);
        continue;
      }
      const code = codeOf(raw);
      if (code) countryCodes.add(code);
      else lookupIds.push(raw);
    }

    const candidates = [];

    // 1. Récupération des playlists par pays pour les tvg-id ayant un code à 2 lettres
    for (const code of countryCodes) {
      try {
        let r = await fetch(`https://iptv-org.github.io/iptv/countries/${code}.m3u`, { signal: AbortSignal.timeout(20000) });
        if (r.status === 404 && code === 'gb') {
          r = await fetch('https://iptv-org.github.io/iptv/countries/uk.m3u', { signal: AbortSignal.timeout(20000) });
        }
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const parsed = parseM3U(await r.text(), r.url);
        for (const e of parsed) {
          const checkRights = verifyIptvOrgRights(e.tvgId, e.url);
          if (checkRights.ok) candidates.push({ ...e, sourceType: 'iptv-org', proof: checkRights.proof });
        }
      } catch (e) {
        pushErr(`Pays ${code} : ${e.message}`);
      }
    }

    // 2. Recherche dans le catalogue complet si des tvg-id sans code pays ou des domaines sont configurés
    if (lookupIds.length || domains.length) {
      try {
        const cat = await loadCatalogue();
        for (const e of cat) {
          const checkRights = verifyIptvOrgRights(e.tvgId, e.url);
          if (checkRights.ok) candidates.push({ ...e, sourceType: 'iptv-org', proof: checkRights.proof });
        }
      } catch (e) {
        pushErr(`Catalogue IPTV-org : ${e.message}`);
      }
    }

    // 3. Traitement éventuel d'URLs M3U/M3U8 explicitement listées dans IPTV_AUTORISEES
    for (const item of authorizedUrls) {
      try {
        const r = await fetch(item.url, { signal: AbortSignal.timeout(20000) });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const text = (await r.text()).replace(/^\uFEFF/, '');
        if (!text.trimStart().startsWith('#EXTM3U')) throw new Error('en-tête #EXTM3U manquant');
        const parsed = parseM3U(text, r.url || item.url);
        for (const e of parsed) {
          if (item.iptvOrg) {
            const checkRights = verifyIptvOrgRights(e.tvgId, e.url);
            if (checkRights.ok) candidates.push({ ...e, sourceType: 'iptv-org', proof: checkRights.proof });
          } else {
            candidates.push({ ...e, sourceType: 'm3u', proof: `Playlist autorisée (${item.url})` });
          }
        }
      } catch (e) {
        pushErr(`Playlist ${item.url} : ${e.message}`);
      }
    }

    // Déduplication des candidats sur la passe courante
    const uniqueCandidates = [];
    const seenKeys = new Set();
    for (const e of candidates) {
      const key = `${e.tvgId || ''}::${e.url}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      uniqueCandidates.push(e);
    }

    stats.found = uniqueCandidates.length;
    data.ignored ||= [];

    for (const e of uniqueCandidates) {
      if (!isHttp(e.url)) {
        stats.skipped++;
        pushErr(`${e.name || e.tvgId || 'Chaîne'} : URL invalide`);
        continue;
      }
      if (e.restricted) {
        stats.skipped++;
        pushErr(`${e.name || e.tvgId || 'Chaîne'} : flux restreint (http-referrer/user-agent)`);
        continue;
      }
      if (e.tvgId && data.ignored.includes(e.tvgId)) {
        stats.skipped++;
        continue;
      }
      const old = data.channels.find(c => (e.tvgId && c.tvgId === e.tvgId) || c.url === e.url);
      if (old) {
        if (e.proof && !old.proof) old.proof = e.proof;
        if (old.source === 'iptv-org' && e.tvgId && old.tvgId === e.tvgId && old.url === old.sourceUrl && old.url !== e.url) {
          Object.assign(old, { url: e.url, sourceUrl: e.url, status: 'unknown', statusReason: '', active: false });
          stats.updated++;
        } else {
          stats.duplicates++;
        }
        continue;
      }
      const code = codeOf(e.tvgId), iso = code === 'uk' ? 'GB' : code.toUpperCase();
      data.channels.push({
        id: randomUUID(),
        tvgId: e.tvgId || '',
        source: e.sourceType,
        sourceUrl: e.url,
        proof: e.proof,
        countryCode: iso,
        name: (e.name || e.tvgId || 'Sans nom').slice(0, 200),
        url: e.url,
        logo: isHttp(e.logo) ? e.logo : '',
        country: countryFromCode(code),
        continent: continentFromCode(code),
        category: CATEGORIES[(e.group || '').split(';')[0].toLowerCase()] || 'Culture',
        active: false,
        status: 'unknown',
        statusReason: '',
        views: 0,
        createdAt: Date.now()
      });
      stats.added++;
    }

    for (const c of data.channels) {
      if (c.source === 'iptv-org' && c.active && !verifyIptvOrgRights(c.tvgId, c.url).ok) {
        c.active = false;
        stats.deactivated++;
      }
    }

    stats.finishedAt = Date.now();
    data.syncStats = stats;
    await save();
    return stats;
  } finally { syncing = false; }
}

// Administration IPTV & Règles d'autorisation
app.post('/api/admin/iptv/sync', admin, wrap(async (req, res) => {
  if (syncing) return res.status(409).json({ error: 'Synchronisation déjà en cours.' });
  res.json(await syncIPTV());
}));

app.get('/api/admin/iptv/stats', admin, (req, res) => res.json({
  syncing,
  authorized: allowed(),
  envAuthorized: envAllowed(),
  customAuthorized: customAllowed(),
  authorizedDomains: allowedDomains(),
  envDomains: envDomains(),
  customDomains: customDomains(),
  last: data.syncStats || null,
  imported: data.channels.filter(c => c.source === 'iptv-org').length
}));

app.put('/api/admin/iptv/rules', admin, wrap(async (req, res) => {
  const rawChannels = parseList(req.body.channels);
  const rawDomains = parseList(req.body.domains);
  const badChannels = rawChannels.filter(x => !parseHttpUrl(x) && !isValidTvgId(x));
  if (badChannels.length) {
    return res.status(400).json({ error: `Identifiant(s) invalide(s) : ${badChannels.join(', ')}. Utilisez des tvg-id (ex. France24.fr) ou des URLs http(s) valides.` });
  }
  const cleanDomains = [];
  const badDomains = [];
  for (const d of rawDomains) {
    const norm = normalizeDomain(d);
    if (norm) cleanDomains.push(norm);
    else badDomains.push(d);
  }
  if (badDomains.length) {
    return res.status(400).json({ error: `Domaine(s) invalide(s) : ${badDomains.join(', ')}. Exemple attendu : france24.com` });
  }
  data.authorizedChannels = [...new Set(rawChannels)];
  data.authorizedDomains = [...new Set(cleanDomains)];
  await save();
  res.json({ authorized: allowed(), authorizedDomains: allowedDomains() });
}));

// Catalogue IPTV-org : recherche + rétention avec vérification individuelle des droits
app.get('/api/admin/catalogue', admin, wrap(async (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase(), list = await loadCatalogue();
  const found = list.filter(e => !q ? true : (q.length === 2 ? codeOf(e.tvgId) === q : e.name.toLowerCase().includes(q) || e.tvgId.toLowerCase().includes(q)));
  res.json({
    total: list.length,
    found: found.length,
    items: found.slice(0, 50).map(e => {
      const r = verifyIptvOrgRights(e.tvgId, e.url);
      return { ...e, authorized: r.ok, rightsReason: r.ok ? r.proof : r.reason };
    })
  });
}));

app.post('/api/admin/catalogue', admin, wrap(async (req, res) => {
  const e = (await loadCatalogue()).find(x => x.tvgId === req.body.tvgId);
  if (!e) return res.status(404).json({ error: 'Chaîne introuvable dans le catalogue.' });
  if (data.channels.some(c => c.tvgId === e.tvgId || c.url === e.url)) return res.status(409).json({ error: 'Déjà dans votre liste.' });

  const autoRights = verifyIptvOrgRights(e.tvgId, e.url);
  const manualProof = typeof req.body.proof === 'string' ? req.body.proof.trim().slice(0, 500) : '';
  if (!autoRights.ok && !manualProof) {
    return res.status(403).json({
      error: `Droits de diffusion et de redistribution non établis pour « ${e.name} » (${e.tvgId}). Ajoutez son identifiant ou domaine aux sources autorisées, ou indiquez une référence d’autorisation.`
    });
  }

  const code = codeOf(e.tvgId), continent = continentFromCode(code);
  data.channels.push({
    id: randomUUID(),
    tvgId: e.tvgId,
    source: 'iptv-org',
    sourceUrl: e.url,
    proof: autoRights.ok ? autoRights.proof : `Autorisation admin : ${manualProof}`,
    url: e.url,
    name: e.name,
    logo: e.logo,
    country: countryFromCode(code),
    continent,
    category: CATEGORIES[(e.group || '').split(';')[0].toLowerCase()] || 'Culture',
    active: false,
    status: 'unknown',
    statusReason: '',
    views: 0,
    createdAt: Date.now()
  });
  await save();
  res.sendStatus(201);
}));

// Playlists M3U / M3U8 : personnelles, fournisseurs autorisés ou IPTV-org filtré individuellement
const MAX_PAR_PLAYLIST = 500;
app.get('/api/admin/playlists', admin, (req, res) => res.json(data.playlists || []));
app.post('/api/admin/playlists', admin, wrap(async (req, res) => {
  const fail = (m, code = 400) => res.status(code).json({ error: m });
  const name = String(req.body.name || '').trim().slice(0, 80);
  const url = String(req.body.url || '').trim();
  const sourceType = String(req.body.sourceType || 'auto').trim();
  const proofInput = String(req.body.proof || '').trim().slice(0, 300);
  const activeRequested = req.body.active !== false;
  let text = String(req.body.content || '');
  let effectiveBaseUrl = '';

  if (!name) return fail('Donnez un nom à la playlist.');
  if (!url && !text.trim()) return fail('Indiquez un lien http(s) ou sélectionnez un fichier .m3u / .m3u8.');

  if (url) {
    if (!isHttp(url)) return fail('URL invalide : un lien http:// ou https:// valide est obligatoire.');
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(25000) });
      if (!r.ok) return fail(`Source inaccessible : le serveur a répondu HTTP ${r.status}.`);
      effectiveBaseUrl = r.url || url;
      text = await r.text();
    } catch (err) {
      if (err?.name === 'TimeoutError') return fail('Source inaccessible : délai d’attente dépassé.');
      return fail(`Source inaccessible : impossible de joindre le serveur (${err?.cause?.code || err?.message || 'erreur réseau'}).`);
    }
  }

  text = text.replace(/^\uFEFF/, '');
  const maxLen = url ? 8_000_000 : 1_500_000;
  if (text.length > maxLen) return fail('Playlist trop volumineuse.');
  if (!text.trimStart().startsWith('#EXTM3U')) {
    return fail('Format M3U/M3U8 invalide : en-tête #EXTM3U manquant.');
  }

  const fromIptvOrg = sourceType === 'iptv-org' || isIptvOrgUrl(url);
  if (!fromIptvOrg) {
    if (sourceType === 'provider' && !proofInput) {
      return fail('Autorisation non vérifiée : précisez le nom du fournisseur autorisé ou la référence de licence.');
    }
    if (!['personal', 'provider', 'auto'].includes(sourceType)) {
      return fail('Type de source invalide.');
    }
  }

  let entries = parseM3U(text, effectiveBaseUrl);
  if (!entries.length && isHlsMediaOrMaster(text)) {
    if (!url) {
      return fail('Ce fichier .m3u8 est un manifeste de flux HLS sans lien source. Importez-le via son URL http(s) dans le champ lien.');
    }
    entries = [{ tvgId: '', logo: '', group: '', name, url, restricted: false }];
  }

  if (!entries.length) {
    return fail('Aucune chaîne détectée dans cette playlist M3U/M3U8 (balises #EXTINF ou URLs absentes).');
  }

  const playlist = { id: randomUUID(), name, sourceType: fromIptvOrg ? 'iptv-org' : sourceType, createdAt: Date.now() };
  const stats = { added: 0, duplicates: 0, skipped: 0, invalid: 0, unauthorized: 0, details: [] };
  const addDetail = (itemName, reason) => {
    if (stats.details.length < 40) stats.details.push(`${itemName || 'Sans nom'} : ${reason}`);
  };

  for (const e of entries) {
    if (stats.added >= MAX_PAR_PLAYLIST) {
      stats.skipped++;
      addDetail(e.name, `Limite de ${MAX_PAR_PLAYLIST} chaînes importées par playlist atteinte`);
      continue;
    }
    if (!isHttp(e.url)) {
      stats.skipped++;
      stats.invalid++;
      addDetail(e.name, 'URL de flux invalide ou protocole non pris en charge (http/https requis)');
      continue;
    }
    if (e.restricted) {
      stats.skipped++;
      stats.invalid++;
      addDetail(e.name, 'Source restreinte (en-têtes http-referrer/user-agent non autorisés)');
      continue;
    }

    let channelProof = '';
    let channelSource = 'm3u';
    if (fromIptvOrg || isIptvOrgUrl(e.url)) {
      channelSource = 'iptv-org';
      const r = verifyIptvOrgRights(e.tvgId, e.url);
      if (!r.ok) {
        stats.skipped++;
        stats.unauthorized++;
        addDetail(e.name || e.tvgId, r.reason);
        continue;
      }
      channelProof = r.proof;
    } else if (sourceType === 'provider') {
      channelProof = `Fournisseur autorisé : ${proofInput}`;
    } else if (sourceType === 'personal') {
      channelProof = proofInput ? `Playlist personnelle (${proofInput})` : `Playlist personnelle autorisée (${name})`;
    } else {
      // Mode auto sur une playlist non-iptv-org : exige un fournisseur/référence OU une autorisation explicite (tvg-id/domaine)
      const r = verifyIptvOrgRights(e.tvgId, e.url);
      if (proofInput) {
        channelProof = `Source autorisée : ${proofInput}`;
      } else if (r.ok) {
        channelProof = r.proof;
      } else {
        stats.skipped++;
        stats.unauthorized++;
        addDetail(e.name || e.tvgId, 'Autorisation non vérifiée : sélectionnez « Playlist personnelle », indiquez le fournisseur autorisé, ou ajoutez le tvg-id/domaine autorisé');
        continue;
      }
    }

    if (data.channels.some(c => c.url === e.url || (e.tvgId && c.tvgId === e.tvgId))) {
      stats.duplicates++;
      continue;
    }

    const code = e.tvgId ? codeOf(e.tvgId) : '';
    const continent = continentFromCode(code);
    data.channels.push({
      id: randomUUID(),
      tvgId: e.tvgId || '',
      source: channelSource,
      sourceUrl: e.url,
      proof: channelProof,
      playlistId: playlist.id,
      name: (e.name || e.tvgId || 'Sans nom').slice(0, 200),
      url: e.url,
      logo: isHttp(e.logo) ? e.logo : '',
      country: countryFromCode(code),
      continent,
      category: CATEGORIES[(e.group || '').split(';')[0].toLowerCase()] || 'Culture',
      active: activeRequested,
      status: 'unknown',
      statusReason: '',
      views: 0,
      createdAt: Date.now()
    });
    stats.added++;
  }

  if (stats.added === 0 && stats.duplicates === 0 && stats.unauthorized > 0 && stats.invalid === 0) {
    return res.status(403).json({
      error: 'Aucune chaîne importée : les droits de diffusion/redistribution ne sont vérifiés pour aucune source de cette playlist. Ajoutez les tvg-id ou domaines autorisés, ou sélectionnez Playlist personnelle / Fournisseur autorisé.',
      ...stats
    });
  }

  if (stats.added > 0) {
    (data.playlists ||= []).push(playlist);
    await save();
  }
  res.json(stats);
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
  if (!c.name || !c.url || !isHttp(c.url) || !validUrl(c.logo)) {
    return res.status(400).json({ error: 'Nom et lien http/https valide obligatoires.' });
  }
  data.channels.push({ id: randomUUID(), logo: '', active: true, status: 'unknown', statusReason: '', views: 0, createdAt: Date.now(), ...c });
  await save(); res.sendStatus(201);
}));

app.put('/api/admin/channels/:id', admin, wrap(async (req, res) => {
  const c = data.channels.find(x => x.id === req.params.id), o = clean(req.body);
  if (!c) return res.sendStatus(404);
  if (o.url !== undefined && !validUrl(o.url)) return res.status(400).json({ error: 'Lien de flux http ou https valide obligatoire.' });
  if (o.logo !== undefined && !validUrl(o.logo)) return res.status(400).json({ error: 'Lien de logo http ou https valide obligatoire.' });
  if (o.url && o.url !== c.url) { c.status = 'unknown'; c.statusReason = ''; }
  if (o.refused) Object.assign(o, { active: false });
  if (o.active === true) {
    const nextUrl = o.url ?? c.url;
    if (!nextUrl || !isHttp(nextUrl)) {
      return res.status(400).json({ error: 'Publication impossible : lien de flux http/https manquant ou invalide.' });
    }
    if (o.refused ?? c.refused) {
      return res.status(400).json({ error: 'Publication impossible : chaîne refusée. Cliquez d’abord sur « Réexaminer ».' });
    }
    if (c.source === 'iptv-org' || c.source === 'm3u') {
      const nextProof = (o.proof ?? c.proof ?? '').trim();
      const autoOk = c.source === 'iptv-org' && verifyIptvOrgRights(c.tvgId, nextUrl).ok;
      if (!nextProof && !autoOk) {
        return res.status(403).json({ error: 'Publication impossible : droits de diffusion/redistribution non vérifiés (ajoutez une preuve des droits dans « Modifier » ou autorisez le tvg-id/domaine).' });
      }
    }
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
  await check(c); await save(); res.json({ status: c.status, reason: c.statusReason || '' });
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
  data.authorizedChannels ||= [];
  data.authorizedDomains ||= [];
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