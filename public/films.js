// Section Films : ajoutez vos films vérifiés et autorisés dans films-catalogue.json
(() => {
  const DEFAULT_FILMS = [
    {
      titre: 'Big Buck Bunny',
      genre: 'Animation · 10 min',
      video: 'https://archive.org/download/BigBuckBunny_124/Content/big_buck_bunny_720p_surround.mp4',
      affiche: 'https://i.ytimg.com/vi/aqz-KE-bpKQ/hqdefault.jpg'
    },
    {
      titre: 'Sintel',
      genre: 'Animation, aventure',
      video: 'https://archive.org/download/Sintel/sintel-2048-surround.mp4',
      affiche: 'https://i.ytimg.com/vi/eRsGyueVLvQ/hqdefault.jpg'
    },
    {
      titre: 'Tears of Steel',
      genre: 'Science-fiction',
      video: 'https://archive.org/download/Tears-of-Steel/tears_of_steel_720p.mp4',
      affiche: 'https://i.ytimg.com/vi/R6MlUcmOul8/hqdefault.jpg'
    }
  ];

  const CATEGORIES = [
    'Action et aventure',
    'Science-fiction',
    'Animation',
    'Comédie',
    'Drame',
    'Policier et thriller',
    'Documentaire',
    'Fantastique',
    'Historique',
    'Familial',
    'Autres'
  ];

  if (location.search.includes('watch=')) return;

  const main = document.querySelector('main');
  if (!main) return;

  document.head.insertAdjacentHTML('beforeend', `<style>
#filmsBtn{display:block;width:100%;margin:0 0 10px;padding:13px;border:0;border-radius:99px;font-weight:800;color:#fff;cursor:pointer;background:linear-gradient(100deg,#ff5c8a,#7b3ff2,#4f7cff)}
#films{width:100%;max-width:980px;height:100dvh;max-height:100dvh;margin:auto;border:0;padding:14px;box-sizing:border-box;background:#070b1a;color:#f4f7ff;color-scheme:dark;overflow-y:auto;-webkit-overflow-scrolling:touch}
#films::backdrop{background:rgba(3,5,14,.85)}
#films .f-top{display:flex;align-items:center;justify-content:space-between;gap:10px;position:sticky;top:-14px;z-index:5;background:#070b1a;padding:10px 0;border-bottom:1px solid rgba(255,255,255,.1)}
#films .f-top h2{margin:0;font-size:1.25rem}
#films button,#films input,#films select{font:inherit;color:#f4f7ff}
#films .f-btn{border:1px solid rgba(255,255,255,.18);background:#121a35;border-radius:99px;padding:8px 14px;cursor:pointer}
#films .f-player{margin:14px 0;padding:12px;border-radius:18px;background:#0e1530;border:1px solid rgba(255,255,255,.12)}
#films .f-player video{width:100%;aspect-ratio:16/9;background:#000;border-radius:14px;display:block}
#films .f-player-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:10px}
#films .f-player-head h3{margin:0;font-size:1.1rem}
#films #filmMsg{margin:8px 0 4px;min-height:1.2em;color:#ffd166;font-size:.95rem}
#films .f-controls{display:grid;grid-template-columns:1fr;gap:8px;margin:14px 0 10px}
#films .f-controls input,#films .f-controls select{width:100%;box-sizing:border-box;padding:10px 12px;border-radius:12px;border:1px solid rgba(255,255,255,.16);background:#0e1530}
#films .f-status{font-size:.9rem;opacity:.85;margin:6px 0 12px}
#films .f-cat-title{margin:20px 0 10px;font-size:1.05rem;display:flex;align-items:center;justify-content:space-between;border-left:4px solid #7b3ff2;padding-left:10px}
#films .f-grid{display:grid;grid-template-columns:1fr;gap:12px}
#films .film{display:flex;flex-direction:column;width:100%;padding:0;overflow:hidden;text-align:left;border-radius:16px;border:1px solid rgba(255,255,255,.12);background:#0f1734;cursor:pointer;transition:transform .15s ease,border-color .15s ease}
#films .film:hover,#films .film:focus-visible{transform:translateY(-2px);border-color:#7b3ff2;outline:none}
#films .film.is-active{border-color:#ff5c8a;box-shadow:0 0 0 2px rgba(255,92,138,.35)}
#films .film .f-thumb{position:relative;width:100%;aspect-ratio:16/9;background:linear-gradient(135deg,#18224a,#0b1024)}
#films .film img{display:block;width:100%;height:100%;object-fit:cover}
#films .film .f-meta{display:block;padding:10px 12px}
#films .film .f-meta b{display:block;font-size:.98rem;line-height:1.3;margin-bottom:4px}
#films .film .f-meta small{display:block;opacity:.78;font-size:.82rem}
#films .f-empty{padding:24px;text-align:center;border-radius:16px;background:#0e1530;opacity:.85}
@media(min-width:560px){
  #films .f-controls{grid-template-columns:2fr 1fr 1fr auto}
  #films .f-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
}
@media(min-width:840px){
  #films .f-grid{grid-template-columns:repeat(3,minmax(0,1fr))}
}
</style>`);

  main.insertAdjacentHTML('afterbegin', '<button id="filmsBtn" type="button">🎬 Films</button>');
  document.body.insertAdjacentHTML('beforeend', '<dialog id="films" aria-label="Catalogue de films"></dialog>');

  const box = document.querySelector('#films');
  const openBtn = document.querySelector('#filmsBtn');

  let catalogue = [];
  let catalogLoaded = false;
  let catalogLoading = false;
  let catalogError = '';
  let activeIndex = -1;
  let searchTerm = '';
  let selectedCategory = '';
  let selectedGenre = '';

  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[c]));

  const norm = s => String(s ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

  function isValidMediaUrl(url) {
    if (typeof url !== 'string') return false;
    const trimmed = url.trim();
    if (!/^https?:\/\//i.test(trimmed)) return false;
    if (/\.html?(\?|#|$)/i.test(trimmed)) return false;
    return true;
  }

  function inferCategory(film) {
    const g = norm(film.genre);
    if (g.includes('animation') || g.includes('anime')) return 'Animation';
    if (g.includes('science-fiction') || g.includes('sci-fi') || g.includes('sf')) return 'Science-fiction';
    if (g.includes('action') || g.includes('aventure')) return 'Action et aventure';
    if (g.includes('comedie') || g.includes('humour')) return 'Comédie';
    if (g.includes('drame') || g.includes('dramatique')) return 'Drame';
    if (g.includes('policier') || g.includes('thriller') || g.includes('polar') || g.includes('suspense')) return 'Policier et thriller';
    if (g.includes('documentaire')) return 'Documentaire';
    if (g.includes('fantastique') || g.includes('fantasy')) return 'Fantastique';
    if (g.includes('historique') || g.includes('histoire')) return 'Historique';
    if (g.includes('familial') || g.includes('famille') || g.includes('jeunesse')) return 'Familial';
    return 'Autres';
  }

  function splitGenres(genreStr) {
    return String(genreStr || '')
      .split(/[,·/|]+/)
      .map(s => s.trim())
      .filter(s => s && !/^\d+\s*(min|h)/i.test(s));
  }

  function buildCatalogue(items) {
    const seenUrls = new Set();
    const seenTitles = new Set();
    const merged = [];

    for (const raw of items) {
      if (!raw || typeof raw !== 'object') continue;
      const titre = String(raw.titre || '').trim();
      const genre = String(raw.genre || 'Autres').trim();
      const video = String(raw.video || '').trim();
      const affiche = String(raw.affiche || '').trim();

      if (!titre || !isValidMediaUrl(video)) continue;

      const urlKey = video.toLowerCase().replace(/^http:/, 'https:');
      const titleKey = norm(titre);
      if (seenUrls.has(urlKey) || seenTitles.has(titleKey)) continue;

      seenUrls.add(urlKey);
      seenTitles.add(titleKey);
      merged.push({
        titre,
        genre,
        video,
        affiche: isValidMediaUrl(affiche) ? affiche : '',
        categorie: inferCategory({ genre }),
        genres: splitGenres(genre)
      });
    }
    return merged;
  }

  async function loadCatalogue() {
    if (catalogLoaded || catalogLoading) return;
    catalogLoading = true;
    catalogError = '';
    renderStatus();

    try {
      const res = await fetch('films-catalogue.json?v=1', { cache: 'no-cache' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!Array.isArray(data)) throw new Error('Format JSON invalide');
      catalogue = buildCatalogue([...data, ...DEFAULT_FILMS]);
      catalogLoaded = true;
    } catch {
      catalogue = buildCatalogue(DEFAULT_FILMS);
      catalogError = 'Catalogue étendu indisponible pour le moment : affichage des films intégrés.';
    } finally {
      catalogLoading = false;
      populateFilterOptions();
      renderGrid();
      renderStatus();
    }
  }

  function ensureShell() {
    if (box.querySelector('#filmGrid')) return;
    catalogue = buildCatalogue(DEFAULT_FILMS);

    box.innerHTML = `
      <div class="f-top">
        <h2>🎬 Films</h2>
        <button type="button" class="f-btn" data-close>✕ Fermer</button>
      </div>
      <div id="filmPlayerWrap"></div>
      <div class="f-controls">
        <input id="filmSearch" type="search" placeholder="Rechercher un film par titre…" aria-label="Rechercher un film par titre">
        <select id="filmCategory" aria-label="Filtrer par catégorie"></select>
        <select id="filmGenre" aria-label="Filtrer par genre"></select>
        <button type="button" class="f-btn" id="filmReset">Réinitialiser</button>
      </div>
      <p id="filmStatus" class="f-status" role="status"></p>
      <div id="filmGrid"></div>
    `;

    populateFilterOptions();

    box.querySelector('#filmSearch').addEventListener('input', e => {
      searchTerm = e.target.value;
      renderGrid();
      renderStatus();
    });

    box.querySelector('#filmCategory').addEventListener('change', e => {
      selectedCategory = e.target.value;
      renderGrid();
      renderStatus();
    });

    box.querySelector('#filmGenre').addEventListener('change', e => {
      selectedGenre = e.target.value;
      renderGrid();
      renderStatus();
    });

    box.querySelector('#filmReset').addEventListener('click', () => {
      searchTerm = '';
      selectedCategory = '';
      selectedGenre = '';
      box.querySelector('#filmSearch').value = '';
      box.querySelector('#filmCategory').value = '';
      box.querySelector('#filmGenre').value = '';
      renderGrid();
      renderStatus();
    });
  }

  function populateFilterOptions() {
    const catSelect = box.querySelector('#filmCategory');
    const genreSelect = box.querySelector('#filmGenre');
    if (!catSelect || !genreSelect) return;

    const catCounts = new Map();
    const genreSet = new Set();

    for (const f of catalogue) {
      catCounts.set(f.categorie, (catCounts.get(f.categorie) || 0) + 1);
      for (const g of f.genres) genreSet.add(g);
    }

    const orderedCats = CATEGORIES.filter(c => catCounts.has(c));
    catSelect.innerHTML = `<option value="">Toutes catégories (${catalogue.length})</option>` +
      orderedCats.map(c => `<option value="${esc(c)}">${esc(c)} (${catCounts.get(c)})</option>`).join('');
    catSelect.value = selectedCategory;

    const orderedGenres = [...genreSet].sort((a, b) => a.localeCompare(b, 'fr'));
    genreSelect.innerHTML = `<option value="">Tous genres</option>` +
      orderedGenres.map(g => `<option value="${esc(g)}">${esc(g)}</option>`).join('');
    genreSelect.value = selectedGenre;
  }

  function getFilteredEntries() {
    const q = norm(searchTerm);
    const gFilter = norm(selectedGenre);

    return catalogue
      .map((film, idx) => ({ film, idx }))
      .filter(({ film }) => {
        if (q && !norm(film.titre).includes(q)) return false;
        if (selectedCategory && film.categorie !== selectedCategory) return false;
        if (gFilter && !film.genres.some(g => norm(g) === gFilter)) return false;
        return true;
      });
  }

  function renderStatus() {
    const el = box.querySelector('#filmStatus');
    if (!el) return;
    if (catalogLoading) {
      el.textContent = 'Chargement du catalogue de films…';
      return;
    }
    const count = getFilteredEntries().length;
    const base = `${count} film${count > 1 ? 's' : ''} affiché${count > 1 ? 's' : ''} sur ${catalogue.length}`;
    el.textContent = catalogError ? `${base} · ${catalogError}` : base;
  }

  function renderPlayer() {
    const wrap = box.querySelector('#filmPlayerWrap');
    if (!wrap) return;

    const f = catalogue[activeIndex];
    if (!f) {
      wrap.innerHTML = '';
      return;
    }

    wrap.innerHTML = `
      <div class="f-player">
        <video controls autoplay playsinline preload="metadata" poster="${esc(f.affiche)}" src="${esc(f.video)}"></video>
        <div class="f-player-head">
          <h3>${esc(f.titre)}</h3>
          <button type="button" class="f-btn" data-stop>Fermer le lecteur</button>
        </div>
        <p id="filmMsg" role="status">Chargement…</p>
        <small>${esc(f.categorie)} · ${esc(f.genre)}</small>
      </div>
    `;

    const video = wrap.querySelector('video');
    const msg = wrap.querySelector('#filmMsg');
    if (video && msg) {
      video.onloadstart = () => { msg.textContent = 'Chargement…'; };
      video.onplaying = video.oncanplay = () => { msg.textContent = ''; };
      video.onwaiting = () => { msg.textContent = 'Chargement… connexion lente.'; };
      video.onerror = () => { msg.textContent = 'Film indisponible pour le moment.'; };
    }
  }

  function renderGrid() {
    const grid = box.querySelector('#filmGrid');
    if (!grid) return;

    const entries = getFilteredEntries();
    if (!entries.length) {
      grid.innerHTML = '<p class="f-empty">Aucun film ne correspond à votre recherche.</p>';
      return;
    }

    const grouped = new Map();
    for (const entry of entries) {
      const cat = entry.film.categorie;
      if (!grouped.has(cat)) grouped.set(cat, []);
      grouped.get(cat).push(entry);
    }

    const sections = [];
    for (const cat of CATEGORIES) {
      const list = grouped.get(cat);
      if (!list || !list.length) continue;

      const cards = list.map(({ film, idx }) => {
        const activeClass = idx === activeIndex ? ' is-active' : '';
        const imgTag = film.affiche
          ? `<img loading="lazy" decoding="async" src="${esc(film.affiche)}" alt="${esc(film.titre)}" onerror="this.remove()">`
          : '';
        return `
          <button type="button" class="film${activeClass}" data-film="${idx}">
            <span class="f-thumb">${imgTag}</span>
            <span class="f-meta"><b>${esc(film.titre)}</b><small>${esc(film.genre)}</small></span>
          </button>
        `;
      }).join('');

      sections.push(`
        <h3 class="f-cat-title"><span>${esc(cat)}</span><small>${list.length}</small></h3>
        <div class="f-grid">${cards}</div>
      `);
    }

    grid.innerHTML = sections.join('');
  }

  function show(index) {
    ensureShell();
    if (typeof index === 'number' && catalogue[index]) {
      activeIndex = index;
      renderPlayer();
      renderGrid();
      box.scrollTo({ top: 0, behavior: 'smooth' });
    } else {
      renderGrid();
      renderStatus();
    }
    if (!box.open) box.showModal();
    loadCatalogue();
  }

  function stopPlayback() {
    const video = box.querySelector('video');
    if (video) {
      video.pause();
      video.removeAttribute('src');
      video.load();
    }
    activeIndex = -1;
    renderPlayer();
    renderGrid();
  }

  openBtn.onclick = () => show();

  box.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if ('film' in b.dataset) show(Number(b.dataset.film));
    else if ('stop' in b.dataset) stopPlayback();
    else if ('close' in b.dataset) box.close();
  });

  box.addEventListener('close', () => {
    stopPlayback();
    box.innerHTML = '';
  });
})();