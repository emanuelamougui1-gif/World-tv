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
let channels = [], tab = 'all', favorites = read('favorites'), history = read('history');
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
  options($('#country'), t('country'), [...new Set(channels.map(c => c.country))].sort());
  options($('#category'), t('category'), CATS);
  render();
}
function render() {
  $('#admin').hidden = tab !== 'admin';
  $('#grid').hidden = $('.filters').hidden = tab === 'admin';
  if (tab === 'admin') return adminView();
  let list = [...channels];
  if (tab === 'pop') list.sort((a, b) => b.views - a.views);
  if (tab === 'recent') list.sort((a, b) => b.createdAt - a.createdAt);
  if (tab === 'fav') list = list.filter(c => favorites.includes(c.id));
  if (tab === 'hist') list = history.map(id => channels.find(c => c.id === id)).filter(Boolean);
  const q = $('#q').value.toLowerCase();
  if (q) list.sort((a, b) => a.name.localeCompare(b.name));
  list = list.filter(c => startsWithQ(c.name, q) &&
    ['continent','country','category'].every(k => !$('#' + k).value || c[k] === $('#' + k).value));
  const card = c => `<article class="card">
    <div class="logo"><span class="ph">${esc((c.name || '?')[0])}</span>${logoOf(c) ? `<img loading="lazy" src="${esc(logoOf(c))}" alt="${esc(c.name)}">` : ''}${c.status === 'ok' ? `<b class="badge">${lang === 'fr' ? 'EN DIRECT' : 'LIVE'}</b>` : ''}</div>
    <strong>${esc(c.name)}</strong><small>${esc(c.country)}, ${esc(c.category)}<br>${t(c.status === 'down' ? 'bad' : c.status)}</small>
    <div class="row"><button data-play="${c.id}">${t('watch')}</button><button data-fav="${c.id}" aria-label="${t('fav')}">${favorites.includes(c.id) ? '★' : '☆'}</button></div>
  </article>`;
  const row = (title, items) => `<section class="shelf"><h2>${title}</h2><div class="rail">${items.map(card).join('')}</div></section>`;
  const home = tab === 'all' && !q && ['continent','country','category'].every(k => !$('#' + k).value);
  let html = '';
  if (home && list.length) {
    const star = [...list].sort((x, y) => (y.status === 'ok') - (x.status === 'ok') || y.views - x.views)[0];
    html = `<div class="star"><small>${lang === 'fr' ? 'À LA UNE' : 'FEATURED'}</small><h2>${esc(star.name)}</h2>
      <p>${esc(star.country)} · ${esc(star.category)}</p><button data-play="${star.id}">${t('watch')}</button></div>` +
      [...new Set([...CATS, ...list.map(c => c.category)])].map(k => [k, list.filter(c => c.category === k)])
        .filter(([, items]) => items.length).map(([k, items]) => row(esc(k), items)).join('');
  } else if (list.length) html = row(t(tab), list);
  $('#grid').innerHTML = html || `<p>${t('empty')}</p>`;
}
// Icône officielle du site pour les chaînes sans logo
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

// Logique de validation partagée à l'identique avec le backend
const isBlockedPublicHost = (host, cfg) => {
  const h = String(host || '').toLowerCase().replace(/^\.+/, '');
  return (cfg?.publicHostBlocklist || []).some(b => h === b || h.endsWith('.' + b));
};
const isPublicSourceUrl = (u, cfg) => {
  if (!u) return false;
  if (/iptv-org/i.test(u)) return true;
  try { return isBlockedPublicHost(new URL(u).hostname, cfg); } catch { return false; }
};
const isValidProofClient = (p, cfg) => {
  const s = String(p || '').trim();
  if (s.length < 3) return false;
  if (/^https?:\/\/\S+$/i.test(s) && isPublicSourceUrl(s, cfg)) return false;
  if (/^(github|iptv-org|catalogue\s+public|playlist\s+publique)$/i.test(s)) return false;
  return true;
};
function evaluateRightsClient(c, cfg, playlists) {
  if (isValidProofClient(c.proof, cfg)) return { authorized: true, detail: c.proof.trim() };
  const allIds = [...(cfg?.envIds || []), ...(cfg?.authorizedIds || [])];
  if (c.tvgId) {
    const full = c.tvgId.trim().toLowerCase(), base = full.split('@')[0];
    const okId = allIds.some(x => {
      const xl = String(x || '').trim().toLowerCase();
      return xl === full || (!xl.includes('@') && xl === base) || (!full.includes('@') && xl.split('@')[0] === base);
    });
    if (okId) return { authorized: true, detail: 'TVG-ID autorisé (' + c.tvgId + ')' };
  }
  try {
    const host = new URL(c.url).hostname.toLowerCase();
    if (!isBlockedPublicHost(host, cfg)) {
      const allDom = [...(cfg?.envDomains || []), ...(cfg?.authorizedDomains || [])];
      const dom = allDom.find(d => host === d || host.endsWith('.' + d));
      if (dom) return { authorized: true, detail: 'Domaine autorisé (' + dom + ')' };
    }
  } catch {}
  if (c.playlistId) {
    const pl = (playlists || []).find(p => p.id === c.playlistId);
    if (pl && pl.sourceType !== 'iptv-org' && !isPublicSourceUrl(pl.url || '', cfg) && isValidProofClient(pl.proof, cfg)) {
      return { authorized: true, detail: pl.proof };
    }
  }
  if (!c.source && !isPublicSourceUrl(c.url, cfg)) return { authorized: true, detail: 'Ajout manuel administrateur' };
  return { authorized: false, detail: 'Droits non vérifiés' };
}

async function adminView() {
  try {
    const [list, users, iptv, lists, rightsCfg] = await Promise.all([
      api('/admin/channels'), api('/admin/users'), api('/admin/iptv/stats'), api('/admin/playlists'), api('/admin/rights')
    ]);
    const last = iptv.last;
    const panel = `<div class="card"><strong>Synchronisation IPTV</strong>
      <small>TVG-ID / playlists autorisés : ${iptv.authorized.length} · Domaines autorisés : ${(iptv.authorizedDomains || []).length}<br>
      Importées : ${iptv.imported} · Indisponibles : ${list.filter(c => c.status === 'down').length}<br>
      ${last ? `Trouvées : ${last.found ?? 0} · Nouvelles : ${last.added} · Doublons : ${last.duplicates} · Ignorées : ${last.skipped}<br>Dernière : ${new Date(last.startedAt).toLocaleString('fr-FR')}` : 'Aucune synchronisation.'}
      ${iptv.invalidConfig?.length ? '<br>Configuration invalide : ' + esc(iptv.invalidConfig.join(' | ')) : ''}
      ${last?.errors?.length ? '<br>Erreurs : ' + esc(last.errors.join(' | ')) : ''}</small>
      <div class="row"><button data-sync="1">Synchroniser IPTV</button></div></div>`;

    const rightsBox = `<div class="card"><strong>Autorisations de diffusion (Domaines & TVG-ID)</strong>
      <small>Les domaines publics (GitHub, IPTV-org, etc.) sont refusés comme preuve automatique.</small>
      <input id="authDomain" placeholder="Domaine ou URL du diffuseur (ex. france24.com)">
      <button data-adddomain="1">Autoriser ce domaine</button>
      <div class="row">${(rightsCfg.authorizedDomains || []).map(d => `<button data-deldomain="${esc(d)}">${esc(d)} ✕</button>`).join('')}
      ${(rightsCfg.envDomains || []).map(d => `<small>[Render] ${esc(d)}</small>`).join(' ')}</div>
      <input id="authTvgId" placeholder="TVG-ID vérifié (ex. France24.fr@SD)">
      <button data-addid="1">Autoriser ce TVG-ID</button>
      <div class="row">${(rightsCfg.authorizedIds || []).map(id => `<button data-delid="${esc(id)}">${esc(id)} ✕</button>`).join('')}
      ${(rightsCfg.envIds || []).map(id => `<small>[Render] ${esc(id)}</small>`).join(' ')}</div></div>`;

    const importer = `<div class="card"><strong>Importer une playlist M3U / M3U8</strong>
      <input id="plName" placeholder="Nom de la playlist">
      <select id="plType">
        <option value="personal">Playlist personnelle</option>
        <option value="provider">Fournisseur autorisé</option>
        <option value="iptv-org">Catalogue public IPTV-org (filtrage individuel)</option>
      </select>
      <input id="plProof" placeholder="Justification des droits (ex. Playlist personnelle, Licence fournisseur...)">
      <input id="plUrl" type="url" placeholder="Lien http ou https de la playlist (.m3u ou .m3u8)">
      <input id="plFile" type="file" accept=".m3u,.m3u8">
      <label><input id="plActive" type="checkbox" checked> Publier immédiatement les chaînes autorisées</label>
      <button data-import="1">Importer</button>
      ${lists.map(p => `<div class="row">${esc(p.name)} (${list.filter(c => c.playlistId === p.id).length}) <button data-delplaylist="${p.id}">Supprimer</button></div>`).join('')}</div>`;

    const explorer = `<div class="card"><strong>Catalogue IPTV-org</strong>
      <input id="catQ" placeholder="Code pays (cm) ou nom"><button data-catalogue="1">Chercher</button><div id="catList"></div></div>`;

    const step = c => c.refused ? 'Refusée' : c.active ? 'Publiée' : !c.url ? 'Sans lien' : 'Désactivée';
    $('#admin').innerHTML = panel + rightsBox + importer + explorer +
      `<input id="adminQ" type="search" placeholder="Première lettre ou début du nom">
      <div class="card"><label><input type="checkbox" id="pickAll"> Tout sélectionner (<span id="picked">0</span>)</label>
      <div class="row">${[['on','Activer'],['off','Désactiver'],['check','Vérifier'],['proof','Définir preuve'],['del','Supprimer']].map(([a, l]) => `<button data-bulk="${a}">${l}</button>`).join('')}</div></div>
      <button data-edit="">+ Ajouter une chaîne</button>` +
      list.map(c => {
        const r = c.rights || evaluateRightsClient(c, rightsCfg, lists);
        return `<div class="card row"><label><input type="checkbox" class="pick" value="${c.id}"> <strong>${esc(c.name)}</strong></label>
          <small>${c.source ? step(c) : c.active ? 'Publiée' : 'Désactivée'}, ${t(c.status === 'down' ? 'bad' : c.status)}${c.statusReason ? ' (' + esc(c.statusReason) + ')' : ''}<br>
          ${r.authorized ? 'Droits vérifiés : ' + esc(r.detail) : 'Droits non vérifiés'}${c.tvgId ? ' · TVG-ID : ' + esc(c.tvgId) : ''}</small>
          <div class="row">${[['edit','Modifier'],['proof','Preuve'],['check','Vérifier'],['toggle', c.active ? 'Désactiver' : 'Activer'],['del','Supprimer'], ...(c.source && !c.refused ? [['refuse','Refuser']] : c.refused ? [['reopen','Réexaminer']] : [])].map(([a, l]) => `<button data-${a}="${c.id}">${l}</button>`).join('')}</div></div>`;
      }).join('') +
      `<h2>Utilisateurs</h2>` + users.map(u => `<div class="row">${esc(u.email)} ${u.role === 'admin' ? '(admin)' : `<button data-deluser="${u.id}">Supprimer</button>`}</div>`).join('');

    $('#admin').list = list;
    $('#admin').rightsCfg = rightsCfg;
    $('#admin').playlists = lists;
  } catch (e) { $('#admin').textContent = e.message; }
}

async function refresh() { channels = await api('/channels'); ui(); }

async function adminAction(d) {
  if (d.bulk) { await bulk(d.bulk); return refresh(); }
  const list = $('#admin').list || [], cfg = $('#admin').rightsCfg, playlists = $('#admin').playlists;
  if (d.sync) await api('/admin/iptv/sync', 'POST');
  else if (d.adddomain) {
    await api('/admin/rights/domains', 'POST', { domain: $('#authDomain').value });
  } else if (d.deldomain && confirm(`Retirer le domaine autorisé « ${d.deldomain} » ?`)) {
    await api('/admin/rights/domains/' + encodeURIComponent(d.deldomain), 'DELETE');
  } else if (d.addid) {
    await api('/admin/rights/ids', 'POST', { tvgId: $('#authTvgId').value });
  } else if (d.delid && confirm(`Retirer le TVG-ID autorisé « ${d.delid} » ?`)) {
    await api('/admin/rights/ids/' + encodeURIComponent(d.delid), 'DELETE');
  } else if (d.proof) {
    const c = list.find(x => x.id === d.proof);
    if (!c) return;
    const val = prompt(`Preuve d’autorisation de diffusion/redistribution pour « ${c.name} » (laisser vide pour effacer) :`, c.proof || '');
    if (val === null) return;
    await api('/admin/channels/' + c.id, 'PUT', { proof: val });
  } else if ('edit' in d) {
    const c = list.find(x => x.id === d.edit) || {}, body = {};
    for (const [k, label] of [['name','Nom'],['country','Pays'],['continent','Continent : ' + CONT.join(', ')],['category','Catégorie : ' + CATS.join(', ')],['url','Lien du flux (http ou https)'],['logo','Lien du logo (http ou https, facultatif)'],['proof','Preuve / justification des droits (facultatif si TVG-ID/domaine autorisé)']]) {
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
      r.items.map(e => `<div class="row">${esc(e.name)} <small>(${e.authorized ? 'Droits vérifiés' : 'Autorisation requise'})</small> <button data-retain="${esc(e.tvgId)}" data-auth="${e.authorized ? '1' : ''}">Retenir</button></div>`).join('');
    return;
  } else if (d.retain) {
    const isAuth = document.querySelector(`[data-retain="${CSS.escape(d.retain)}"]`)?.dataset.auth === '1';
    let proof = '';
    if (!isAuth) {
      proof = prompt(`Preuve / autorisation des droits de diffusion et redistribution pour ${d.retain} :`, '');
      if (proof === null) return;
    }
    await api('/admin/catalogue', 'POST', { tvgId: d.retain, proof });
    alert('Chaîne ajoutée avec son lien de flux. Cliquez sur « Activer » dans la liste pour la publier.');
  } else if (d.toggle) {
    const c = list.find(x => x.id === d.toggle);
    if (!c) return;
    if (!c.active) {
      const r = evaluateRightsClient(c, cfg, playlists);
      if (!r.authorized) {
        const proof = prompt(`Droits non vérifiés pour « ${c.name} ».\nSaisissez une preuve d’autorisation pour activer maintenant, ou annulez pour autoriser son domaine / TVG-ID :`, c.proof || '');
        if (proof === null) return;
        await api('/admin/channels/' + c.id, 'PUT', { proof, active: true });
        await refresh();
        return;
      }
    }
    await api('/admin/channels/' + c.id, 'PUT', { active: !c.active });
  } else if (d.import) {
    const file = $('#plFile').files[0];
    if (file && file.size > 1000000) throw new Error('Fichier trop gros (1 Mo maximum).');
    const r = await api('/admin/playlists', 'POST', {
      name: $('#plName').value,
      sourceType: $('#plType').value,
      proof: $('#plProof').value,
      url: file ? '' : $('#plUrl').value,
      content: file ? await file.text() : '',
      active: $('#plActive') ? $('#plActive').checked : true
    });
    const extra = [
      r.truncated ? `Plafonnées (>200) : ${r.truncated}` : '',
      r.reasons?.length ? '\nSources ignorées :\n- ' + r.reasons.slice(0, 6).join('\n- ') : ''
    ].filter(Boolean).join('');
    alert(`Ajoutées : ${r.added}. Doublons : ${r.duplicates}. Ignorées : ${r.skipped}.${extra}`);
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
    else if (d.play) {
      const found = channels.find(c => c.id === d.play);
      if (!found) return;
      current = found; tries = 0;
      history = [current.id, ...history.filter(x => x !== current.id)].slice(0, 50); store();
      // Nouvelle fenêtre ; si elle est bloquée, lecture dans la page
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
// Logo introuvable : on garde l'initiale de la chaîne
$('#grid').addEventListener('error', e => e.target.matches('img') && e.target.remove(), true);
// Barre de réseau en bas de l'écran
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
// Zapping : chaîne précédente ou suivante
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
// Fenêtre de lecture : seulement le lecteur
const watchId = new URLSearchParams(location.search).get('watch');
if (watchId) $('#close').addEventListener('click', () => { window.close(); setTimeout(() => location.replace(location.pathname), 300); });
// Sélection multiple dans l'administration
$('#admin').addEventListener('change', e => {
  if (e.target.id === 'pickAll') document.querySelectorAll('.pick').forEach(x => { x.checked = e.target.checked && !x.closest('.card').hidden; });
  $('#picked').textContent = document.querySelectorAll('.pick:checked').length;
});
async function bulk(action) {
  const list = $('#admin').list || [], cfg = $('#admin').rightsCfg, playlists = $('#admin').playlists;
  const chosen = [...document.querySelectorAll('.pick:checked')].map(x => list.find(c => c.id === x.value)).filter(Boolean);
  if (!chosen.length) return alert('Cochez au moins une chaîne.');
  if (action === 'del' && !confirm(`Supprimer ${chosen.length} chaîne(s) ?`)) return;
  let sharedProof = '';
  if (action === 'proof') {
    const val = prompt(`Preuve d’autorisation à appliquer aux ${chosen.length} chaîne(s) cochée(s) :`, '');
    if (val === null) return;
    sharedProof = val;
  }
  let done = 0, skipped = 0;
  for (const c of chosen) {
    if (action === 'on' && !evaluateRightsClient(c, cfg, playlists).authorized) { skipped++; continue; }
    try {
      if (action === 'del') await api('/admin/channels/' + c.id, 'DELETE');
      else if (action === 'check') await api(`/admin/channels/${c.id}/check`, 'POST');
      else if (action === 'proof') await api('/admin/channels/' + c.id, 'PUT', { proof: sharedProof });
      else await api('/admin/channels/' + c.id, 'PUT', { active: action === 'on' });
      done++;
    } catch { skipped++; }
  }
  alert(`Traitées : ${done}. Ignorées : ${skipped}${skipped && action === 'on' ? ' (droits non vérifiés ou erreur)' : ''}.`);
}
// Recherche par début de nom, sans tenir compte des accents ni des majuscules
function startsWithQ(name, q) {
  const plain = x => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  return plain(name).startsWith(plain(q.trim()));
}
$('#admin').addEventListener('input', e => {
  if (e.target.id !== 'adminQ') return;
  document.querySelectorAll('.pick').forEach(x => {
    const c = $('#admin').list.find(y => y.id === x.value), card = x.closest('.card');
    card.hidden = !startsWithQ(c.name, e.target.value);
    if (card.hidden) x.checked = false;
  });
  $('#picked').textContent = document.querySelectorAll('.pick:checked').length;
});
// Panneaux de choix à la place des listes Android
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
$('#q').oninput = render;
['continent','country','category'].forEach(k => $('#' + k).onchange = render);
(async () => {
  ui();
  if (token) try { session(await api('/me')); } catch { token = null; localStorage.removeItem('token'); }
  try { await refresh(); } catch (e) { $('#grid').textContent = e.message; }
  if (watchId && (current = channels.find(c => c.id === watchId))) {
    $('main').hidden = true; $('#net').hidden = true; showPlayer();
  }
})();