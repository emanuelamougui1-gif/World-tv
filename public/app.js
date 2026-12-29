const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const T = {
  fr: {
    all: 'Toutes', fav: 'Favoris', hist: 'Historique', pop: 'Populaires', recent: 'Récentes', admin: 'Admin',
    search: 'Nom, pays, catégorie, langue', continent: 'Continent', country: 'Pays', category: 'Catégorie',
    login: 'Connexion', register: 'Inscription', logout: 'Déconnexion', close: 'Fermer', retry: 'Réessayer',
    watch: 'Regarder', playing: 'En cours', empty: 'Aucune chaîne ici pour le moment.', loading: 'Chargement…',
    down: 'Chaîne temporairement indisponible.', again: 'Reconnexion…', unknown: 'Non vérifiée', ok: 'Vérifiée', bad: 'Indisponible',
    more: 'Afficher plus'
  },
  en: {
    all: 'All', fav: 'Favourites', hist: 'History', pop: 'Popular', recent: 'Recent', admin: 'Admin',
    search: 'Name, country, category, language', continent: 'Continent', country: 'Country', category: 'Category',
    login: 'Log in', register: 'Sign up', logout: 'Log out', close: 'Close', retry: 'Retry',
    watch: 'Watch', playing: 'Now playing', empty: 'No channels here yet.', loading: 'Loading…',
    down: 'Channel temporarily unavailable.', again: 'Reconnecting…', unknown: 'Not checked', ok: 'Checked', bad: 'Unavailable',
    more: 'Load more'
  }
};
const CONT = ['Afrique', 'Europe', 'Amérique', 'Asie', 'Moyen-Orient', 'Océanie'];
const CATS = [
  'Actualités', 'Sports', 'Films', 'Séries', 'Enfants', 'Musique',
  'Documentaires', 'Divertissement', 'Religions', 'Films et divertissement', 'Culture', 'Religion', 'Autres'
];
const read = k => { try { return JSON.parse(localStorage.getItem(k)) || []; } catch { return []; } };
let lang = localStorage.getItem('lang') || 'fr', token = localStorage.getItem('token'), me = null;
let channels = [], tab = 'all', favorites = read('favorites'), history = read('history');
let hls, current, tries = 0, timer;
let publicLimit = 60;
let adminChannels = [], adminSearch = '', adminCatFilter = '', adminPage = 1;
let adminDashboard = null, activeJob = null, jobPoller = null, lastAnalysis = null;
const t = k => T[lang][k];

async function api(url, method = 'GET', body) {
  const r = await fetch('/api' + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
    body: body !== undefined ? JSON.stringify(body) : undefined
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
  el.innerHTML = `<option value="">${label}</option>` + values.map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
  el.value = old;
};

function ui() {
  document.documentElement.lang = lang;
  $('#lang').textContent = lang === 'fr' ? 'EN' : 'FR';
  $('#account').textContent = me ? t('logout') : t('login');
  $('#q').placeholder = t('search');
  $('#retry').textContent = t('retry'); $('#close').textContent = t('close');
  const b = document.querySelectorAll('#auth button');
  b[0].textContent = t('login'); b[1].textContent = t('register'); b[2].textContent = t('close');
  const tabs = ['all', 'pop', 'recent', 'fav', 'hist', ...(me?.role === 'admin' ? ['admin'] : [])];
  $('#tabs').innerHTML = tabs.map(k => `<button data-tab="${k}" class="${k === tab ? 'on' : ''}">${t(k)}</button>`).join('');
  options($('#continent'), t('continent'), CONT);
  options($('#country'), t('country'), [...new Set(channels.map(c => c.country).filter(Boolean))].sort());
  const activeCats = [...new Set([...CATS, ...channels.map(c => c.category).filter(Boolean)])];
  options($('#category'), t('category'), activeCats);
  render();
}

const letter = name => `<div class="ph">${esc((name || '?')[0])}</div>`;
const logo = c => c.logo ? `<img loading="lazy" src="${esc(c.logo)}" alt="" data-name="${esc(c.name)}">` : letter(c.name);
document.addEventListener('error', e => {
  if (e.target.dataset?.name) e.target.outerHTML = letter(e.target.dataset.name);
}, true);

function filteredPublicList() {
  let list = [...channels];
  if (tab === 'pop') list.sort((a, b) => (b.views || 0) - (a.views || 0));
  if (tab === 'recent') list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  if (tab === 'fav') list = list.filter(c => favorites.includes(c.id));
  if (tab === 'hist') list = history.map(id => channels.find(c => c.id === id)).filter(Boolean);
  const q = $('#q').value.toLowerCase().trim();
  return list.filter(c =>
    (!q || `${c.name} ${c.country || ''} ${c.category || ''} ${c.language || ''} ${c.continent || ''}`.toLowerCase().includes(q)) &&
    ['continent', 'country', 'category'].every(k => !$('#' + k).value || c[k] === $('#' + k).value)
  );
}

function render() {
  $('#admin').hidden = tab !== 'admin';
  $('#grid').hidden = $('.filters').hidden = tab === 'admin';
  if (tab === 'admin') return adminView();

  const list = filteredPublicList();
  const visible = list.slice(0, publicLimit);
  const cards = visible.map(c => {
    const metaParts = [c.country, c.category, c.language].filter(Boolean).map(esc).join(' • ');
    return `<article class="card ${current?.id === c.id ? 'playing' : ''}">
      ${current?.id === c.id ? `<span class="badge">▶ ${t('playing')}</span>` : ''}
      ${logo(c)}
      <strong>${esc(c.name)}</strong><small>${metaParts}<br>${t(c.status === 'down' ? 'bad' : (c.status || 'unknown'))}</small>
      <div class="row"><button data-play="${c.id}">${t('watch')}</button><button data-fav="${c.id}" aria-label="${t('fav')}">${favorites.includes(c.id) ? '★' : '☆'}</button></div>
    </article>`;
  }).join('');

  const moreBtn = list.length > visible.length
    ? `<div class="wtv-more-wrap"><button id="loadMore">${t('more')} (${visible.length} / ${list.length})</button></div>`
    : '';

  $('#grid').innerHTML = (cards + moreBtn) || `<p>${t('empty')}</p>`;
}

function stop() {
  clearTimeout(timer); hls?.destroy(); hls = null;
  const v = $('#video'); v.pause(); v.removeAttribute('src'); v.load(); $('#live').hidden = true;
}
function fail() {
  stop();
  if (tries++ < 3) { $('#msg').textContent = t('again'); timer = setTimeout(start, 3000 * tries); }
  else $('#msg').textContent = t('down');
}
function start() {
  stop();
  const v = $('#video'), url = current.url;
  $('#msg').textContent = t('loading');
  if (url.includes('.m3u8') && window.Hls?.isSupported()) {
    hls = new Hls({ capLevelToPlayerSize: true, maxBufferLength: 30 });
    hls.on(Hls.Events.ERROR, (e, d) => { if (d.fatal) fail(); });
    hls.loadSource(url); hls.attachMedia(v);
  } else v.src = url;
  v.play().catch(() => { $('#msg').textContent = '▶'; });
}
$('#video').onplaying = () => { tries = 0; $('#msg').textContent = ''; $('#live').hidden = false; };
$('#video').onerror = () => { if (!hls && $('#video').getAttribute('src')) fail(); };
$('#retry').onclick = () => { tries = 0; start(); };
$('#close').onclick = () => { stop(); $('#player').hidden = true; current = null; render(); };

const fmtDate = ms => ms ? new Date(ms).toLocaleString('fr-FR') : '—';
const schedLabel = h => ({ 0: 'Mode manuel', 6: 'Toutes les 6 heures', 12: 'Toutes les 12 heures', 24: 'Toutes les 24 heures' }[Number(h) || 0] || 'Mode manuel');

function renderProgressAndStatsHtml() {
  const job = activeJob;
  const latest = job ? job.report : (adminDashboard?.history?.[0] || null);
  const progressHtml = job ? `
    <div class="wtv-progress-box">
      <div class="wtv-actions" style="justify-content:space-between">
        <strong>${esc(job.phase || 'En cours…')}</strong>
        <span>${job.percent || 0}% (${job.processed || 0}/${job.total || 0})</span>
      </div>
      <progress value="${job.percent || 0}" max="100"></progress>
      ${job.status === 'failed' ? `<p style="color:#fca5a5;margin:4px 0 0">${esc(job.report?.errorMessages?.join(' | ') || 'Erreur')}</p>` : ''}
    </div>` : '';

  const s = latest || { totalDetected: 0, added: 0, updated: 0, duplicates: 0, unavailable: 0, errors: 0 };
  const statsHtml = `
    <div class="wtv-stats">
      <div class="wtv-stat"><strong>${s.totalDetected || 0}</strong><small>Chaînes détectées</small></div>
      <div class="wtv-stat"><strong>${s.added || 0}</strong><small>Nouvelles chaînes</small></div>
      <div class="wtv-stat"><strong>${s.updated || 0}</strong><small>Mises à jour</small></div>
      <div class="wtv-stat"><strong>${s.duplicates || 0}</strong><small>Doublons ignorés</small></div>
      <div class="wtv-stat"><strong>${s.unavailable || 0}</strong><small>Flux indisponibles</small></div>
      <div class="wtv-stat"><strong>${s.errors || 0}</strong><small>Erreurs</small></div>
    </div>`;
  return progressHtml + statsHtml;
}

function renderAnalysisHtml() {
  if (!lastAnalysis) return '';
  const a = lastAnalysis;
  const cats = Object.entries(a.categoriesBreakdown || {}).map(([k, v]) => `<span class="wtv-pill">${esc(k)} : ${v}</span>`).join(' ');
  const sampleRows = (a.sample || []).map(s => `
    <div class="wtv-list-item">
      <span><strong>${esc(s.name)}</strong> <small>(${[s.country, s.continent, s.category, s.language].filter(Boolean).map(esc).join(' • ')})</small></span>
      <span class="wtv-pill ${s.status === 'nouvelle' ? 'ok' : ''}">${esc(s.status)}</span>
    </div>`).join('');
  return `
    <div class="wtv-panel">
      <h3>Résultat de l’analyse (${a.totalDetected} détectées • ${a.newCount} nouvelles • ${a.existingCount} existantes • ${a.duplicateInPlaylistCount} doublons • ${a.skippedCount} ignorées/DRM)</h3>
      <div class="wtv-actions" style="margin-bottom:8px">${cats}</div>
      <div class="wtv-table-scroll">${sampleRows || '<p style="padding:10px">Aucun aperçu disponible.</p>'}</div>
    </div>`;
}

function renderHistoryHtml() {
  const hist = adminDashboard?.history || [];
  if (!hist.length) return '<p style="opacity:.75">Aucune synchronisation enregistrée pour le moment.</p>';
  return `<div class="wtv-table-scroll">${hist.map(h => `
    <div class="wtv-list-item">
      <div>
        <strong>${esc((h.playlistNames || []).join(', ') || 'Playlist')}</strong>
        <span class="wtv-pill">${h.trigger === 'scheduled' ? 'Programmée' : 'Manuelle'}</span><br>
        <small>${fmtDate(h.startedAt)} • Détectées: ${h.totalDetected || 0} | +${h.added || 0} | ~${h.updated || 0} | Doublons: ${h.duplicates || 0} | Indisp: ${h.unavailable || 0} | Erreurs: ${h.errors || 0}</small>
      </div>
      <span class="wtv-pill ${h.errors ? 'bad' : 'ok'}">${h.errors ? 'Avec erreurs' : 'OK'}</span>
    </div>`).join('')}</div>`;
}

function renderAdminChannelsHtml() {
  const q = adminSearch.toLowerCase().trim();
  const filtered = adminChannels.filter(c =>
    (!q || `${c.name} ${c.country || ''} ${c.category || ''} ${c.language || ''}`.toLowerCase().includes(q)) &&
    (!adminCatFilter || c.category === adminCatFilter)
  );
  const perPage = 40;
  const maxPage = Math.max(1, Math.ceil(filtered.length / perPage));
  if (adminPage > maxPage) adminPage = maxPage;
  const slice = filtered.slice((adminPage - 1) * perPage, adminPage * perPage);

  const catOptions = selected => CATS.map(cat => `<option value="${esc(cat)}" ${selected === cat ? 'selected' : ''}>${esc(cat)}</option>`).join('');

  return `
    <div class="wtv-panel">
      <div class="wtv-actions" style="justify-content:space-between;margin-bottom:10px">
        <h3 style="margin:0">Chaînes en base (${filtered.length} / ${adminChannels.length})</h3>
        <button data-edit="">+ Ajouter manuellement</button>
      </div>
      <div class="wtv-form-grid">
        <input id="adm-search" type="search" placeholder="Filtrer par nom, pays, langue…" value="${esc(adminSearch)}">
        <select id="adm-cat-filter">
          <option value="">Toutes les catégories</option>
          ${catOptions(adminCatFilter)}
        </select>
      </div>
      <div>
        ${slice.map(c => `
          <div class="wtv-list-item">
            <div style="min-width:220px;flex:1">
              <strong>${esc(c.name)}</strong>
              <span class="wtv-pill ${c.active ? 'ok' : 'bad'}">${c.active ? 'Publique' : 'Masquée'}</span>
              <span class="wtv-pill ${c.status === 'ok' ? 'ok' : (c.status === 'down' ? 'bad' : '')}">${t(c.status === 'down' ? 'bad' : (c.status || 'unknown'))}</span>
              ${c.missingInPlaylist ? '<span class="wtv-pill bad">Absente de la dernière sync (préservée)</span>' : ''}
              <br><small>${[c.country, c.continent, c.language].filter(Boolean).map(esc).join(' • ') || 'Métadonnées minimales'}</small>
            </div>
            <div class="wtv-actions">
              <select class="wtv-inline-select" data-quickcat="${c.id}" aria-label="Corriger la catégorie">
                ${catOptions(c.category || 'Autres')}
              </select>
              <button data-edit="${c.id}">Modifier</button>
              <button data-check="${c.id}">Vérifier</button>
              <button data-toggle="${c.id}">${c.active ? 'Désactiver' : 'Activer'}</button>
              <button data-del="${c.id}">Supprimer</button>
            </div>
          </div>`).join('') || '<p>Aucune chaîne trouvée.</p>'}
      </div>
      <div class="wtv-actions" style="justify-content:center;margin-top:10px">
        <button id="adm-prev" ${adminPage <= 1 ? 'disabled' : ''}>◀ Précédent</button>
        <span>Page ${adminPage} / ${maxPage}</span>
        <button id="adm-next" ${adminPage >= maxPage ? 'disabled' : ''}>Suivant ▶</button>
      </div>
    </div>`;
}

async function pollJob(jobId) {
  clearInterval(jobPoller);
  const tick = async () => {
    try {
      activeJob = await api('/admin/iptv/jobs/' + jobId);
      const box = $('#sync-live-area');
      if (box) box.innerHTML = renderProgressAndStatsHtml();
      if (activeJob.status !== 'running') {
        clearInterval(jobPoller);
        jobPoller = null;
        await Promise.all([refresh(), loadAdminData()]);
        adminViewRenderOnly();
      }
    } catch {
      clearInterval(jobPoller);
      jobPoller = null;
    }
  };
  await tick();
  if (activeJob?.status === 'running') {
    jobPoller = setInterval(tick, 800);
  }
}

async function loadAdminData() {
  const [dash, list, users] = await Promise.all([
    api('/admin/iptv/dashboard'),
    api('/admin/channels'),
    api('/admin/users')
  ]);
  adminDashboard = dash;
  adminChannels = list;
  $('#admin').list = list;
  $('#admin').users = users;
  if (dash.activeJob && dash.activeJob.status === 'running') {
    activeJob = dash.activeJob;
    pollJob(activeJob.id);
  }
}

function adminViewRenderOnly() {
  const el = $('#admin');
  if (!adminDashboard) return;
  const pls = adminDashboard.playlists || [];
  const users = el.users || [];

  const prevUrl = $('#pl-url')?.value || '';
  const prevName = $('#pl-name')?.value || '';
  const prevSched = $('#pl-sched')?.value || '24';
  const prevSelect = $('#pl-select')?.value || (pls[0]?.id || '');

  el.innerHTML = `
    <div class="wtv-admin-wrap">
      <section class="wtv-panel">
        <h2>CENTRE D'IMPORTATION IPTV</h2>
        <p style="margin:0 0 12px;opacity:.85">Connectez une playlist M3U / M3U8 autorisée pour analyser, importer et synchroniser automatiquement toutes les chaînes sur WORLD TV (${adminDashboard.activeChannels} publiques / ${adminDashboard.totalChannels} en base).</p>
        <div class="wtv-form-grid">
          <input id="pl-name" placeholder="Nom de la playlist (ex : Bouquet Principal)" value="${esc(prevName)}">
          <input id="pl-url" type="url" placeholder="URL M3U ou M3U8 autorisée (https://...)" value="${esc(prevUrl)}">
          <select id="pl-sched">
            <option value="0" ${prevSched === '0' ? 'selected' : ''}>Mode manuel</option>
            <option value="6" ${prevSched === '6' ? 'selected' : ''}>Toutes les 6 heures</option>
            <option value="12" ${prevSched === '12' ? 'selected' : ''}>Toutes les 12 heures</option>
            <option value="24" ${prevSched === '24' ? 'selected' : ''}>Toutes les 24 heures</option>
          </select>
          <select id="pl-select">
            <option value="">— Playlist connectée (optionnel) —</option>
            ${pls.map(p => `<option value="${p.id}" ${prevSelect === p.id ? 'selected' : ''}>${esc(p.name)} (${p.lastChannelCount || 0} ch.)</option>`).join('')}
          </select>
        </div>
        <label style="display:inline-flex;align-items:center;gap:8px;margin-bottom:12px">
          <input id="pl-autocheck" type="checkbox" checked> Vérifier la disponibilité des flux lors de l’import / synchronisation
        </label>
        <div class="wtv-actions">
          <button id="btn-connect" class="wtv-btn-primary">CONNECTER UNE PLAYLIST</button>
          <button id="btn-analyze">ANALYSER LA PLAYLIST</button>
          <button id="btn-import" class="wtv-btn-accent">IMPORTER TOUTES LES CHAÎNES</button>
          <button id="btn-sync-now" class="wtv-btn-primary">SYNCHRONISER MAINTENANT</button>
        </div>
      </section>

      <section class="wtv-panel">
        <h3>Tableau de bord de synchronisation</h3>
        <div id="sync-live-area">${renderProgressAndStatsHtml()}</div>
      </section>

      <div id="analysis-area">${renderAnalysisHtml()}</div>

      <section class="wtv-panel">
        <h3>Playlists connectées (${pls.length})</h3>
        ${pls.map(p => `
          <div class="wtv-list-item">
            <div>
              <strong>${esc(p.name)}</strong> <span class="wtv-pill">${esc(schedLabel(p.scheduleHours))}</span><br>
              <small>${esc(p.maskedUrl)} • Dernière sync : ${fmtDate(p.lastSyncAt)}</small>
            </div>
            <div class="wtv-actions">
              <select class="wtv-inline-select" data-plsched="${p.id}">
                ${[[0, 'Mode manuel'], [6, 'Toutes les 6h'], [12, 'Toutes les 12h'], [24, 'Toutes les 24h']].map(([v, l]) =>
                  `<option value="${v}" ${Number(p.scheduleHours || 0) === v ? 'selected' : ''}>${l}</option>`).join('')}
              </select>
              <button data-planalyze="${p.id}">Analyser</button>
              <button data-plsync="${p.id}" class="wtv-btn-primary">Synchroniser</button>
              <button data-pldel="${p.id}">Déconnecter</button>
            </div>
          </div>`).join('') || '<p style="opacity:.75">Aucune playlist connectée. Collez une URL M3U/M3U8 ci-dessus et cliquez sur CONNECTER UNE PLAYLIST.</p>'}
      </section>

      <section class="wtv-panel">
        <h3>Historique des synchronisations</h3>
        ${renderHistoryHtml()}
      </section>

      <div id="admin-channels-wrap">${renderAdminChannelsHtml()}</div>

      <section class="wtv-panel">
        <h3>Utilisateurs (${users.length})</h3>
        ${users.map(u => `<div class="wtv-list-item"><span>${esc(u.email)}</span> ${u.role === 'admin' ? '<span class="wtv-pill ok">admin</span>' : `<button data-deluser="${u.id}">Supprimer</button>`}</div>`).join('')}
      </section>
    </div>`;
}

async function adminView() {
  try {
    if (!adminDashboard) {
      $('#admin').innerHTML = '<p>Chargement du Centre d’importation IPTV…</p>';
      await loadAdminData();
    }
    adminViewRenderOnly();
  } catch (e) {
    $('#admin').textContent = e.message;
  }
}

async function refresh() {
  channels = await api('/channels');
  ui();
}

function openChannelEditor(c = {}) {
  $('#ce-id').value = c.id || '';
  $('#ce-title').textContent = c.id ? `Modifier : ${c.name}` : 'Ajouter une chaîne';
  $('#ce-name').value = c.name || '';
  $('#ce-country').value = c.country || '';
  $('#ce-language').value = c.language || '';
  $('#ce-url').value = c.url || '';
  $('#ce-logo').value = c.logo || '';
  $('#ce-msg').textContent = '';

  $('#ce-continent').innerHTML = `<option value="">Continent (non précisé)</option>` + CONT.map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
  $('#ce-continent').value = c.continent || '';

  const cats = [...new Set([...CATS, ...(c.category ? [c.category] : [])])];
  $('#ce-category').innerHTML = cats.map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
  $('#ce-category').value = c.category || 'Autres';

  $('#chanEdit').showModal();
}

$('#ce-cancel').onclick = () => $('#chanEdit').close();
$('#ce-save').onclick = async () => {
  try {
    const id = $('#ce-id').value;
    const body = {
      name: $('#ce-name').value.trim(),
      country: $('#ce-country').value.trim(),
      continent: $('#ce-continent').value,
      category: $('#ce-category').value,
      language: $('#ce-language').value.trim(),
      url: $('#ce-url').value.trim(),
      logo: $('#ce-logo').value.trim()
    };
    await api('/admin/channels' + (id ? '/' + id : ''), id ? 'PUT' : 'POST', body);
    $('#chanEdit').close();
    await Promise.all([refresh(), loadAdminData()]);
    adminViewRenderOnly();
  } catch (err) {
    $('#ce-msg').textContent = err.message;
  }
};

async function adminAction(b) {
  const d = b.dataset;
  const list = adminChannels || [];
  const urlVal = $('#pl-url')?.value.trim() || '';
  const nameVal = $('#pl-name')?.value.trim() || '';
  const schedVal = Number($('#pl-sched')?.value || 0);
  const selId = $('#pl-select')?.value || '';
  const autoCheck = $('#pl-autocheck')?.checked !== false;

  if (b.id === 'btn-connect') {
    await api('/admin/iptv/playlists', 'POST', { name: nameVal, url: urlVal, scheduleHours: schedVal, autoCheck });
    $('#pl-url').value = '';
    $('#pl-name').value = '';
    await loadAdminData();
    adminViewRenderOnly();
  } else if (b.id === 'btn-analyze') {
    b.disabled = true; b.textContent = 'Analyse en cours…';
    try {
      lastAnalysis = await api('/admin/iptv/analyze', 'POST', urlVal ? { url: urlVal } : { playlistId: selId });
      $('#analysis-area').innerHTML = renderAnalysisHtml();
    } finally {
      b.disabled = false; b.textContent = 'ANALYSER LA PLAYLIST';
    }
  } else if (b.id === 'btn-import') {
    const payload = urlVal
      ? { url: urlVal, name: nameVal, scheduleHours: schedVal, autoCheck }
      : { playlistId: selId, autoCheck };
    const r = await api('/admin/iptv/import', 'POST', payload);
    activeJob = r.job;
    await loadAdminData();
    adminViewRenderOnly();
    pollJob(r.jobId);
  } else if (b.id === 'btn-sync-now') {
    const r = await api('/admin/iptv/sync-now', 'POST', { playlistId: selId || undefined, autoCheck });
    activeJob = r.job;
    adminViewRenderOnly();
    pollJob(r.jobId);
  } else if (d.planalyze) {
    lastAnalysis = await api('/admin/iptv/analyze', 'POST', { playlistId: d.planalyze });
    $('#analysis-area').innerHTML = renderAnalysisHtml();
  } else if (d.plsync) {
    const r = await api('/admin/iptv/sync-now', 'POST', { playlistId: d.plsync, autoCheck });
    activeJob = r.job;
    adminViewRenderOnly();
    pollJob(r.jobId);
  } else if (d.pldel && confirm('Déconnecter cette playlist ? (Les chaînes déjà importées sont conservées.)')) {
    await api('/admin/iptv/playlists/' + d.pldel, 'DELETE');
    await loadAdminData();
    adminViewRenderOnly();
  } else if (b.id === 'adm-prev') {
    adminPage = Math.max(1, adminPage - 1);
    $('#admin-channels-wrap').innerHTML = renderAdminChannelsHtml();
  } else if (b.id === 'adm-next') {
    adminPage++;
    $('#admin-channels-wrap').innerHTML = renderAdminChannelsHtml();
  } else if ('edit' in d) {
    const c = list.find(x => x.id === d.edit) || {};
    openChannelEditor(c);
  } else if (d.check) {
    await api(`/admin/channels/${d.check}/check`, 'POST');
    await Promise.all([refresh(), loadAdminData()]);
    adminViewRenderOnly();
  } else if (d.toggle) {
    const item = list.find(x => x.id === d.toggle);
    await api('/admin/channels/' + d.toggle, 'PUT', { active: !item.active });
    await Promise.all([refresh(), loadAdminData()]);
    adminViewRenderOnly();
  } else if (d.del && confirm('Supprimer cette chaîne ?')) {
    await api('/admin/channels/' + d.del, 'DELETE');
    await Promise.all([refresh(), loadAdminData()]);
    adminViewRenderOnly();
  } else if (d.deluser && confirm('Supprimer cet utilisateur ?')) {
    await api('/admin/users/' + d.deluser, 'DELETE');
    await loadAdminData();
    adminViewRenderOnly();
  }
}

function session(user) {
  me = user;
  favorites = [...new Set([...(user.favorites || []), ...favorites])];
  history = [...new Set([...history, ...(user.history || [])])].slice(0, 50);
  store();
}

document.addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  const d = b.dataset;
  try {
    if (b.id === 'loadMore') {
      publicLimit += 60;
      render();
    } else if (d.tab) {
      tab = d.tab;
      publicLimit = 60;
      if (tab === 'admin') adminDashboard = null;
      ui();
    } else if (d.play) {
      current = channels.find(c => c.id === d.play); tries = 0;
      history = [current.id, ...history.filter(x => x !== current.id)].slice(0, 50); store();
      $('#player').hidden = false; $('#now').innerHTML = logo(current) + `<span>${esc(current.name)}</span>`;
      render(); start(); scrollTo(0, 0);
      api(`/channels/${current.id}/view`, 'POST').catch(() => {});
    } else if (d.fav) {
      favorites = favorites.includes(d.fav) ? favorites.filter(x => x !== d.fav) : [...favorites, d.fav];
      store(); render();
    } else if (d.auth) {
      const r = await api('/' + d.auth, 'POST', { email: $('#email').value, password: $('#password').value });
      token = r.token; localStorage.setItem('token', token); session(r.user); $('#auth').close(); ui();
    } else if (b.id === 'account') {
      if (!me) return $('#auth').showModal();
      me = token = null; favorites = []; history = []; tab = 'all'; adminDashboard = null;
      clearInterval(jobPoller);
      ['token', 'favorites', 'history'].forEach(k => localStorage.removeItem(k)); ui();
    } else if (b.id === 'lang') {
      lang = lang === 'fr' ? 'en' : 'fr'; localStorage.setItem('lang', lang); ui();
    } else if (b.closest('#admin')) {
      await adminAction(b);
    }
  } catch (err) {
    $('#auth').open ? $('#authMsg').textContent = err.message : alert(err.message);
  }
});

document.addEventListener('change', async e => {
  const tEl = e.target;
  try {
    if (tEl.id === 'adm-cat-filter') {
      adminCatFilter = tEl.value;
      adminPage = 1;
      $('#admin-channels-wrap').innerHTML = renderAdminChannelsHtml();
    } else if (tEl.dataset?.quickcat) {
      await api('/admin/channels/' + tEl.dataset.quickcat, 'PUT', { category: tEl.value });
      await refresh();
      const ch = adminChannels.find(c => c.id === tEl.dataset.quickcat);
      if (ch) { ch.category = tEl.value; ch.categoryLocked = true; }
    } else if (tEl.dataset?.plsched) {
      await api('/admin/iptv/playlists/' + tEl.dataset.plsched, 'PATCH', { scheduleHours: Number(tEl.value) });
      await loadAdminData();
      adminViewRenderOnly();
    }
  } catch (err) {
    alert(err.message);
  }
});

document.addEventListener('input', e => {
  if (e.target.id === 'adm-search') {
    adminSearch = e.target.value;
    adminPage = 1;
    const listWrap = $('#admin-channels-wrap');
    if (listWrap) {
      const pos = e.target.selectionStart;
      listWrap.innerHTML = renderAdminChannelsHtml();
      const nextInput = $('#adm-search');
      if (nextInput) { nextInput.focus(); nextInput.setSelectionRange(pos, pos); }
    }
  }
});

$('#q').oninput = () => { publicLimit = 60; render(); };
['continent', 'country', 'category'].forEach(k => $('#' + k).onchange = () => { publicLimit = 60; render(); });

(async () => {
  ui();
  if (token) try { session(await api('/me')); } catch { token = null; localStorage.removeItem('token'); }
  try { await refresh(); } catch (e) { $('#grid').textContent = e.message; }
})();