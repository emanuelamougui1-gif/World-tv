// Premium à validation manuelle : le client paie par Mobile Money, l'administrateur vérifie
const { randomUUID } = require('crypto');
module.exports = (app, db, user, admin, save) => {
  const offer = () => ({ price: process.env.PREMIUM_PRIX || '', number: process.env.PREMIUM_NUMERO || '' });
  const run = f => (req, res, next) => Promise.resolve(f(req, res)).catch(next);
  app.get('/api/premium', user, (req, res) => res.json({ ...offer(), admin: req.user.role === 'admin',
    until: req.user.premiumUntil || 0,
    pending: (db().premium || []).some(p => p.userId === req.user.id && p.status === 'attente') }));
  app.post('/api/premium', user, run(async (req, res) => {
    const ref = String(req.body.ref || '').trim().toUpperCase().slice(0, 40), { price, number } = offer();
    if (!price || !number) return res.status(400).json({ error: 'Le Premium n’est pas encore ouvert.' });
    if (ref.length < 6) return res.status(400).json({ error: 'Saisissez la référence reçue par SMS.' });
    const list = (db().premium ||= []);
    if (list.some(p => p.ref === ref || (p.userId === req.user.id && p.status === 'attente')))
      return res.status(409).json({ error: 'Référence déjà utilisée ou demande en attente.' });
    list.push({ id: randomUUID(), userId: req.user.id, email: req.user.email, ref, date: Date.now(), status: 'attente' });
    await save(); res.sendStatus(201);
  }));
  app.get('/api/admin/premium', admin, (req, res) => res.json((db().premium || []).filter(p => p.status === 'attente')));
  app.post('/api/admin/premium/:id', admin, run(async (req, res) => {
    const p = (db().premium || []).find(x => x.id === req.params.id && x.status === 'attente');
    if (!p) return res.status(404).json({ error: 'Demande introuvable.' });
    const u = db().users.find(x => x.id === p.userId);
    p.status = req.body.ok === true && u ? 'validee' : 'refusee';
    if (p.status === 'validee') u.premiumUntil = Math.max(Date.now(), u.premiumUntil || 0) + 30 * 864e5;
    await save(); res.sendStatus(204);
  }));
};
