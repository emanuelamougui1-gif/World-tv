const express = require('express'), bcrypt = require('bcryptjs'), path = require('path');
const { randomUUID } = require('crypto');
const { load, save } = require('./db');
const { sign, guard } = require('./auth');
let data;
const app = express(), user = guard(() => data), admin = guard(() => data, true);
const wrap = f => (req, res, next) => Promise.resolve(f(req, res, next)).catch(next);
app.set('trust proxy', 1);
app.use('/api/admin/playlists', express.json({ limit: '600kb' }));
app.use('/api/admin/iptv', express.json({ limit: '2mb' }));
app.use(express.json({ limit: '50kb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

const hits = new Map();
setInterval(() => hits.clear(), 15 * 60e3);
const limit = (req, res, next) => {
  const n = (hits.get(req.ip) || 0) + 1; hits.set(req.ip, n);
  n > 30 ? res.status(429).json({ error: 'Trop d’essais. Réessayez plus tard.' }) : next();
};
const pub = u => ({ email: u.email, role: u.role, favorites: u.favorites, history: u.history });
const make = async (email, password, role = 'user') => ({
  id: randomUUID(),
  email,
  role,
  hash: await bcrypt.hash(password, 10),
  favorites: [],
  history: []
});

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

const publicChannel = c => ({
  id: c.id,
  name: c.name,
  country: c.country || '',
  continent: c.continent || '',
  category: c.category || 'Autres',
  language: c.language || '',
  logo: c.logo || '',
  url: c.url,
  status: c.status || 'unknown',
  views: c.views || 0,
  createdAt: c.createdAt || 0,
  active: !!c.active
});

app.get('/api/channels', (req, res) => res.json(data.channels.filter(c => c.active).map(publicChannel)));
app.post('/api/channels/:id/view', wrap(async (req, res) => {
  const c = data.channels.find(x => x.id === req.params.id);
  if (c) { c.views = (c.views || 0) + 1; await save(); }
  res.sendStatus(204);
}));

const isHttp = s => typeof s === 'string' && /^https?:\/\//i.test(s);
const validUrl = s => !s || isHttp(s);

function isSafeExternalUrl(raw) {
  if (!isHttp(raw)) return false;
  try {
    const u = new URL(raw);
    const h = u.hostname.toLowerCase();
    if (!h || h === 'localhost' || h.endsWith('.local') || h === '::1' || h === '[::1]') return false;
    if (/^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h)) return false;
    return true;
  } catch {
    return false;
  }
}

function maskUrl(raw) {
  try {
    const u = new URL(raw);
    if (u.username || u.password) {
      u.username = u.username ? '***' : '';
      u.password = u.password ? '***' : '';
    }
    for (const [k] of u.searchParams) {
      if (/pass|pwd|pw|token|key|secret|auth|user|sig|access/i.test(k)) {
        u.searchParams.set(k, '***');
      }
    }
    return u.toString();
  } catch {
    return '***';
  }
}

// Vérification des flux : playlist HLS (+ premier segment) ou flux média HTTP/HTTPS
const get = (url, ms = 10000) => fetch(url, { signal: AbortSignal.timeout(ms), headers: { Origin: 'https://example.com' } });
async function check(c, timeoutMs = 10000) {
  if (!c.url) { c.status = 'unknown'; c.checkedAt = Date.now(); return; }
  c.status = 'down';
  try {
    let url = c.url;
    for (let depth = 0; depth < 3; depth++) {
      const r = await get(url, timeoutMs);
      if (!r.ok) { await r.body?.cancel(); break; }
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
        const seg = await get(url, timeoutMs);
        if (seg.ok) c.status = 'ok';
        await seg.body?.cancel();
        break;
      }
    }
  } catch {}
  c.checkedAt = Date.now();
}

let checkingAll = false;
async function checkAll() {
  if (checkingAll) return;
  checkingAll = true;
  try {
    const activeChannels = data.channels.filter(x => x.active);
    const concurrency = 8;
    let idx = 0;
    const workers = Array.from({ length: Math.min(concurrency, activeChannels.length) }, async () => {
      while (idx < activeChannels.length) {
        const c = activeChannels[idx++];
        await check(c, 8000);
      }
    });
    await Promise.all(workers);
    await save();
  } finally {
    checkingAll = false;
  }
}

// Référentiels de continents, pays et catégories
const CONTINENTS = {
  Afrique: 'dz ao bj bw bf bi cm cv cf td km cg cd ci dj eg gq er sz et ga gm gh gn gw ke ls lr ly mg mw ml mr mu ma mz na ne ng rw st sn sc sl so za ss sd tz tg tn ug zm zw',
  Europe: 'al ad at by be ba bg hr cy cz dk ee fi fr de gr hu is ie it lv li lt lu mt md mc me nl mk no pl pt ro ru sm rs sk si es se ch ua uk gb va xk',
  'Amérique': 'ag ar bs bb bz bo br ca cl co cr cu dm do ec sv gd gt gy ht hn jm mx ni pa py pe kn lc vc sr tt us uy ve pr',
  Asie: 'af am az bd bt bn kh cn ge in id jp kz kg la my mv mn mm np kp pk ph sg kr lk tw tj th tl tm uz vn hk mo',
  'Moyen-Orient': 'bh ir iq il jo kw lb om ps qa sa sy tr ae ye',
  'Océanie': 'au fj ki mh fm nr nz pw pg ws sb to tv vu'
};
const CATEGORIES = {
  news: 'Actualités', sports: 'Sports', movies: 'Films', entertainment: 'Divertissement',
  series: 'Séries', music: 'Musique', documentary: 'Documentaires', kids: 'Enfants',
  animation: 'Enfants', religious: 'Religions'
};
const regions = new Intl.DisplayNames(['fr'], { type: 'region' });
const allowed = () => (process.env.IPTV_AUTORISEES || '').split(',').map(x => x.trim()).filter(Boolean);
const codeOf = id => id.split('@')[0].split('.').pop().toLowerCase();

const yieldTick = () => new Promise(r => setImmediate(r));

// Parseur M3U / M3U8 avancé (gère milliers d'entrées, attributs variés, DRM/restrictions)
function parseM3U(text) {
  const out = [];
  let item = null;
  const cleanText = String(text || '').replace(/^\uFEFF/, '');
  const lines = cleanText.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF')) {
      const attr = k => {
        const m = line.match(new RegExp(`(?:^|\\s)${k}=(?:"([^"]*)"|'([^']*)'|([^\\s,]+))`, 'i'));
        return m ? (m[1] ?? m[2] ?? m[3] ?? '').trim() : '';
      };
      // Extraction fiable du nom après la virgule hors guillemets
      let inQuotes = false, quoteChar = '', commaIdx = -1;
      for (let j = 0; j < line.length; j++) {
        const ch = line[j];
        if ((ch === '"' || ch === "'") && line[j - 1] !== '\\') {
          if (!inQuotes) { inQuotes = true; quoteChar = ch; }
          else if (quoteChar === ch) { inQuotes = false; }
        } else if (ch === ',' && !inQuotes) {
          commaIdx = j;
        }
      }
      const rawName = commaIdx >= 0 ? line.slice(commaIdx + 1).trim() : '';
      const name = rawName || attr('tvg-name');
      item = {
        tvgId: attr('tvg-id'),
        logo: attr('tvg-logo') || attr('logo'),
        group: attr('group-title'),
        countryAttr: attr('tvg-country') || attr('country'),
        language: attr('tvg-language') || attr('language'),
        name,
        restricted: /http-(referrer|user-agent)=/i.test(line),
        drm: false
      };
    } else if (item && line.startsWith('#EXTGRP:') && !item.group) {
      item.group = line.slice(8).trim();
    } else if (item && /^#EXTVLCOPT:http-/i.test(line)) {
      item.restricted = true;
    } else if (item && /^#KODIPROP:.*(license_type|license_key|drm)/i.test(line)) {
      item.drm = true;
      item.restricted = true;
    } else if (line.startsWith('#EXT-X-KEY') || line.startsWith('#EXT-X-SESSION-KEY')) {
      if (/URI=/i.test(line) && !/METHOD=NONE/i.test(line)) {
        if (item) { item.drm = true; item.restricted = true; }
      }
    } else if (item && !line.startsWith('#')) {
      out.push({ ...item, url: line });
      item = null;
    }
  }
  return out;
}

const REGION_BY_NAME = (() => {
  const map = new Map();
  for (const [continent, codes] of Object.entries(CONTINENTS)) {
    for (const c of codes.split(' ')) {
      const iso = c === 'uk' ? 'GB' : c.toUpperCase();
      try {
        const frName = regions.of(iso);
        if (frName) map.set(frName.toLowerCase(), { country: frName, continent, code: c });
      } catch {}
    }
  }
  return map;
})();

function detectContinentFromText(str) {
  const s = String(str || '').toLowerCase();
  if (!s) return '';
  if (/\b(afrique|africa)\b/i.test(s)) return 'Afrique';
  if (/\b(europe|europ[eé]en)\b/i.test(s)) return 'Europe';
  if (/\b(am[eé]rique|america|americas|usa|latam|latin america|north america|south america)\b/i.test(s)) return 'Amérique';
  if (/\b(asie|asia)\b/i.test(s)) return 'Asie';
  if (/\b(moyen[- ]orient|middle[- ]east|mena|arab)\b/i.test(s)) return 'Moyen-Orient';
  if (/\b(oc[eé]anie|oceania|pacific)\b/i.test(s)) return 'Océanie';
  return '';
}

function classifyCategoryFromGroup(group) {
  const raw = String(group || '').toLowerCase().trim();
  if (!raw) return 'Autres';
  const parts = raw.split(/[;|,/]+/).map(p => p.trim()).filter(Boolean);
  for (const p of [raw, ...parts]) {
    if (/(actualit|news|info|journal|bfm|24\/7 news|breaking)/i.test(p)) return 'Actualités';
    if (/(sport|football|soccer|basket|tennis|golf|racing|f1|mma|boxing|ufc)/i.test(p)) return 'Sports';
    if (/(s[eé]rie|series|drama|novelas|telenovela|sitcom)/i.test(p)) return 'Séries';
    if (/(film|movie|cin[eé]ma|cinema|action|horreur|thriller)/i.test(p)) return 'Films';
    if (/(enfant|kids|jeunesse|cartoon|animation|anime|disney|junior)/i.test(p)) return 'Enfants';
    if (/(musique|music|hits|mtv|concert|clip|radio)/i.test(p)) return 'Musique';
    if (/(documentaire|documentary|documentaries|docu|science|nature|histoire|history|discovery|geo|animal)/i.test(p)) return 'Documentaires';
    if (/(divertissement|entertainment|g[eé]n[eé]ral|general|vari[eé]t[eé]|lifestyle|com[eé]die|comedy|show)/i.test(p)) return 'Divertissement';
    if (/(religion|religious|religieux|christian|islam|gospel|catholi|coranic|quran|church)/i.test(p)) return 'Religions';
    if (/(culture|education|[eé]ducation|art)/i.test(p)) return 'Culture';
  }
  return 'Autres';
}

function classifyEntry(e) {
  let country = '';
  let continent = '';
  let countryCode = '';

  const cAttr = String(e.countryAttr || '').trim();
  if (cAttr) {
    if (/^[a-z]{2}$/i.test(cAttr)) {
      const code = cAttr.toLowerCase() === 'uk' ? 'gb' : cAttr.toLowerCase();
      countryCode = code.toUpperCase();
      try { country = regions.of(countryCode) || cAttr; } catch { country = cAttr; }
      continent = Object.keys(CONTINENTS).find(k => CONTINENTS[k].split(' ').includes(cAttr.toLowerCase())) || '';
    } else {
      const known = REGION_BY_NAME.get(cAttr.toLowerCase());
      if (known) {
        country = known.country;
        continent = known.continent;
        countryCode = known.code.toUpperCase();
      } else {
        country = cAttr;
      }
    }
  } else if (e.tvgId) {
    const candidate = codeOf(e.tvgId);
    if (/^[a-z]{2}$/.test(candidate)) {
      const cont = Object.keys(CONTINENTS).find(k => CONTINENTS[k].split(' ').includes(candidate));
      if (cont) {
        const iso = candidate === 'uk' ? 'GB' : candidate.toUpperCase();
        countryCode = iso;
        continent = cont;
        try { country = regions.of(iso) || ''; } catch {}
      }
    }
  }

  if (!continent && e.group) {
    continent = detectContinentFromText(e.group);
  }
  const category = classifyCategoryFromGroup(e.group);
  return {
    country,
    continent,
    countryCode,
    category,
    language: String(e.language || '').trim().slice(0, 80)
  };
}

// Synchronisation IPTV-org existante (variable IPTV_AUTORISEES)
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
      data.channels.push({
        id: randomUUID(), tvgId: e.tvgId, source: 'iptv-org', sourceUrl: e.url, countryCode: iso,
        name: e.name.slice(0, 200), url: e.url, logo: isHttp(e.logo) ? e.logo : '',
        country: regions.of(iso), continent: Object.keys(CONTINENTS).find(k => CONTINENTS[k].split(' ').includes(code)) || '',
        category: CATEGORIES[e.group.split(';')[0].toLowerCase()] || 'Culture',
        language: e.language || '', active: false, status: 'unknown', views: 0, createdAt: Date.now()
      });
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

// =========================================================================
// CENTRE D'IMPORTATION IPTV : Analyse, Import massif, Sync intelligente & Cron
// =========================================================================
const jobs = new Map();
let activeJobId = null;

async function fetchPlaylistText(url) {
  if (!isSafeExternalUrl(url)) throw new Error('URL HTTP/HTTPS externe invalide ou non autorisée.');
  const r = await fetch(url, { signal: AbortSignal.timeout(30000), headers: { 'User-Agent': 'WORLD-TV-IPTV/1.0' } });
  if (!r.ok) throw new Error(`Playlist inaccessible (HTTP ${r.status}).`);
  const text = (await r.text()).replace(/^\uFEFF/, '');
  if (!text.trimStart().startsWith('#EXTM3U')) {
    throw new Error('Le fichier ne commence pas par #EXTM3U (playlist M3U/M3U8 invalide).');
  }
  const entries = parseM3U(text);
  if (!entries.length && /#EXT-X-STREAM-INF/i.test(text)) {
    throw new Error('Ce lien correspond à un flux vidéo HLS direct, pas à une playlist de chaînes IPTV.');
  }
  return entries;
}

function summarizeAnalysis(entries) {
  const seenUrl = new Set();
  const seenTvg = new Set();
  const existingUrls = new Set(data.channels.map(c => c.url));
  const existingTvg = new Set(data.channels.map(c => c.tvgId).filter(Boolean));

  let validCount = 0, skippedCount = 0, newCount = 0, existingCount = 0, duplicateInPlaylistCount = 0;
  const categoriesBreakdown = {}, continentsBreakdown = {};
  const sample = [];

  for (const e of entries) {
    if (!isHttp(e.url) || e.restricted || e.drm || !e.name) {
      skippedCount++;
      continue;
    }
    if (seenUrl.has(e.url) || (e.tvgId && seenTvg.has(e.tvgId))) {
      duplicateInPlaylistCount++;
      continue;
    }
    seenUrl.add(e.url);
    if (e.tvgId) seenTvg.add(e.tvgId);
    validCount++;

    const meta = classifyEntry(e);
    categoriesBreakdown[meta.category] = (categoriesBreakdown[meta.category] || 0) + 1;
    const contKey = meta.continent || 'Non précisé';
    continentsBreakdown[contKey] = (continentsBreakdown[contKey] || 0) + 1;

    const already = existingUrls.has(e.url) || (e.tvgId && existingTvg.has(e.tvgId));
    if (already) existingCount++;
    else newCount++;

    if (sample.length < 60) {
      sample.push({
        name: e.name.slice(0, 200),
        logo: isHttp(e.logo) ? e.logo : '',
        country: meta.country,
        continent: meta.continent,
        category: meta.category,
        language: meta.language,
        status: already ? 'existante' : 'nouvelle'
      });
    }
  }

  return {
    totalDetected: entries.length,
    validCount,
    skippedCount,
    newCount,
    existingCount,
    duplicateInPlaylistCount,
    categoriesBreakdown,
    continentsBreakdown,
    sample
  };
}

function createJob(type, playlistIds, trigger = 'manual') {
  const id = randomUUID();
  const job = {
    id,
    type,
    trigger,
    playlistIds,
    status: 'running',
    phase: 'Initialisation…',
    percent: 0,
    processed: 0,
    total: 0,
    report: {
      totalDetected: 0,
      added: 0,
      updated: 0,
      duplicates: 0,
      unavailable: 0,
      skipped: 0,
      missingPreserved: 0,
      errors: 0,
      errorMessages: []
    },
    startedAt: Date.now(),
    finishedAt: null
  };
  jobs.set(id, job);
  // Garder les 20 derniers jobs en mémoire
  if (jobs.size > 20) {
    const oldest = jobs.keys().next().value;
    jobs.delete(oldest);
  }
  return job;
}

async function runPlaylistSyncJob(job, playlistsToRun, { checkStreams = true } = {}) {
  try {
    const byUrl = new Map();
    const byPlaylistTvg = new Map();
    const byGlobalTvg = new Map();
    for (const c of data.channels) {
      byUrl.set(c.url, c);
      if (c.tvgId) {
        if (c.playlistId) byPlaylistTvg.set(`${c.playlistId}::${c.tvgId}`, c);
        if (!byGlobalTvg.has(c.tvgId)) byGlobalTvg.set(c.tvgId, c);
      }
    }

    const touchedChannels = [];
    const totalPlaylists = playlistsToRun.length;

    for (let pIdx = 0; pIdx < totalPlaylists; pIdx++) {
      const pl = playlistsToRun[pIdx];
      job.phase = `Téléchargement de "${pl.name}" (${pIdx + 1}/${totalPlaylists})…`;
      let entries = [];
      try {
        entries = await fetchPlaylistText(pl.url);
      } catch (err) {
        job.report.errors++;
        job.report.errorMessages.push(`${pl.name} : ${err.message}`);
        continue;
      }

      job.report.totalDetected += entries.length;
      job.total += entries.length;
      job.phase = `Traitement des chaînes de "${pl.name}"…`;

      const seenInThisRun = new Set();
      const seenUrlInPlaylist = new Set();
      const checkWeight = checkStreams ? 50 : 100;
      const BATCH = 200;

      for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        job.processed++;

        if (!isHttp(e.url) || e.restricted || e.drm || !e.name) {
          job.report.skipped++;
        } else if (seenUrlInPlaylist.has(e.url)) {
          job.report.duplicates++;
        } else {
          seenUrlInPlaylist.add(e.url);
          const meta = classifyEntry(e);
          const cleanName = e.name.slice(0, 200);
          const cleanLogo = isHttp(e.logo) ? e.logo : '';

          let existing = null;
          if (e.tvgId) {
            existing = byPlaylistTvg.get(`${pl.id}::${e.tvgId}`) || byGlobalTvg.get(e.tvgId) || null;
          }
          if (!existing) existing = byUrl.get(e.url) || null;

          if (existing) {
            if (seenInThisRun.has(existing.id)) {
              job.report.duplicates++;
            } else {
              seenInThisRun.add(existing.id);
              let changed = false;

              if (existing.url !== e.url && existing.playlistId === pl.id) {
                byUrl.delete(existing.url);
                existing.url = e.url;
                existing.status = 'unknown';
                byUrl.set(e.url, existing);
                changed = true;
              }
              if (cleanLogo && existing.logo !== cleanLogo) { existing.logo = cleanLogo; changed = true; }
              if (cleanName && existing.name !== cleanName && existing.playlistId === pl.id) { existing.name = cleanName; changed = true; }
              if (meta.country && existing.country !== meta.country) { existing.country = meta.country; changed = true; }
              if (meta.language && existing.language !== meta.language) { existing.language = meta.language; changed = true; }
              if (!existing.categoryLocked) {
                if (meta.category && existing.category !== meta.category) { existing.category = meta.category; changed = true; }
                if (meta.continent && existing.continent !== meta.continent) { existing.continent = meta.continent; changed = true; }
              }
              if (existing.missingInPlaylist) { existing.missingInPlaylist = false; changed = true; }
              existing.lastSeenAt = Date.now();

              if (changed) job.report.updated++;
              else job.report.duplicates++;
              touchedChannels.push(existing);
            }
          } else {
            const ch = {
              id: randomUUID(),
              tvgId: e.tvgId || '',
              source: 'iptv-playlist',
              playlistId: pl.id,
              name: cleanName,
              url: e.url,
              logo: cleanLogo,
              country: meta.country,
              continent: meta.continent,
              category: meta.category,
              language: meta.language,
              group: String(e.group || '').slice(0, 150),
              active: true,
              status: 'unknown',
              views: 0,
              createdAt: Date.now(),
              lastSeenAt: Date.now()
            };
            data.channels.push(ch);
            byUrl.set(ch.url, ch);
            if (ch.tvgId) {
              byPlaylistTvg.set(`${pl.id}::${ch.tvgId}`, ch);
              if (!byGlobalTvg.has(ch.tvgId)) byGlobalTvg.set(ch.tvgId, ch);
            }
            seenInThisRun.add(ch.id);
            job.report.added++;
            touchedChannels.push(ch);
          }
        }

        if (i % BATCH === 0) {
          job.percent = Math.min(checkWeight, Math.round((job.processed / Math.max(1, job.total)) * checkWeight));
          await yieldTick();
        }
      }

      // Préserver les chaînes absentes de cette synchronisation sans jamais les supprimer massivement
      for (const c of data.channels) {
        if (c.playlistId === pl.id && !seenInThisRun.has(c.id)) {
          c.missingInPlaylist = true;
          job.report.missingPreserved++;
        }
      }

      pl.lastSyncAt = Date.now();
      pl.lastChannelCount = seenInThisRun.size;
    }

    // Sauvegarde immédiate pour rendre toutes les chaînes importées disponibles sur le site public
    await save();

    // Vérification par lots des flux importés/synchronisés (sans bloquer le serveur)
    if (checkStreams && touchedChannels.length > 0) {
      job.phase = `Vérification de la disponibilité des flux (0/${touchedChannels.length})…`;
      const CONCURRENCY = 15;
      let checked = 0;
      let cursor = 0;

      const workers = Array.from({ length: Math.min(CONCURRENCY, touchedChannels.length) }, async () => {
        while (cursor < touchedChannels.length) {
          const ch = touchedChannels[cursor++];
          await check(ch, 5000);
          if (ch.status === 'down') job.report.unavailable++;
          checked++;
          if (checked % 25 === 0 || checked === touchedChannels.length) {
            job.phase = `Vérification de la disponibilité des flux (${checked}/${touchedChannels.length})…`;
            job.percent = 50 + Math.round((checked / touchedChannels.length) * 50);
          }
          if (checked % 200 === 0) await save();
        }
      });
      await Promise.all(workers);
      await save();
    } else {
      // Compter les flux déjà marqués indisponibles parmi les chaînes concernées
      job.report.unavailable = touchedChannels.filter(c => c.status === 'down').length;
    }

    job.percent = 100;
    job.status = 'completed';
    job.phase = 'Synchronisation terminée';
    job.finishedAt = Date.now();

    const historyEntry = {
      id: job.id,
      type: job.type,
      trigger: job.trigger,
      playlistNames: playlistsToRun.map(p => p.name),
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      ...job.report
    };
    for (const pl of playlistsToRun) pl.lastReport = historyEntry;
    data.syncHistory = [historyEntry, ...(data.syncHistory || [])].slice(0, 50);
    await save();
  } catch (err) {
    job.status = 'failed';
    job.phase = err.message || 'Erreur pendant la synchronisation';
    job.report.errors++;
    job.report.errorMessages.push(job.phase);
    job.finishedAt = Date.now();
  } finally {
    if (activeJobId === job.id) activeJobId = null;
  }
}

function startAsyncSync(type, playlistsToRun, opts = {}) {
  if (activeJobId && jobs.get(activeJobId)?.status === 'running') {
    const err = new Error('Une importation ou synchronisation est déjà en cours.');
    err.status = 409;
    throw err;
  }
  const job = createJob(type, playlistsToRun.map(p => p.id), opts.trigger || 'manual');
  activeJobId = job.id;
  setImmediate(() => runPlaylistSyncJob(job, playlistsToRun, opts));
  return job;
}

const publicPlaylist = p => ({
  id: p.id,
  name: p.name,
  maskedUrl: maskUrl(p.url),
  scheduleHours: p.scheduleHours || 0,
  autoCheck: p.autoCheck !== false,
  createdAt: p.createdAt,
  lastSyncAt: p.lastSyncAt || null,
  lastChannelCount: p.lastChannelCount || 0,
  lastReport: p.lastReport || null
});

app.get('/api/admin/iptv/dashboard', admin, (req, res) => {
  res.json({
    playlists: (data.iptvPlaylists || []).map(publicPlaylist),
    activeJob: activeJobId ? jobs.get(activeJobId) || null : null,
    history: data.syncHistory || [],
    totalChannels: data.channels.length,
    activeChannels: data.channels.filter(c => c.active).length
  });
});

app.post('/api/admin/iptv/playlists', admin, wrap(async (req, res) => {
  const url = String(req.body.url || '').trim();
  if (!isSafeExternalUrl(url)) return res.status(400).json({ error: 'Entrez une URL M3U ou M3U8 HTTP/HTTPS valide.' });
  let name = String(req.body.name || '').trim().slice(0, 80);
  if (!name) {
    try { name = new URL(url).hostname; } catch { name = 'Playlist IPTV'; }
  }
  const scheduleHours = [0, 6, 12, 24].includes(Number(req.body.scheduleHours)) ? Number(req.body.scheduleHours) : 0;
  const autoCheck = req.body.autoCheck !== false;

  let pl = data.iptvPlaylists.find(p => p.url === url);
  if (pl) {
    Object.assign(pl, { name, scheduleHours, autoCheck });
  } else {
    pl = { id: randomUUID(), name, url, scheduleHours, autoCheck, createdAt: Date.now(), lastSyncAt: null, lastReport: null };
    data.iptvPlaylists.push(pl);
  }
  await save();
  res.json({ playlist: publicPlaylist(pl) });
}));

app.patch('/api/admin/iptv/playlists/:id', admin, wrap(async (req, res) => {
  const pl = (data.iptvPlaylists || []).find(p => p.id === req.params.id);
  if (!pl) return res.status(404).json({ error: 'Playlist introuvable.' });
  if (typeof req.body.name === 'string' && req.body.name.trim()) pl.name = req.body.name.trim().slice(0, 80);
  if ([0, 6, 12, 24].includes(Number(req.body.scheduleHours))) pl.scheduleHours = Number(req.body.scheduleHours);
  if (typeof req.body.autoCheck === 'boolean') pl.autoCheck = req.body.autoCheck;
  await save();
  res.json({ playlist: publicPlaylist(pl) });
}));

app.delete('/api/admin/iptv/playlists/:id', admin, wrap(async (req, res) => {
  data.iptvPlaylists = (data.iptvPlaylists || []).filter(p => p.id !== req.params.id);
  if (req.query.deleteChannels === '1') {
    data.channels = data.channels.filter(c => c.playlistId !== req.params.id);
  }
  await save();
  res.sendStatus(204);
}));

app.post('/api/admin/iptv/analyze', admin, wrap(async (req, res) => {
  let targetUrl = String(req.body.url || '').trim();
  if (!targetUrl && req.body.playlistId) {
    const pl = (data.iptvPlaylists || []).find(p => p.id === req.body.playlistId);
    if (!pl) return res.status(404).json({ error: 'Playlist introuvable.' });
    targetUrl = pl.url;
  }
  if (!isSafeExternalUrl(targetUrl)) return res.status(400).json({ error: 'URL M3U/M3U8 invalide ou absente.' });
  const entries = await fetchPlaylistText(targetUrl);
  res.json(summarizeAnalysis(entries));
}));

app.post('/api/admin/iptv/import', admin, wrap(async (req, res) => {
  let pl = req.body.playlistId ? (data.iptvPlaylists || []).find(p => p.id === req.body.playlistId) : null;
  const rawUrl = String(req.body.url || '').trim();
  if (!pl && rawUrl) {
    if (!isSafeExternalUrl(rawUrl)) return res.status(400).json({ error: 'URL M3U/M3U8 invalide.' });
    let name = String(req.body.name || '').trim().slice(0, 80);
    if (!name) { try { name = new URL(rawUrl).hostname; } catch { name = 'Playlist IPTV'; } }
    const scheduleHours = [0, 6, 12, 24].includes(Number(req.body.scheduleHours)) ? Number(req.body.scheduleHours) : 0;
    const autoCheck = req.body.autoCheck !== false;
    pl = data.iptvPlaylists.find(p => p.url === rawUrl);
    if (!pl) {
      pl = { id: randomUUID(), name, url: rawUrl, scheduleHours, autoCheck, createdAt: Date.now(), lastSyncAt: null, lastReport: null };
      data.iptvPlaylists.push(pl);
      await save();
    }
  }
  if (!pl) return res.status(400).json({ error: 'Connectez ou sélectionnez une playlist avant d’importer.' });
  const checkStreams = req.body.autoCheck !== undefined ? !!req.body.autoCheck : pl.autoCheck !== false;
  const job = startAsyncSync('import', [pl], { checkStreams, trigger: 'manual' });
  res.status(202).json({ jobId: job.id, job });
}));

app.post('/api/admin/iptv/sync-now', admin, wrap(async (req, res) => {
  let targets = [];
  if (req.body.playlistId) {
    const pl = (data.iptvPlaylists || []).find(p => p.id === req.body.playlistId);
    if (!pl) return res.status(404).json({ error: 'Playlist introuvable.' });
    targets = [pl];
  } else {
    targets = [...(data.iptvPlaylists || [])];
  }
  if (!targets.length) return res.status(400).json({ error: 'Aucune playlist connectée à synchroniser.' });
  const checkStreams = req.body.autoCheck !== undefined ? !!req.body.autoCheck : targets.some(p => p.autoCheck !== false);
  const job = startAsyncSync('sync', targets, { checkStreams, trigger: 'manual' });
  res.status(202).json({ jobId: job.id, job });
}));

app.get('/api/admin/iptv/jobs/:id', admin, (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: 'Tâche introuvable.' });
  res.json(job);
});

// Routes d'administration historiques conservées
app.post('/api/admin/iptv/sync', admin, wrap(async (req, res) => {
  if (syncing) return res.status(409).json({ error: 'Synchronisation déjà en cours.' });
  res.json(await syncIPTV());
}));
app.get('/api/admin/iptv/stats', admin, (req, res) => res.json({
  syncing,
  authorized: allowed(),
  last: data.syncStats || null,
  imported: data.channels.filter(c => c.source === 'iptv-org').length
}));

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
  data.channels.push({
    id: randomUUID(), tvgId: e.tvgId, source: 'm3u', url: e.url, name: e.name, logo: e.logo,
    country: continent ? regions.of(code === 'uk' ? 'GB' : code.toUpperCase()) : 'Non précisé', continent,
    category: CATEGORIES[e.group.split(';')[0].toLowerCase()] || 'Culture', language: '', active: false, status: 'unknown', views: 0, createdAt: Date.now()
  });
  await save(); res.sendStatus(201);
}));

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
    const meta = classifyEntry(e);
    data.channels.push({
      id: randomUUID(), tvgId: e.tvgId, source: 'm3u', playlistId: playlist.id,
      name: e.name.slice(0, 200) || 'Sans nom', url: e.url, logo: isHttp(e.logo) ? e.logo : '',
      country: meta.country, continent: meta.continent, category: meta.category, language: meta.language,
      active, status: 'unknown', views: 0, createdAt: Date.now()
    });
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
  for (const k of ['name', 'country', 'continent', 'category', 'language', 'url', 'logo', 'proof'])
    if (typeof b[k] === 'string') o[k] = b[k].trim().slice(0, 500);
  if (typeof b.active === 'boolean') o.active = b.active;
  if (typeof b.refused === 'boolean') o.refused = b.refused;
  if (typeof b.categoryLocked === 'boolean') o.categoryLocked = b.categoryLocked;
  return o;
};
app.post('/api/admin/channels', admin, wrap(async (req, res) => {
  const c = clean(req.body);
  if (!c.name || !c.url || !validUrl(c.url) || !validUrl(c.logo)) return res.status(400).json({ error: 'Nom et lien http/https obligatoires.' });
  data.channels.push({ id: randomUUID(), logo: '', language: '', active: true, status: 'unknown', views: 0, createdAt: Date.now(), ...c });
  await save(); res.sendStatus(201);
}));
app.put('/api/admin/channels/:id', admin, wrap(async (req, res) => {
  const c = data.channels.find(x => x.id === req.params.id), o = clean(req.body);
  if (!c) return res.sendStatus(404);
  if (!validUrl(o.url) || !validUrl(o.logo)) return res.status(400).json({ error: 'Liens http ou https seulement.' });
  if (o.url && o.url !== c.url) c.status = 'unknown';
  if ('category' in o || 'continent' in o) o.categoryLocked = true;
  if (o.refused) Object.assign(o, { active: false });
  if (o.active === true) {
    if (!(o.url ?? c.url)) return res.status(400).json({ error: 'Publication impossible : lien de flux manquant.' });
    if (o.refused ?? c.refused) return res.status(400).json({ error: 'Publication impossible : chaîne refusée.' });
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
app.use((err, req, res, next) => { console.error(err); res.status(err.status || 500).json({ error: err.message || 'Erreur du serveur.' }); });

// Planificateur serveur indépendant du navigateur (6h / 12h / 24h)
function checkScheduledSyncs() {
  if (activeJobId && jobs.get(activeJobId)?.status === 'running') return;
  const now = Date.now();
  const due = (data.iptvPlaylists || []).filter(p => {
    const h = Number(p.scheduleHours || 0);
    if (!h) return false;
    const last = p.lastSyncAt || 0;
    return now - last >= h * 3600e3;
  });
  if (due.length > 0) {
    try {
      startAsyncSync('sync', due, { checkStreams: due.some(p => p.autoCheck !== false), trigger: 'scheduled' });
    } catch {}
  }
}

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
  setInterval(checkScheduledSyncs, 60e3);
  app.listen(process.env.PORT || 3000, () => console.log('WORLD TV démarré'));
})();