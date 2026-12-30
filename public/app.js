const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const T = {
  fr: { all:'Toutes', fav:'Favoris', hist:'Historique', pop:'Populaires', recent:'Récentes', admin:'Admin', search:'Nom de la chaîne', continent:'Continent', country:'Pays', category:'Catégorie', login:'Connexion', register:'Inscription', logout:'Déconnexion', close:'Fermer', retry:'Réessayer', watch:'Regarder', empty:'Aucune chaîne ici pour le moment.', loading:'Chargement…', down:'Chaîne temporairement indisponible.', again:'Reconnexion…', unknown:'Non vérifiée', ok:'Vérifiée', bad:'Indisponible' },
  en: { all:'All', fav:'Favourites', hist:'History', pop:'Popular', recent:'Recent', admin:'Admin', search:'Channel name', continent:'Continent', country:'Country', category:'Category', login:'Log in', register:'Sign up', logout:'Log out', close:'Close', retry:'Retry', watch:'Watch', empty:'No channels here yet.', loading:'Loading…', down:'Channel temporarily unavailable.', again:'Reconnecting…', unknown:'Not checked', ok:'Checked', bad:'Unavailable' }
};
const CONT = ['Afrique','Europe','Amérique','Asie','Moyen-Orient','Océanie'];
const CATS = ['Actualités','Sports','Films et divertissement','Musique','Documentaires','Enfants','Culture','Religion'];
const read = k => { try { return JSON.parse(localStorage.getItem(k)) || []; } catch { return []; } };
let lang = localStorage.getItem('lang') || 'fr', token = localStorage.getItem('token'), me = null;
let channels = [], homeData = { total: 0, countries: [], star: null, shelves: [] };
let browseList = [], browseTotal = 0, browseHasMore = false, renderToken = 0, searchTimer, adminTimer;
let tab = 'all', favorites = read('favorites'), history = read('history');
let hls, current, tries = 0, timer;
const t = k => T[lang][k];

async function api(url, method = 'GET', body) {
  const r = await fetch('/api' + url, { method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) }, body: body && JSON.stringify(body) });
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
  el.innerHTML = `<option value="">${label}</option>` + values.map(v => `<option>${esc(v)}</option>`).join('');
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
  const b = document.querySelectorAll('#auth button');
  b[0].textContent = t('login'); b[1].textContent = t('register'); b[2].textContent = t('close');
  const tabs = ['all','pop','recent','fav','hist', ...(me?.role === 'admin' ? ['admin'] : [])];
  $('#tabs').innerHTML = tabs.map(k => `<button data-tab="${k}" class="${k === tab ? 'on' : ''}">${t(k)}</button>`).join('');
  options($('#continent'), t('continent'), CONT);
  options($('#country'), t('country'), homeData.countries || []);
  options($('#category'), t('category'), CATS);
  render();
}
const cardHtml = c => `<article class="card">
  <div class="logo"><span class="ph">${esc((c.name || '?')[0])}</span>${logoOf(c) ? `<img loading="lazy" src="${esc(logoOf(c))}" alt="${esc(c.name)}">` : ''}${c.status === 'ok' ? `<b class="badge">${lang === 'fr' ? 'EN DIRECT' : 'LIVE'}</b>` : ''}</div>
  <strong>${esc(c.name)}</strong><small>${esc(c.country)}, ${esc(c.category)}<br>${t(c.status === 'down' ? 'bad' : c.status)}</small>
  <div class="row"><button data-play="${c.id}">${t('watch')}</button><button data-fav="${c.id}" aria-label="${t('fav')}">${favorites.includes(c.id) ? '★' : '☆'}</button></div>
</article>`;

async function render(append = false) {
  $('#admin').hidden = tab !== 'admin';
  $('#grid').hidden = $('.filters').hidden = tab === 'admin';
  if (tab === 'admin') return adminView();

  const q = $('#q').value.trim(), continent = $('#continent').value, country = $('#country').value, category = $('#category').value;
  const home = tab === 'all' && !q && !continent && !country && !category;

  if (home) {
    const { star, shelves } = homeData;
    if (!star && !shelves.length) { $('#grid').innerHTML = `<p>${t('empty')}</p>`; return; }
    const row = s => `<section class="shelf"><h2>${esc(s.category)} <small>(${s.total})</small></h2><div class="rail">${s.items.map(cardHtml).join('')}${s.total > s.items.length ? `<button class="card" data-seecat="${esc(s.category)}">${lang === 'fr' ? 'Voir les ' + s.total + ' chaînes →' : 'See all ' + s.total + ' →'}</button>` : ''}</div></section>`;
    $('#grid').innerHTML = `<div class="star"><small>${lang === 'fr' ? 'À LA UNE' : 'FEATURED'}</small><h2>${esc(star.name)}</h2>
      <p>${esc(star.country)} · ${esc(star.category)}</p><button data-play="${star.id}">${t('watch')}</button></div>` + shelves.map(row).join('');
    return;
  }

  const tok = ++renderToken;
  if (!append) { browseList = []; $('#grid').innerHTML = `<p>${t('loading')}</p>`; }
  try {
    const ids = tab === 'fav' ? favorites : tab === 'hist' ? history : null;
    if (ids && !ids.length) { $('#grid').innerHTML = `<p>${t('empty')}</p>`; return; }
    const res = await api('/channels/browse', 'POST', {
      tab, q, continent, country, category, ids, offset: browseList.length, limit: 60
    });
    if (tok !== renderToken) return;
    browseList = append ? [...browseList, ...res.items] : res.items;
    browseTotal = res.total; browseHasMore = res.hasMore;
    remember(res.items);
    if (!browseList.length) { $('#grid').innerHTML = `<p>${t('empty')}</p>`; return; }
    $('#grid').innerHTML = `<section class="shelf"><h2>${esc(t(tab))} (${browseList.length} / ${browseTotal})</h2><div class="rail">${browseList.map(cardHtml).join('')}</div></section>` +
      (browseHasMore ? `<button data-moregrid="1">${lang === 'fr' ? `Afficher plus (${browseTotal - browseList.length} restantes)` : `Show more (${browseTotal - browseList.length} left)`}</button>` : '');
  } catch (e) { if (tok === renderToken) $('#grid').textContent = e.message; }
}

const SITES = { 'France 24': 'france24.com', 'DW ': 'dw.com', 'Al Jazeera': 'aljazeera.com', 'NHK': 'nhk.or.jp' };
const logoOf = c => {
  if (c.logo) return c.logo;
  const key = Object.keys(SITES).find(k => c.name?.startsWith(k));
  return key ? `https://www.google.com/s2/favicons?domain=${SITES[key]}&sz=128` : '';
};
let playSpeed = 0;
function stop() {
  playSpeed = 0;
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
  const v = $('#video'), url = current?.url;
  if (!url) return fail();
  $('#msg').textContent = t('loading');
  const isHls = /\.m3u8?(\?|#|$)/i.test(url) || url.toLowerCase().includes('.m3u8');
  if (isHls && window.Hls?.isSupported()) {
    hls = new Hls({ capLevelToPlayerSize: true, maxBufferLength: 30 });
    hls.on(Hls.Events.ERROR, (e, d) => { if (d.fatal) fail(); });
    hls.on(Hls.Events.FRAG_LOADED, () => { playSpeed = hls.bandwidthEstimate / 1e6; network(); });
    hls.loadSource(url); hls.attachMedia(v);
  } else v.src = url;
  v.play().catch(() => { if (current && !$('#player').hidden) $('#msg').textContent = '▶'; });
}
$('#video').onplaying = () => { tries = 0; $('#msg').textContent = ''; $('#live').hidden = false; };
$('#video').onerror = () => { if (!hls && $('#video').getAttribute('src')) fail(); };
$('#retry').onclick = () => { tries = 0; start(); };
$('#close').onclick = () => { current = null; stop(); $('#player').hidden = true; };

let adminChannels = [], adminTotal = 0, adminHasMore = false;
function adminCardsHtml(list) {
  const step = c => c.refused ? 'Refusée' : c.active ? 'Publiée' : !c.url ? 'Sans lien' : 'Désactivée';
  return list.map(c => `
    <div class="card row"><label><input type="checkbox" class="pick" value="${c.id}"> <strong>${esc(c.name)}</strong></label>
    <small>${c.source ? step(c) : c.active ? 'Publiée' : 'Désactivée'}, ${t(c.status === 'down' ? 'bad' : c.status)}${c.statusReason ? ' (' + esc(c.statusReason) + ')' : ''}</small>
    <div class="row">${[['edit','Modifier'],['check','Vérifier'],['toggle', c.active ? 'Désactiver' : 'Activer'],['del','Supprimer'], ...(c.source && !c.refused ? [['refuse','Refuser']] : c.refused ? [['reopen','Réexaminer']] : [])].map(([a, l]) => `<button data-${a}="${c.id}">${l}</button>`).join('')}</div></div>`).join('') +
    (adminHasMore ? `<button data-moreadmin="1">Afficher plus (${adminChannels.length} / ${adminTotal})</button>` : '');
}

async function loadAdminChannels(append = false) {
  const q = ($('#adminQ')?.value || '').trim();
  const offset = append ? adminChannels.length : 0;
  const r = await api(`/admin/channels?paged=1&offset=${offset}&limit=50&q=${encodeURIComponent(q)}`);
  adminChannels = append ? [...adminChannels, ...r.items] : r.items;
  adminTotal = r.total; adminHasMore = r.hasMore;
  $('#admin').list = adminChannels;
  if ($('#adminList')) {
    $('#adminList').innerHTML = adminCardsHtml(adminChannels);
    $('#picked').textContent = 0;
  }
  return r;
}

async function inspectPlaylist() {
  const scan = $('#plScan');
  if (!scan) return;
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
    const [chRes, users, iptv, lists] = await Promise.all([
      api('/admin/channels?paged=1&offset=0&limit=50'), api('/admin/users'), api('/admin/iptv/stats'), api('/admin/playlists')
    ]);
    adminChannels = chRes.items; adminTotal = chRes.total; adminHasMore = chRes.hasMore;
    const last = iptv.last;
    const panel = `<div class="card"><strong>Synchronisation IPTV</strong>
      <small>Chaînes / dépôts configurés : ${iptv.authorized.length}<br>Importées : ${iptv.imported} · Total catalogue : ${chRes.totalAll} · Indisponibles : ${chRes.down}<br>
      ${last ? `Trouvées : ${last.found ?? 0} · Nouvelles : ${last.added} · Mises à jour : ${last.updated ?? 0} · Doublons : ${last.duplicates} · Ignorées : ${last.skipped}<br>Dernière : ${new Date(last.startedAt).toLocaleString('fr-FR')}` : 'Aucune synchronisation.'}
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
      ${lists.map(p => `<div class="row">${esc(p.name)} (${p.count ?? 0}) ${p.url ? `<button data-syncplaylist="${p.id}">Resynchroniser</button>` : ''} <button data-delplaylist="${p.id}">Supprimer</button></div>`).join('')}</div>`;
    const explorer = `<div class="card"><strong>Catalogue IPTV-org</strong>
      <input id="catQ" placeholder="Code pays (cm) ou nom"><button data-catalogue="1">Chercher</button><div id="catList"></div></div>`;
    $('#admin').innerHTML = panel + importer + explorer +
      `<input id="adminQ" type="search" placeholder="Rechercher par début de nom (${chRes.totalAll} chaînes)">
      <div class="card"><label><input type="checkbox" id="pickAll"> Tout sélectionner (<span id="picked">0</span>)</label>
      <div class="row">${[['on','Activer'],['off','Désactiver'],['check','Vérifier'],['del','Supprimer']].map(([a, l]) => `<button data-bulk="${a}">${l}</button>`).join('')}</div></div>
      <button data-edit="">+ Ajouter une chaîne</button>
      <div id="adminList">${adminCardsHtml(adminChannels)}</div>` +
      `<h2>Utilisateurs</h2>` + users.map(u => `<div class="row">${esc(u.email)} ${u.role === 'admin' ? '(admin)' : `<button data-deluser="${u.id}">Supprimer</button>`}</div>`).join('');
    $('#admin').list = adminChannels;
  } catch (e) { $('#admin').textContent = e.message; }
}

async function refresh() {
  homeData = await api('/channels/home');
  const homeItems = [...(homeData.star ? [homeData.star] : []), ...homeData.shelves.flatMap(s => s.items)];
  remember(homeItems);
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
    await api('/admin/channels' + (c.id ? '/' + c.id : ''), c.id ? 'PUT' : 'POST', body);
  } else if (d.check) {
    const r = await api(`/admin/channels/${d.check}/check`, 'POST');
    if (r.status === 'down' && r.statusReason) alert('Chaîne indisponible : ' + r.statusReason);
  } else if (d.refuse || d.reopen) await api('/admin/channels/' + (d.refuse || d.reopen), 'PUT', { refused: !!d.refuse });
  else if (d.catalogue) {
    $('#catList').textContent = 'Chargement…';
    const r = await api('/admin/catalogue?q=' + encodeURIComponent($('#catQ').value));
    $('#catList').innerHTML = `<small>${r.found} résultat(s) sur ${r.total}, 50 affichés au maximum</small>` +
      r.items.map(e => `<div class="row">${esc(e.name)} <button data-retain="${esc(e.tvgId)}">Retenir</button></div>`).join('');
    return;
  } else if (d.retain) {
    await api('/admin/catalogue', 'POST', { tvgId: d.retain, active: true });
    alert('Chaîne ajoutée et activée.');
  } else if (d.toggle) {
    const c = list.find(x => x.id === d.toggle);
    if (!c) return;
    await api('/admin/channels/' + c.id, 'PUT', { active: !c.active });
  } else if (d.import) {
    const file = $('#plFile').files[0];
    if (file && file.size > 4000000) throw new Error('Fichier trop gros (4 Mo maximum).');
    $('#plScan').textContent = 'Synchronisation et importation en cours…';
    const r = await api('/admin/playlists', 'POST', {
      name: $('#plName').value, url: file ? '' : $('#plUrl').value,
      content: file ? await file.text() : '', active: $('#plActive') ? $('#plActive').checked : true
    });
    alert(`Synchronisation terminée (${r.playlistName}) : ${r.total} chaîne(s) localisée(s).\nAjoutées : ${r.added}\nActivées : ${r.activated}\nMises à jour : ${r.updated}\nDoublons : ${r.duplicates}\nIgnorées : ${r.skipped}`);
  } else if (d.syncplaylist) {
    const r = await api('/admin/playlists/' + d.syncplaylist + '/sync', 'POST');
    alert(`Resynchronisation terminée : ${r.total} chaîne(s) localisée(s).\nAjoutées : ${r.added} · Mises à jour : ${r.updated} · Activées : ${r.activated} · Doublons : ${r.duplicates} · Ignorées : ${r.skipped}`);
  } else if (d.delplaylist && confirm('Supprimer cette playlist et ses chaînes ?')) await api('/admin/playlists/' + d.delplaylist, 'DELETE');
  else if (d.del && confirm('Supprimer cette chaîne ?')) await api('/admin/channels/' + d.del, 'DELETE');
  else if (d.deluser && confirm('Supprimer cet utilisateur ?')) await api('/admin/users/' + d.deluser, 'DELETE');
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
      if (!window.open('?watch=' + encodeURIComponent(current.id), '_blank')) showPlayer();
      api(`/channels/${current.id}/view`, 'POST').catch(() => {});
    } else if (d.fav) {
      favorites = favorites.includes(d.fav) ? favorites.filter(x => x !== d.fav) : [...favorites, d.fav];
      store(); render();
    } else if (d.auth) {
      const r = await api('/' + d.auth, 'POST', { email: $('#email').value, password: $('#password').value });
      token = r.token; localStorage.setItem('token', token); session(r.user); $('#auth').close(); ui();
    } else if (b.id === 'account') {
      if (!me) return $('#auth').showModal();
      me = token = null; favorites = []; history = []; tab = 'all';
      ['token','favorites','history'].forEach(k => localStorage.removeItem(k)); ui();
    } else if (b.id === 'lang') { lang = lang === 'fr' ? 'en' : 'fr'; localStorage.setItem('lang', lang); ui(); }
    else if (b.closest('#admin')) await adminAction(d);
  } catch (err) { $('#auth').open ? $('#authMsg').textContent = err.message : alert(err.message); }
});
$('#grid').addEventListener('error', e => e.target.matches('img') && e.target.remove(), true);
document.head.insertAdjacentHTML('beforeend', `<style>body{padding-bottom:56px}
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
  current = channels[(i + step + channels.length) % channels.length]; tries = 0;
  history = [current.id, ...history.filter(x => x !== current.id)].slice(0, 50); store();
  $('#now').textContent = current.name; start();
});
function showPlayer() {
  $('#player').hidden = false; $('#now').textContent = current.name; start(); scrollTo(0, 0);
}
const watchId = new URLSearchParams(location.search).get('watch');
if (watchId) $('#close').addEventListener('click', () => { window.close(); setTimeout(() => location.replace(location.pathname), 300); });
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
      if (action === 'del') await api('/admin/channels/' + c.id, 'DELETE');
      else if (action === 'check') await api(`/admin/channels/${c.id}/check`, 'POST');
      else await api('/admin/channels/' + c.id, 'PUT', { active: action === 'on' });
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
  if (token) try { session(await api('/me')); } catch { token = null; localStorage.removeItem('token'); }
  try { await refresh(); } catch (e) { $('#grid').textContent = e.message; }
  if (watchId) {
    current = channels.find(c => c.id === watchId) || await api('/channels/' + encodeURIComponent(watchId)).catch(() => null);
    if (current) { $('main').hidden = true; $('#net').hidden = true; showPlayer(); }
  }
})();