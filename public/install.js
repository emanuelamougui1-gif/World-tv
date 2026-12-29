(() => {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(console.error);
  // Ni dans l'application déjà installée, ni dans la fenêtre de lecture
  if (matchMedia('(display-mode: standalone)').matches || location.search.includes('watch=')) return;
  let prompter;
  const later = () => { try { return Date.now() < Number(localStorage.getItem('installLater')); } catch { return false; } };
  function banner() {
    if (document.querySelector('#installBox') || later()) return;
    document.body.insertAdjacentHTML('beforeend', `<style>
#installBox{position:fixed;left:10px;right:10px;bottom:125px;z-index:20;max-width:460px;margin:auto;display:grid;grid-template-columns:auto 1fr;gap:6px 14px;align-items:center;padding:16px;border-radius:24px;background:linear-gradient(120deg,#ff2d6f,#7b3ff2,#4f7cff) 0/220%;box-shadow:0 16px 44px #000a;animation:ibIn .6s cubic-bezier(.2,1.5,.4,1),ibBg 6s linear infinite}
#installBox img{width:64px;height:64px;border-radius:16px;animation:ibJump 1.6s ease-in-out infinite}
#installBox b{font-size:1.05rem}#installBox p{margin:3px 0;font-size:.8rem}#installBox .act{grid-column:1/-1;display:flex;gap:8px}
#installBox button{border-radius:99px;border:0;background:#ffffff2b;color:#fff}#installBox #ibYes{flex:1;background:#fff;color:#14103a;font-weight:800}
@keyframes ibIn{from{transform:translateY(140%)}}@keyframes ibBg{50%{background-position:100%}}
@keyframes ibJump{0%,100%{transform:none}30%{transform:translateY(-8px) rotate(-6deg)}60%{transform:rotate(5deg)}}
@media (prefers-reduced-motion:reduce){#installBox,#installBox img{animation:none}}
</style><div id="installBox" role="dialog" aria-label="Installer WORLD TV"><img src="wtv-192.png" alt="">
<div><b>Installer WORLD TV ?</b><p>Vos chaînes en un toucher, en plein écran.</p></div>
<div class="act"><button id="ibYes" type="button">⬇ Installer</button><button id="ibNo" type="button">Plus tard</button></div></div>`);
    const box = document.querySelector('#installBox');
    box.querySelector('#ibNo').onclick = () => { try { localStorage.setItem('installLater', Date.now() + 864e5); } catch {} box.remove(); };
    box.querySelector('#ibYes').onclick = async () => {
      if (!prompter) return void (box.querySelector('p').textContent = 'Dans Chrome, ouvrez le menu ⋮ puis « Ajouter à l’écran d’accueil ».');
      await prompter.prompt(); prompter = null; box.remove();
    };
  }
  // Bouton toujours visible dans le navigateur
  document.querySelector('main').insertAdjacentHTML('afterbegin', '<button id="installTop" type="button">⬇ Installer l’application WORLD TV</button>');
  document.querySelector('#installTop').onclick = async () => {
    if (!prompter) return alert('Dans Chrome, touchez le menu ⋮ puis « Ajouter à l’écran d’accueil ». Si l’application est déjà sur votre téléphone, ouvrez son icône.');
    await prompter.prompt(); prompter = null;
  };
  addEventListener('appinstalled', () => document.querySelector('#installTop')?.remove());
  addEventListener('beforeinstallprompt', e => { e.preventDefault(); prompter = e; banner(); });
  addEventListener('appinstalled', () => document.querySelector('#installBox')?.remove());
  setTimeout(banner, 4000);
})();
