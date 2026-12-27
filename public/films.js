// Section Films : ajoutez ici uniquement des films que vous avez le droit de diffuser
(() => {
  const FILMS = [
    { titre: 'Big Buck Bunny', genre: 'Animation · 10 min', youtube: 'aqz-KE-bpKQ' },
    { titre: 'Sintel', genre: 'Animation, aventure', youtube: 'eRsGyueVLvQ' },
    { titre: 'Tears of Steel', genre: 'Science-fiction', youtube: 'R6MlUcmOul8' }
  ];
  if (location.search.includes('watch=')) return;
  document.head.insertAdjacentHTML('beforeend', `<style>
#filmsBtn{display:block;width:100%;margin:0 0 10px;padding:13px;border:0;border-radius:99px;font-weight:800;background:linear-gradient(100deg,#ff5c8a,#7b3ff2,#4f7cff)}
#films{width:100%;max-width:640px;height:100%;max-height:100%;margin:auto;border:0;padding:14px;background:#070b1a}
#films iframe{width:100%;aspect-ratio:16/9;border:0;border-radius:16px;background:#000}
#films .film{display:block;width:100%;margin-top:14px;padding:0;overflow:hidden;text-align:left;border-radius:18px}
#films .film img{display:block;width:100%;aspect-ratio:16/9;object-fit:cover}
#films .film span{display:block;padding:10px 14px}</style>`);
  document.querySelector('main').insertAdjacentHTML('afterbegin', '<button id="filmsBtn" type="button">🎬 Films</button>');
  document.body.insertAdjacentHTML('beforeend', '<dialog id="films"></dialog>');
  const box = document.querySelector('#films');
  function show(i) {
    const f = FILMS[i];
    box.innerHTML = `<button type="button" data-close>✕ Fermer</button><h2>🎬 Films</h2>` +
      (f ? `<iframe src="https://www.youtube-nocookie.com/embed/${f.youtube}?autoplay=1" title="${f.titre}" allow="autoplay; fullscreen; picture-in-picture" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe><h3>${f.titre}</h3><small>© Blender Foundation · licence Creative Commons Attribution</small>` : '') +
      FILMS.map((x, n) => `<button type="button" class="film" data-film="${n}"><img loading="lazy" src="https://i.ytimg.com/vi/${x.youtube}/hqdefault.jpg" alt=""><span><b>${x.titre}</b><br><small>${x.genre}</small></span></button>`).join('');
    box.scrollTop = 0;
    if (!box.open) box.showModal();
  }
  document.querySelector('#filmsBtn').onclick = () => show();
  box.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (b?.dataset.film) show(Number(b.dataset.film));
    else if (b && 'close' in b.dataset) box.close();
  });
  box.addEventListener('close', () => { box.innerHTML = ''; });
})();
