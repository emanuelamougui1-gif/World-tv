const fs = require('fs'), path = require('path'), { randomUUID } = require('crypto');
const file = path.join(__dirname, '..', 'data.json');
let pool, data;
async function load() {
  if (process.env.DATABASE_URL) {
    const { Pool } = require('pg');
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    await pool.query('CREATE TABLE IF NOT EXISTS store (id int PRIMARY KEY, data jsonb)');
    data = (await pool.query('SELECT data FROM store WHERE id=1')).rows[0]?.data;
  } else if (fs.existsSync(file)) data = JSON.parse(fs.readFileSync(file));
  if (!data) {
    data = { users: [], channels: require('./channels.seed.json').map(c => ({
      id: randomUUID(), logo: '', active: true, status: 'unknown', views: 0, createdAt: Date.now(), ...c })) };
    await save();
  }
  return data;
}
async function save() {
  if (pool) await pool.query('INSERT INTO store VALUES (1,$1) ON CONFLICT (id) DO UPDATE SET data=$1', [JSON.stringify(data)]);
  else fs.writeFileSync(file, JSON.stringify(data));
}
module.exports = { load, save };
