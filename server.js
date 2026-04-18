const express        = require('express');
const session        = require('express-session');
const bcrypt         = require('bcryptjs');
const initSqlJs      = require('sql.js');
const fs             = require('fs');
const path           = require('path');

const DB_PATH  = path.join(__dirname, 'market.db');
const FEE_RATE = 0.05;

// ── sql.js helpers ─────────────────────────────────────────────────────────────
let db;

function saveDb() {
  fs.writeFileSync(DB_PATH, Buffer.from(db.export()));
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

// ── Order matching engine ──────────────────────────────────────────────────────
// YES buyer at price P + NO buyer at price N → trade when P + N >= 100.
// The older order (lower id) is the maker and sets the execution price.
// Taker receives a refund for any excess they locked over the execution price.

function matchOrders(market_id) {
  let progress = true;
  while (progress) {
    progress = false;

    const bestYes = dbGet(`
      SELECT * FROM orders
      WHERE market_id = ? AND side = 'yes' AND status IN ('open','partial')
      ORDER BY price DESC, id ASC LIMIT 1
    `, [market_id]);

    const bestNo = dbGet(`
      SELECT * FROM orders
      WHERE market_id = ? AND side = 'no' AND status IN ('open','partial')
      ORDER BY price DESC, id ASC LIMIT 1
    `, [market_id]);

    if (!bestYes || !bestNo) break;
    if (bestYes.price + bestNo.price < 100) break;

    progress = true;

    const yes_rem = bestYes.quantity - bestYes.filled_qty;
    const no_rem  = bestNo.quantity  - bestNo.filled_qty;
    const qty     = Math.min(yes_rem, no_rem);

    // Maker-taker: whoever placed first (lower id) is the maker
    const yes_is_maker   = bestYes.id < bestNo.id;
    const exec_yes_price = yes_is_maker ? bestYes.price : (100 - bestNo.price);
    const exec_no_price  = 100 - exec_yes_price;

    // Refund excess locked principal to the taker
    const yes_excess = (bestYes.price - exec_yes_price) * qty / 100;
    const no_excess  = (bestNo.price  - exec_no_price)  * qty / 100;

    if (!yes_is_maker && yes_excess > 0) {
      db.run('UPDATE users SET credits = credits + ? WHERE id = ?', [yes_excess, bestYes.user_id]);
    }
    if (yes_is_maker && no_excess > 0) {
      db.run('UPDATE users SET credits = credits + ? WHERE id = ?', [no_excess, bestNo.user_id]);
    }

    // Record execution
    db.run(`
      INSERT INTO executions
        (market_id, yes_order_id, no_order_id, yes_user_id, no_user_id, price, quantity)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `, [market_id, bestYes.id, bestNo.id, bestYes.user_id, bestNo.user_id, exec_yes_price, qty]);

    // Update YES order
    const yes_filled = bestYes.filled_qty + qty;
    db.run('UPDATE orders SET filled_qty = ?, status = ? WHERE id = ?',
      [yes_filled, yes_filled >= bestYes.quantity ? 'filled' : 'partial', bestYes.id]);

    // Update NO order
    const no_filled = bestNo.filled_qty + qty;
    db.run('UPDATE orders SET filled_qty = ?, status = ? WHERE id = ?',
      [no_filled, no_filled >= bestNo.quantity ? 'filled' : 'partial', bestNo.id]);
  }
  saveDb();
}

// ── App ────────────────────────────────────────────────────────────────────────
const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
app.use(session({
  secret: 'nst-secret-change-in-prod',
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 24 * 60 * 60 * 1000 }
}));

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
  const { username, password, portal } = req.body;
  if (!username || !password) return res.status(400).json({ error: 'Username and password required' });

  const user = dbGet('SELECT * FROM users WHERE username = ?', [username]);
  if (!user || !bcrypt.compareSync(password, user.password_hash))
    return res.status(401).json({ error: 'Invalid username or password' });

  if (portal === 'admin' && user.is_admin !== 1)
    return res.status(403).json({ error: 'This account does not have admin access' });
  if (portal === 'user' && user.is_admin === 1)
    return res.status(403).json({ error: 'Admin accounts must use the Admin portal' });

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
  const base = category
    ? dbAll('SELECT * FROM markets WHERE category = ? ORDER BY created_at DESC', [category])
    : dbAll('SELECT * FROM markets ORDER BY created_at DESC');

  // Enrich with live best-bid prices from the order book
  const enriched = base.map(m => {
    const yb = dbGet(`SELECT MAX(price) AS best FROM orders WHERE market_id=? AND side='yes' AND status IN ('open','partial')`, [m.id]);
    const nb = dbGet(`SELECT MAX(price) AS best FROM orders WHERE market_id=? AND side='no'  AND status IN ('open','partial')`, [m.id]);
    return { ...m, best_yes_bid: yb?.best ?? null, best_no_bid: nb?.best ?? null };
  });
  res.json(enriched);
});

app.post('/api/markets', requireAdmin, (req, res) => {
  const { title, description = '', category, yes_price = 50 } = req.body;
  if (!title || !category) return res.status(400).json({ error: 'Title and category required' });
  const yesP = Math.max(1, Math.min(99, parseInt(yes_price)));
  const id = dbRun(
    'INSERT INTO markets (title, description, category, yes_price, no_price) VALUES (?, ?, ?, ?, ?)',
    [title.trim(), description.trim(), category, yesP, 100 - yesP]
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

    // 1. Cancel all open/partial orders — refund remaining locked principal (fee is non-refundable)
    const openOrders = dbAll(
      "SELECT * FROM orders WHERE market_id = ? AND status IN ('open','partial')",
      [req.params.id]
    );
    for (const o of openOrders) {
      const refund = (o.quantity - o.filled_qty) * o.price / 100;
      if (refund > 0) db.run('UPDATE users SET credits = credits + ? WHERE id = ?', [refund, o.user_id]);
      db.run("UPDATE orders SET status = 'cancelled' WHERE id = ?", [o.id]);
    }

    // 2. Pay $1 per winning share from new executions table
    const execs = dbAll('SELECT * FROM executions WHERE market_id = ?', [req.params.id]);
    for (const e of execs) {
      const winner_id = result === 'yes' ? e.yes_user_id : e.no_user_id;
      db.run('UPDATE users SET credits = credits + ? WHERE id = ?', [e.quantity * 1.0, winner_id]);
    }

    // 3. Pay $1 per winning share from legacy trades table (backward compat)
    const legacyTrades = dbAll('SELECT * FROM trades WHERE market_id = ? AND position = ?', [req.params.id, result]);
    for (const t of legacyTrades) {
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
  // Refund open orders
  const openOrders = dbAll("SELECT * FROM orders WHERE market_id = ? AND status IN ('open','partial')", [req.params.id]);
  for (const o of openOrders) {
    const refund = (o.quantity - o.filled_qty) * o.price / 100;
    if (refund > 0) db.run('UPDATE users SET credits = credits + ? WHERE id = ?', [refund, o.user_id]);
  }
  db.run('DELETE FROM executions WHERE market_id = ?', [req.params.id]);
  db.run('DELETE FROM orders     WHERE market_id = ?', [req.params.id]);
  db.run('DELETE FROM trades     WHERE market_id = ?', [req.params.id]);
  db.run('DELETE FROM markets    WHERE id = ?',        [req.params.id]);
  saveDb();
  res.json({ success: true });
});

// ── Order book ─────────────────────────────────────────────────────────────────
app.get('/api/markets/:id/orderbook', requireAuth, (req, res) => {
  const bids = dbAll(`
    SELECT price, SUM(quantity - filled_qty) AS qty
    FROM orders
    WHERE market_id = ? AND side = 'yes' AND status IN ('open','partial')
    GROUP BY price ORDER BY price DESC LIMIT 10
  `, [req.params.id]);
  const asks = dbAll(`
    SELECT price, SUM(quantity - filled_qty) AS qty
    FROM orders
    WHERE market_id = ? AND side = 'no' AND status IN ('open','partial')
    GROUP BY price ORDER BY price DESC LIMIT 10
  `, [req.params.id]);
  res.json({ bids, asks });
});

// ── Order routes ───────────────────────────────────────────────────────────────
app.post('/api/orders', requireAuth, (req, res) => {
  const { market_id, side, price, quantity } = req.body;

  if (!market_id || !side || !price || !quantity || quantity < 1)
    return res.status(400).json({ error: 'Invalid order parameters' });
  if (side !== 'yes' && side !== 'no')
    return res.status(400).json({ error: 'Side must be yes or no' });
  const p = parseInt(price);
  const q = parseInt(quantity);
  if (p < 1 || p > 99)
    return res.status(400).json({ error: 'Price must be between 1 and 99' });

  const market = dbGet("SELECT * FROM markets WHERE id = ? AND status = 'open'", [market_id]);
  if (!market) return res.status(400).json({ error: 'Market not found or not open' });

  const principal = q * p / 100;
  const fee       = parseFloat((principal * FEE_RATE).toFixed(4));
  const total     = principal + fee;

  const user = dbGet('SELECT * FROM users WHERE id = ?', [req.session.userId]);
  if (user.credits < total)
    return res.status(400).json({ error: 'Insufficient credits (including 5% fee)' });

  // Deduct total, send fee to admin
  db.run('UPDATE users SET credits = credits - ? WHERE id = ?', [total, req.session.userId]);
  const admin = dbGet('SELECT id FROM users WHERE is_admin = 1 LIMIT 1', []);
  if (admin) db.run('UPDATE users SET credits = credits + ? WHERE id = ?', [fee, admin.id]);

  // Create order
  db.run(
    'INSERT INTO orders (user_id, market_id, side, price, quantity, fee) VALUES (?, ?, ?, ?, ?, ?)',
    [req.session.userId, market_id, side, p, q, fee]
  );
  saveDb();

  // Run matching engine
  matchOrders(market_id);

  res.json({ success: true, principal: principal.toFixed(2), fee: fee.toFixed(2), total: total.toFixed(2) });
});

app.get('/api/orders/mine', requireAuth, (req, res) => {
  const orders = dbAll(`
    SELECT o.*, m.title, m.status AS market_status, m.result, m.category
    FROM orders o
    JOIN markets m ON o.market_id = m.id
    WHERE o.user_id = ?
    ORDER BY o.created_at DESC
  `, [req.session.userId]);
  res.json(orders);
});

app.delete('/api/orders/:id', requireAuth, (req, res) => {
  const order = dbGet('SELECT * FROM orders WHERE id = ? AND user_id = ?', [req.params.id, req.session.userId]);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  if (order.status !== 'open' && order.status !== 'partial')
    return res.status(400).json({ error: 'Order cannot be cancelled' });

  const refund = (order.quantity - order.filled_qty) * order.price / 100;
  if (refund > 0) db.run('UPDATE users SET credits = credits + ? WHERE id = ?', [refund, req.session.userId]);
  db.run("UPDATE orders SET status = 'cancelled' WHERE id = ?", [req.params.id]);
  saveDb();
  res.json({ success: true, refund: refund.toFixed(2) });
});

// Legacy trade route (kept for backward compatibility with existing DB data)
app.post('/api/trades', requireAuth, (req, res) => {
  const { market_id, position, shares } = req.body;
  if (!market_id || !position || !shares || shares < 1)
    return res.status(400).json({ error: 'Invalid trade parameters' });

  const market = dbGet("SELECT * FROM markets WHERE id = ? AND status = 'open'", [market_id]);
  if (!market) return res.status(400).json({ error: 'Market not found or not open' });

  const price = position === 'yes' ? market.yes_price : market.no_price;
  const cost  = shares * price / 100;
  const fee   = parseFloat((cost * FEE_RATE).toFixed(4));
  const total = cost + fee;

  const user = dbGet('SELECT * FROM users WHERE id = ?', [req.session.userId]);
  if (user.credits < total) return res.status(400).json({ error: 'Insufficient credits' });

  db.run('UPDATE users SET credits = credits - ? WHERE id = ?', [total, req.session.userId]);
  const admin = dbGet('SELECT id FROM users WHERE is_admin = 1 LIMIT 1', []);
  if (admin) db.run('UPDATE users SET credits = credits + ? WHERE id = ?', [fee, admin.id]);
  db.run('INSERT INTO trades (user_id, market_id, position, shares, price, fee) VALUES (?, ?, ?, ?, ?, ?)',
    [req.session.userId, market_id, position, shares, price, fee]);
  saveDb();
  res.json({ success: true, cost: cost.toFixed(2), fee: fee.toFixed(2), total: total.toFixed(2) });
});

app.get('/api/trades/mine', requireAuth, (req, res) => {
  const trades = dbAll(`
    SELECT t.*, m.title, m.status AS market_status, m.result, m.category, m.yes_price, m.no_price
    FROM trades t JOIN markets m ON t.market_id = m.id
    WHERE t.user_id = ? ORDER BY t.created_at DESC
  `, [req.session.userId]);
  res.json(trades);
});

// ── Admin user routes ──────────────────────────────────────────────────────────
app.get('/api/admin/users', requireAdmin, (req, res) => {
  res.json(dbAll('SELECT id, username, is_admin, credits, created_at FROM users ORDER BY created_at DESC'));
});

app.post('/api/admin/users', requireAdmin, (req, res) => {
  const { username, password, credits = 1000, is_admin = 0 } = req.body;
  if (!username || !password) return res.status(400).json({ error: 'Username and password required' });
  if (dbGet('SELECT id FROM users WHERE username = ?', [username.trim()]))
    return res.status(400).json({ error: 'Username already exists' });
  const hash = bcrypt.hashSync(password, 10);
  const id   = dbRun(
    'INSERT INTO users (username, password_hash, credits, is_admin) VALUES (?, ?, ?, ?)',
    [username.trim(), hash, parseFloat(credits), is_admin ? 1 : 0]
  );
  res.json({ id });
});

app.patch('/api/admin/users/:id', requireAdmin, (req, res) => {
  const { username, credits, password } = req.body;
  const sets = [], vals = [];
  if (username !== undefined) {
    if (dbGet('SELECT id FROM users WHERE username = ? AND id != ?', [username.trim(), req.params.id]))
      return res.status(400).json({ error: 'Username already taken' });
    sets.push('username = ?'); vals.push(username.trim());
  }
  if (credits  !== undefined) { sets.push('credits = ?');       vals.push(parseFloat(credits)); }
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
  if (!target)         return res.status(404).json({ error: 'User not found' });
  if (target.is_admin) return res.status(400).json({ error: 'Cannot delete an admin account' });
  db.run('DELETE FROM orders     WHERE user_id = ?', [req.params.id]);
  db.run('DELETE FROM trades     WHERE user_id = ?', [req.params.id]);
  db.run('DELETE FROM users      WHERE id = ?',      [req.params.id]);
  saveDb();
  res.json({ success: true });
});

// ── Admin profit routes ────────────────────────────────────────────────────────
app.get('/api/admin/profit', requireAdmin, (req, res) => {
  const orderFees  = dbGet('SELECT COALESCE(SUM(fee),0) AS total, COUNT(*) AS cnt FROM orders', []);
  const tradeFees  = dbGet('SELECT COALESCE(SUM(fee),0) AS total FROM trades', []);
  const total_fees = (orderFees?.total || 0) + (tradeFees?.total || 0);
  const trade_count = orderFees?.cnt || 0;

  const recent = dbAll(`
    SELECT o.id, o.fee, o.quantity AS shares, o.price, o.side AS position, o.status,
           o.filled_qty, o.created_at, u.username, m.title, m.category
    FROM orders o
    JOIN users   u ON o.user_id   = u.id
    JOIN markets m ON o.market_id = m.id
    ORDER BY o.created_at DESC LIMIT 100
  `, []);

  res.json({ total_fees, trade_count, recent });
});

// ── Database init & server start ──────────────────────────────────────────────
async function start() {
  const SQL = await initSqlJs();

  if (fs.existsSync(DB_PATH)) {
    db = new SQL.Database(fs.readFileSync(DB_PATH));
    console.log('Loaded existing database');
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
      fee           REAL    DEFAULT 0,
      created_at    TEXT    DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS orders (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id       INTEGER NOT NULL,
      market_id     INTEGER NOT NULL,
      side          TEXT    NOT NULL,
      price         INTEGER NOT NULL,
      quantity      INTEGER NOT NULL,
      filled_qty    INTEGER DEFAULT 0,
      status        TEXT    DEFAULT 'open',
      fee           REAL    DEFAULT 0,
      created_at    TEXT    DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS executions (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      market_id     INTEGER NOT NULL,
      yes_order_id  INTEGER NOT NULL,
      no_order_id   INTEGER NOT NULL,
      yes_user_id   INTEGER NOT NULL,
      no_user_id    INTEGER NOT NULL,
      price         INTEGER NOT NULL,
      quantity      INTEGER NOT NULL,
      timestamp     TEXT    DEFAULT (datetime('now'))
    );
  `);

  // Migrations for existing databases
  try { db.run('ALTER TABLE trades ADD COLUMN fee REAL DEFAULT 0'); } catch {}
  try { db.run('ALTER TABLE orders ADD COLUMN fee REAL DEFAULT 0'); } catch {}

  saveDb();

  const adminExists = dbGet('SELECT id FROM users WHERE is_admin = 1 LIMIT 1', []);
  if (!adminExists) {
    const hash = bcrypt.hashSync('admin123', 10);
    dbRun('INSERT INTO users (username, password_hash, is_admin, credits) VALUES (?, ?, 1, 999999)', ['admin', hash]);
    console.log('Admin account created  ->  username: admin  |  password: admin123');
  }

  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => {
    console.log(`\nNorth Shore Trading running at http://localhost:${PORT}\n`);
  });
}

start().catch(err => { console.error('Startup failed:', err); process.exit(1); });
