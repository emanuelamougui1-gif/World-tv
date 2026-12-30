const express = require('express'), bcrypt = require('bcryptjs'), path = require('path');
const { randomUUID } = require('crypto');
const { load, save } = require('./db');
const { sign, guard } = require('./auth');
let data;
const app = express(), user = guard(() => data), admin = guard(() => data, true);
const wrap = f => (req, res, next) => Promise.resolve(f(req, res, next)).catch(next);
app.set('trust proxy', 1);
app.use('/api/admin/playlists', express.json({ limit: '1500kb' }));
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

const isHttp = s => {
  if (typeof s !== 'string' || !/^https?:\/\//i.test(s)) return false;
  try { const u = new URL(s); return u.protocol === 'http:' || u.protocol === 'https:'; } catch { return false; }
};
const validUrl = s => !s || isHttp(s);
const safeHost = s => { try { return new URL(s).hostname.toLowerCase(); } catch { return ''; } };
const parseEnvList = v => String(v || '').split(/[,;\n\r]+/).map(x => x.trim()).filter(Boolean);

// Domaines publics / dépôts de playlists publiques qui ne constituent jamais une preuve d'autorisation
const PUBLIC_HOST_BLOCKLIST = [
  'github.com', 'github.io', 'githubusercontent.com', 'raw.githubusercontent.com',
  'gist.githubusercontent.com', 'gitlab.com', 'bitbucket.org', 'jsdelivr.net', 'pastebin.com'
];
const isBlockedPublicHost = host => {
  const h = String(host || '').toLowerCase().replace(/^\.+/, '');
  return PUBLIC_HOST_BLOCKLIST.some(b => h === b || h.endsWith('.' + b));
};
const isIptvOrgUrl = url => /(^|\.)iptv-org\.github\.io$/i.test(safeHost(url)) || /iptv-org/i.test(String(url || ''));
const isPublicSourceUrl = url => isIptvOrgUrl(url) || isBlockedPublicHost(safeHost(url));

function isValidProofText(proof) {
  const p = String(proof || '').trim();
  if (p.length < 3) return false;
  if (/^https?:\/\/\S+$/i.test(p) && isPublicSourceUrl(p)) return false;
  if (/^(github|iptv-org|catalogue\s+public|playlist\s+publique)$/i.test(p)) return false;
  return true;
}

const envDomains = () => [...new Set(
  parseEnvList(process.env.IPTV_DOMAINES_AUTORISES)
    .map(d => d.toLowerCase().replace(/^\.+/, ''))
    .filter(d => d && !isBlockedPublicHost(d) && !/iptv-org/i.test(d))
)];
const allAllowedDomains = () => [...new Set([...envDomains(), ...(data?.authorizedDomains || [])])];

function inspectAllowedConfig() {
  const ids = [], urls = [], invalid = [];
  for (const item of parseEnvList(process.env.IPTV_AUTORISEES)) {
    if (/^https?:\/\//i.test(item)) {
      if (isHttp(item)) urls.push(item);
      else invalid.push(`${item} : URL invalide`);
    } else if (/\s/.test(item) || /\.(m3u8?)$/i.test(item) || /[\\/]/.test(item)) {
      invalid.push(`${item} : identifiant invalide (utilisez un tvg-id comme Chaine.fr@SD ou une URL http/https complète)`);
    } else if (/^[a-z]{2}$/i.test(item)) {
      invalid.push(`${item} : code pays seul insuffisant, indiquez le tvg-id complet de la chaîne (ex. Chaine.${item.toLowerCase()})`);
    } else {
      ids.push(item);
    }
  }
  return { ids, urls, invalid };
}
const allAllowedIds = () => [...new Set([...inspectAllowedConfig().ids, ...(data?.authorizedIds || [])])];

const isAllowedId = (tvgId, ids = allAllowedIds()) => {
  const cleanId = String(tvgId || '').trim();
  if (!cleanId) return false;
  const full = cleanId.toLowerCase(), base = full.split('@')[0];
  return ids.some(x => {
    const xl = String(x || '').trim().toLowerCase();
    return xl === full || (!xl.includes('@') && xl === base) || (!full.includes('@') && xl.split('@')[0] === base);
  });
};

const matchingDomain = url => {
  const host = safeHost(url);
  if (!host || isBlockedPublicHost(host)) return '';
  return allAllowedDomains().find(d => host === d || host.endsWith('.' + d)) || '';
};

// Validation unifiée des droits de diffusion et de redistribution
function evaluateChannelRights(c) {
  if (!c) return { authorized: false, via: '', detail: '', reason: 'Chaîne introuvable.' };
  if (isValidProofText(c.proof)) {
    return { authorized: true, via: 'proof', detail: c.proof.trim(), reason: '' };
  }
  if (c.tvgId && isAllowedId(c.tvgId)) {
    return { authorized: true, via: 'tvgId', detail: `TVG-ID autorisé (${c.tvgId})`, reason: '' };
  }
  const dom = matchingDomain(c.url);
  if (dom) {
    return { authorized: true, via: 'domain', detail: `Domaine autorisé (${dom})`, reason: '' };
  }
  if (c.playlistId) {
    const pl = (data?.playlists || []).find(p => p.id === c.playlistId);
    if (pl && pl.sourceType !== 'iptv-org' && !isPublicSourceUrl(pl.url || '') && isValidProofText(pl.proof)) {
      return { authorized: true, via: 'playlist', detail: pl.proof, reason: '' };
    }
  }
  if (!c.source && !isPublicSourceUrl(c.url)) {
    return { authorized: true, via: 'manual', detail: 'Ajout manuel administrateur', reason: '' };
  }
  return {
    authorized: false,
    via: '',
    detail: '',
    reason: 'Droits de diffusion et de redistribution non vérifiés. Ajoutez une preuve d’autorisation, autorisez le TVG-ID ou autorisez le domaine du flux (hors domaines publics/GitHub).'
  };
}

function verifyEntryRights({ tvgId = '', url = '', isPublicCatalog = false, sourceType = '', proof = '' }) {
  if (isAllowedId(tvgId)) return { ok: true, proof: `TVG-ID autorisé (${tvgId})` };
  const dom = matchingDomain(url);
  if (dom) return { ok: true, proof: `Domaine autorisé (${dom})` };
  if (!isPublicCatalog && (sourceType === 'personal' || sourceType === 'provider')) {
    if (isValidProofText(proof)) return { ok: true, proof: String(proof).trim().slice(0, 500) };
    return { ok: false, reason: 'Autorisations non vérifiées : renseignez une preuve valide des droits (hors lien GitHub ou mention playlist publique).' };
  }
  return { ok: false, reason: 'Droits non vérifiés (autorisez le TVG-ID, le domaine du flux ou fournissez une preuve).' };
}

app.get('/api/channels', (req, res) =>
  res.json(data.channels.filter(c => c.active && !c.refused && evaluateChannelRights(c).authorized).map(({ proof, ...c }) => c)));
app.post('/api/channels/:id/view', wrap(async (req, res) => {
  const c = data.channels.find(x => x.id === req.params.id);
  if (c) { c.views++; await save(); }
  res.sendStatus(204);
}));

// Vérification des flux : playlist HLS (+ premier segment) ou flux média HTTP/HTTPS
const get = url => fetch(url, { signal: AbortSignal.timeout(10000), headers: { Origin: 'https://example.com' } });
async function check(c) {
  if (!c.url) { c.status = 'unknown'; c.statusReason = 'Lien de flux manquant.'; c.checkedAt = Date.now(); return; }
  if (!isHttp(c.url)) { c.status = 'down'; c.statusReason = 'URL invalide (http ou https requis).'; c.checkedAt = Date.now(); return; }
  c.status = 'down';
  c.statusReason = 'Source inaccessible.';
  try {
    let url = c.url;
    for (let depth = 0; depth < 3; depth++) {
      const r = await get(url);
      if (!r.ok) { c.statusReason = `Source inaccessible (HTTP ${r.status}).`; break; }
      const ct = (r.headers.get('content-type') || '').toLowerCase();
      const isPlaylist = ct.includes('mpegurl') || ct.includes('text') || /\.m3u8?(\?|#|$)/i.test(url);
      if (!isPlaylist) {
        c.status = 'ok';
        c.statusReason = '';
        await r.body?.cancel();
        break;
      }
      if (!r.headers.get('access-control-allow-origin')) {
        c.statusReason = 'Flux bloqué pour le lecteur web (en-tête CORS Access-Control-Allow-Origin absent).';
        await r.body?.cancel();
        break;
      }
      const text = (await r.text()).replace(/^\uFEFF/, '').trimStart();
      const next = text.split(/\r?\n/).map(l => l.trim()).find(l => l && !l.startsWith('#'));
      if (!text.startsWith('#EXTM3U') || !next) { c.statusReason = 'Playlist HLS invalide ou vide.'; break; }
      url = new URL(next, r.url || url).href;
      if (text.includes('#EXTINF')) {
        const seg = await get(url);
        if (seg.ok) { c.status = 'ok'; c.statusReason = ''; }
        else c.statusReason = `Segment vidéo inaccessible (HTTP ${seg.status}).`;
        await seg.body?.cancel();
        break;
      }
    }
  } catch (e) {
    c.statusReason = e?.name === 'TimeoutError' || e?.name === 'AbortError'
      ? 'Délai d’attente dépassé (source trop lente ou hors ligne).'
      : 'Source inaccessible (erreur réseau ou DNS).';
  }
  c.checkedAt = Date.now();
}
async function checkAll() {
  for (const c of data.channels.filter(x => x.active)) await check(c);
  await save();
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
  const isHlsManifest = lines.some(l => /^#EXT-X-(STREAM-INF|TARGETDURATION|MEDIA-SEQUENCE)\b/i.test(l));
  if (isHlsManifest) return { type: 'hls-stream', entries: [] };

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
        tvgId: attr('tvg-id'),
        logo: attr('tvg-logo'),
        group: attr('group-title'),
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
      if (baseUrl && !/^[a-z]+:/i.test(rawUrl)) {
        try { resolvedUrl = new URL(rawUrl, baseUrl).href; } catch {}
      }
      let resolvedLogo = item.logo;
      if (resolvedLogo && baseUrl && !/^[a-z]+:/i.test(resolvedLogo)) {
        try { resolvedLogo = new URL(resolvedLogo, baseUrl).href; } catch {}
      }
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

let catalogue = { at: 0, list: [] };
async function loadCatalogue() {
  if (Date.now() - catalogue.at < 24 * 3600e3 && catalogue.list.length) return catalogue.list;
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

let syncing = false;
async function syncIPTV() {
  if (syncing) return data.syncStats || null;
  syncing = true;
  const stats = { startedAt: Date.now(), found: 0, added: 0, updated: 0, duplicates: 0, skipped: 0, deactivated: 0, errors: [] };
  try {
    const cfg = inspectAllowedConfig();
    const ids = allAllowedIds();
    stats.errors.push(...cfg.invalid);

    const entries = [];
    const countryCodes = new Set();
    const fallbackIds = [];
    for (const id of ids) {
      const code = codeOf(id);
      if (code) countryCodes.add(code);
      else fallbackIds.push(id);
    }

    for (const code of countryCodes) {
      try {
        const r = await fetch(`https://iptv-org.github.io/iptv/countries/${code}.m3u`, { signal: AbortSignal.timeout(20000) });
        if (r.status === 404) {
          for (const id of ids) if (codeOf(id) === code) fallbackIds.push(id);
          continue;
        }
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const parsed = parseM3U(await r.text(), `https://iptv-org.github.io/iptv/countries/${code}.m3u`);
        entries.push(...parsed.entries.filter(e => isAllowedId(e.tvgId, ids)).map(e => ({ ...e, via: 'iptv-org' })));
      } catch (e) { stats.errors.push(`Pays ${code} : ${e.message}`); }
    }

    if (fallbackIds.length) {
      try {
        const cat = await loadCatalogue();
        for (const e of cat) {
          if (isAllowedId(e.tvgId, fallbackIds)) entries.push({ ...e, urlValid: isHttp(e.url), restricted: false, via: 'iptv-org' });
        }
      } catch (e) { stats.errors.push(`Catalogue global IPTV-org : ${e.message}`); }
    }

    for (const plUrl of cfg.urls) {
      try {
        const r = await fetch(plUrl, { signal: AbortSignal.timeout(20000) });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const raw = (await r.text()).replace(/^\uFEFF/, '');
        if (!raw.trimStart().startsWith('#EXTM3U')) throw new Error('en-tête #EXTM3U absent');
        const parsed = parseM3U(raw, plUrl);
        const isPub = isPublicSourceUrl(plUrl);
        if (parsed.type === 'hls-stream') {
          entries.push({ tvgId: '', name: safeHost(plUrl), group: '', url: plUrl, logo: '', urlValid: true, restricted: false, via: isPub ? 'iptv-org' : 'm3u', fromAuthorizedUrl: !isPub });
        } else {
          entries.push(...parsed.entries.map(e => ({ ...e, via: isPub ? 'iptv-org' : 'm3u', fromAuthorizedUrl: !isPub })));
        }
      } catch (e) { stats.errors.push(`${plUrl} : ${e.message}`); }
    }

    stats.found = entries.length;
    data.ignored ||= [];
    for (const e of entries) {
      if (!e.urlValid || e.restricted || (e.tvgId && data.ignored.includes(e.tvgId))) { stats.skipped++; continue; }
      const rights = e.fromAuthorizedUrl
        ? { ok: true, proof: 'Playlist autorisée dans IPTV_AUTORISEES' }
        : verifyEntryRights({ tvgId: e.tvgId, url: e.url, isPublicCatalog: e.via === 'iptv-org' });
      if (!rights.ok) { stats.skipped++; continue; }

      const old = data.channels.find(c => (e.tvgId && c.tvgId === e.tvgId) || c.url === e.url);
      if (old) {
        if (!old.proof) old.proof = rights.proof;
        if (old.source === 'iptv-org' && old.tvgId === e.tvgId && old.url === old.sourceUrl && old.url !== e.url) {
          Object.assign(old, { url: e.url, sourceUrl: e.url, status: 'unknown', statusReason: '', active: false });
          stats.updated++;
        } else stats.duplicates++;
        continue;
      }
      const code = codeOf(e.tvgId), iso = code === 'uk' ? 'GB' : code.toUpperCase();
      data.channels.push({
        id: randomUUID(), tvgId: e.tvgId || '', source: e.via || 'iptv-org', sourceUrl: e.url, countryCode: iso,
        name: (e.name || 'Sans nom').slice(0, 200), url: e.url, logo: e.logo || '',
        country: countryName(code), continent: Object.keys(CONTINENTS).find(k => CONTINENTS[k].split(' ').includes(code)) || '',
        category: CATEGORIES[(e.group || '').split(';')[0].toLowerCase()] || 'Culture',
        proof: rights.proof, active: false, status: 'unknown', statusReason: '', views: 0, createdAt: Date.now()
      });
      stats.added++;
    }
    for (const c of data.channels) {
      if (c.active && !evaluateChannelRights(c).authorized) {
        c.active = false; stats.deactivated++;
      }
    }
    stats.finishedAt = Date.now();
    data.syncStats = stats;
    await save();
    return stats;
  } finally { syncing = false; }
}

// Gestion configurable des autorisations (Domaines vérifiés & TVG-ID vérifiés)
app.get('/api/admin/rights', admin, (req, res) => {
  res.json({
    authorizedDomains: data.authorizedDomains || [],
    authorizedIds: data.authorizedIds || [],
    envDomains: envDomains(),
    envIds: inspectAllowedConfig().ids,
    publicHostBlocklist: PUBLIC_HOST_BLOCKLIST
  });
});
app.post('/api/admin/rights/domains', admin, wrap(async (req, res) => {
  const raw = String(req.body.domain || '').trim();
  const dom = /^https?:\/\//i.test(raw)
    ? safeHost(raw)
    : raw.toLowerCase().replace(/^(\*\.)+/, '').replace(/^\.+/, '').split('/')[0].split(':')[0];
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(dom)) {
    return res.status(400).json({ error: 'Domaine invalide (exemple attendu : france24.com).' });
  }
  if (isBlockedPublicHost(dom) || /iptv-org/i.test(dom)) {
    return res.status(400).json({ error: 'Domaine refusé : un domaine GitHub, IPTV-org ou d’hébergement de playlists publiques ne constitue pas une preuve d’autorisation.' });
  }
  data.authorizedDomains ||= [];
  if (!data.authorizedDomains.includes(dom)) {
    data.authorizedDomains.push(dom);
    await save();
  }
  res.json({ authorizedDomains: data.authorizedDomains });
}));
app.delete('/api/admin/rights/domains/:domain', admin, wrap(async (req, res) => {
  const dom = decodeURIComponent(req.params.domain).toLowerCase();
  data.authorizedDomains = (data.authorizedDomains || []).filter(x => x !== dom);
  await save(); res.sendStatus(204);
}));
app.post('/api/admin/rights/ids', admin, wrap(async (req, res) => {
  const tvgId = String(req.body.tvgId || '').trim();
  if (!tvgId || /\s/.test(tvgId) || /\.(m3u8?)$/i.test(tvgId) || /^https?:\/\//i.test(tvgId)) {
    return res.status(400).json({ error: 'TVG-ID invalide (exemple attendu : France24.fr@SD).' });
  }
  data.authorizedIds ||= [];
  if (!data.authorizedIds.includes(tvgId)) {
    data.authorizedIds.push(tvgId);
    await save();
  }
  res.json({ authorizedIds: data.authorizedIds });
}));
app.delete('/api/admin/rights/ids/:tvgId', admin, wrap(async (req, res) => {
  const id = decodeURIComponent(req.params.tvgId);
  data.authorizedIds = (data.authorizedIds || []).filter(x => x !== id);
  await save(); res.sendStatus(204);
}));

// Administration IPTV & Catalogue
app.post('/api/admin/iptv/sync', admin, wrap(async (req, res) => {
  if (syncing) return res.status(409).json({ error: 'Synchronisation déjà en cours.' });
  res.json(await syncIPTV());
}));
app.get('/api/admin/iptv/stats', admin, (req, res) => {
  const cfg = inspectAllowedConfig();
  res.json({
    syncing,
    authorized: [...new Set([...cfg.ids, ...cfg.urls, ...(data.authorizedIds || [])])],
    authorizedDomains: allAllowedDomains(),
    invalidConfig: cfg.invalid,
    last: data.syncStats || null,
    imported: data.channels.filter(c => c.source === 'iptv-org').length
  });
});

app.get('/api/admin/catalogue', admin, wrap(async (req, res) => {
  const q = String(req.query.q || '').toLowerCase().trim(), list = await loadCatalogue();
  const found = list.filter(e => q.length === 2 ? codeOf(e.tvgId) === q : e.name.toLowerCase().includes(q));
  res.json({
    total: list.length,
    found: found.length,
    items: found.slice(0, 50).map(e => ({
      ...e,
      authorized: verifyEntryRights({ tvgId: e.tvgId, url: e.url, isPublicCatalog: true }).ok
    }))
  });
}));
app.post('/api/admin/catalogue', admin, wrap(async (req, res) => {
  const e = (await loadCatalogue()).find(x => x.tvgId === req.body.tvgId);
  if (!e) return res.status(404).json({ error: 'Chaîne introuvable dans le catalogue IPTV-org.' });
  if (data.channels.some(c => c.tvgId === e.tvgId || c.url === e.url)) return res.status(409).json({ error: 'Déjà dans votre liste.' });

  const customProof = String(req.body.proof || '').trim();
  const rights = verifyEntryRights({ tvgId: e.tvgId, url: e.url, isPublicCatalog: true });
  const finalProof = rights.ok ? rights.proof : (isValidProofText(customProof) ? customProof.slice(0, 500) : '');
  if (!finalProof) {
    return res.status(403).json({
      error: `Importation refusée pour « ${e.name} » : droits non vérifiés. Ajoutez « ${e.tvgId} » aux TVG-ID autorisés, autorisez son domaine, ou saisissez une preuve valide (hors lien GitHub/public).`
    });
  }

  const code = codeOf(e.tvgId), continent = Object.keys(CONTINENTS).find(k => CONTINENTS[k].split(' ').includes(code)) || '';
  data.channels.push({
    id: randomUUID(), tvgId: e.tvgId, source: 'iptv-org', sourceUrl: e.url, url: e.url, name: e.name, logo: e.logo,
    country: countryName(code), continent,
    category: CATEGORIES[e.group.split(';')[0].toLowerCase()] || 'Culture',
    proof: finalProof, active: false, status: 'unknown', statusReason: '', views: 0, createdAt: Date.now()
  });
  await save(); res.sendStatus(201);
}));

// Playlists M3U / M3U8
const MAX_PAR_PLAYLIST = 200;
const MAX_REMOTE_M3U_BYTES = 10 * 1024 * 1024;
app.get('/api/admin/playlists', admin, (req, res) => res.json(data.playlists || []));
app.post('/api/admin/playlists', admin, wrap(async (req, res) => {
  const fail = (m, code = 400) => res.status(code).json({ error: m });
  const name = String(req.body.name || '').trim().slice(0, 80);
  const url = String(req.body.url || '').trim();
  const sourceType = ['personal', 'provider', 'iptv-org'].includes(req.body.sourceType) ? req.body.sourceType : (isPublicSourceUrl(url) ? 'iptv-org' : 'personal');
  const proof = String(req.body.proof || '').trim().slice(0, 500);
  const wantActive = req.body.active !== false;
  let text = String(req.body.content || '');

  if (!name) return fail('Donnez un nom à la playlist.');
  if (!url && !text.trim()) return fail('Fournissez un lien http/https ou un fichier .m3u / .m3u8.');

  if (url) {
    if (!isHttp(url)) return fail('URL invalide : lien http:// ou https:// obligatoire.');
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(30000) });
      if (!r.ok) return fail(`Playlist inaccessible : HTTP ${r.status}.`);
      text = await r.text();
    } catch (e) {
      return fail(e?.name === 'TimeoutError' || e?.name === 'AbortError'
        ? 'Playlist inaccessible : délai d’attente dépassé.'
        : 'Playlist inaccessible : erreur réseau ou domaine introuvable.');
    }
  }

  text = text.replace(/^\uFEFF/, '');
  const maxLen = url ? MAX_REMOTE_M3U_BYTES : 1000000;
  if (text.length > maxLen) return fail(`Playlist trop volumineuse (${Math.round(maxLen / 1024)} Ko maximum).`);
  if (!text.trimStart().startsWith('#EXTM3U')) return fail('Format M3U/M3U8 invalide : en-tête #EXTM3U manquant.');

  const isPublicCatalog = isPublicSourceUrl(url) || sourceType === 'iptv-org';
  const parsed = parseM3U(text, url);
  let entries = parsed.entries;

  if (parsed.type === 'hls-stream') {
    if (!url) return fail('Ce fichier .m3u8 est un manifeste de flux HLS unique (pas une liste de chaînes). Utilisez son URL http/https.');
    entries = [{ tvgId: '', logo: '', group: '', name, url, urlValid: true, restricted: false }];
  }
  if (!entries.length) return fail('Aucune chaîne exploitable trouvée dans cette playlist.');

  if (!isPublicCatalog && !isValidProofText(proof) && !matchingDomain(url)) {
    return fail('Autorisations non vérifiées : précisez une preuve valide des droits (hors lien GitHub/public) ou autorisez le domaine.');
  }

  const playlist = {
    id: randomUUID(), name, sourceType, url: url || '',
    proof: isPublicCatalog ? 'Vérification individuelle' : (isValidProofText(proof) ? proof : matchingDomain(url)),
    createdAt: Date.now()
  };
  const stats = { total: entries.length, added: 0, duplicates: 0, skipped: 0, truncated: 0, reasons: [] };
  const addReason = msg => { if (stats.reasons.length < 15 && !stats.reasons.includes(msg)) stats.reasons.push(msg); };

  for (const e of entries) {
    if (!e.urlValid) { stats.skipped++; addReason(`${e.name || 'Chaîne'} : URL invalide ou non HTTP/HTTPS.`); continue; }
    if (e.restricted) { stats.skipped++; addReason(`${e.name || e.url} : flux restreint par en-têtes HTTP (incompatible lecteur web).`); continue; }
    const rights = verifyEntryRights({ tvgId: e.tvgId, url: e.url, isPublicCatalog, sourceType, proof });
    if (!rights.ok) { stats.skipped++; addReason(`${e.name || e.tvgId || e.url} : ${rights.reason}`); continue; }
    if (data.channels.some(c => c.url === e.url || (e.tvgId && c.tvgId === e.tvgId))) { stats.duplicates++; continue; }
    if (stats.added >= MAX_PAR_PLAYLIST) { stats.truncated++; continue; }

    const code = codeOf(e.tvgId);
    const continent = Object.keys(CONTINENTS).find(k => CONTINENTS[k].split(' ').includes(code)) || '';
    data.channels.push({
      id: randomUUID(), tvgId: e.tvgId || '', source: isPublicCatalog ? 'iptv-org' : 'm3u', sourceUrl: e.url,
      playlistId: playlist.id, name: (e.name || 'Sans nom').slice(0, 200), url: e.url, logo: e.logo || '',
      country: countryName(code), continent,
      category: CATEGORIES[(e.group || '').split(';')[0].toLowerCase()] || 'Culture',
      proof: rights.proof, active: wantActive, status: 'unknown', statusReason: '', views: 0, createdAt: Date.now()
    });
    stats.added++;
  }

  if (stats.added === 0) {
    return fail(
      `Aucune chaîne importée (${entries.length} analysée(s), ${stats.duplicates} doublon(s), ${stats.skipped} ignorée(s)).` +
      (stats.reasons.length ? ' Détails : ' + stats.reasons.slice(0, 3).join(' | ') : '')
    );
  }

  (data.playlists ||= []).push(playlist);
  await save();
  res.json(stats);
}));
app.delete('/api/admin/playlists/:id', admin, wrap(async (req, res) => {
  data.playlists = (data.playlists || []).filter(p => p.id !== req.params.id);
  data.channels = data.channels.filter(c => c.playlistId !== req.params.id);
  await save(); res.sendStatus(204);
}));

app.get('/api/admin/channels', admin, (req, res) =>
  res.json(data.channels.map(c => ({ ...c, rights: evaluateChannelRights(c) }))));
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
  if (c.proof && !isValidProofText(c.proof)) return res.status(400).json({ error: 'Preuve invalide : un lien GitHub ou une mention « playlist publique » ne constitue pas une autorisation.' });
  const candidate = { id: randomUUID(), logo: '', active: true, status: 'unknown', statusReason: '', views: 0, createdAt: Date.now(), ...c };
  const rights = evaluateChannelRights(candidate);
  if (!rights.authorized) return res.status(400).json({ error: 'Ajout refusé : ' + rights.reason });
  data.channels.push(candidate);
  await save(); res.sendStatus(201);
}));
app.put('/api/admin/channels/:id', admin, wrap(async (req, res) => {
  const c = data.channels.find(x => x.id === req.params.id), o = clean(req.body);
  if (!c) return res.sendStatus(404);
  if (!validUrl(o.url) || !validUrl(o.logo)) return res.status(400).json({ error: 'Liens http ou https seulement.' });
  if (typeof o.proof === 'string' && o.proof.trim() && !isValidProofText(o.proof)) {
    return res.status(400).json({ error: 'Preuve invalide : un lien GitHub ou une mention « playlist publique » ne constitue pas une autorisation.' });
  }
  if (o.url && o.url !== c.url) { c.status = 'unknown'; c.statusReason = ''; }
  if (o.refused) Object.assign(o, { active: false });
  if (o.active === true) {
    if (!(o.url ?? c.url)) return res.status(400).json({ error: 'Publication impossible : lien de flux manquant. Cliquez sur "Modifier" pour ajouter une URL.' });
    if (o.refused ?? c.refused) return res.status(400).json({ error: 'Publication impossible : chaîne refusée. Cliquez d’abord sur "Réexaminer".' });
    const rights = evaluateChannelRights({ ...c, ...o });
    if (!rights.authorized) return res.status(400).json({ error: 'Publication impossible : ' + rights.reason });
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
app.use((err, req, res, next) => { console.error(err); res.status(err.status || 500).json({ error: err.type === 'entity.too.large' ? 'Fichier trop volumineux pour le serveur.' : 'Erreur du serveur.' }); });

(async () => {
  if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET manquant');
  data = await load();
  data.authorizedDomains ||= [];
  data.authorizedIds ||= [];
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