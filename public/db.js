const fs = require('fs'), path = require('path'), { randomUUID } = require('crypto');
const file = path.join(__dirname, '..', 'data.json');
let pool, data;
let writeQueue = Promise.resolve();

async function load() {
  if (process.env.DATABASE_URL) {
    const { Pool } = require('pg');
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    await pool.query('CREATE TABLE IF NOT EXISTS store (id int PRIMARY KEY, data jsonb)');
    data = (await pool.query('SELECT data FROM store WHERE id=1')).rows[0]?.data;
  } else if (fs.existsSync(file)) {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  if (!data) {
    data = {
      users: [],
      channels: require('./channels.seed.json').map(c => ({
        id: randomUUID(),
        logo: '',
        language: '',
        active: true,
        status: 'unknown',
        views: 0,
        createdAt: Date.now(),
        ...c
      })),
      iptvPlaylists: [],
      syncHistory: []
    };
    await save();
  }
  data.users ||= [];
  data.channels ||= [];
  data.iptvPlaylists ||= [];
  data.syncHistory ||= [];
  return data;
}

function save() {
  const task = writeQueue.then(async () => {
    const payload = JSON.stringify(data);
    if (pool) {
      await pool.query('INSERT INTO store VALUES (1,$1) ON CONFLICT (id) DO UPDATE SET data=$1', [payload]);
    } else {
      const tmp = file + '.tmp';
      await fs.promises.writeFile(tmp, payload, 'utf8');
      await fs.promises.rename(tmp, file);
    }
  });
  writeQueue = task.catch(() => {});
  return task;
}

module.exports = { load, save };