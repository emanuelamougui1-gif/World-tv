// Section Films : ajoutez ici uniquement des films que vous avez le droit de diffuser
(() => {
  const FILMS = [
    { titre: 'Big Buck Bunny', genre: 'Animation · 10 min', video: 'https://archive.org/download/BigBuckBunny_124/Content/big_buck_bunny_720p_surround.mp4', affiche: 'https://i.ytimg.com/vi/aqz-KE-bpKQ/hqdefault.jpg' },
    { titre: 'Sintel', genre: 'Animation, aventure', video: 'https://archive.org/download/Sintel/sintel-2048-surround.mp4', affiche: 'https://i.ytimg.com/vi/eRsGyueVLvQ/hqdefault.jpg' },
    { titre: 'Tears of Steel', genre: 'Science-fiction', video: 'https://archive.org/download/Tears-of-Steel/tears_of_steel_720p.mp4', affiche: 'https://i.ytimg.com/vi/R6MlUcmOul8/hqdefault.jpg' }
  ];
  if (location.search.includes('watch=')) return;
  document.head.insertAdjacentHTML('beforeend', `<style>
#filmsBtn{display:block;width:100%;margin:0 0 10px;padding:13px;border:0;border-radius:99px;font-weight:800;background:linear-gradient(100deg,#ff5c8a,#7b3ff2,#4f7cff)}
#films{width:100%;max-width:640px;height:100%;max-height:100%;margin:auto;border:0;padding:14px;background:#070b1a}
#films .film{display:block;width:100%;margin-top:14px;padding:0;overflow:hidden;text-align:left;border-radius:18px}
#films .film img{display:block;width:100%;aspect-ratio:16/9;object-fit:cover}
#films .film span{display:block;padding:10px 14px}</style>`);
  document.querySelector('main').insertAdjacentHTML('afterbegin', '<button id="filmsBtn" type="button">🎬 Films</button>');
  document.body.insertAdjacentHTML('beforeend', '<dialog id="films"></dialog>');
  const box = document.querySelector('#films');
  function show(i) {
    const f = FILMS[i];
    box.innerHTML = `<button type="button" data-close>✕ Fermer</button><h2>🎬 Films</h2>` +
      (f ? `<video controls autoplay playsinline preload="metadata" poster="${f.affiche}" src="${f.video}" style="width:100%;aspect-ratio:16/9;background:#000;border-radius:16px"></video><h3>${f.titre}</h3><p id="filmMsg" role="status">Chargement…</p><small>© Blender Foundation · licence Creative Commons Attribution</small>` : '') +
      FILMS.map((x, n) => `<button type="button" class="film" data-film="${n}"><img loading="lazy" src="${x.affiche}" alt=""><span><b>${x.titre}</b><br><small>${x.genre}</small></span></button>`).join('');
    box.scrollTop = 0;
    const video = box.querySelector('video');
    if (video) {
      const msg = box.querySelector('#filmMsg');
      video.onplaying = video.oncanplay = () => { msg.textContent = ''; };
      video.onwaiting = () => { msg.textContent = 'Chargement… connexion lente.'; };
      video.onerror = () => { msg.textContent = 'Film indisponible pour le moment.'; };
    }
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
