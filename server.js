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
  INSERT OR IGNORE INTO settings (id) VALUES (1);
`);
// Migração para bancos criados antes das taxas por bairro.
const settingsColumns = db.prepare('PRAGMA table_info(settings)').all().map((c) => c.name);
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
  const row = db.prepare('SELECT store_name, whatsapp, delivery_fee_cents, delivery_zones, pix_key FROM settings WHERE id = 1').get();
  let zones = [];
  try { zones = cleanDeliveryZones(JSON.parse(row.delivery_zones || '[]')); } catch { zones = []; }
  return { ...row, delivery_zones: zones };
}

function getItems() {
  return db.prepare(`
    SELECT id, name, description, price_cents, category, image_url, available, sort_order
    FROM items ORDER BY category COLLATE NOCASE, sort_order, name COLLATE NOCASE
  `).all().map((item) => ({ ...item, available: Boolean(item.available) }));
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
        UPDATE settings SET store_name = ?, whatsapp = ?, delivery_fee_cents = ?, delivery_zones = ?, pix_key = ? WHERE id = 1
      `).run(
        cleanText(body.store_name, 120) || 'Meu Cardápio',
        whatsapp,
        cleanMoneyCents(body.delivery_fee_cents),
        JSON.stringify(cleanDeliveryZones(body.delivery_zones)),
        cleanText(body.pix_key, 200),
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
  <link rel="stylesheet" href="/styles.css?v=5">
</head>
<body>
  <div id="app"></div>
  <script src="/app.js?v=5"></script>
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
