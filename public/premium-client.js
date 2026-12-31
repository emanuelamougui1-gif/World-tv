(() => {
  document.querySelector('header h1').insertAdjacentHTML('afterend', '<button id="premiumBtn" type="button">⭐ Premium</button>');
  document.body.insertAdjacentHTML('beforeend', '<dialog id="premium"></dialog>');
  const box = document.querySelector('#premium');
  const safe = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  async function call(url, body) {
    const r = await fetch('/api' + url, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + localStorage.getItem('token') } });
    const j = await r.json().catch(() => null);
    if (!r.ok) throw new Error(j?.error || 'Erreur ' + r.status);
    return j;
  }
  async function show(message = '') {
    let html = '<h2>⭐ Premium</h2>';
    try {
      if (!localStorage.getItem('token')) throw new Error('Connectez-vous d’abord.');
      const p = await call('/premium');
      if (p.until > Date.now()) html += `<p>Actif jusqu’au ${new Date(p.until).toLocaleDateString('fr-FR')}.</p>`;
      else if (p.pending) html += '<p>Paiement en cours de vérification.</p>';
      else if (!p.price || !p.number) html += '<p>Bientôt disponible.</p>';
      else html += `<p>30 jours pour ${safe(p.price)} FCFA. Envoyez ce montant par Mobile Money au <b>${safe(p.number)}</b>, puis saisissez la référence du SMS.</p>
        <input id="ref" placeholder="Référence de transaction"> <button data-send>Envoyer</button>`;
      if (p.admin) {
        const list = await call('/admin/premium');
        html += '<h3>Demandes à vérifier</h3>' + (list.map(d => `<p>${safe(d.email)}<br>Réf. ${safe(d.ref)}<br>
          <button data-ok="${d.id}">Valider</button> <button data-no="${d.id}">Refuser</button></p>`).join('') || '<p>Aucune.</p>');
      }
    } catch (e) { message = e.message; }
    box.innerHTML = html + `<p>${safe(message)}</p><button data-x>Fermer</button>`;
    if (!box.open) box.showModal();
  }
  document.querySelector('#premiumBtn').onclick = () => show();
  box.onclick = async e => {
    const d = e.target.closest('button')?.dataset;
    if (!d) return;
    if ('x' in d) return box.close();
    try {
      if ('send' in d) await call('/premium', { ref: box.querySelector('#ref').value });
      else await call('/admin/premium/' + (d.ok || d.no), { ok: !!d.ok });
      show();
    } catch (err) { show(err.message); }
  };
})();
