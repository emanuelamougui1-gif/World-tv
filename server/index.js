const express = require('express'), bcrypt = require('bcryptjs'), path = require('path');
const net = require('net'), dns = require('dns').promises, os = require('os'), fs = require('fs');
const { Readable } = require('stream');
const { execFile, spawn } = require('child_process');
const { promisify } = require('util');
const { randomUUID, createHmac, timingSafeEqual } = require('crypto');
const { load, save } = require('./db');
const { sign, guard, setSessionCookie, clearSessionCookie } = require('./auth');
const execFileAsync = promisify(execFile);

let data;
const app = express(), user = guard(() => data), admin = guard(() => data, true);
const wrap = f => (req, res, next) => Promise.resolve(f(req, res, next)).catch(next);
app.disable('x-powered-by');
app.set('trust proxy', 1);

// En-têtes de sécurité globaux
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  if (req.secure || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; " +
    "script-src 'self' https://cdn.jsdelivr.net/npm/hls.js@1.5.17/; " +
    "worker-src 'self' blob:; " +
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
    "font-src 'self' https://fonts.gstatic.com; " +
    "img-src 'self' data: https: http:; " +
    "media-src 'self' blob: https: http:; " +
    "connect-src 'self' https: http: blob:; " +
    "object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'"
  );
  next();
});

// Protection anti-CSRF sur les requêtes API modifiantes
app.use('/api', (req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  const origin = req.headers.origin;
  if (origin) {
    try {
      if (new URL(origin).host !== req.get('host')) return res.status(403).json({ error: 'Origine non autorisée.' });
    } catch { return res.status(403).json({ error: 'Origine invalide.' }); }
  }
  next();
});

app.use('/api/admin/playlists', express.json({ limit: '5mb' }));
app.use(express.json({ limit: '50kb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

let saveTimer = null;
function scheduleSave(delay = 15000) {
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; save().catch(console.error); }, delay);
}

// Rate limiting borné en mémoire
const rateBuckets = new Map();
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of rateBuckets) if (v.resetAt <= now) rateBuckets.delete(k);
}, 5 * 60e3);

function makeLimiter(name, max, windowMs) {
  return (req, res, next) => {
    const now = Date.now(), key = `${name}:${req.ip}`;
    let b = rateBuckets.get(key);
    if (!b || b.resetAt <= now) {
      if (rateBuckets.size > 5000) rateBuckets.clear();
      b = { count: 0, resetAt: now + windowMs };
      rateBuckets.set(key, b);
    }
    if (++b.count > max) return res.status(429).json({ error: 'Trop de requêtes. Réessayez plus tard.' });
    next();
  };
}
const authLimit = makeLimiter('auth', 20, 15 * 60e3);
const streamLimit = makeLimiter('stream', 150, 60e3);

const pub = u => ({ email: u.email, role: u.role, favorites: u.favorites, history: u.history });
const make = async (email, password, role = 'user') => ({
  id: randomUUID(), email, role, tokenVersion: 0,
  hash: await bcrypt.hash(password, 10), favorites: [], history: []
});

app.post('/api/register', authLimit, wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase(), pw = String(req.body.password || '');
  if (!/^\S+@\S+\.\S+$/.test(email) || email.length > 120 || pw.length < 8 || pw.length > 128) {
    return res.status(400).json({ error: 'E-mail valide et mot de passe entre 8 et 128 caractères requis.' });
  }
  if (data.users.some(u => u.email === email)) return res.status(409).json({ error: 'Ce compte existe déjà.' });
  const u = await make(email, pw);
  data.users.push(u);
  await save();
  setSessionCookie(res, sign(u), req);
  res.json({ user: pub(u) });
}));

app.post('/api/login', authLimit, wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase(), pw = String(req.body.password || '');
  const u = data.users.find(x => x.email === email);
  if (!u || !pw || pw.length > 128 || !await bcrypt.compare(pw, u.hash)) {
    return res.status(401).json({ error: 'Identifiants incorrects.' });
  }
  setSessionCookie(res, sign(u), req);
  res.json({ user: pub(u) });
}));

app.post('/api/logout', (req, res) => {
  clearSessionCookie(res, req);
  const silentRes = { status: () => ({ json: () => { if (!res.headersSent) res.sendStatus(204); } }) };
  user(req, silentRes, async () => {
    req.user.tokenVersion = (req.user.tokenVersion || 0) + 1;
    await save();
    if (!res.headersSent) res.sendStatus(204);
  });
});

app.get('/api/me', user, (req, res) => res.json(pub(req.user)));
app.put('/api/me', user, wrap(async (req, res) => {
  for (const k of ['favorites', 'history']) {
    if (Array.isArray(req.body[k])) {
      req.user[k] = req.body[k].slice(0, 100).map(x => String(x || '').trim().slice(0, 64)).filter(Boolean);
    }
  }
  await save();
  res.json(pub(req.user));
}));

const isHttp = s => {
  if (typeof s !== 'string' || !/^https?:\/\//i.test(s)) return false;
  try {
    const u = new URL(s);
    return (u.protocol === 'http:' || u.protocol === 'https:') && !u.username && !u.password;
  } catch { return false; }
};
const validUrl = s => !s || isHttp(s);
const safeHost = s => { try { return new URL(s).hostname.toLowerCase(); } catch { return ''; } };
const parseEnvList = v => String(v || '').split(/[,;\n\r]+/).map(x => x.trim()).filter(Boolean);
const isIptvOrgUrl = url => /(^|\.)iptv-org\.github\.io$/i.test(safeHost(url)) || /iptv-org/i.test(String(url || ''));
const plain = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const stripPrivate = ({ proof, diag, ...c }) => c;
const pubChannels = () => data.channels.filter(c => c.active && !c.refused);
const defaultOrigin = () => process.env.RENDER_EXTERNAL_URL || 'https://world-tv.local';

function isPrivateIp(ip) {
  if (!ip) return true;
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 192 && b === 168) || a >= 224) return true;
    if ((a === 100 && b >= 64 && b <= 127) || (a === 172 && b >= 16 && b <= 31) || (a === 198 && (b === 18 || b === 19))) return true;
    if (a === 192 && ip.startsWith('192.0.0.')) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const low = ip.toLowerCase();
    return low === '::' || low === '::1' || /^(fc|fd|fe[89ab])/.test(low);
  }
  return true;
}

async function assertSafePublicUrl(rawUrl) {
  let u;
  try { u = new URL(rawUrl); } catch { throw new Error('URL invalide.'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Protocole non autorisé.');
  if (u.username || u.password) throw new Error('URL avec identifiants refusée.');
  const host = u.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) throw new Error('Hôte interne refusé.');
  if (net.isIP(host)) { if (isPrivateIp(host)) throw new Error('Adresse IP privée refusée.'); return u.href; }
  const addrs = await dns.lookup(host, { all: true });
  if (!addrs.length || addrs.some(a => isPrivateIp(a.address))) throw new Error('Adresse IP privée refusée.');
  return u.href;
}

async function fetchPublicWithRedirects(rawUrl, { headers = {}, signal, maxRedirects = 5 } = {}) {
  let currentUrl = await assertSafePublicUrl(rawUrl);
  const redirects = [];
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const r = await fetch(currentUrl, { headers, signal, redirect: 'manual' });
    if (r.status >= 300 && r.status < 400) {
      const loc = r.headers.get('location');
      await r.body?.cancel();
      if (!loc) return { response: r, finalUrl: currentUrl, redirects };
      const nextUrl = await assertSafePublicUrl(new URL(loc, currentUrl).href);
      redirects.push({ status: r.status, from: currentUrl, to: nextUrl });
      currentUrl = nextUrl;
      continue;
    }
    return { response: r, finalUrl: currentUrl, redirects };
  }
  throw new Error('Trop de redirections HTTP.');
}

function signStreamToken(channelId, targetUrl, ttlSec = 6 * 3600) {
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  const payload = Buffer.from(JSON.stringify({ id: channelId, u: targetUrl, exp })).toString('base64url');
  const sig = createHmac('sha256', process.env.JWT_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}
function verifyStreamToken(token, channelId) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  const expected = createHmac('sha256', process.env.JWT_SECRET).update(payload).digest('base64url');
  const a = Buffer.from(sig), b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const p = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (p.id !== channelId || !p.u || p.exp < Math.floor(Date.now() / 1000)) return null;
    return p.u;
  } catch { return null; }
}

const SAFE_MEDIA_MIME = /^(?:video\/|audio\/|application\/(?:vnd\.apple\.mpegurl|x-mpegurl|octet-stream))/i;
const hasDrmTag = text => /#EXT-X-(?:SESSION-)?KEY:[^\n]*(?:SAMPLE-AES|streamingkeydelivery|edef8ba9|playready)/i.test(text);
const acaoAllows = (acao, origin) => {
  if (!acao) return false;
  const v = acao.trim().toLowerCase();
  return v === '*' || (origin && v === origin.trim().toLowerCase());
};
const corpBlocks = corp => {
  const v = String(corp || '').trim().toLowerCase();
  return v === 'same-origin' || v === 'same-site';
};

function hasExpiredQueryToken(rawUrl) {
  try {
    const u = new URL(rawUrl), now = Math.floor(Date.now() / 1000);
    for (const key of ['exp', 'expires', 'expire', 'validto', 'e']) {
      const val = Number(u.searchParams.get(key));
      if (val > 1500000000) { const sec = val > 1e12 ? Math.floor(val / 1000) : val; if (sec < now) return true; }
    }
    const hdnts = u.searchParams.get('hdnts') || u.searchParams.get('__hdnea__') || '';
    const m = hdnts.match(/exp=(\d{10,13})/i);
    if (m) { const val = Number(m[1]), sec = val > 1e12 ? Math.floor(val / 1000) : val; if (sec < now) return true; }
  } catch {}
  return false;
}

async function readErrorSnippet(r) {
  const ct = (r.headers.get('content-type') || '').toLowerCase();
  if (!/(text|json|xml)/.test(ct) || !r.body) { await r.body?.cancel(); return ''; }
  try {
    const reader = r.body.getReader(), chunks = [];
    let total = 0;
    while (total < 1024) { const { value, done } = await reader.read(); if (done || !value) break; chunks.push(value); total += value.length; }
    reader.cancel().catch(() => {});
    return Buffer.concat(chunks).toString('utf8').slice(0, 1024);
  } catch { return ''; }
}

function sanitizeHeaders(h) {
  return {
    contentType: (h.get('content-type') || '').toLowerCase(),
    acao: h.get('access-control-allow-origin') || '',
    corp: h.get('cross-origin-resource-policy') || '',
    wwwAuthenticate: h.get('www-authenticate') || '',
    retryAfter: h.get('retry-after') || '',
    server: h.get('server') || ''
  };
}

function classifyHttpError({ status, headers, snippet = '', url = '', originBlocked = false }) {
  const text = (snippet + ' ' + (headers.wwwAuthenticate || '')).toLowerCase();
  if (status === 401) return { kind: 'auth', temporary: false, label: 'Authentification requise', reason: `Authentification requise ou jeton invalide (HTTP 401${headers.wwwAuthenticate ? ' · ' + headers.wwwAuthenticate.split(' ')[0] : ''}).` };
  if (status === 451) return { kind: 'geo', temporary: false, label: 'Restriction géographique / légale', reason: 'Contenu soumis à une restriction géographique ou légale du fournisseur (HTTP 451).' };
  if (status === 403) {
    if (hasExpiredQueryToken(url)) return { kind: 'expired', temporary: false, label: 'Jeton URL expiré', reason: 'Lien expiré : le jeton temporaire de l’URL n’est plus valide (HTTP 403).' };
    if (originBlocked) return { kind: 'cors', temporary: false, label: 'En-tête Origin refusé', reason: 'Accès web refusé : le fournisseur bloque l’en-tête Origin du navigateur (HTTP 403).' };
    if (/(geo|country|region|territory|location|not available in your|geoblock)/i.test(text)) return { kind: 'geo', temporary: false, label: 'Restriction géographique', reason: 'Restriction géographique signalée par le fournisseur (HTTP 403).' };
    if (/(token|signature|expired|unauthorized|invalid key)/i.test(text)) return { kind: 'auth', temporary: false, label: 'Jeton ou signature refusé', reason: 'Jeton ou signature d’accès refusé ou expiré (HTTP 403).' };
    return { kind: 'denied', temporary: false, label: 'Accès refusé', reason: 'Accès refusé par le fournisseur (HTTP 403 : autorisation, IP ou politique d’accès).' };
  }
  if (status === 404) return { kind: 'expired', temporary: false, label: 'Lien introuvable / expiré', reason: 'Flux introuvable ou lien expiré sur le serveur source (HTTP 404).' };
  if (status === 410) return { kind: 'expired', temporary: false, label: 'Flux supprimé / expiré', reason: 'Flux définitivement supprimé ou expiré (HTTP 410).' };
  if (status === 429) {
    const retrySec = Math.min(20, Math.max(2, Number(headers.retryAfter) || 5));
    return { kind: 'rate_limit', temporary: true, retryAfterSec: retrySec, label: 'Limite de requêtes', reason: `Trop de requêtes vers le serveur source (HTTP 429, pause ${retrySec}s).` };
  }
  if (status >= 500 && status <= 599) return { kind: 'upstream_temp', temporary: true, label: 'Erreur serveur temporaire', reason: `Erreur temporaire du serveur fournisseur (HTTP ${status}).` };
  return { kind: 'network', temporary: false, label: `Erreur HTTP ${status}`, reason: `Réponse inattendue du serveur source (HTTP ${status}).` };
}

function inferOriginSource({ clientStatus, kind, httpStatus }) {
  if (kind === 'cors') return 'browser';
  if (clientStatus >= 400 && httpStatus === 200) return 'browser';
  if (clientStatus >= 400 && httpStatus >= 400) return 'upstream';
  if ((!clientStatus || clientStatus === 0) && [401, 403, 451].includes(httpStatus)) return 'render_or_upstream';
  if (httpStatus === 200) return 'ok';
  return 'upstream';
}

async function probeStream(rawUrl, origin = defaultOrigin(), timeoutMs = 6000) {
  let entryFinalUrl = '', hasHttpSubResource = false, isHls = false, contentType = '';
  let allRedirects = [], lastStatus = 0, lastHeaders = {}, lastUrl = rawUrl;
  try {
    let url = rawUrl;
    for (let depth = 0; depth < 3; depth++) {
      const { response: r, finalUrl, redirects } = await fetchPublicWithRedirects(url, { headers: { Origin: origin, Accept: '*/*' }, signal: AbortSignal.timeout(timeoutMs) });
      allRedirects.push(...redirects);
      lastStatus = r.status; lastHeaders = sanitizeHeaders(r.headers); lastUrl = finalUrl;
      if (depth === 0) entryFinalUrl = finalUrl;
      if (new URL(finalUrl).protocol === 'http:') hasHttpSubResource = true;

      if (!r.ok) {
        const snippet = await readErrorSnippet(r);
        let originBlocked = false;
        if (r.status === 403 && origin) {
          try {
            const noOrg = await fetchPublicWithRedirects(finalUrl, { headers: { Accept: '*/*' }, signal: AbortSignal.timeout(3000) });
            await noOrg.response.body?.cancel();
            if (noOrg.response.ok) originBlocked = true;
          } catch {}
        }
        const err = classifyHttpError({ status: r.status, headers: lastHeaders, snippet, url: finalUrl, originBlocked });
        return { ok: false, ...err, httpStatus: r.status, isHls, contentType: lastHeaders.contentType, redirects: allRedirects, headers: lastHeaders, finalUrl: entryFinalUrl || lastUrl };
      }

      contentType = lastHeaders.contentType;
      if (corpBlocks(lastHeaders.corp)) {
        await r.body?.cancel();
        return { ok: false, kind: 'cors', temporary: false, label: 'CORP restrictif', httpStatus: r.status, reason: 'Lecture refusée par Cross-Origin-Resource-Policy.', isHls, contentType, redirects: allRedirects, headers: lastHeaders };
      }
      if (/(html|svg|xhtml|xml|javascript)/i.test(contentType) && !contentType.includes('dash+xml')) {
        await r.body?.cancel();
        return { ok: false, kind: 'format', temporary: false, label: 'Contenu non vidéo', httpStatus: r.status, reason: 'Le lien ne renvoie pas un flux vidéo valide.', isHls: false, contentType, redirects: allRedirects, headers: lastHeaders };
      }
      if (contentType.includes('dash+xml') || /\.mpd(\?|#|$)/i.test(finalUrl)) {
        await r.body?.cancel();
        return { ok: false, kind: 'format', temporary: false, label: 'MPEG-DASH non supporté', httpStatus: r.status, reason: 'Format MPEG-DASH (.mpd) non pris en charge.', isHls: false, contentType, redirects: allRedirects, headers: lastHeaders };
      }

      const isRawTs = contentType.includes('mp2t') || /\.(ts|mts|m2ts)(\?|#|$)/i.test(finalUrl);
      const isPlaylist = !isRawTs && (contentType.includes('mpegurl') || contentType.includes('text/plain') || /\.m3u8?(\?|#|$)/i.test(finalUrl));
      if (!isPlaylist) {
        await r.body?.cancel();
        if (lastHeaders.acao && !acaoAllows(lastHeaders.acao, origin)) {
          return { ok: false, kind: 'cors', temporary: false, label: 'CORS restrictif', httpStatus: r.status, reason: 'Accès externe refusé par Access-Control-Allow-Origin.', isHls: false, contentType, redirects: allRedirects, headers: lastHeaders };
        }
        if (isRawTs) return { ok: true, kind: 'raw-ts', temporary: false, label: 'Flux MPEG-TS brut', httpStatus: r.status, reason: '', finalUrl: entryFinalUrl, hasHttpSubResource, isHls: false, needsRemux: true, contentType, redirects: allRedirects, headers: lastHeaders };
        return { ok: true, kind: 'ok', temporary: false, label: 'OK', httpStatus: r.status, reason: '', finalUrl: entryFinalUrl, hasHttpSubResource, isHls: false, contentType, redirects: allRedirects, headers: lastHeaders };
      }

      isHls = true;
      if (!acaoAllows(lastHeaders.acao, origin)) {
        await r.body?.cancel();
        return { ok: false, kind: 'cors', temporary: false, label: 'CORS absent ou restrictif', httpStatus: r.status, reason: 'Flux HLS bloqué pour le navigateur (Access-Control-Allow-Origin absent ou restrictif).', isHls: true, contentType, redirects: allRedirects, headers: lastHeaders };
      }
      const text = (await r.text()).replace(/^\uFEFF/, '').trimStart();
      if (!text.startsWith('#EXTM3U')) return { ok: false, kind: 'format', temporary: false, label: 'Manifeste invalide', httpStatus: r.status, reason: 'Manifeste HLS invalide.', isHls: true, contentType, redirects: allRedirects, headers: lastHeaders };
      if (hasDrmTag(text)) return { ok: false, kind: 'drm', temporary: false, label: 'Protégé par DRM', httpStatus: r.status, reason: 'Flux protégé par DRM (non lisible sans licence DRM autorisée).', isHls: true, contentType, redirects: allRedirects, headers: lastHeaders };
      const next = text.split(/\r?\n/).map(l => l.trim()).find(l => l && !l.startsWith('#'));
      if (!next) return { ok: false, kind: 'format', temporary: false, label: 'Playlist vide', httpStatus: r.status, reason: 'Playlist HLS vide.', isHls: true, contentType, redirects: allRedirects, headers: lastHeaders };
      url = new URL(next, finalUrl).href;
      if (new URL(url).protocol === 'http:') hasHttpSubResource = true;

      if (text.includes('#EXTINF')) {
        const { response: seg, finalUrl: segFinal, redirects: segRedirs } = await fetchPublicWithRedirects(url, { headers: { Origin: origin, Accept: '*/*' }, signal: AbortSignal.timeout(timeoutMs) });
        allRedirects.push(...segRedirs);
        const segHeaders = sanitizeHeaders(seg.headers);
        if (new URL(segFinal).protocol === 'http:') hasHttpSubResource = true;
        if (seg.ok) { await seg.body?.cancel(); return { ok: true, kind: 'ok', temporary: false, label: 'OK', httpStatus: seg.status, reason: '', finalUrl: entryFinalUrl, hasHttpSubResource, isHls: true, contentType, redirects: allRedirects, headers: lastHeaders }; }
        const segSnippet = await readErrorSnippet(seg);
        const err = classifyHttpError({ status: seg.status, headers: segHeaders, snippet: segSnippet, url: segFinal });
        return { ok: false, ...err, httpStatus: seg.status, isHls: true, contentType, redirects: allRedirects, headers: segHeaders, reason: '[Segment vidéo] ' + err.reason };
      }
    }
    return { ok: false, kind: 'format', temporary: false, label: 'Trop de niveaux HLS', httpStatus: lastStatus, reason: 'Playlist HLS trop imbriquée.', isHls: true, contentType, redirects: allRedirects, headers: lastHeaders };
  } catch (e) {
    const isTimeout = e?.name === 'TimeoutError' || e?.name === 'AbortError';
    return { ok: false, kind: 'network', temporary: true, httpStatus: 0, label: isTimeout ? 'Délai dépassé' : 'Erreur réseau', reason: isTimeout ? 'Délai d’attente dépassé.' : 'Serveur source inaccessible.', isHls, contentType, redirects: allRedirects, headers: lastHeaders };
  }
}

let ffmpegReady = { ffmpeg: false, ffprobe: false };
async function detectFfmpeg() {
  try { await execFileAsync('ffmpeg', ['-version'], { timeout: 3000 }); ffmpegReady.ffmpeg = true; } catch {}
  try { await execFileAsync('ffprobe', ['-version'], { timeout: 3000 }); ffmpegReady.ffprobe = true; } catch {}
  console.log('FFmpeg disponible :', ffmpegReady.ffmpeg, '| FFprobe :', ffmpegReady.ffprobe);
}

const MAX_TRANSCODE_SLOTS = Math.max(1, Number(process.env.MAX_TRANSCODE_SLOTS || 2));
const TC_ROOT = path.join(os.tmpdir(), 'wtv-tc');
const transcodeSessions = new Map();

function stopTranscodeSession(sid) {
  const s = transcodeSessions.get(sid);
  if (!s) return;
  transcodeSessions.delete(sid);
  clearInterval(s.reaper);
  try { if (s.proc && !s.proc.killed) s.proc.kill('SIGTERM'); } catch {}
  setTimeout(() => { try { if (s.proc && !s.proc.killed) s.proc.kill('SIGKILL'); } catch {} }, 1500);
  fs.promises.rm(s.dir, { recursive: true, force: true }).catch(() => {});
}

async function probeCodecsWithFfprobe(targetUrl) {
  if (!ffmpegReady.ffprobe) return null;
  try {
    const { stdout } = await execFileAsync('ffprobe', ['-v', 'quiet', '-print_format', 'json', '-show_streams', '-show_format', '-protocol_whitelist', 'file,http,https,tcp,tls,crypto', targetUrl], { timeout: 9000, maxBuffer: 1024 * 1024 });
    const info = JSON.parse(stdout), streams = info.streams || [];
    return { video: streams.find(s => s.codec_type === 'video') || null, audio: streams.find(s => s.codec_type === 'audio') || null };
  } catch { return null; }
}

async function startTranscodeSession(c, probeRes, { weakNet = false } = {}) {
  if (!ffmpegReady.ffmpeg || process.env.ENABLE_TRANSCODE === 'false') return { ok: false, reason: 'Transcodage serveur non activé.' };
  if (transcodeSessions.size >= MAX_TRANSCODE_SLOTS) return { ok: false, reason: 'Capacité maximale de transcodage atteinte.' };
  if (process.memoryUsage().rss > 380 * 1024 * 1024) return { ok: false, reason: 'Mémoire serveur insuffisante.' };

  const targetUrl = await assertSafePublicUrl(probeRes.finalUrl);
  const mediaInfo = await probeCodecsWithFfprobe(targetUrl);
  const v = mediaInfo?.video, a = mediaInfo?.audio;
  const vCodec = (v?.codec_name || '').toLowerCase(), aCodec = (a?.codec_name || '').toLowerCase();
  const is8BitH264 = vCodec === 'h264' && (!v.pix_fmt || v.pix_fmt === 'yuv420p');
  const aIsAac = !a || aCodec === 'aac';
  const copyVideo = is8BitH264 && !(weakNet && (v?.width || 0) > 1280);
  if (copyVideo && aIsAac && !probeRes.needsRemux) return { ok: false, alreadyCompatible: true, reason: `Flux déjà en ${vCodec || 'h264'}/${aCodec || 'aac'}.` };

  const sid = randomUUID(), dir = path.join(TC_ROOT, sid);
  await fs.promises.mkdir(dir, { recursive: true });
  const outM3u8 = path.join(dir, 'index.m3u8');
  const args = ['-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'file,http,https,tcp,tls,crypto', '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '3', '-i', targetUrl];
  if (v) {
    if (copyVideo) args.push('-c:v', 'copy');
    else {
      const maxW = weakNet ? 854 : 1280, br = weakNet ? '900k' : '1600k', maxR = weakNet ? '1100k' : '2000k';
      args.push('-vf', `scale='min(${maxW},iw)':-2`, '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-profile:v', 'main', '-level:v', '3.1', '-pix_fmt', 'yuv420p', '-b:v', br, '-maxrate', maxR, '-bufsize', '3200k', '-g', '48');
    }
  } else args.push('-vn');
  if (a) { if (aIsAac) args.push('-c:a', 'copy'); else args.push('-c:a', 'aac', '-ac', '2', '-b:a', weakNet ? '96k' : '128k'); } else args.push('-an');
  args.push('-f', 'hls', '-hls_time', '3', '-hls_list_size', '6', '-hls_flags', 'delete_segments+append_list', '-hls_segment_filename', path.join(dir, 'seg_%05d.ts'), outM3u8);

  const proc = spawn('ffmpeg', args, { stdio: 'ignore' });
  const session = { sid, channelId: c.id, dir, proc, lastAccess: Date.now(), reaper: null };
  session.reaper = setInterval(() => { if (Date.now() - session.lastAccess > 22000) stopTranscodeSession(sid); }, 5000);
  proc.on('exit', () => { clearInterval(session.reaper); setTimeout(() => stopTranscodeSession(sid), 5000); });
  transcodeSessions.set(sid, session);

  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) { stopTranscodeSession(sid); return { ok: false, reason: 'Échec FFmpeg.' }; }
    try { const m = await fs.promises.readFile(outM3u8, 'utf8'); if (m.includes('#EXTINF')) return { ok: true, sid, url: `/api/transcode/${sid}/index.m3u8`, isHls: true, mode: copyVideo ? 'remux-aac' : 'transcode-h264' }; } catch {}
    await new Promise(r => setTimeout(r, 300));
  }
  stopTranscodeSession(sid);
  return { ok: false, reason: 'Délai transcodage dépassé.' };
}

function buildDiag(c, p, { clientStatus = null } = {}) {
  const diag = {
    checkedAt: Date.now(), httpStatus: p.httpStatus || 0, kind: p.kind, temporary: Boolean(p.temporary),
    retryAfterSec: p.retryAfterSec || 0, label: p.label || (p.ok ? 'OK' : 'Indisponible'),
    originSource: inferOriginSource({ clientStatus, kind: p.kind, httpStatus: p.httpStatus }),
    reason: p.reason || '', redirects: (p.redirects || []).slice(0, 5), headers: p.headers || {}
  };
  c.diag = diag;
  return diag;
}

async function resolveChannelStream(c, origin = defaultOrigin(), opts = {}) {
  const clientStatus = opts.clientStatus ?? null;
  if (!c.url) { const p = { ok: false, kind: 'invalid', temporary: false, httpStatus: 0, label: 'URL manquante', reason: 'Lien de flux manquant.' }; c.status = 'unknown'; c.statusReason = p.reason; c.checkedAt = Date.now(); return { ok: false, status: 'unknown', ...p, diag: buildDiag(c, p, { clientStatus }) }; }
  if (!isHttp(c.url)) { const p = { ok: false, kind: 'invalid', temporary: false, httpStatus: 0, label: 'URL invalide', reason: 'URL invalide.' }; c.status = 'down'; c.statusReason = p.reason; c.checkedAt = Date.now(); return { ok: false, status: 'down', ...p, diag: buildDiag(c, p, { clientStatus }) }; }
  if (c.restricted) { const p = { ok: false, kind: 'denied', temporary: false, httpStatus: 403, label: 'En-têtes restreints', reason: 'Flux restreint par en-têtes fournisseur.' }; c.status = 'down'; c.statusReason = p.reason; c.checkedAt = Date.now(); return { ok: false, status: 'down', ...p, diag: buildDiag(c, p, { clientStatus }) }; }

  let chosenProbe = null, isHttpsDirect = /^https:\/\//i.test(c.url);
  if (!isHttpsDirect) {
    const up = await probeStream(c.url.replace(/^http:\/\//i, 'https://'), origin, 4000);
    if (up.ok && !up.hasHttpSubResource) chosenProbe = { ...up, upgraded: true };
  }
  if (!chosenProbe) {
    const p = await probeStream(c.url, origin, 6000);
    if (!p.ok) {
      const diag = buildDiag(c, p, { clientStatus });
      c.status = 'down'; c.statusReason = p.reason; c.checkedAt = Date.now();
      return { ok: false, status: 'down', kind: p.kind, temporary: p.temporary, retryAfterSec: p.retryAfterSec || 0, originSource: diag.originSource, reason: p.reason, isHls: p.isHls, contentType: p.contentType, diag };
    }
    chosenProbe = p;
  }

  if (clientStatus >= 400 && chosenProbe.httpStatus === 200) {
    const err = classifyHttpError({ status: clientStatus, headers: chosenProbe.headers || {}, url: chosenProbe.finalUrl });
    const diag = buildDiag(c, { ...chosenProbe, ok: false, ...err, httpStatus: clientStatus }, { clientStatus });
    diag.originSource = 'browser';
    diag.reason = `Le flux répond sur Render (HTTP 200), mais votre navigateur reçoit HTTP ${clientStatus} : ${err.reason}`;
    c.status = 'ok'; c.statusReason = ''; c.checkedAt = Date.now();
    return { ok: false, status: 'ok', kind: err.kind, temporary: err.temporary, retryAfterSec: err.retryAfterSec || 0, originSource: 'browser', reason: diag.reason, isHls: chosenProbe.isHls, diag };
  }

  buildDiag(c, chosenProbe, { clientStatus });
  c.status = 'ok'; c.statusReason = ''; c.checkedAt = Date.now();

  if (opts.preferTranscode || chosenProbe.needsRemux) {
    const tc = await startTranscodeSession(c, chosenProbe, { weakNet: opts.weakNet });
    if (tc.ok) return { ok: true, mode: tc.mode, sid: tc.sid, url: tc.url, isHls: true, status: 'ok', kind: 'ok', temporary: false, originSource: 'ok', reason: '', diag: c.diag };
    if (chosenProbe.needsRemux) return { ok: false, status: 'down', kind: 'format', temporary: false, originSource: 'browser', reason: tc.reason || 'Flux MPEG-TS brut incompatible.', isHls: false, diag: c.diag };
    if (opts.preferTranscode) return { ok: false, status: 'ok', kind: 'format', temporary: false, originSource: 'browser', reason: tc.reason || 'Codec incompatible.', isHls: chosenProbe.isHls, diag: c.diag };
  }

  if (/^https:\/\//i.test(chosenProbe.finalUrl) && !chosenProbe.hasHttpSubResource) {
    const mode = chosenProbe.upgraded ? 'https-upgrade' : (isHttpsDirect ? 'direct' : 'https-redirect');
    return { ok: true, mode, url: chosenProbe.finalUrl, isHls: chosenProbe.isHls, contentType: chosenProbe.contentType, status: 'ok', kind: 'ok', temporary: false, originSource: 'ok', reason: '', diag: c.diag };
  }
  const proxyUrl = `/api/stream/${encodeURIComponent(c.id)}?t=${encodeURIComponent(signStreamToken(c.id, chosenProbe.finalUrl))}`;
  return { ok: true, mode: 'proxy', url: proxyUrl, isHls: chosenProbe.isHls, contentType: chosenProbe.contentType, status: 'ok', kind: 'ok', temporary: false, originSource: 'ok', reason: '', diag: c.diag };
}

function rewriteProxyUri(uri, baseUrl, channelId) {
  let abs; try { abs = new URL(uri, baseUrl).href; } catch { return uri; }
  const u = new URL(abs);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return uri;
  if (u.protocol === 'https:' && !/\.m3u8?(\?|#|$)/i.test(abs)) return abs;
  return `/api/stream/${encodeURIComponent(channelId)}?t=${encodeURIComponent(signStreamToken(channelId, abs))}`;
}
function rewriteM3u8(text, baseUrl, channelId) {
  return text.split(/\r?\n/).map(line => {
    const trimmed = line.trim();
    if (!trimmed) return line;
    if (trimmed.startsWith('#')) return line.replace(/URI="([^"]+)"/gi, (_, uri) => `URI="${rewriteProxyUri(uri, baseUrl, channelId)}"`);
    return rewriteProxyUri(trimmed, baseUrl, channelId);
  }).join('\n');
}

app.get('/api/channels/home', (req, res) => {
  const list = pubChannels(), countries = [...new Set(list.map(c => c.country).filter(Boolean))].sort();
  if (!list.length) return res.json({ total: 0, countries, star: null, shelves: [] });
  let star = list[0];
  for (const c of list) if (((c.status === 'ok') - (star.status === 'ok')) > 0 || (c.status === star.status && c.views > star.views)) star = c;
  const byCat = new Map();
  for (const c of list) { const cat = c.category || 'Culture'; let arr = byCat.get(cat); if (!arr) { arr = []; byCat.set(cat, arr); } arr.push(c); }
  const order = ['Actualités','Sports','Films et divertissement','Musique','Documentaires','Enfants','Culture','Religion'];
  const shelves = [];
  for (const cat of [...new Set([...order, ...byCat.keys()])]) {
    const arr = byCat.get(cat);
    if (!arr?.length) continue;
    arr.sort((a, b) => (b.status === 'ok') - (a.status === 'ok') || b.views - a.views);
    shelves.push({ category: cat, total: arr.length, items: arr.slice(0, 24).map(stripPrivate) });
  }
  res.json({ total: list.length, countries, star: stripPrivate(star), shelves });
});

app.post('/api/channels/browse', (req, res) => {
  const { tab = 'all', q = '', continent = '', country = '', category = '', ids = null, offset = 0, limit: lim = 60 } = req.body || {};
  const off = Math.max(0, Number(offset) || 0), max = Math.min(120, Math.max(1, Number(lim) || 60));
  const nq = plain(String(q).trim().slice(0, 120));
  let list = pubChannels();
  if (Array.isArray(ids)) {
    const cleanIds = ids.slice(0, 100).map(x => String(x || '').slice(0, 64));
    const map = new Map(list.map(c => [c.id, c]));
    list = tab === 'hist' ? cleanIds.map(id => map.get(id)).filter(Boolean) : list.filter(c => cleanIds.includes(c.id));
  }
  if (continent) list = list.filter(c => c.continent === String(continent));
  if (country) list = list.filter(c => c.country === String(country));
  if (category) list = list.filter(c => c.category === String(category));
  if (nq) list = list.filter(c => plain(c.name).includes(nq));
  if (tab === 'pop') list.sort((a, b) => b.views - a.views);
  else if (tab === 'recent') list.sort((a, b) => b.createdAt - a.createdAt);
  else if (nq) list.sort((a, b) => plain(b.name).startsWith(nq) - plain(a.name).startsWith(nq) || a.name.localeCompare(b.name));
  const items = list.slice(off, off + max).map(stripPrivate);
  res.json({ total: list.length, offset: off, hasMore: off + items.length < list.length, items });
});

app.get('/api/channels/:id', (req, res) => {
  const c = pubChannels().find(x => x.id === req.params.id);
  if (!c) return res.sendStatus(404);
  res.json(stripPrivate(c));
});
app.get('/api/channels', (req, res) => res.json(pubChannels().slice(0, 500).map(stripPrivate)));
app.post('/api/channels/:id/view', (req, res) => {
  const c = data.channels.find(x => x.id === req.params.id);
  if (c) { c.views++; scheduleSave(20000); }
  res.sendStatus(204);
});

const handleResolve = streamLimit && wrap(async (req, res) => {
  const c = pubChannels().find(x => x.id === req.params.id);
  if (!c) return res.sendStatus(404);
  const prevStatus = c.status;
  const result = await resolveChannelStream(c, req.headers.origin || defaultOrigin(), {
    preferTranscode: Boolean(req.body?.preferTranscode),
    weakNet: Boolean(req.body?.weakNet),
    clientStatus: Number.isFinite(Number(req.body?.clientStatus)) ? Number(req.body.clientStatus) : null
  });
  if (c.status !== prevStatus || !result.ok) scheduleSave(15000);
  res.json(result);
});
app.post('/api/channels/:id/resolve', streamLimit, handleResolve);
app.post('/api/channels/:id/diagnose', streamLimit, handleResolve);

// Relais vidéo HTTPS sécurisé (MIME allowlist + CSP sandbox anti-XSS)
app.get('/api/stream/:id', streamLimit, wrap(async (req, res) => {
  const c = pubChannels().find(x => x.id === req.params.id);
  if (!c || c.restricted) return res.sendStatus(404);
  const targetUrl = verifyStreamToken(req.query.t, c.id);
  if (!targetUrl) return res.status(403).json({ error: 'Jeton de flux expiré ou invalide.' });

  const ac = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ac.abort(); });
  const origin = req.headers.origin || defaultOrigin();
  const reqHeaders = { Origin: origin, Accept: '*/*', ...(req.headers.range && { Range: req.headers.range }) };

  const { response: r, finalUrl } = await fetchPublicWithRedirects(targetUrl, { headers: reqHeaders, signal: ac.signal });
  if (!r.ok && r.status !== 206) { await r.body?.cancel(); return res.status([401, 403, 404, 410, 429, 451].includes(r.status) ? r.status : 502).end(); }
  if (corpBlocks(r.headers.get('cross-origin-resource-policy'))) { await r.body?.cancel(); return res.status(403).end(); }

  const ct = (r.headers.get('content-type') || '').toLowerCase().split(';')[0].trim();
  const isPlaylist = !ct.includes('mp2t') && (ct.includes('mpegurl') || ct === 'text/plain' || /\.m3u8?(\?|#|$)/i.test(finalUrl));
  if (isPlaylist) {
    if (!acaoAllows(r.headers.get('access-control-allow-origin'), origin)) { await r.body?.cancel(); return res.status(403).end(); }
    if (Number(r.headers.get('content-length') || 0) > 3 * 1024 * 1024) { await r.body?.cancel(); return res.status(413).end(); }
    const text = (await r.text()).replace(/^\uFEFF/, '');
    if (!text.trimStart().startsWith('#EXTM3U')) return res.status(415).end();
    if (hasDrmTag(text)) return res.status(403).end();
    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', 'sandbox');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    return res.send(rewriteM3u8(text, finalUrl, c.id));
  }

  if (ct && !SAFE_MEDIA_MIME.test(ct)) { await r.body?.cancel(); return res.status(415).end(); }
  const acao = r.headers.get('access-control-allow-origin');
  if (acao && !acaoAllows(acao, origin)) { await r.body?.cancel(); return res.status(403).end(); }
  res.status(r.status);
  for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'cache-control']) {
    const val = r.headers.get(h); if (val) res.setHeader(h, val);
  }
  res.setHeader('Content-Security-Policy', 'sandbox');
  res.setHeader('Content-Disposition', 'inline');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (!r.body) return res.end();
  const nodeStream = Readable.fromWeb(r.body);
  nodeStream.on('error', () => { if (!res.destroyed) res.destroy(); });
  nodeStream.pipe(res);
}));

app.get('/api/transcode/:sid/:file', (req, res) => {
  const s = transcodeSessions.get(req.params.sid);
  const file = path.basename(String(req.params.file || ''));
  if (!s || !/^[a-z0-9_.-]+$/i.test(file) || !/\.(m3u8|ts)$/i.test(file)) return res.sendStatus(404);
  s.lastAccess = Date.now();
  const fullPath = path.join(s.dir, file);
  if (!fs.existsSync(fullPath)) return res.sendStatus(404);
  res.setHeader('Content-Type', file.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl; charset=utf-8' : 'video/mp2t');
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(fullPath);
});
app.post('/api/transcode/:sid/stop', (req, res) => { stopTranscodeSession(req.params.sid); res.sendStatus(204); });

let checkingAll = false;
async function checkAll() {
  if (checkingAll) return;
  checkingAll = true;
  try {
    const staleBefore = Date.now() - 6 * 3600e3;
    const due = data.channels.filter(x => x.active && (!x.checkedAt || x.status === 'unknown' || x.checkedAt < staleBefore)).sort((a, b) => (a.checkedAt || 0) - (b.checkedAt || 0)).slice(0, 80);
    for (let i = 0; i < due.length; i += 5) await Promise.allSettled(due.slice(i, i + 5).map(c => resolveChannelStream(c)));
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
const codeOf = id => { const b = String(id || '').split('@')[0]; if (!b.includes('.')) return ''; const s = b.split('.').pop().toLowerCase(); return /^[a-z]{2}$/.test(s) ? s : ''; };
const countryName = code => { if (!/^[a-z]{2}$/i.test(code)) return 'Non précisé'; try { return regions.of(code.toLowerCase() === 'uk' ? 'GB' : code.toUpperCase()) || 'Non précisé'; } catch { return 'Non précisé'; } };

function parseM3U(text, baseUrl = '') {
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).map(l => l.trim());
  if (lines.some(l => /^#EXT-X-(STREAM-INF|TARGETDURATION|MEDIA-SEQUENCE)\b/i.test(l))) return { type: 'hls-stream', entries: [] };
  const out = []; let item = null;
  for (const line of lines) {
    if (line.startsWith('#EXTINF')) {
      const attr = k => { const m = line.match(new RegExp(k + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s,]+))', 'i')); return m ? (m[1] ?? m[2] ?? m[3] ?? '').trim() : ''; };
      const rawName = line.replace(/^(?:[^",]|"[^"]*"|'[^']*')*,/, '').trim();
      item = { tvgId: attr('tvg-id'), logo: attr('tvg-logo'), group: attr('group-title'), name: rawName === line ? (attr('tvg-name') || '') : (rawName || attr('tvg-name')), restricted: /http-(referrer|user-agent)=/i.test(line) };
    } else if (item && line.startsWith('#EXTGRP:') && !item.group) item.group = line.slice(8).trim();
    else if (item && /^#EXTVLCOPT:http-/i.test(line)) item.restricted = true;
    else if (item && line && !line.startsWith('#')) {
      const pipeRestricted = /\|(?:Referer|User-Agent)=/i.test(line), rawUrl = line.split('|')[0].trim();
      let resolvedUrl = rawUrl; if (baseUrl && !/^[a-z]+:/i.test(rawUrl)) { try { resolvedUrl = new URL(rawUrl, baseUrl).href; } catch {} }
      let resolvedLogo = item.logo; if (resolvedLogo && baseUrl && !/^[a-z]+:/i.test(resolvedLogo)) { try { resolvedLogo = new URL(resolvedLogo, baseUrl).href; } catch {} }
      out.push({ ...item, logo: isHttp(resolvedLogo) ? resolvedLogo : '', url: resolvedUrl, urlValid: isHttp(resolvedUrl), restricted: item.restricted || pipeRestricted });
      item = null;
    }
  }
  return { type: 'playlist', entries: out };
}

function inspectAllowedConfig() {
  const ids = [], urls = [], invalid = [];
  for (const item of parseEnvList(process.env.IPTV_AUTORISEES)) {
    if (/^https?:\/\//i.test(item)) { if (isHttp(item)) urls.push(item); else invalid.push(`${item} : URL invalide`); }
    else if (/\s/.test(item) || /\.(m3u8?)$/i.test(item) || /[\\/]/.test(item)) invalid.push(`${item} : identifiant invalide`);
    else if (/^[a-z]{2}$/i.test(item)) urls.push(`https://iptv-org.github.io/iptv/countries/${item.toLowerCase()}.m3u`);
    else ids.push(item);
  }
  return { ids, urls, invalid };
}
const isAllowedId = (tvgId, ids) => {
  const cleanId = String(tvgId || '').trim(); if (!cleanId) return false;
  const full = cleanId.toLowerCase(), base = full.split('@')[0];
  return ids.some(x => { const xl = String(x || '').trim().toLowerCase(); return xl === full || (!xl.includes('@') && xl === base) || (!full.includes('@') && xl.split('@')[0] === base); });
};

let catalogue = { at: 0, list: [] };
async function loadCatalogue() {
  if (Date.now() - catalogue.at < 6 * 3600e3 && catalogue.list.length) return catalogue.list;
  const r = await fetch('https://iptv-org.github.io/iptv/index.m3u', { signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error('Catalogue IPTV-org inaccessible : HTTP ' + r.status);
  const seen = new Map();
  for (const e of parseM3U(await r.text(), 'https://iptv-org.github.io/iptv/index.m3u').entries) {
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
    try { r = (await fetchPublicWithRedirects(url, { signal: AbortSignal.timeout(60000) })).response; }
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
  for (const c of data.channels) { if (c.url) byUrl.set(c.url, c); if (c.tvgId) byTvgId.set(c.tvgId, c); }
  const now = Date.now();
  for (const e of entries) {
    if (!e.urlValid || e.restricted) { stats.skipped++; continue; }
    stats.valid++;
    const old = byUrl.get(e.url) || (e.tvgId ? byTvgId.get(e.tvgId) : null);
    if (old) {
      let changed = false;
      if (e.tvgId && old.tvgId === e.tvgId && old.url !== e.url) {
        byUrl.delete(old.url); old.url = e.url; old.sourceUrl = e.url; old.status = 'unknown'; old.statusReason = ''; old.diag = null;
        byUrl.set(e.url, old); stats.updated++; changed = true;
      }
      if (active && !old.active && !old.refused) { old.active = true; stats.activated++; changed = true; }
      if (!changed) stats.duplicates++;
      continue;
    }
    const code = codeOf(e.tvgId), continent = Object.keys(CONTINENTS).find(k => CONTINENTS[k].split(' ').includes(code)) || '';
    const ch = {
      id: randomUUID(), tvgId: e.tvgId || '', source, sourceUrl: e.url, ...(playlistId ? { playlistId } : {}),
      name: (e.name || 'Sans nom').slice(0, 200), url: e.url, logo: e.logo || '',
      country: countryName(code), continent, category: CATEGORIES[(e.group || '').split(';')[0].toLowerCase()] || 'Culture',
      active, status: 'unknown', statusReason: '', views: 0, createdAt: now
    };
    data.channels.push(ch); byUrl.set(ch.url, ch); if (ch.tvgId) byTvgId.set(ch.tvgId, ch);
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
        entries.push(...parseM3U(await r.text(), `https://iptv-org.github.io/iptv/countries/${code}.m3u`).entries.filter(e => isAllowedId(e.tvgId, cfg.ids)));
      } catch (e) { stats.errors.push(`Pays ${code} : ${e.message}`); }
    }
    if (fallbackIds.length) {
      try { for (const e of await loadCatalogue()) if (isAllowedId(e.tvgId, fallbackIds)) entries.push({ ...e, urlValid: isHttp(e.url), restricted: false }); }
      catch (e) { stats.errors.push(`Catalogue global : ${e.message}`); }
    }
    for (const plUrl of cfg.urls) {
      try { entries.push(...(await loadPlaylistPayload({ url: plUrl })).entries); } catch (e) { stats.errors.push(`${plUrl} : ${e.message}`); }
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
    stats.finishedAt = Date.now(); data.syncStats = stats; await save(); return stats;
  } finally { syncing = false; }
}

app.post('/api/admin/iptv/sync', admin, wrap(async (req, res) => { if (syncing) return res.status(409).json({ error: 'Synchronisation déjà en cours.' }); res.json(await syncIPTV()); }));
app.get('/api/admin/iptv/stats', admin, (req, res) => {
  const cfg = inspectAllowedConfig();
  res.json({ syncing, authorized: [...cfg.ids, ...cfg.urls], invalidConfig: cfg.invalid, last: data.syncStats || null, imported: data.channels.filter(c => c.source === 'iptv-org').length });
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

app.get('/api/admin/playlists', admin, (req, res) => {
  const counts = new Map();
  for (const c of data.channels) if (c.playlistId) counts.set(c.playlistId, (counts.get(c.playlistId) || 0) + 1);
  res.json((data.playlists || []).map(p => ({ ...p, count: counts.get(p.id) || 0 })));
});
app.post('/api/admin/playlists/inspect', admin, wrap(async (req, res) => {
  const url = String(req.body.url || '').trim(), content = String(req.body.content || '');
  if (!url && !content.trim()) return res.status(400).json({ error: 'Fournissez un lien http/https ou un fichier .m3u / .m3u8.' });
  const { type, entries } = await loadPlaylistPayload({ url, content });
  const byUrl = new Set(data.channels.map(c => c.url).filter(Boolean)), byTvgId = new Set(data.channels.map(c => c.tvgId).filter(Boolean));
  let valid = 0, newCount = 0, existing = 0, skipped = 0;
  for (const e of entries) { if (!e.urlValid || e.restricted) { skipped++; continue; } valid++; if (byUrl.has(e.url) || (e.tvgId && byTvgId.has(e.tvgId))) existing++; else newCount++; }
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
  await save(); res.json({ ...stats, playlistName: playlist.name });
}));
app.post('/api/admin/playlists/:id/sync', admin, wrap(async (req, res) => {
  const playlist = (data.playlists || []).find(p => p.id === req.params.id);
  if (!playlist) return res.sendStatus(404);
  if (!playlist.url) return res.status(400).json({ error: 'Cette playlist ne possède pas d’URL distante.' });
  const { entries } = await loadPlaylistPayload({ url: playlist.url, name: playlist.name });
  playlist.lastSyncAt = Date.now(); playlist.total = entries.length;
  const stats = synchronizeEntries(entries, { source: isIptvOrgUrl(playlist.url) ? 'iptv-org' : 'm3u', playlistId: playlist.id, active: true });
  await save(); res.json(stats);
}));
app.delete('/api/admin/playlists/:id', admin, wrap(async (req, res) => {
  data.playlists = (data.playlists || []).filter(p => p.id !== req.params.id);
  data.channels = data.channels.filter(c => c.playlistId !== req.params.id);
  await save(); res.sendStatus(204);
}));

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
  if (!c.name || !c.url || !validUrl(c.url) || !validUrl(c.logo)) return res.status(400).json({ error: 'Nom et lien http/https valides obligatoires.' });
  await assertSafePublicUrl(c.url);
  data.channels.push({ id: randomUUID(), logo: '', active: true, status: 'unknown', statusReason: '', views: 0, createdAt: Date.now(), ...c });
  await save(); res.sendStatus(201);
}));
app.put('/api/admin/channels/:id', admin, wrap(async (req, res) => {
  const c = data.channels.find(x => x.id === req.params.id), o = clean(req.body);
  if (!c) return res.sendStatus(404);
  if (!validUrl(o.url) || !validUrl(o.logo)) return res.status(400).json({ error: 'Liens http ou https valides seulement.' });
  if (o.url) await assertSafePublicUrl(o.url);
  if (o.url && o.url !== c.url) { c.status = 'unknown'; c.statusReason = ''; c.diag = null; }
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
  const resCheck = await resolveChannelStream(c, req.headers.origin || defaultOrigin());
  await save(); res.json({ status: c.status, statusReason: c.statusReason || '', mode: resCheck.mode || '', diag: resCheck.diag || c.diag || null });
}));
app.get('/api/admin/users', admin, (req, res) => res.json(data.users.map(u => ({ id: u.id, email: u.email, role: u.role }))));
app.delete('/api/admin/users/:id', admin, wrap(async (req, res) => {
  data.users = data.users.filter(u => u.id !== req.params.id || u.role === 'admin');
  await save(); res.sendStatus(204);
}));

app.use((err, req, res, next) => {
  console.error(err);
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Fichier trop volumineux.' });
  const status = err.status && err.status < 500 ? err.status : 500;
  res.status(status).json({ error: status < 500 ? err.message : 'Erreur du serveur.' });
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { for (const sid of [...transcodeSessions.keys()]) stopTranscodeSession(sid); process.exit(0); });
}

(async () => {
  if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET manquant');
  if (process.env.JWT_SECRET.length < 32) console.warn('Attention : utilisez un JWT_SECRET d’au moins 32 caractères sur Render.');
  await detectFfmpeg();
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