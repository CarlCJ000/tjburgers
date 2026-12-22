'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const SESSION_SECRET = process.env.SESSION_SECRET || ADMIN_PASSWORD;
const DATABASE_PATH = process.env.DATABASE_PATH || path.join(__dirname, 'data', 'cardapio.db');
const PUBLIC_DIR = path.join(__dirname, 'public');

fs.mkdirSync(path.dirname(DATABASE_PATH), { recursive: true });
const db = new DatabaseSync(DATABASE_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    store_name TEXT NOT NULL DEFAULT 'Meu Cardápio',
    whatsapp TEXT NOT NULL DEFAULT '',
    delivery_fee_cents INTEGER NOT NULL DEFAULT 0,
    delivery_zones TEXT NOT NULL DEFAULT '[]',
    pix_key TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    price_cents INTEGER NOT NULL DEFAULT 0,
    category TEXT NOT NULL DEFAULT 'Cardápio',
    image_url TEXT NOT NULL DEFAULT '',
    available INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS dining_tables (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    number INTEGER NOT NULL UNIQUE,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    table_number INTEGER,
    customer_name TEXT NOT NULL DEFAULT '',
    items TEXT NOT NULL DEFAULT '[]',
    total_cents INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'preparando',
    payment_method TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    closed_at TEXT
  );
  CREATE TABLE IF NOT EXISTS customers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL UNIQUE,
    coupon_used INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS cash_movements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT NOT NULL DEFAULT 'entrada',
    description TEXT NOT NULL DEFAULT '',
    amount_cents INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  INSERT OR IGNORE INTO settings (id) VALUES (1);
`);
if (!db.prepare('SELECT COUNT(*) AS total FROM dining_tables').get().total) {
  const insertTable = db.prepare('INSERT OR IGNORE INTO dining_tables (number) VALUES (?)');
  for (let number = 1; number <= 10; number += 1) insertTable.run(number);
}
// Migração: origem da venda e taxa de entrega nos pedidos.
const orderColumns = db.prepare('PRAGMA table_info(orders)').all().map((c) => c.name);
if (!orderColumns.includes('source')) db.exec("ALTER TABLE orders ADD COLUMN source TEXT NOT NULL DEFAULT 'mesa'");
if (!orderColumns.includes('delivery_fee_cents')) db.exec('ALTER TABLE orders ADD COLUMN delivery_fee_cents INTEGER NOT NULL DEFAULT 0');
if (!orderColumns.includes('discount_cents')) db.exec('ALTER TABLE orders ADD COLUMN discount_cents INTEGER NOT NULL DEFAULT 0');
if (!orderColumns.includes('customer_phone')) db.exec("ALTER TABLE orders ADD COLUMN customer_phone TEXT NOT NULL DEFAULT ''");
// Migração para bancos criados antes das taxas por bairro.
const settingsColumns = db.prepare('PRAGMA table_info(settings)').all().map((c) => c.name);
for (const [col, def] of [['open_time', "'18:00'"], ['close_time', "'23:30'"], ['closed_days', "'2'"], ['status_mode', "'auto'"]]) {
  if (!settingsColumns.includes(col)) db.exec(`ALTER TABLE settings ADD COLUMN ${col} TEXT NOT NULL DEFAULT ${def}`);
}
if (!settingsColumns.includes('delivery_zones')) {
  db.exec("ALTER TABLE settings ADD COLUMN delivery_zones TEXT NOT NULL DEFAULT '[]'");
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 100_000) {
        reject(Object.assign(new Error('Dados muito grandes.'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('JSON inválido.'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function cleanText(value, max = 200) {
  return String(value ?? '').trim().slice(0, max);
}

function cleanMoneyCents(value) {
  if (value == null || value === '') return 0;
  const cents = Math.round(Number(value));
  if (!Number.isFinite(cents) || cents < 0 || cents > 100_000_000) {
    throw Object.assign(new Error('Preço inválido.'), { status: 400 });
  }
  return cents;
}

function cleanDeliveryZones(input) {
  if (!Array.isArray(input)) return [];
  const zones = [];
  const seen = new Set();
  for (const zone of input.slice(0, 100)) {
    const name = cleanText(zone && zone.name, 80);
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    zones.push({ name, fee_cents: cleanMoneyCents(zone.fee_cents) });
  }
  return zones;
}

function getSettings() {
  const row = db.prepare('SELECT store_name, whatsapp, delivery_fee_cents, delivery_zones, pix_key, open_time, close_time, closed_days, status_mode FROM settings WHERE id = 1').get();
  let zones = [];
  try { zones = cleanDeliveryZones(JSON.parse(row.delivery_zones || '[]')); } catch { zones = []; }
  return { ...row, delivery_zones: zones };
}

function isStoreOpen() {
  const st = getSettings();
  if (st.status_mode === 'aberto') return true;
  if (st.status_mode === 'fechado') return false;
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Fortaleza',
    weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date());
  const get = (t) => parts.find((x) => x.type === t)?.value;
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
  const closed = String(st.closed_days || '').split(',').filter(Boolean).map(Number);
  if (closed.includes(day)) return false;
  const now = `${get('hour')}:${get('minute')}`;
  return now >= (st.open_time || '18:00') && now < (st.close_time || '23:30');
}

function getItems() {
  return db.prepare(`
    SELECT id, name, description, price_cents, category, image_url, available, sort_order
    FROM items ORDER BY category COLLATE NOCASE, sort_order, name COLLATE NOCASE
  `).all().map((item) => ({ ...item, available: Boolean(item.available) }));
}


function parseOrderItems(input) {
  if (!Array.isArray(input) || !input.length) {
    throw Object.assign(new Error('Adicione pelo menos um item ao pedido.'), { status: 400 });
  }
  const lines = [];
  for (const entry of input.slice(0, 100)) {
    const item = db.prepare('SELECT id, name, price_cents FROM items WHERE id = ?').get(Number(entry.item_id));
    const qty = Math.trunc(Number(entry.qty));
    if (!item || !Number.isFinite(qty) || qty < 1 || qty > 99) {
      throw Object.assign(new Error('Item do pedido inválido.'), { status: 400 });
    }
    lines.push({ item_id: item.id, name: item.name, price_cents: item.price_cents, qty });
  }
  return lines;
}

function orderTotal(lines) {
  return lines.reduce((sum, line) => sum + line.price_cents * line.qty, 0);
}

function serializeOrder(row) {
  let lines = [];
  try { lines = JSON.parse(row.items || '[]'); } catch { lines = []; }
  return { ...row, items: lines };
}

function getOperations() {
  const tables = db.prepare('SELECT id, number FROM dining_tables ORDER BY number').all();
  const openOrders = db.prepare(
    "SELECT * FROM orders WHERE status IN ('novo', 'preparando', 'pronta') ORDER BY created_at"
  ).all().map(serializeOrder);
  const today = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const closedToday = db.prepare(
    "SELECT * FROM orders WHERE status = 'fechada' AND date(closed_at, '-3 hours') = date(?) ORDER BY closed_at DESC"
  ).all(today).map(serializeOrder);
  const movements = db.prepare(
    "SELECT * FROM cash_movements WHERE date(created_at, '-3 hours') = date(?) ORDER BY created_at DESC"
  ).all(today);
  const byPayment = {};
  for (const order of closedToday) {
    const method = order.payment_method || 'Não informado';
    byPayment[method] = (byPayment[method] || 0) + order.total_cents;
  }
  const salesCents = closedToday.reduce((sum, order) => sum + order.total_cents, 0);
  const entriesCents = movements.filter((m) => m.type === 'entrada').reduce((sum, m) => sum + m.amount_cents, 0);
  const exitsCents = movements.filter((m) => m.type === 'saida').reduce((sum, m) => sum + m.amount_cents, 0);
  const historyRows = db.prepare(`
    SELECT date(closed_at, '-3 hours') AS day, COUNT(*) AS orders, SUM(total_cents) AS sales_cents
    FROM orders WHERE status = 'fechada' AND closed_at IS NOT NULL
    GROUP BY day ORDER BY day DESC LIMIT 31
  `).all();
  const movementRows = db.prepare(`
    SELECT date(created_at, '-3 hours') AS day,
      SUM(CASE WHEN type = 'entrada' THEN amount_cents ELSE 0 END) AS entries_cents,
      SUM(CASE WHEN type = 'saida' THEN amount_cents ELSE 0 END) AS exits_cents
    FROM cash_movements GROUP BY day
  `).all();
  const movementsByDay = Object.fromEntries(movementRows.map((row) => [row.day, row]));
  const history = historyRows.map((row) => {
    const movement = movementsByDay[row.day] || { entries_cents: 0, exits_cents: 0 };
    return {
      day: row.day,
      orders: row.orders,
      sales_cents: row.sales_cents || 0,
      entries_cents: movement.entries_cents || 0,
      exits_cents: movement.exits_cents || 0,
      balance_cents: (row.sales_cents || 0) + (movement.entries_cents || 0) - (movement.exits_cents || 0),
    };
  });
  const monthPrefix = today.slice(0, 7);
  const month = history.filter((row) => row.day.startsWith(monthPrefix));
  return {
    history,
    month: {
      sales_cents: month.reduce((sum, row) => sum + row.sales_cents, 0),
      orders: month.reduce((sum, row) => sum + row.orders, 0),
      balance_cents: month.reduce((sum, row) => sum + row.balance_cents, 0),
    },
    tables,
    open_orders: openOrders,
    closed_today: closedToday,
    movements,
    cash: {
      sales_cents: salesCents,
      entries_cents: entriesCents,
      exits_cents: exitsCents,
      balance_cents: salesCents + entriesCents - exitsCents,
      open_cents: openOrders.reduce((sum, order) => sum + order.total_cents, 0),
      by_payment: byPayment,
    },
  };
}

function sign(value) {
  return crypto.createHmac('sha256', SESSION_SECRET).update(value).digest('base64url');
}

function makeSessionCookie(req) {
  const expires = String(Date.now() + 7 * 24 * 60 * 60 * 1000);
  const token = `${expires}.${sign(expires)}`;
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  return `admin_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${7 * 24 * 60 * 60}${secure}`;
}

function isAdmin(req) {
  if (!ADMIN_PASSWORD || !SESSION_SECRET) return false;
  const cookie = String(req.headers.cookie || '');
  const match = cookie.match(/(?:^|;\s*)admin_session=([^;]+)/);
  if (!match) return false;
  try {
    const [expires, signature] = decodeURIComponent(match[1]).split('.');
    if (!expires || !signature || Number(expires) < Date.now()) return false;
    const expected = sign(expires);
    return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
  } catch {
    return false;
  }
}

function requireAdmin(req, res) {
  if (isAdmin(req)) return true;
  sendJson(res, 401, { error: 'Faça login para gerenciar o cardápio.' });
  return false;
}

function validateItem(input) {
  const name = cleanText(input.name, 120);
  if (!name) throw Object.assign(new Error('Informe o nome do item.'), { status: 400 });
  const imageUrl = cleanText(input.image_url, 1000);
  if (imageUrl && !/^https?:\/\//i.test(imageUrl)) {
    throw Object.assign(new Error('A foto deve ser um link começando com http:// ou https://'), { status: 400 });
  }
  return {
    name,
    description: cleanText(input.description, 600),
    price_cents: cleanMoneyCents(input.price_cents),
    category: cleanText(input.category, 80) || 'Cardápio',
    image_url: imageUrl,
    available: input.available === false ? 0 : 1,
    sort_order: Number.isFinite(Number(input.sort_order)) ? Math.trunc(Number(input.sort_order)) : 0,
  };
}

async function handleApi(req, res, url) {
  if (req.method === 'GET' && url.pathname === '/health') {
    return sendJson(res, 200, { ok: true });
  }
  if (req.method === 'POST' && url.pathname === '/api/customers') {
    const body = await readJson(req);
    const name = cleanText(body.name, 120);
    let phone = String(body.phone || '').replace(/\D/g, '');
    if ((phone.length === 12 || phone.length === 13) && phone.startsWith('55')) phone = phone.slice(2);
    if (!name) return sendJson(res, 400, { error: 'Informe seu nome.' });
    if (phone.length < 10 || phone.length > 11) return sendJson(res, 400, { error: 'Informe um celular válido com DDD.' });
    db.prepare(`INSERT INTO customers (name, phone) VALUES (?, ?)
      ON CONFLICT(phone) DO UPDATE SET name = excluded.name`).run(name, phone);
    const customer = db.prepare('SELECT name, phone, coupon_used FROM customers WHERE phone = ?').get(phone);
    return sendJson(res, 200, { ok: true, name: customer.name, phone: customer.phone,
      coupon: 'BEMVINDO10', coupon_available: !customer.coupon_used });
  }
  if (req.method === 'POST' && url.pathname === '/api/orders') {
    if (!isStoreOpen()) return sendJson(res, 403, { error: 'A loja está fechada agora. Volte no horário de funcionamento.' });
    const body = await readJson(req);
    const lines = parseOrderItems(body.items);
    const deliveryFee = cleanMoneyCents(body.delivery_fee_cents);
    const subtotal = orderTotal(lines);
    let phone = String(body.customer_phone || '').replace(/\D/g, '');
    if ((phone.length === 12 || phone.length === 13) && phone.startsWith('55')) phone = phone.slice(2);
    let discount = 0;
    if (String(body.coupon || '').toUpperCase() === 'BEMVINDO10' && phone) {
      const customer = db.prepare('SELECT coupon_used FROM customers WHERE phone = ?').get(phone);
      if (customer && !customer.coupon_used) {
        discount = Math.round(subtotal * 0.10);
        db.prepare('UPDATE customers SET coupon_used = 1 WHERE phone = ?').run(phone);
      }
    }
    const result = db.prepare(`
      INSERT INTO orders (table_number, customer_name, items, total_cents, status, notes, source, delivery_fee_cents, payment_method, discount_cents, customer_phone)
      VALUES (NULL, ?, ?, ?, 'novo', ?, 'whatsapp', ?, ?, ?, ?)
    `).run(cleanText(body.customer_name, 120), JSON.stringify(lines),
      subtotal - discount + deliveryFee, cleanText(body.notes, 500), deliveryFee,
      cleanText(body.payment_method, 40), discount, phone);
    return sendJson(res, 201, { ok: true, order_id: Number(result.lastInsertRowid), discount_cents: discount });
  }
  if (req.method === 'GET' && url.pathname === '/api/menu') {
    return sendJson(res, 200, { settings: getSettings(), items: getItems() });
  }
  if (req.method === 'GET' && url.pathname === '/api/admin/me') {
    return sendJson(res, 200, { admin: isAdmin(req), configured: Boolean(ADMIN_PASSWORD) });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/login') {
    if (!ADMIN_PASSWORD) {
      return sendJson(res, 503, { error: 'Configure a variável ADMIN_PASSWORD no servidor antes de entrar.' });
    }
    const body = await readJson(req);
    const given = Buffer.from(String(body.password || ''));
    const expected = Buffer.from(ADMIN_PASSWORD);
    const ok = given.length === expected.length && crypto.timingSafeEqual(given, expected);
    if (!ok) return sendJson(res, 401, { error: 'Senha incorreta.' });
    res.setHeader('Set-Cookie', makeSessionCookie(req));
    return sendJson(res, 200, { ok: true });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/logout') {
    res.setHeader('Set-Cookie', 'admin_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
    return sendJson(res, 200, { ok: true });
  }

  if (url.pathname.startsWith('/api/admin/')) {
    if (!requireAdmin(req, res)) return;

    if (req.method === 'PUT' && url.pathname === '/api/admin/settings') {
      const body = await readJson(req);
      const whatsapp = cleanText(body.whatsapp, 30).replace(/\D/g, '');
      if (whatsapp && (whatsapp.length < 10 || whatsapp.length > 15)) {
        return sendJson(res, 400, { error: 'Informe o WhatsApp com DDD, só números.' });
      }
      db.prepare(`
        UPDATE settings SET store_name = ?, whatsapp = ?, delivery_fee_cents = ?, delivery_zones = ?, pix_key = ?,
          open_time = ?, close_time = ?, closed_days = ?, status_mode = ? WHERE id = 1
      `).run(
        cleanText(body.store_name, 120) || 'Meu Cardápio',
        whatsapp,
        cleanMoneyCents(body.delivery_fee_cents),
        JSON.stringify(cleanDeliveryZones(body.delivery_zones)),
        cleanText(body.pix_key, 200),
        /^\d{2}:\d{2}$/.test(body.open_time || '') ? body.open_time : '18:00',
        /^\d{2}:\d{2}$/.test(body.close_time || '') ? body.close_time : '23:30',
        String(body.closed_days ?? '2').split(',').map((d) => d.trim()).filter((d) => /^[0-6]$/.test(d)).join(','),
        ['auto', 'aberto', 'fechado'].includes(body.status_mode) ? body.status_mode : 'auto',
      );
      return sendJson(res, 200, { settings: getSettings() });
    }

    if (req.method === 'POST' && url.pathname === '/api/admin/items') {
      const item = validateItem(await readJson(req));
      const result = db.prepare(`
        INSERT INTO items (name, description, price_cents, category, image_url, available, sort_order)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(item.name, item.description, item.price_cents, item.category, item.image_url, item.available, item.sort_order);
      return sendJson(res, 201, { id: Number(result.lastInsertRowid), items: getItems() });
    }

    if (req.method === 'GET' && url.pathname === '/api/admin/operations') {
      return sendJson(res, 200, getOperations());
    }

    if (req.method === 'POST' && url.pathname === '/api/admin/tables') {
      const body = await readJson(req);
      const number = Math.trunc(Number(body.number));
      if (!Number.isFinite(number) || number < 1 || number > 999) {
        return sendJson(res, 400, { error: 'Informe o número da mesa.' });
      }
      db.prepare('INSERT OR IGNORE INTO dining_tables (number) VALUES (?)').run(number);
      return sendJson(res, 201, getOperations());
    }

    const tableMatch = url.pathname.match(/^\/api\/admin\/tables\/(\d+)$/);
    if (tableMatch && req.method === 'DELETE') {
      const table = db.prepare('SELECT number FROM dining_tables WHERE id = ?').get(Number(tableMatch[1]));
      if (table) {
        const open = db.prepare(
          "SELECT COUNT(*) AS total FROM orders WHERE table_number = ? AND status IN ('novo', 'preparando', 'pronta')"
        ).get(table.number).total;
        if (open) return sendJson(res, 400, { error: 'Feche a conta da mesa antes de removê-la.' });
        db.prepare('DELETE FROM dining_tables WHERE id = ?').run(Number(tableMatch[1]));
      }
      return sendJson(res, 200, getOperations());
    }

    if (req.method === 'POST' && url.pathname === '/api/admin/orders') {
      const body = await readJson(req);
      const tableNumber = body.table_number == null ? null : Math.trunc(Number(body.table_number));
      if (tableNumber !== null && (!Number.isFinite(tableNumber) || tableNumber < 1)) {
        return sendJson(res, 400, { error: 'Mesa inválida.' });
      }
      const lines = parseOrderItems(body.items);
      const source = ['mesa', 'whatsapp', 'balcao'].includes(body.source) ? body.source : 'mesa';
      const deliveryFee = cleanMoneyCents(body.delivery_fee_cents);
      const closed = body.status === 'fechada';
      const payment = cleanText(body.payment_method, 40);
      if (closed && !payment) {
        return sendJson(res, 400, { error: 'Informe a forma de pagamento da venda.' });
      }
      const result = db.prepare(`
        INSERT INTO orders (table_number, customer_name, items, total_cents, status, notes, source, delivery_fee_cents, payment_method, closed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ? THEN CURRENT_TIMESTAMP ELSE NULL END)
      `).run(tableNumber, cleanText(body.customer_name, 120), JSON.stringify(lines),
        orderTotal(lines) + deliveryFee, closed ? 'fechada' : 'preparando',
        cleanText(body.notes, 300), source, deliveryFee, payment, closed ? 1 : 0);
      const order = serializeOrder(db.prepare('SELECT * FROM orders WHERE id = ?').get(Number(result.lastInsertRowid)));
      return sendJson(res, 201, { order, ...getOperations() });
    }

    const orderItemsMatch = url.pathname.match(/^\/api\/admin\/orders\/(\d+)\/items$/);
    if (orderItemsMatch && req.method === 'POST') {
      const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(Number(orderItemsMatch[1]));
      if (!order || !['novo', 'preparando', 'pronta'].includes(order.status)) {
        return sendJson(res, 400, { error: 'Pedido não está aberto.' });
      }
      const body = await readJson(req);
      const added = parseOrderItems(body.items);
      const current = serializeOrder(order).items;
      for (const line of added) {
        const existing = current.find((candidate) => candidate.item_id === line.item_id);
        if (existing) existing.qty += line.qty; else current.push(line);
      }
      db.prepare("UPDATE orders SET items = ?, total_cents = ?, status = 'preparando', updated_at = CURRENT_TIMESTAMP WHERE id = ?")
        .run(JSON.stringify(current), orderTotal(current), order.id);
      const updated = serializeOrder(db.prepare('SELECT * FROM orders WHERE id = ?').get(order.id));
      return sendJson(res, 200, { order: updated, ...getOperations() });
    }

    const orderMatch = url.pathname.match(/^\/api\/admin\/orders\/(\d+)$/);
    if (orderMatch && req.method === 'PUT') {
      const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(Number(orderMatch[1]));
      if (!order) return sendJson(res, 404, { error: 'Pedido não encontrado.' });
      const body = await readJson(req);
      const status = cleanText(body.status, 30);
      if (!['novo', 'preparando', 'pronta', 'fechada', 'cancelada'].includes(status)) {
        return sendJson(res, 400, { error: 'Status inválido.' });
      }
      const payment = cleanText(body.payment_method, 40) || order.payment_method;
      if (status === 'fechada' && !payment) {
        return sendJson(res, 400, { error: 'Informe a forma de pagamento para fechar a conta.' });
      }
      db.prepare(`
        UPDATE orders SET status = ?, payment_method = ?, updated_at = CURRENT_TIMESTAMP,
          closed_at = CASE WHEN ? = 'fechada' THEN CURRENT_TIMESTAMP ELSE closed_at END
        WHERE id = ?
      `).run(status, payment, status, order.id);
      if (status === 'cancelada' && order.discount_cents > 0 && order.customer_phone) {
        db.prepare('UPDATE customers SET coupon_used = 0 WHERE phone = ?').run(order.customer_phone);
      }
      const updated = serializeOrder(db.prepare('SELECT * FROM orders WHERE id = ?').get(order.id));
      return sendJson(res, 200, { order: updated, ...getOperations() });
    }

    if (req.method === 'POST' && url.pathname === '/api/admin/cash') {
      const body = await readJson(req);
      const type = body.type === 'saida' ? 'saida' : 'entrada';
      const amount = cleanMoneyCents(body.amount_cents);
      if (!amount) return sendJson(res, 400, { error: 'Informe o valor da movimentação.' });
      db.prepare('INSERT INTO cash_movements (type, description, amount_cents) VALUES (?, ?, ?)')
        .run(type, cleanText(body.description, 200), amount);
      return sendJson(res, 201, getOperations());
    }

    if (req.method === 'DELETE' && url.pathname === '/api/admin/cash/today') {
      const today = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
      db.prepare("DELETE FROM orders WHERE status = 'fechada' AND date(closed_at, '-3 hours') = date(?)").run(today);
      db.prepare("DELETE FROM cash_movements WHERE date(created_at, '-3 hours') = date(?)").run(today);
      return sendJson(res, 200, getOperations());
    }

    const cashMatch = url.pathname.match(/^\/api\/admin\/cash\/(\d+)$/);
    if (cashMatch && req.method === 'DELETE') {
      db.prepare('DELETE FROM cash_movements WHERE id = ?').run(Number(cashMatch[1]));
      return sendJson(res, 200, getOperations());
    }

    const itemMatch = url.pathname.match(/^\/api\/admin\/items\/(\d+)$/);
    if (itemMatch && req.method === 'PUT') {
      const item = validateItem(await readJson(req));
      const result = db.prepare(`
        UPDATE items SET name = ?, description = ?, price_cents = ?, category = ?, image_url = ?,
          available = ?, sort_order = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?
      `).run(item.name, item.description, item.price_cents, item.category, item.image_url, item.available, item.sort_order, Number(itemMatch[1]));
      if (!result.changes) return sendJson(res, 404, { error: 'Item não encontrado.' });
      return sendJson(res, 200, { items: getItems() });
    }
    if (itemMatch && req.method === 'DELETE') {
      const result = db.prepare('DELETE FROM items WHERE id = ?').run(Number(itemMatch[1]));
      if (!result.changes) return sendJson(res, 404, { error: 'Item não encontrado.' });
      return sendJson(res, 200, { items: getItems() });
    }
  }

  return sendJson(res, 404, { error: 'Rota não encontrada.' });
}

const INDEX_HTML = `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Cardápio online</title>
  <meta name="description" content="Cardápio online com pedido pelo WhatsApp">
  <link rel="stylesheet" href="/styles.css?v=40">
</head>
<body>
  <div id="app"></div>
  <script src="/app.js?v=40"></script>
</body>
</html>`;

function serveStatic(req, res, url) {
  if (url.pathname === '/') {
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
    });
    return res.end(INDEX_HTML);
  }
  const requested = decodeURIComponent(url.pathname);
  const filePath = path.normalize(path.join(PUBLIC_DIR, requested));
  if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Página não encontrada.');
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  });
  fs.createReadStream(filePath).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/') || url.pathname === '/health') {
      await handleApi(req, res, url);
    } else if (req.method === 'GET') {
      serveStatic(req, res, url);
    } else {
      sendJson(res, 405, { error: 'Método não permitido.' });
    }
  } catch (error) {
    console.error(error);
    if (!res.headersSent) sendJson(res, error.status || 500, { error: error.message || 'Erro no servidor.' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Cardápio online rodando em http://${HOST}:${PORT}`);
  console.log(`Banco de dados: ${DATABASE_PATH}`);
  if (!ADMIN_PASSWORD) console.warn('AVISO: defina ADMIN_PASSWORD para liberar a área Gerenciar.');
});
