const express        = require('express');
const session        = require('express-session');
const bcrypt         = require('bcryptjs');
const initSqlJs      = require('sql.js');
const fs             = require('fs');
const path           = require('path');

const DB_PATH = path.join(__dirname, 'market.db');

// ── sql.js helpers ─────────────────────────────────────────────────────────────
let db;

function saveDb() {
  const data = db.export();
  fs.writeFileSync(DB_PATH, Buffer.from(data));
}

function dbGet(sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const row = stmt.step() ? stmt.getAsObject() : null;
  stmt.free();
  return row;
}

function dbAll(sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

function dbRun(sql, params = []) {
  db.run(sql, params);
  const rowid = db.exec('SELECT last_insert_rowid() AS id')[0]?.values[0][0] ?? null;
  saveDb();
  return rowid;
}

// ── App ────────────────────────────────────────────────────────────────────────
const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
app.use(session({
  secret: 'pm-secret-change-in-prod',
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 24 * 60 * 60 * 1000 }
}));

// ── Auth helpers ───────────────────────────────────────────────────────────────
function requireAuth(req, res, next) {
  if (!req.session.userId) return res.status(401).json({ error: 'Not authenticated' });
  next();
}
function requireAdmin(req, res, next) {
  if (!req.session.userId || !req.session.isAdmin)
    return res.status(403).json({ error: 'Admin access required' });
  next();
}

// ── Auth routes ────────────────────────────────────────────────────────────────
app.post('/api/login', (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) return res.status(400).json({ error: 'Username and password required' });

  const user = dbGet('SELECT * FROM users WHERE username = ?', [username]);
  if (!user || !bcrypt.compareSync(password, user.password_hash))
    return res.status(401).json({ error: 'Invalid username or password' });

  req.session.userId   = user.id;
  req.session.username = user.username;
  req.session.isAdmin  = user.is_admin === 1;
  res.json({ success: true, isAdmin: user.is_admin === 1, username: user.username });
});

app.post('/api/logout', (req, res) => {
  req.session.destroy(() => res.json({ success: true }));
});

app.get('/api/me', requireAuth, (req, res) => {
  const user = dbGet(
    'SELECT id, username, is_admin, credits FROM users WHERE id = ?',
    [req.session.userId]
  );
  if (!user) return res.status(401).json({ error: 'Session invalid' });
  res.json(user);
});

// ── Market routes ──────────────────────────────────────────────────────────────
app.get('/api/markets', requireAuth, (req, res) => {
  const { category } = req.query;
  const rows = category
    ? dbAll('SELECT * FROM markets WHERE category = ? ORDER BY created_at DESC', [category])
    : dbAll('SELECT * FROM markets ORDER BY created_at DESC');
  res.json(rows);
});

app.post('/api/markets', requireAdmin, (req, res) => {
  const { title, description = '', category, yes_price = 50 } = req.body;
  if (!title || !category) return res.status(400).json({ error: 'Title and category required' });
  const yesP = Math.max(1, Math.min(99, parseInt(yes_price)));
  const noP  = 100 - yesP;
  const id = dbRun(
    'INSERT INTO markets (title, description, category, yes_price, no_price) VALUES (?, ?, ?, ?, ?)',
    [title.trim(), description.trim(), category, yesP, noP]
  );
  res.json({ id });
});

app.patch('/api/markets/:id', requireAdmin, (req, res) => {
  const market = dbGet('SELECT * FROM markets WHERE id = ?', [req.params.id]);
  if (!market) return res.status(404).json({ error: 'Market not found' });

  const { title, description, yes_price, status, result } = req.body;
  const sets = [], vals = [];

  if (title       !== undefined) { sets.push('title = ?');       vals.push(title.trim()); }
  if (description !== undefined) { sets.push('description = ?'); vals.push(description.trim()); }
  if (yes_price   !== undefined) {
    const yp = Math.max(1, Math.min(99, parseInt(yes_price)));
    sets.push('yes_price = ?', 'no_price = ?');
    vals.push(yp, 100 - yp);
  }
  if (status !== undefined) { sets.push('status = ?'); vals.push(status); }

  if (result === 'yes' || result === 'no') {
    sets.push('result = ?', 'status = ?', 'settled_at = ?');
    vals.push(result, 'settled', new Date().toISOString());

    // Pay out winners — $1.00 per share
    const winners = dbAll(
      'SELECT * FROM trades WHERE market_id = ? AND position = ?',
      [req.params.id, result]
    );
    for (const t of winners) {
      db.run('UPDATE users SET credits = credits + ? WHERE id = ?', [t.shares * 1.0, t.user_id]);
    }
    saveDb();
  }

  if (sets.length) {
    vals.push(req.params.id);
    db.run(`UPDATE markets SET ${sets.join(', ')} WHERE id = ?`, vals);
    saveDb();
  }
  res.json({ success: true });
});

app.delete('/api/markets/:id', requireAdmin, (req, res) => {
  db.run('DELETE FROM trades  WHERE market_id = ?', [req.params.id]);
  db.run('DELETE FROM markets WHERE id = ?',        [req.params.id]);
  saveDb();
  res.json({ success: true });
});

// ── Trade routes ───────────────────────────────────────────────────────────────
app.post('/api/trades', requireAuth, (req, res) => {
  const { market_id, position, shares } = req.body;
  if (!market_id || !position || !shares || shares < 1)
    return res.status(400).json({ error: 'Invalid trade parameters' });

  const market = dbGet("SELECT * FROM markets WHERE id = ? AND status = 'open'", [market_id]);
  if (!market) return res.status(400).json({ error: 'Market not found or not open' });

  const price = position === 'yes' ? market.yes_price : market.no_price;
  const cost  = shares * price / 100;

  const user = dbGet('SELECT * FROM users WHERE id = ?', [req.session.userId]);
  if (user.credits < cost) return res.status(400).json({ error: 'Insufficient credits' });

  db.run(
    'INSERT INTO trades (user_id, market_id, position, shares, price) VALUES (?, ?, ?, ?, ?)',
    [req.session.userId, market_id, position, shares, price]
  );
  db.run('UPDATE users SET credits = credits - ? WHERE id = ?', [cost, req.session.userId]);
  saveDb();

  res.json({ success: true, cost: cost.toFixed(2) });
});

// ── Admin user routes ──────────────────────────────────────────────────────────
app.get('/api/admin/users', requireAdmin, (req, res) => {
  res.json(dbAll('SELECT id, username, is_admin, credits, created_at FROM users ORDER BY created_at DESC'));
});

app.post('/api/admin/users', requireAdmin, (req, res) => {
  const { username, password, credits = 1000, is_admin = 0 } = req.body;
  if (!username || !password) return res.status(400).json({ error: 'Username and password required' });

  const existing = dbGet('SELECT id FROM users WHERE username = ?', [username.trim()]);
  if (existing) return res.status(400).json({ error: 'Username already exists' });

  const hash = bcrypt.hashSync(password, 10);
  const id = dbRun(
    'INSERT INTO users (username, password_hash, credits, is_admin) VALUES (?, ?, ?, ?)',
    [username.trim(), hash, parseFloat(credits), is_admin ? 1 : 0]
  );
  res.json({ id });
});

app.patch('/api/admin/users/:id', requireAdmin, (req, res) => {
  const { username, credits, password } = req.body;
  const sets = [], vals = [];

  if (username !== undefined) {
    const taken = dbGet('SELECT id FROM users WHERE username = ? AND id != ?', [username.trim(), req.params.id]);
    if (taken) return res.status(400).json({ error: 'Username already taken' });
    sets.push('username = ?'); vals.push(username.trim());
  }
  if (credits  !== undefined) { sets.push('credits = ?');      vals.push(parseFloat(credits)); }
  if (password)               { sets.push('password_hash = ?'); vals.push(bcrypt.hashSync(password, 10)); }

  if (sets.length) {
    vals.push(req.params.id);
    db.run(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, vals);
    saveDb();
  }
  res.json({ success: true });
});

app.delete('/api/admin/users/:id', requireAdmin, (req, res) => {
  const target = dbGet('SELECT * FROM users WHERE id = ?', [req.params.id]);
  if (!target)          return res.status(404).json({ error: 'User not found' });
  if (target.is_admin)  return res.status(400).json({ error: 'Cannot delete an admin account' });
  db.run('DELETE FROM trades WHERE user_id = ?', [req.params.id]);
  db.run('DELETE FROM users  WHERE id = ?',      [req.params.id]);
  saveDb();
  res.json({ success: true });
});

// ── Database init & server start ──────────────────────────────────────────────
async function start() {
  const SQL = await initSqlJs();

  if (fs.existsSync(DB_PATH)) {
    db = new SQL.Database(fs.readFileSync(DB_PATH));
    console.log('✓ Loaded existing database');
  } else {
    db = new SQL.Database();
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      username      TEXT    UNIQUE NOT NULL,
      password_hash TEXT    NOT NULL,
      is_admin      INTEGER DEFAULT 0,
      credits       REAL    DEFAULT 1000.0,
      created_at    TEXT    DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS markets (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      title         TEXT    NOT NULL,
      description   TEXT    DEFAULT '',
      category      TEXT    NOT NULL,
      status        TEXT    DEFAULT 'open',
      yes_price     INTEGER DEFAULT 50,
      no_price      INTEGER DEFAULT 50,
      result        TEXT,
      created_at    TEXT    DEFAULT (datetime('now')),
      settled_at    TEXT
    );
    CREATE TABLE IF NOT EXISTS trades (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id       INTEGER NOT NULL,
      market_id     INTEGER NOT NULL,
      position      TEXT    NOT NULL,
      shares        INTEGER NOT NULL,
      price         INTEGER NOT NULL,
      created_at    TEXT    DEFAULT (datetime('now'))
    );
  `);
  saveDb();

  // Create default admin on first run
  const adminExists = dbGet('SELECT id FROM users WHERE is_admin = 1 LIMIT 1', []);
  if (!adminExists) {
    const hash = bcrypt.hashSync('admin123', 10);
    dbRun(
      'INSERT INTO users (username, password_hash, is_admin, credits) VALUES (?, ?, 1, 999999)',
      ['admin', hash]
    );
    console.log('✓ Admin account created  →  username: admin  |  password: admin123');
  }

  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => {
    console.log(`\n🚀  PredictIt running at  http://localhost:${PORT}`);
    console.log(`    Login page  →  http://localhost:${PORT}/`);
    console.log(`    Admin panel →  http://localhost:${PORT}/admin.html\n`);
  });
}

start().catch(err => { console.error('Startup failed:', err); process.exit(1); });
