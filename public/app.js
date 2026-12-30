const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const safeHttp = u => {
  if (typeof u !== 'string') return '';
  try { const x = new URL(u.trim()); return (x.protocol === 'http:' || x.protocol === 'https:') ? x.href : ''; } catch { return ''; }
};
const T = {
  fr: {
    all:'Toutes', fav:'Favoris', hist:'Historique', pop:'Populaires', recent:'Récentes', admin:'Admin',
    search:'Nom de la chaîne', continent:'Continent', country:'Pays', category:'Catégorie',
    login:'Connexion', register:'Inscription', logout:'Déconnexion', close:'Fermer', retry:'Réessayer',
    watch:'Regarder', empty:'Aucune chaîne ici pour le moment.', loading:'Chargement du flux…',
    resolving:'Vérification HTTPS / accès au flux…', transcoding:'Adaptation du codec vidéo/audio en cours…',
    buffering:'Mise en mémoire tampon…', down:'Chaîne inaccessible pour le moment.',
    again:'Erreur temporaire, reconnexion…', unknown:'Non vérifiée', ok:'Vérifiée', bad:'Indisponible',
    unmute:'🔊 Activer le son', tapPlay:'▶ Touchez pour démarrer la lecture',
    mutedNote:'Son coupé par le navigateur : appuyez sur « Activer le son ».',
    errUrl:'Lien vidéo invalide ou manquant.',
    errAuth:'Authentification requise ou jeton refusé par le fournisseur.',
    errCors:'Lecture refusée : le fournisseur n’autorise pas l’accès navigateur/CORS.',
    errDenied:'Accès refusé par le fournisseur.',
    errGeo:'Restriction géographique ou légale du fournisseur.',
    errExpired:'Lien expiré ou flux supprimé chez le fournisseur.',
    errDrm:'Flux protégé par DRM (non lisible dans ce lecteur).',
    errFormat:'Format ou codec vidéo/audio incompatible avec ce navigateur.',
    errNetwork:'Erreur réseau ou serveur source inaccessible.',
    errTimeout:'Délai d’attente dépassé : le flux ne répond pas.',
    errNoHls:'Ce navigateur ne prend pas en charge les flux HLS (.m3u8).'
  },
  en: {
    all:'All', fav:'Favourites', hist:'History', pop:'Popular', recent:'Recent', admin:'Admin',
    search:'Channel name', continent:'Continent', country:'Country', category:'Category',
    login:'Log in', register:'Sign up', logout:'Log out', close:'Close', retry:'Retry',
    watch:'Watch', empty:'No channels here yet.', loading:'Loading stream…',
    resolving:'Checking HTTPS / stream access…', transcoding:'Adapting video/audio codec…',
    buffering:'Buffering…', down:'Channel currently unavailable.',
    again:'Temporary error, reconnecting…', unknown:'Not checked', ok:'Checked', bad:'Unavailable',
    unmute:'🔊 Unmute', tapPlay:'▶ Tap to start playback',
    mutedNote:'Muted by browser autoplay policy: tap "Unmute".',
    errUrl:'Invalid or missing stream URL.',
    errAuth:'Authentication required or token rejected by provider.',
    errCors:'Playback blocked: provider does not allow browser/CORS access.',
    errDenied:'Access denied by the provider.',
    errGeo:'Geographic or legal restriction applied by the provider.',
    errExpired:'Stream link expired or removed by provider.',
    errDrm:'DRM-protected stream (cannot be played without authorized DRM license).',
    errFormat:'Video or audio codec/format not supported by this browser.',
    errNetwork:'Network error or upstream server unreachable.',
    errTimeout:'Connection timed out: stream is not responding.',
    errNoHls:'This browser does not support HLS (.m3u8) streams.'
  }
};
const CONT = ['Afrique','Europe','Amérique','Asie','Moyen-Orient','Océanie'];
const CATS = ['Actualités','Sports','Films et divertissement','Musique','Documentaires','Enfants','Culture','Religion'];
const read = k => { try { return JSON.parse(localStorage.getItem(k)) || []; } catch { return []; } };
let lang = localStorage.getItem('lang') || 'fr', me = null;
let channels = [], homeData = { total: 0, countries: [], star: null, shelves: [] };
let browseList = [], browseTotal = 0, browseHasMore = false, renderToken = 0, searchTimer, adminTimer;
let tab = 'all', favorites = read('favorites'), history = read('history');
let hls = null, current = null, tries = 0, timer = null, stallTimer = null, playSeq = 0, isStopping = false;
let mediaRecoveries = 0, netRecoveries = 0, lastMediaRecovery = 0, activeTranscodeSid = null, transcodeAttempted = false, triedBadLevels = new Set();
const t = k => T[lang][k];

localStorage.removeItem('token');

async function api(url, method = 'GET', body) {
  const r = await fetch('/api' + url, {
    method,
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body)
  });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(j?.error || 'Erreur ' + r.status);
  return j;
}
function store() {
  localStorage.setItem('favorites', JSON.stringify(favorites));
  localStorage.setItem('history', JSON.stringify(history));
  if (me) api('/me', 'PUT', { favorites, history }).catch(console.error);
}
const options = (el, label, values) => {
  const old = el.value;
  el.innerHTML = `<option value="">${esc(label)}</option>` + values.map(v => `<option>${esc(v)}</option>`).join('');
  el.value = old;
  showPick(el);
};
function remember(items) {
  const map = new Map(channels.map(c => [c.id, c]));
  for (const c of items) if (c?.id) map.set(c.id, c);
  channels = [...map.values()];
}
function ui() {
  document.documentElement.lang = lang;
  $('#lang').textContent = lang === 'fr' ? 'EN' : 'FR';
  $('#account').textContent = me ? t('logout') : t('login');
  $('#q').placeholder = t('search');
  $('#retry').textContent = t('retry'); $('#close').textContent = t('close');
  if ($('#unmute')) $('#unmute').textContent = t('unmute');
  const b = document.querySelectorAll('#auth button');
  b[0].textContent = t('login'); b[1].textContent = t('register'); b[2].textContent = t('close');
  const tabs = ['all','pop','recent','fav','hist', ...(me?.role === 'admin' ? ['admin'] : [])];
  $('#tabs').innerHTML = tabs.map(k => `<button data-tab="${esc(k)}" class="${k === tab ? 'on' : ''}">${esc(t(k))}</button>`).join('');
  options($('#continent'), t('continent'), CONT);
  options($('#country'), t('country'), homeData.countries || []);
  options($('#category'), t('category'), CATS);
  render();
}
const cardHtml = c => {
  const id = esc(c.id), img = logoOf(c);
  return `<article class="card">
    <div class="logo"><span class="ph">${esc((c.name || '?')[0])}</span>${img ? `<img loading="lazy" src="${esc(img)}" alt="${esc(c.name)}">` : ''}${c.status === 'ok' ? `<b class="badge">${lang === 'fr' ? 'EN DIRECT' : 'LIVE'}</b>` : ''}</div>
    <strong>${esc(c.name)}</strong><small>${esc(c.country)}, ${esc(c.category)}<br>${esc(t(c.status === 'down' ? 'bad' : c.status))}</small>
    <div class="row"><button data-play="${id}">${esc(t('watch'))}</button><button data-fav="${id}" aria-label="${esc(t('fav'))}">${favorites.includes(c.id) ? '★' : '☆'}</button></div>
  </article>`;
};

async function render(append = false) {
  $('#admin').hidden = tab !== 'admin';
  $('#grid').hidden = $('.filters').hidden = tab === 'admin';
  if (tab === 'admin') return adminView();

  const q = $('#q').value.trim(), continent = $('#continent').value, country = $('#country').value, category = $('#category').value;
  const home = tab === 'all' && !q && !continent && !country && !category;

  if (home) {
    const { star, shelves } = homeData;
    if (!star && !shelves.length) { $('#grid').innerHTML = `<p>${esc(t('empty'))}</p>`; return; }
    const row = s => `<section class="shelf"><h2>${esc(s.category)} <small>(${Number(s.total) || 0})</small></h2><div class="rail">${s.items.map(cardHtml).join('')}${s.total > s.items.length ? `<button class="card" data-seecat="${esc(s.category)}">${esc(lang === 'fr' ? 'Voir les ' + s.total + ' chaînes →' : 'See all ' + s.total + ' →')}</button>` : ''}</div></section>`;
    $('#grid').innerHTML = `<div class="star"><small>${lang === 'fr' ? 'À LA UNE' : 'FEATURED'}</small><h2>${esc(star.name)}</h2>
      <p>${esc(star.country)} · ${esc(star.category)}</p><button data-play="${esc(star.id)}">${esc(t('watch'))}</button></div>` + shelves.map(row).join('');
    return;
  }

  const tok = ++renderToken;
  if (!append) { browseList = []; $('#grid').innerHTML = `<p>${esc(t('loading'))}</p>`; }
  try {
    const ids = tab === 'fav' ? favorites : tab === 'hist' ? history : null;
    if (ids && !ids.length) { $('#grid').innerHTML = `<p>${esc(t('empty'))}</p>`; return; }
    const res = await api('/channels/browse', 'POST', { tab, q, continent, country, category, ids, offset: browseList.length, limit: 60 });
    if (tok !== renderToken) return;
    browseList = append ? [...browseList, ...res.items] : res.items;
    browseTotal = res.total; browseHasMore = res.hasMore;
    remember(res.items);
    if (!browseList.length) { $('#grid').innerHTML = `<p>${esc(t('empty'))}</p>`; return; }
    $('#grid').innerHTML = `<section class="shelf"><h2>${esc(t(tab))} (${browseList.length} / ${Number(browseTotal) || 0})</h2><div class="rail">${browseList.map(cardHtml).join('')}</div></section>` +
      (browseHasMore ? `<button data-moregrid="1">${esc(lang === 'fr' ? `Afficher plus (${browseTotal - browseList.length} restantes)` : `Show more (${browseTotal - browseList.length} left)`)}</button>` : '');
  } catch (e) { if (tok === renderToken) $('#grid').textContent = e.message; }
}

const SITES = { 'France 24': 'france24.com', 'DW ': 'dw.com', 'Al Jazeera': 'aljazeera.com', 'NHK': 'nhk.or.jp' };
const logoOf = c => {
  const safeLogo = safeHttp(c?.logo);
  if (safeLogo) return safeLogo;
  const key = Object.keys(SITES).find(k => c.name?.startsWith(k));
  return key ? `https://www.google.com/s2/favicons?domain=${SITES[key]}&sz=128` : '';
};

let playSpeed = 0;
if (!$('#unmute')) $('#retry').insertAdjacentHTML('beforebegin', '<button id="unmute" hidden></button> ');

const isHlsUrl = u => /\.m3u8?(\?|#|$)/i.test(u) || /[?&](format|type)=m3u8/i.test(u) || /\/(hls|m3u8)\b/i.test(u) || u.toLowerCase().includes('.m3u8');
const isDashUrl = u => /\.mpd(\?|#|$)/i.test(u);
const isNativeMediaUrl = u => /\.(mp4|m4v|webm|ogv|ogg|mov|mp3|aac|m4a)(\?|#|$)/i.test(u);
const supportsNativeHls = v => Boolean(v.canPlayType('application/vnd.apple.mpegurl') || v.canPlayType('application/x-mpegURL'));

function detectCapabilities() {
  const v = document.createElement('video');
  const ms = window.MediaSource || window.ManagedMediaSource;
  const mse = Boolean(ms && typeof ms.isTypeSupported === 'function');
  const can = mime => (mse && ms.isTypeSupported(mime)) || Boolean(v.canPlayType(mime));
  const link = navigator.connection;
  const isWeakNet = Boolean(link && (link.saveData || ['slow-2g', '2g', '3g'].includes(link.effectiveType) || (link.downlink > 0 && link.downlink < 2.5)));
  return {
    mse, h264: can('video/mp4; codecs="avc1.42E01E"'),
    hevc: can('video/mp4; codecs="hvc1.1.6.L120.90"') || can('video/mp4; codecs="hev1.1.6.L120.90"'),
    av1: can('video/mp4; codecs="av01.0.08M.08"'), vp9: can('video/webm; codecs="vp9"'),
    aac: can('audio/mp4; codecs="mp4a.40.2"'), ac3: can('audio/mp4; codecs="ac-3"'), ec3: can('audio/mp4; codecs="ec-3"'),
    nativeHls: supportsNativeHls(v), isAndroid: /Android/i.test(navigator.userAgent), isWeakNet
  };
}
function isCompatibleLevel(lvl, caps) {
  const vc = (lvl.videoCodec || '').toLowerCase(), ac = (lvl.audioCodec || '').toLowerCase();
  const ms = window.MediaSource || window.ManagedMediaSource;
  if (vc) {
    if (/^(hev1|hvc1)/.test(vc) && !caps.hevc) return false;
    if (/^av01/.test(vc) && !caps.av1) return false;
    if (/^vp0?9/.test(vc) && !caps.vp9) return false;
    if (/^avc1/.test(vc) && caps.mse && !ms.isTypeSupported(`video/mp4; codecs="${vc}"`)) return false;
  }
  if (ac) {
    if (/^ac-3/.test(ac) && !caps.ac3) return false;
    if (/^ec-3/.test(ac) && !caps.ec3) return false;
    if (/^mp4a/.test(ac) && !caps.aac) return false;
  }
  return true;
}
const isAvcAacLevel = lvl => {
  const vc = (lvl.videoCodec || '').toLowerCase(), ac = (lvl.audioCodec || '').toLowerCase();
  return (!vc || /^avc1/.test(vc)) && (!ac || /^mp4a\.40/.test(ac));
};
const describeCodecs = lvl => { const p = [lvl?.videoCodec, lvl?.audioCodec].filter(Boolean); return p.length ? ` (${p.join(' / ')})` : ''; };
const originLabels = { browser: 'Navigateur / CORS / Région client', render_or_upstream: 'Serveur Render ou fournisseur', upstream: 'Serveur fournisseur', ok: 'OK' };

function formatDiagReason(diag, fallback) {
  if (!diag) return fallback;
  const defaults = { auth: t('errAuth'), cors: t('errCors'), denied: t('errDenied'), geo: t('errGeo'), expired: t('errExpired'), drm: t('errDrm'), format: t('errFormat'), invalid: t('errUrl'), rate_limit: fallback, upstream_temp: fallback, network: t('errNetwork') };
  const base = diag.reason || defaults[diag.kind] || fallback;
  return base + (originLabels[diag.originSource] ? ` [Source : ${originLabels[diag.originSource]}]` : '');
}
function setMsg(text, isLoading = false) { const m = $('#msg'); if (m) m.textContent = text || ''; $('#player')?.classList.toggle('is-loading', !!isLoading); }
function updateUnmuteBtn() { const v = $('#video'), u = $('#unmute'); if (!u || !v) return; u.textContent = t('unmute'); u.hidden = !(current && !$('#player').hidden && v.muted); }
function validateStreamUrl(url) {
  if (!url || typeof url !== 'string') return { ok: false, reason: t('errUrl') };
  try {
    const u = new URL(url.trim());
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password) return { ok: false, reason: t('errUrl') };
    return { ok: true, url: u.href, protocol: u.protocol };
  } catch { return { ok: false, reason: t('errUrl') }; }
}
function stopActiveTranscode() {
  if (!activeTranscodeSid) return;
  const sid = activeTranscodeSid; activeTranscodeSid = null;
  fetch('/api/transcode/' + encodeURIComponent(sid) + '/stop', { method: 'POST', credentials: 'same-origin', keepalive: true }).catch(() => {});
}
function stop(keepMsg = false) {
  isStopping = true; playSeq++; playSpeed = 0;
  clearTimeout(timer); timer = null; clearTimeout(stallTimer); stallTimer = null;
  stopActiveTranscode();
  if (hls) { try { hls.detachMedia(); } catch {} try { hls.destroy(); } catch {} hls = null; }
  const v = $('#video'); if (v) { v.pause(); v.removeAttribute('src'); v.load(); }
  $('#live').hidden = true; if ($('#unmute')) $('#unmute').hidden = true;
  if (!keepMsg) setMsg('', false);
  setTimeout(() => { isStopping = false; }, 0);
}
function armStallWatchdog(seq, ms = 16000) {
  clearTimeout(stallTimer);
  stallTimer = setTimeout(() => {
    if (seq !== playSeq || !current || $('#player').hidden) return;
    const v = $('#video');
    if (v && !v.paused && v.readyState >= 3 && !$('#live').hidden) return;
    diagnoseAndFail(seq, t('errTimeout'), true, 0);
  }, ms);
}
function fail(seq, reason, recoverable = false, delayMs = 0) {
  if (seq !== playSeq) return;
  const msg = reason || t('down');
  stop(true);
  if (recoverable && tries < 3) {
    tries++;
    setMsg(`${msg} — ${t('again')} (${tries}/3)`, true);
    timer = setTimeout(() => { if (current) start(); }, delayMs || 2500 * tries);
  } else { if (current && !recoverable) current.status = 'down'; setMsg(msg, false); }
}
async function diagnoseAndFail(seq, fallbackMsg, allowRetry = false, clientStatus = 0) {
  if (seq !== playSeq || !current) return;
  const ch = current;
  const diag = await api('/channels/' + encodeURIComponent(ch.id) + '/diagnose', 'POST', { clientStatus }).catch(() => null);
  if (seq !== playSeq || current?.id !== ch.id) return;
  if (diag && !diag.ok) fail(seq, formatDiagReason(diag, fallbackMsg), Boolean(allowRetry && diag.temporary), diag.retryAfterSec ? diag.retryAfterSec * 1000 : 0);
  else fail(seq, fallbackMsg, allowRetry);
}
async function tryTranscodeOrFail(seq, codecReason) {
  if (seq !== playSeq || !current) return;
  if (transcodeAttempted) { fail(seq, codecReason, false); return; }
  transcodeAttempted = true;
  const ch = current, caps = detectCapabilities();
  setMsg(t('transcoding'), true);
  const res = await api('/channels/' + encodeURIComponent(ch.id) + '/resolve', 'POST', { preferTranscode: true, weakNet: caps.isWeakNet }).catch(() => null);
  if (seq !== playSeq || current?.id !== ch.id) return;
  if (res?.ok && res.url) { launchMedia(seq, res.url, Boolean(res.isHls), res.sid || null, caps); return; }
  if (res && !res.ok && res.kind !== 'format') { fail(seq, formatDiagReason(res, codecReason), Boolean(res.temporary)); return; }
  fail(seq, res?.reason ? `${codecReason} — ${res.reason}` : codecReason, false);
}
async function tryPlay(seq) {
  if (seq !== playSeq || !current) return;
  const v = $('#video');
  try { v.muted = false; await v.play(); if (seq !== playSeq) return; updateUnmuteBtn(); }
  catch (err) {
    if (seq !== playSeq || err?.name === 'AbortError') return;
    if (err?.name === 'NotAllowedError') {
      try { v.muted = true; await v.play(); if (seq !== playSeq) return; updateUnmuteBtn(); setMsg(t('mutedNote'), false); return; } catch {}
    }
    setMsg(t('tapPlay'), false);
  }
}

function launchMedia(seq, url, useHls, sid, caps) {
  if (seq !== playSeq || !current) return;
  if (hls) { try { hls.detachMedia(); hls.destroy(); } catch {} hls = null; }
  activeTranscodeSid = sid || null;
  const v = $('#video');
  armStallWatchdog(seq, caps.isWeakNet ? 22000 : 16000);

  if (useHls) {
    if (window.Hls?.isSupported()) {
      hls = new Hls({
        capLevelToPlayerSize: true, enableWorker: true, lowLatencyMode: false, preferManagedMediaSource: true,
        abrEwmaDefaultEstimate: caps.isWeakNet ? 450000 : 2000000,
        maxBufferLength: caps.isWeakNet ? 14 : 22, maxMaxBufferLength: caps.isWeakNet ? 26 : 45,
        backBufferLength: 12, maxBufferHole: 0.6, nudgeOffset: 0.25, nudgeMaxRetry: 6,
        manifestLoadingTimeOut: 14000, manifestLoadingMaxRetry: 1,
        levelLoadingTimeOut: 14000, levelLoadingMaxRetry: 2,
        fragLoadingTimeOut: caps.isWeakNet ? 20000 : 15000, fragLoadingMaxRetry: 2, startLevel: -1
      });
      hls.on(Hls.Events.MANIFEST_PARSED, (e, data) => {
        if (seq !== playSeq || !hls) return;
        const lvls = data?.levels || [];
        if (lvls.length) {
          const compat = lvls.map((l, i) => ({ l, i })).filter(x => isCompatibleLevel(x.l, caps));
          if (!compat.length) { tryTranscodeOrFail(seq, t('errFormat') + describeCodecs(lvls[0])); return; }
          const preferred = compat.filter(x => isAvcAacLevel(x.l)), pool = preferred.length ? preferred : compat;
          if (caps.isWeakNet) {
            const low = pool.filter(x => (x.l.height || 0) <= 480), target = low.length ? low[low.length - 1] : pool[0];
            hls.autoLevelCapping = target.i; hls.startLevel = target.i;
          } else if (caps.isAndroid) {
            const hd = pool.filter(x => (x.l.height || 0) <= 720);
            hls.startLevel = hd.length ? hd[hd.length - 1].i : pool[0].i;
          } else hls.startLevel = pool[pool.length - 1].i;
        }
        tryPlay(seq);
      });
      hls.on(Hls.Events.FRAG_LOADED, () => { if (seq !== playSeq || !hls) return; playSpeed = (hls.bandwidthEstimate || 0) / 1e6; network(); });
      hls.on(Hls.Events.ERROR, (e, d) => {
        if (seq !== playSeq || !hls || !d.fatal) return;
        const code = Number(d.response?.code || 0);
        if (d.type === Hls.ErrorTypes.KEY_SYSTEM_ERROR || d.details?.startsWith('keySystem')) return fail(seq, t('errDrm'), false);
        if ([401, 403, 404, 410, 451].includes(code)) return diagnoseAndFail(seq, t('down'), false, code);
        if (code === 429 || (code >= 500 && code <= 599)) return diagnoseAndFail(seq, t('errNetwork'), true, code);
        if (d.details === 'bufferAddCodecError' || d.details === 'bufferIncompatibleCodecsError') {
          const curIdx = hls.currentLevel; if (curIdx >= 0) triedBadLevels.add(curIdx);
          const alt = (hls.levels || []).map((l, i) => ({ l, i })).filter(x => !triedBadLevels.has(x.i) && isCompatibleLevel(x.l, caps));
          if (alt.length) { const avc = alt.find(x => isAvcAacLevel(x.l)) || alt[0]; hls.nextLevel = avc.i; hls.startLoad(); return; }
          return tryTranscodeOrFail(seq, t('errFormat') + describeCodecs(hls.levels?.[curIdx]));
        }
        if (d.type === Hls.ErrorTypes.NETWORK_ERROR) {
          if (netRecoveries < 1 && d.details !== 'manifestLoadError') { netRecoveries++; try { hls.startLoad(); return; } catch {} }
          return diagnoseAndFail(seq, t('errNetwork'), true, code);
        }
        if (d.type === Hls.ErrorTypes.MEDIA_ERROR) {
          const now = Date.now();
          if (mediaRecoveries === 0) { mediaRecoveries++; lastMediaRecovery = now; try { hls.recoverMediaError(); return; } catch {} }
          else if (mediaRecoveries === 1) {
            mediaRecoveries++; lastMediaRecovery = now;
            setTimeout(() => { if (seq === playSeq && hls) { try { hls.swapAudioCodec(); hls.recoverMediaError(); } catch {} } }, now - lastMediaRecovery < 500 ? 400 : 0);
            return;
          }
          return tryTranscodeOrFail(seq, t('errFormat') + describeCodecs(hls.levels?.[hls.currentLevel]));
        }
        diagnoseAndFail(seq, t('down'), true, code);
      });
      hls.loadSource(url); hls.attachMedia(v); return;
    }
    if (caps.nativeHls) { v.src = url; v.load(); tryPlay(seq); return; }
    fail(seq, t('errNoHls'), false); return;
  }
  v.src = url; v.load(); tryPlay(seq);
}

async function start() {
  stop();
  const seq = playSeq, ch = current;
  if (!ch) return;
  const checkUrl = validateStreamUrl(ch.url);
  if (!checkUrl.ok) { setMsg(checkUrl.reason, false); return; }
  let url = checkUrl.url;
  mediaRecoveries = 0; netRecoveries = 0; lastMediaRecovery = 0; transcodeAttempted = false; triedBadLevels = new Set();
  if (isDashUrl(url)) { fail(seq, t('errFormat') + ' (MPEG-DASH)', false); return; }

  const caps = detectCapabilities();
  let useHls = isHlsUrl(url);
  const needsHttpsResolve = location.protocol === 'https:' && checkUrl.protocol === 'http:';
  const ambiguousFormat = !useHls && !isNativeMediaUrl(url);
  setMsg(needsHttpsResolve ? t('resolving') : t('loading'), true);
  armStallWatchdog(seq, 18000);

  if (needsHttpsResolve || ambiguousFormat) {
    const res = await api('/channels/' + encodeURIComponent(ch.id) + '/resolve', 'POST', { weakNet: caps.isWeakNet }).catch(() => null);
    if (seq !== playSeq || current?.id !== ch.id) return;
    if (!res) { fail(seq, t('errNetwork'), true); return; }
    if (!res.ok) { fail(seq, formatDiagReason(res, t('errNetwork')), Boolean(res.temporary), res.retryAfterSec ? res.retryAfterSec * 1000 : 0); return; }
    url = res.url; useHls = Boolean(res.isHls);
    setMsg(t('loading'), true);
    launchMedia(seq, url, useHls, res.sid || null, caps);
    return;
  }
  launchMedia(seq, url, useHls, null, caps);
}

const vid = $('#video');
vid.onplaying = () => { if (isStopping || !current) return; tries = 0; mediaRecoveries = 0; netRecoveries = 0; clearTimeout(stallTimer); stallTimer = null; setMsg('', false); $('#live').hidden = false; updateUnmuteBtn(); };
vid.ontimeupdate = () => { if (isStopping || !current) return; if (vid.currentTime > 0 && stallTimer) { clearTimeout(stallTimer); stallTimer = null; if ($('#live').hidden) { $('#live').hidden = false; setMsg('', false); } } };
const onStall = () => { if (isStopping || !current || $('#player').hidden) return; if (!vid.paused && !stallTimer) { if ($('#live').hidden) setMsg(t('buffering'), true); armStallWatchdog(playSeq, 15000); } };
vid.onwaiting = onStall; vid.onstalled = onStall; vid.onvolumechange = () => updateUnmuteBtn();
vid.onencrypted = () => { if (!isStopping && current) fail(playSeq, t('errDrm'), false); };
vid.onerror = () => {
  if (isStopping || !current || hls || !vid.getAttribute('src')) return;
  const code = vid.error?.code;
  if (code === 4 || code === 3) return tryTranscodeOrFail(playSeq, t('errFormat'));
  if (code === 2) return diagnoseAndFail(playSeq, t('errNetwork'), true, 0);
  diagnoseAndFail(playSeq, t('down'), true, 0);
};
$('#unmute').onclick = async () => { vid.muted = false; try { await vid.play(); } catch {} updateUnmuteBtn(); if (!vid.muted && $('#msg')?.textContent === t('mutedNote')) setMsg('', false); };
$('#retry').onclick = () => { if (current) { tries = 0; start(); } };
$('#close').onclick = () => { current = null; stop(); $('#player').hidden = true; };

let adminChannels = [], adminTotal = 0, adminHasMore = false;
function formatAdminDiag(c) {
  const d = c.diag;
  if (!d) return c.statusReason ? ' (' + esc(c.statusReason) + ')' : '';
  const httpTxt = d.httpStatus ? `HTTP ${Number(d.httpStatus)}` : 'Réseau';
  const srcTxt = originLabels[d.originSource] ? ` · ${originLabels[d.originSource]}` : '';
  const redirTxt = d.redirects?.length ? ` · ${d.redirects.length} redir.` : '';
  return `<br>Diagnostic : [${esc(httpTxt)}] ${esc(d.label || c.status)}${esc(srcTxt)}${esc(redirTxt)}${d.reason ? '<br>' + esc(d.reason) : ''}`;
}
function adminCardsHtml(list) {
  const step = c => c.refused ? 'Refusée' : c.active ? 'Publiée' : !c.url ? 'Sans lien' : 'Désactivée';
  return list.map(c => {
    const id = esc(c.id);
    return `<div class="card row"><label><input type="checkbox" class="pick" value="${id}"> <strong>${esc(c.name)}</strong></label>
    <small>${c.source ? step(c) : c.active ? 'Publiée' : 'Désactivée'}, ${esc(t(c.status === 'down' ? 'bad' : c.status))}${formatAdminDiag(c)}</small>
    <div class="row">${[['edit','Modifier'],['check','Vérifier'],['toggle', c.active ? 'Désactiver' : 'Activer'],['del','Supprimer'], ...(c.source && !c.refused ? [['refuse','Refuser']] : c.refused ? [['reopen','Réexaminer']] : [])].map(([a, l]) => `<button data-${a}="${id}">${esc(l)}</button>`).join('')}</div></div>`;
  }).join('') + (adminHasMore ? `<button data-moreadmin="1">Afficher plus (${adminChannels.length} / ${Number(adminTotal) || 0})</button>` : '');
}
async function loadAdminChannels(append = false) {
  const q = ($('#adminQ')?.value || '').trim(), offset = append ? adminChannels.length : 0;
  const r = await api(`/admin/channels?paged=1&offset=${offset}&limit=50&q=${encodeURIComponent(q)}`);
  adminChannels = append ? [...adminChannels, ...r.items] : r.items;
  adminTotal = r.total; adminHasMore = r.hasMore;
  $('#admin').list = adminChannels;
  if ($('#adminList')) { $('#adminList').innerHTML = adminCardsHtml(adminChannels); $('#picked').textContent = 0; }
  return r;
}
async function inspectPlaylist() {
  const scan = $('#plScan'); if (!scan) return;
  const file = $('#plFile')?.files[0], url = ($('#plUrl')?.value || '').trim();
  if (!file && !url) { scan.textContent = ''; return; }
  if (file && file.size > 4000000) { scan.textContent = 'Fichier trop gros (4 Mo maximum).'; return; }
  scan.textContent = 'Localisation des chaînes du dépôt…';
  try {
    const r = await api('/admin/playlists/inspect', 'POST', { url: file ? '' : url, content: file ? await file.text() : '' });
    if (!$('#plName').value.trim()) $('#plName').value = file ? file.name.replace(/\.(m3u8?)$/i, '') : (url.split('/').pop()?.split('?')[0] || '');
    scan.textContent = `${r.total} chaîne(s) localisée(s) · ${r.newCount} nouvelle(s) · ${r.existing} déjà présente(s)${r.skipped ? ` · ${r.skipped} ignorée(s)` : ''}.`;
  } catch (e) { scan.textContent = 'Erreur : ' + e.message; }
}
async function adminView() {
  try {
    const [chRes, users, iptv, lists] = await Promise.all([api('/admin/channels?paged=1&offset=0&limit=50'), api('/admin/users'), api('/admin/iptv/stats'), api('/admin/playlists')]);
    adminChannels = chRes.items; adminTotal = chRes.total; adminHasMore = chRes.hasMore;
    const last = iptv.last;
    const panel = `<div class="card"><strong>Synchronisation IPTV</strong>
      <small>Chaînes / dépôts configurés : ${iptv.authorized.length}<br>Importées : ${iptv.imported} · Total catalogue : ${chRes.totalAll} · Indisponibles : ${chRes.down}<br>
      ${last ? `Trouvées : ${last.found ?? 0} · Nouvelles : ${last.added} · Mises à jour : ${last.updated ?? 0} · Doublons : ${last.duplicates} · Ignorées : ${last.skipped}<br>Dernière : ${esc(new Date(last.startedAt).toLocaleString('fr-FR'))}` : 'Aucune synchronisation.'}
      ${iptv.invalidConfig?.length ? '<br>Configuration invalide : ' + esc(iptv.invalidConfig.join(' | ')) : ''}
      ${last?.errors?.length ? '<br>Erreurs : ' + esc(last.errors.join(' | ')) : ''}</small>
      <div class="row"><button data-sync="1">Synchroniser IPTV</button></div></div>`;
    const importer = `<div class="card"><strong>Importer et synchroniser un dépôt M3U / M3U8</strong>
      <input id="plUrl" type="url" placeholder="Lien http ou https du dépôt / playlist (.m3u ou .m3u8)">
      <input id="plFile" type="file" accept=".m3u,.m3u8">
      <input id="plName" placeholder="Nom de la playlist (facultatif : rempli automatiquement)">
      <small id="plScan"></small>
      <label><input id="plActive" type="checkbox" checked> Publier et activer directement toutes les chaînes localisées</label>
      <div class="row"><button data-inspect="1">Localiser les chaînes</button><button data-import="1">Synchroniser et importer tout</button></div>
      ${lists.map(p => `<div class="row">${esc(p.name)} (${Number(p.count) || 0}) ${p.url ? `<button data-syncplaylist="${esc(p.id)}">Resynchroniser</button>` : ''} <button data-delplaylist="${esc(p.id)}">Supprimer</button></div>`).join('')}</div>`;
    const explorer = `<div class="card"><strong>Catalogue IPTV-org</strong>
      <input id="catQ" placeholder="Code pays (cm) ou nom"><button data-catalogue="1">Chercher</button><div id="catList"></div></div>`;
    $('#admin').innerHTML = panel + importer + explorer +
      `<input id="adminQ" type="search" placeholder="Rechercher par nom (${Number(chRes.totalAll) || 0} chaînes)">
      <div class="card"><label><input type="checkbox" id="pickAll"> Tout sélectionner (<span id="picked">0</span>)</label>
      <div class="row">${[['on','Activer'],['off','Désactiver'],['check','Vérifier'],['del','Supprimer']].map(([a, l]) => `<button data-bulk="${a}">${l}</button>`).join('')}</div></div>
      <button data-edit="">+ Ajouter une chaîne</button>
      <div id="adminList">${adminCardsHtml(adminChannels)}</div>` +
      `<h2>Utilisateurs</h2>` + users.map(u => `<div class="row">${esc(u.email)} ${u.role === 'admin' ? '(admin)' : `<button data-deluser="${esc(u.id)}">Supprimer</button>`}</div>`).join('');
    $('#admin').list = adminChannels;
  } catch (e) { $('#admin').textContent = e.message; }
}
async function refresh() {
  homeData = await api('/channels/home');
  remember([...(homeData.star ? [homeData.star] : []), ...homeData.shelves.flatMap(s => s.items)]);
  ui();
}
async function adminAction(d) {
  if (d.bulk) { await bulk(d.bulk); return refresh(); }
  if (d.moreadmin) { await loadAdminChannels(true); return; }
  const list = $('#admin').list || [];
  if (d.sync) await api('/admin/iptv/sync', 'POST');
  else if (d.inspect) { await inspectPlaylist(); return; }
  else if ('edit' in d) {
    const c = list.find(x => x.id === d.edit) || {}, body = {};
    for (const [k, label] of [['name','Nom'],['country','Pays'],['continent','Continent : ' + CONT.join(', ')],['category','Catégorie : ' + CATS.join(', ')],['url','Lien du flux (http ou https)'],['logo','Lien du logo (http ou https, facultatif)']]) {
      const v = prompt(label, c[k] || '');
      if (v === null) return;
      body[k] = v;
    }
    await api('/admin/channels' + (c.id ? '/' + encodeURIComponent(c.id) : ''), c.id ? 'PUT' : 'POST', body);
  } else if (d.check) {
    const r = await api(`/admin/channels/${encodeURIComponent(d.check)}/check`, 'POST');
    const dg = r.diag || {};
    const lines = [
      `Statut : ${r.status === 'ok' ? 'Disponible' : 'Indisponible'}${r.mode ? ` (${r.mode})` : ''}`,
      `HTTP : ${dg.httpStatus || 0} · Catégorie : ${dg.label || '-'}`,
      `Provenance : ${originLabels[dg.originSource] || dg.originSource || '-'}`,
      dg.temporary ? 'Erreur temporaire : reconnexion automatique possible.' : (r.status === 'down' ? 'Erreur permanente : pas de boucle de reconnexion.' : ''),
      dg.headers?.contentType ? `Content-Type : ${dg.headers.contentType}` : '',
      dg.headers?.acao ? `CORS (ACAO) : ${dg.headers.acao}` : 'CORS (ACAO) : absent',
      dg.redirects?.length ? `Redirections (${dg.redirects.length}) : ${dg.redirects.map(x => `${x.status} → ${x.to}`).join(' | ')}` : '',
      r.statusReason ? `Détail : ${r.statusReason}` : ''
    ].filter(Boolean);
    alert(lines.join('\n'));
  } else if (d.refuse || d.reopen) await api('/admin/channels/' + encodeURIComponent(d.refuse || d.reopen), 'PUT', { refused: !!d.refuse });
  else if (d.catalogue) {
    $('#catList').textContent = 'Chargement…';
    const r = await api('/admin/catalogue?q=' + encodeURIComponent($('#catQ').value));
    $('#catList').innerHTML = `<small>${Number(r.found) || 0} résultat(s) sur ${Number(r.total) || 0}, 50 affichés au maximum</small>` +
      r.items.map(e => `<div class="row">${esc(e.name)} <button data-retain="${esc(e.tvgId)}">Retenir</button></div>`).join('');
    return;
  } else if (d.retain) {
    await api('/admin/catalogue', 'POST', { tvgId: d.retain, active: true });
    alert('Chaîne ajoutée et activée.');
  } else if (d.toggle) {
    const c = list.find(x => x.id === d.toggle); if (!c) return;
    await api('/admin/channels/' + encodeURIComponent(c.id), 'PUT', { active: !c.active });
  } else if (d.import) {
    const file = $('#plFile').files[0];
    if (file && file.size > 4000000) throw new Error('Fichier trop gros (4 Mo maximum).');
    $('#plScan').textContent = 'Synchronisation et importation en cours…';
    const r = await api('/admin/playlists', 'POST', { name: $('#plName').value, url: file ? '' : $('#plUrl').value, content: file ? await file.text() : '', active: $('#plActive') ? $('#plActive').checked : true });
    alert(`Synchronisation terminée (${r.playlistName}) : ${r.total} chaîne(s) localisée(s).\nAjoutées : ${r.added}\nActivées : ${r.activated}\nMises à jour : ${r.updated}\nDoublons : ${r.duplicates}\nIgnorées : ${r.skipped}`);
  } else if (d.syncplaylist) {
    const r = await api('/admin/playlists/' + encodeURIComponent(d.syncplaylist) + '/sync', 'POST');
    alert(`Resynchronisation terminée : ${r.total} chaîne(s) localisée(s).\nAjoutées : ${r.added} · Mises à jour : ${r.updated} · Activées : ${r.activated} · Doublons : ${r.duplicates} · Ignorées : ${r.skipped}`);
  } else if (d.delplaylist && confirm('Supprimer cette playlist et ses chaînes ?')) await api('/admin/playlists/' + encodeURIComponent(d.delplaylist), 'DELETE');
  else if (d.del && confirm('Supprimer cette chaîne ?')) await api('/admin/channels/' + encodeURIComponent(d.del), 'DELETE');
  else if (d.deluser && confirm('Supprimer cet utilisateur ?')) await api('/admin/users/' + encodeURIComponent(d.deluser), 'DELETE');
  await refresh();
}
function session(user) {
  me = user;
  favorites = [...new Set([...user.favorites, ...favorites])];
  history = [...new Set([...history, ...user.history])].slice(0, 50);
  store();
}
document.addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  const d = b.dataset;
  try {
    if (d.tab) { tab = d.tab; ui(); }
    else if (d.seecat) { $('#category').value = d.seecat; showPick($('#category')); render(); }
    else if (d.moregrid) { await render(true); }
    else if (d.play) {
      const found = channels.find(c => c.id === d.play) || await api('/channels/' + encodeURIComponent(d.play));
      if (!found) return;
      remember([found]); current = found; tries = 0;
      history = [current.id, ...history.filter(x => x !== current.id)].slice(0, 50); store();
      if (!window.open('?watch=' + encodeURIComponent(current.id), '_blank', 'noopener')) showPlayer();
      api(`/channels/${encodeURIComponent(current.id)}/view`, 'POST').catch(() => {});
    } else if (d.fav) {
      favorites = favorites.includes(d.fav) ? favorites.filter(x => x !== d.fav) : [...favorites, d.fav];
      store(); render();
    } else if (d.auth) {
      const r = await api('/' + encodeURIComponent(d.auth), 'POST', { email: $('#email').value, password: $('#password').value });
      session(r.user); $('#auth').close(); ui();
    } else if (b.id === 'account') {
      if (!me) return $('#auth').showModal();
      await api('/logout', 'POST').catch(() => {});
      me = null; favorites = []; history = []; tab = 'all';
      ['favorites','history'].forEach(k => localStorage.removeItem(k)); ui();
    } else if (b.id === 'lang') { lang = lang === 'fr' ? 'en' : 'fr'; localStorage.setItem('lang', lang); ui(); }
    else if (b.closest('#admin')) await adminAction(d);
  } catch (err) { $('#auth').open ? $('#authMsg').textContent = err.message : alert(err.message); }
});
$('#grid').addEventListener('error', e => e.target.matches('img') && e.target.remove(), true);
document.head.insertAdjacentHTML('beforeend', `<style>body{padding-bottom:56px}
#player.is-loading #msg{color:var(--gold);animation:pulse 1.2s infinite}
#net{position:fixed;left:0;right:0;bottom:0;z-index:6;display:flex;gap:10px;align-items:center;justify-content:center;padding:10px;background:#07050df2;border-top:1px solid var(--line);font-size:.8rem}
#net .bars{display:flex;gap:3px;align-items:flex-end;height:18px}#net i{width:5px;border-radius:2px;background:#ffffff30}#net i.on{background:currentColor}</style>`);
document.body.insertAdjacentHTML('beforeend', '<div id="net" role="status"></div>');
function network() {
  const link = navigator.connection, speed = playSpeed || link?.downlink || 0;
  const level = !navigator.onLine ? 0 : !speed ? null : speed >= 5 ? 4 : speed >= 2 ? 3 : speed >= 0.8 ? 2 : 1;
  const names = lang === 'fr' ? ['Hors ligne', 'Faible', 'Moyen', 'Bon', 'Excellent'] : ['Offline', 'Weak', 'Fair', 'Good', 'Excellent'];
  const color = level === null ? '#aaa' : level <= 1 ? '#f43f5e' : level === 2 ? '#f0c96b' : '#34d399';
  $('#net').innerHTML = `<span class="bars" style="color:${color}">${[1,2,3,4].map(n => `<i class="${n <= level ? 'on' : ''}" style="height:${n * 25}%"></i>`).join('')}</span>
    <span>${level === null ? (lang === 'fr' ? 'En ligne' : 'Online') : names[level]}${level && speed ? ` · ${speed.toFixed(1)} Mb/s` : ''}</span>`;
}
addEventListener('online', network); addEventListener('offline', network);
navigator.connection?.addEventListener('change', network);
$('#lang').addEventListener('click', () => setTimeout(network));
setInterval(network, 5000); network();

$('#close').insertAdjacentHTML('beforebegin', '<button data-step="-1">⏮</button> <button data-step="1">⏭</button> ');
document.addEventListener('click', e => {
  const step = Number(e.target.closest('[data-step]')?.dataset.step);
  if (!step || !current || !channels.length) return;
  const i = channels.findIndex(c => c.id === current.id);
  current = channels[((i < 0 ? 0 : i) + step + channels.length) % channels.length];
  tries = 0;
  history = [current.id, ...history.filter(x => x !== current.id)].slice(0, 50); store();
  $('#now').textContent = current.name;
  if (watchId) window.history.replaceState(null, '', '?watch=' + encodeURIComponent(current.id));
  api(`/channels/${encodeURIComponent(current.id)}/view`, 'POST').catch(() => {});
  start();
});
function showPlayer() { $('#player').hidden = false; $('#now').textContent = current.name; start(); scrollTo(0, 0); }
const watchId = new URLSearchParams(location.search).get('watch');
if (watchId) {
  window.addEventListener('pagehide', stopActiveTranscode);
  $('#close').addEventListener('click', () => { stop(); window.close(); setTimeout(() => location.replace(location.pathname), 300); });
}
$('#admin').addEventListener('change', e => {
  if (e.target.id === 'plUrl' || e.target.id === 'plFile') { inspectPlaylist(); return; }
  if (e.target.id === 'pickAll') document.querySelectorAll('.pick').forEach(x => { x.checked = e.target.checked && !x.closest('.card').hidden; });
  $('#picked').textContent = document.querySelectorAll('.pick:checked').length;
});
async function bulk(action) {
  const list = $('#admin').list || [];
  const chosen = [...document.querySelectorAll('.pick:checked')].map(x => list.find(c => c.id === x.value)).filter(Boolean);
  if (!chosen.length) return alert('Cochez au moins une chaîne.');
  if (action === 'del' && !confirm(`Supprimer ${chosen.length} chaîne(s) ?`)) return;
  let done = 0, skipped = 0;
  for (const c of chosen) {
    try {
      if (action === 'del') await api('/admin/channels/' + encodeURIComponent(c.id), 'DELETE');
      else if (action === 'check') await api(`/admin/channels/${encodeURIComponent(c.id)}/check`, 'POST');
      else await api('/admin/channels/' + encodeURIComponent(c.id), 'PUT', { active: action === 'on' });
      done++;
    } catch { skipped++; }
  }
  alert(`Traitées : ${done}. Ignorées : ${skipped}.`);
}
$('#admin').addEventListener('input', e => {
  if (e.target.id !== 'adminQ') return;
  clearTimeout(adminTimer);
  adminTimer = setTimeout(() => loadAdminChannels(false).catch(console.error), 250);
});
function showPick(el) {
  let b = el.previousElementSibling;
  if (!b?.classList.contains('pickbtn')) {
    el.insertAdjacentHTML('beforebegin', '<button type="button" class="pickbtn"></button>');
    b = el.previousElementSibling; el.hidden = true;
    b.onclick = () => openSheet(el);
  }
  b.textContent = el.options[el.selectedIndex].text + ' ▾';
  b.classList.toggle('on', el.value !== '');
}
document.body.insertAdjacentHTML('beforeend', '<dialog id="sheet"></dialog>');
function openSheet(el) {
  const sheet = $('#sheet');
  sheet.innerHTML = [...el.options].map((o, i) => `<button type="button" class="${i === el.selectedIndex ? 'on' : ''}" data-i="${i}">${i ? esc(o.text) : (lang === 'fr' ? 'Tout afficher' : 'Show all')}</button>`).join('');
  sheet.onclick = e => {
    const b = e.target.closest('[data-i]');
    if (b) { el.selectedIndex = b.dataset.i; showPick(el); render(); }
    if (b || e.target === sheet) sheet.close();
  };
  sheet.showModal();
}
$('#q').oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => render(), 220); };
['continent','country','category'].forEach(k => $('#' + k).onchange = () => render());
(async () => {
  ui();
  try { session(await api('/me')); } catch {}
  try { await refresh(); } catch (e) { $('#grid').textContent = e.message; }
  if (watchId) {
    current = channels.find(c => c.id === watchId) || await api('/channels/' + encodeURIComponent(watchId)).catch(() => null);
    if (current) remember([current]);
    if (channels.length <= 1) {
      const more = await api('/channels/browse', 'POST', { limit: 60 }).catch(() => null);
      if (more?.items) remember(more.items);
    }
    if (current) { $('main').hidden = true; $('#net').hidden = true; showPlayer(); }
  }
})();