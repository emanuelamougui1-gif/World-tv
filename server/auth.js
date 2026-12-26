const jwt = require('jsonwebtoken');
const secret = () => process.env.JWT_SECRET;
const sign = u => jwt.sign({ id: u.id }, secret(), { expiresIn: '7d' });
const guard = (db, admin) => (req, res, next) => {
  try {
    const { id } = jwt.verify((req.headers.authorization || '').slice(7), secret());
    req.user = db().users.find(u => u.id === id);
  } catch {}
  if (!req.user) return res.status(401).json({ error: 'Connectez-vous.' });
  if (admin && req.user.role !== 'admin') return res.status(403).json({ error: 'Réservé à l’administrateur.' });
  next();
};
module.exports = { sign, guard };
