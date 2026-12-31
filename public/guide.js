// Petites fenêtres des chaînes sous le lecteur
(() => {
  const player = document.querySelector('#player'), title = document.querySelector('#now'), video = document.querySelector('#video');
  player.insertAdjacentHTML('beforeend', '<div id="guide"></div>');
  const guide = player.querySelector('#guide');
  document.head.insertAdjacentHTML('beforeend', `<style>
#player .screen{position:sticky;top:64px;z-index:4;background:#000;border-radius:18px}
#guide{display:grid;grid-template-columns:repeat(auto-fill,minmax(104px,1fr));gap:10px;margin-top:14px}
#guide button{position:relative;display:flex;flex-direction:column;gap:6px;padding:6px;border-radius:14px;font-size:.7rem;line-height:1.3;overflow:hidden;animation:in .35s both}
#guide .mini{height:62px;display:grid;place-items:center;border-radius:9px;background:#fff;color:#14103a;font-size:1.5rem;font-weight:800;overflow:hidden}
#guide img{width:100%;height:100%;object-fit:contain;padding:6px}
#guide span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#guide button.playing{border-color:#ffdd00;box-shadow:0 0 16px #ffdd0088}
#guide button.playing::after{content:"▶ EN COURS";position:absolute;top:10px;left:10px;background:#ff2d6f;border-radius:99px;padding:2px 7px;font-size:.55rem;font-weight:800}</style>`);
  function draw() {
    if (player.hidden || !current) return;
    guide.innerHTML = channels.map(c => `<button type="button" data-guide="${esc(c.id)}" class="${c.id === current.id ? 'playing' : ''}">
      <div class="mini">${logoOf(c) ? `<img loading="lazy" src="${esc(logoOf(c))}" alt="">` : esc(c.name[0])}</div><span>${esc(c.name)}</span></button>`).join('');
  }
  guide.addEventListener('click', e => {
    const id = e.target.closest('[data-guide]')?.dataset.guide;
    if (!id || id === current.id) return;
    current = channels.find(c => c.id === id); tries = 0;
    history = [id, ...history.filter(x => x !== id)].slice(0, 50); store();
    title.textContent = current.name; start(); draw();
  });
  // Mini-fenêtre flottante, si le téléphone le permet
  if (document.pictureInPictureEnabled) {
    title.insertAdjacentHTML('afterend', '<button id="pip" type="button">⧉ Mini-fenêtre</button> ');
    player.querySelector('#pip').onclick = () => video.requestPictureInPicture().catch(() => alert('Lancez d’abord la vidéo.'));
  }
  new MutationObserver(draw).observe(title, { childList: true });
})();
