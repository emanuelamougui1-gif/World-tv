// Pas de cache : le site reste toujours à jour ; seule une page d'erreur s'affiche hors ligne
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('fetch', e => {
  if (e.request.mode === 'navigate') e.respondWith(fetch(e.request).catch(() =>
    new Response('<meta charset="utf-8"><p>WORLD TV : pas de connexion Internet.</p>', { headers: { 'Content-Type': 'text/html' } })));
});
