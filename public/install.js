if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(console.error);
let installPrompt;
addEventListener('beforeinstallprompt', e => {
  e.preventDefault(); installPrompt = e;
  if (document.querySelector('#install')) return;
  document.querySelector('header h1').insertAdjacentHTML('afterend', '<button id="install" type="button">⬇ Installer</button>');
  document.querySelector('#install').onclick = async () => {
    await installPrompt.prompt();
    document.querySelector('#install').remove();
  };
});
addEventListener('appinstalled', () => document.querySelector('#install')?.remove());
