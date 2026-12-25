"use strict";

const fs = require("node:fs");
const path = require("node:path");

function readJsonArray(filePath) {
  try {
    const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function readJsonObject(filePath) {
  try {
    const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return data && typeof data === "object" && !Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}

function mapProductRow(row) {
  return {
    id: Number(row.id),
    name: row.name,
    mmName: row.mm_name || "",
    category: row.category || "skincare",
    concern: row.concern || "hydration",
    actives: row.actives || "",
    price: Number(row.price) || 0,
    stock: Number(row.stock) || 0,
    rating: row.rating !== null && row.rating !== undefined ? Number(row.rating) : 4.8,
    tag: row.tag || "",
    image: row.image || "",
    studio: row.studio || row.image || "",
    description: row.description || ""
  };
}

function mapOrderRow(row) {
  let recipient = null;
  let items = [];
  try { recipient = row.recipient_json ? JSON.parse(row.recipient_json) : null; } catch { }
  try { items = row.items_json ? JSON.parse(row.items_json) : []; } catch { }
  const out = {
    id: row.id,
    createdAt: row.created_at,
    status: row.status,
    orderType: row.order_type || "self",
    customerName: row.customer_name,
    phone: row.phone,
    address: row.address,
    payment: row.payment,
    deliveryFee: Number(row.delivery_fee) || 0,
    subtotal: Number(row.subtotal) || 0,
    total: Number(row.total) || 0,
    items
  };
  if (recipient) out.recipient = recipient;
  if (row.note) out.note = row.note;
  if (row.wallet_account_name) out.walletAccountName = row.wallet_account_name;
  if (row.wallet_phone) out.walletPhone = row.wallet_phone;
  if (row.has_slip !== null && row.has_slip !== undefined) out.hasSlip = Boolean(row.has_slip);
  return out;
}

function createSqliteAdapter(dbPath) {
  const { DatabaseSync } = require("node:sqlite");
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const sqlite = new DatabaseSync(dbPath);
  sqlite.exec("PRAGMA journal_mode = WAL;");
  sqlite.exec("PRAGMA busy_timeout = 5000;");
  sqlite.exec("PRAGMA foreign_keys = ON;");

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      mm_name TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT 'skincare',
      concern TEXT NOT NULL DEFAULT 'hydration',
      actives TEXT NOT NULL DEFAULT '',
      price INTEGER NOT NULL DEFAULT 0,
      stock INTEGER NOT NULL DEFAULT 0,
      rating REAL NOT NULL DEFAULT 4.8,
      tag TEXT NOT NULL DEFAULT '',
      image TEXT NOT NULL DEFAULT '',
      studio TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      status TEXT NOT NULL,
      order_type TEXT NOT NULL DEFAULT 'self',
      customer_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      address TEXT NOT NULL,
      recipient_json TEXT,
      note TEXT NOT NULL DEFAULT '',
      payment TEXT NOT NULL,
      wallet_account_name TEXT NOT NULL DEFAULT '',
      wallet_phone TEXT NOT NULL DEFAULT '',
      has_slip INTEGER NOT NULL DEFAULT 0,
      delivery_fee INTEGER NOT NULL DEFAULT 0,
      subtotal INTEGER NOT NULL DEFAULT 0,
      total INTEGER NOT NULL DEFAULT 0,
      items_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS admin_auth (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      salt TEXT NOT NULL,
      hash TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  function runTx(fn) {
    sqlite.exec("BEGIN IMMEDIATE");
    try {
      const res = fn();
      sqlite.exec("COMMIT");
      return res;
    } catch (err) {
      try { sqlite.exec("ROLLBACK"); } catch { }
      throw err;
    }
  }

  return {
    mode: "sqlite",
    location: dbPath,
    async seedIfEmpty({ productsPaths, ordersPaths, adminAuthPath }) {
      const pCount = sqlite.prepare("SELECT COUNT(*) AS c FROM products").get().c;
      if (pCount === 0) {
        const list = productsPaths.map(readJsonArray).find(a => a.length > 0) || [];
        const ins = sqlite.prepare(`
          INSERT INTO products (id, name, mm_name, category, concern, actives, price, stock, rating, tag, image, studio, description)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        runTx(() => {
          for (const p of list) {
            ins.run(
              Number(p.id), String(p.name || ""), String(p.mmName || ""), String(p.category || "skincare"),
              String(p.concern || "hydration"), String(p.actives || ""), Math.round(Number(p.price) || 0),
              Math.round(Number(p.stock) || 0), Number(p.rating ?? 4.8), String(p.tag || ""),
              String(p.image || ""), String(p.studio || p.image || ""), String(p.description || "")
            );
          }
        });
        if (list.length) console.log(`[db:sqlite] Seeded ${list.length} products (initial setup).`);
      }

      const oCount = sqlite.prepare("SELECT COUNT(*) AS c FROM orders").get().c;
      if (oCount === 0) {
        const list = ordersPaths.map(readJsonArray).find(a => a.length > 0) || [];
        const ins = sqlite.prepare(`
          INSERT INTO orders (id, created_at, status, order_type, customer_name, phone, address, recipient_json, note, payment, wallet_account_name, wallet_phone, has_slip, delivery_fee, subtotal, total, items_json)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        runTx(() => {
          for (const o of list) {
            const sub = Number(o.subtotal ?? o.total ?? 0);
            const deliv = Number(o.deliveryFee ?? 0);
            ins.run(
              String(o.id), String(o.createdAt || new Date().toISOString()), String(o.status || "Pending"),
              String(o.orderType || "self"), String(o.customerName || ""), String(o.phone || ""),
              String(o.address || ""), o.recipient ? JSON.stringify(o.recipient) : null, String(o.note || ""),
              String(o.payment || "COD"), String(o.walletAccountName || ""), String(o.walletPhone || ""),
              o.hasSlip ? 1 : 0, deliv, sub, Number(o.total ?? (sub + deliv)), JSON.stringify(o.items || [])
            );
          }
        });
        if (list.length) console.log(`[db:sqlite] Seeded ${list.length} orders (initial setup).`);
      }

      const aCount = sqlite.prepare("SELECT COUNT(*) AS c FROM admin_auth").get().c;
      if (aCount === 0 && adminAuthPath) {
        const auth = readJsonObject(adminAuthPath);
        if (auth && typeof auth.salt === "string" && typeof auth.hash === "string") {
          sqlite.prepare("INSERT INTO admin_auth (id, salt, hash, updated_at) VALUES (1, ?, ?, ?)").run(
            auth.salt, auth.hash, String(auth.updatedAt || new Date().toISOString())
          );
          console.log("[db:sqlite] Migrated admin_auth from legacy file.");
        }
      }
    },
    async getProducts() {
      return sqlite.prepare("SELECT * FROM products ORDER BY id ASC").all().map(mapProductRow);
    },
    async createProduct(buildProduct) {
      return runTx(() => {
        const existing = sqlite.prepare("SELECT * FROM products ORDER BY id ASC").all().map(mapProductRow);
        const p = buildProduct(existing);
        sqlite.prepare(`
          INSERT INTO products (id, name, mm_name, category, concern, actives, price, stock, rating, tag, image, studio, description)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          p.id, p.name, p.mmName, p.category, p.concern, p.actives,
          p.price, p.stock, p.rating, p.tag, p.image, p.studio, p.description
        );
        const products = sqlite.prepare("SELECT * FROM products ORDER BY id ASC").all().map(mapProductRow);
        return { product: p, products };
      });
    },
    async updateProducts(updates, applyFn) {
      return runTx(() => {
        const rows = sqlite.prepare("SELECT * FROM products ORDER BY id ASC").all().map(mapProductRow);
        const applied = applyFn(rows, updates);
        const stmt = sqlite.prepare(`
          UPDATE products SET name = ?, mm_name = ?, price = ?, stock = ?, image = ?, studio = ? WHERE id = ?
        `);
        for (const p of rows) {
          stmt.run(p.name, p.mmName, p.price, p.stock, p.image, p.studio, p.id);
        }
        return { products: rows, applied };
      });
    },
    async getOrders() {
      return sqlite.prepare("SELECT * FROM orders ORDER BY created_at DESC LIMIT 500").all().map(mapOrderRow);
    },
    async createOrderAtomic(validateAndBuildFn) {
      return runTx(() => {
        const products = sqlite.prepare("SELECT * FROM products ORDER BY id ASC").all().map(mapProductRow);
        const saved = validateAndBuildFn(products);
        const upd = sqlite.prepare("UPDATE products SET stock = ? WHERE id = ?");
        for (const item of saved.items) {
          const p = products.find(x => x.id === item.id);
          if (p) upd.run(p.stock, p.id);
        }
        sqlite.prepare(`
          INSERT INTO orders (id, created_at, status, order_type, customer_name, phone, address, recipient_json, note, payment, wallet_account_name, wallet_phone, has_slip, delivery_fee, subtotal, total, items_json)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          saved.id, saved.createdAt, saved.status, saved.orderType, saved.customerName, saved.phone, saved.address,
          saved.recipient ? JSON.stringify(saved.recipient) : null, saved.note || "", saved.payment,
          saved.walletAccountName || "", saved.walletPhone || "", saved.hasSlip ? 1 : 0,
          saved.deliveryFee, saved.subtotal, saved.total, JSON.stringify(saved.items)
        );
        return { saved, products };
      });
    },
    async updateOrderStatus(id, status) {
      const info = sqlite.prepare("UPDATE orders SET status = ? WHERE id = ?").run(status, id);
      if (!info.changes) return null;
      const row = sqlite.prepare("SELECT * FROM orders WHERE id = ?").get(id);
      return row ? mapOrderRow(row) : null;
    },
    async getAdminAuth() {
      const row = sqlite.prepare("SELECT salt, hash, updated_at FROM admin_auth WHERE id = 1").get();
      if (!row) return null;
      return { salt: row.salt, hash: row.hash, updatedAt: row.updated_at };
    },
    async setAdminAuth(auth) {
      sqlite.prepare(`
        INSERT INTO admin_auth (id, salt, hash, updated_at) VALUES (1, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET salt = excluded.salt, hash = excluded.hash, updated_at = excluded.updated_at
      `).run(auth.salt, auth.hash, auth.updatedAt);
    },
    close() {
      try { sqlite.close(); } catch { }
    }
  };
}

function createPostgresAdapter(connectionString) {
  const { Pool } = require("pg");
  const isLocal = /localhost|127\.0\.0\.1/i.test(connectionString);
  const ssl = process.env.PGSSLMODE === "disable" || isLocal ? false : { rejectUnauthorized: false };
  const pool = new Pool({ connectionString, ssl, max: 10 });

  async function withTx(fn) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const res = await fn(client);
      await client.query("COMMIT");
      return res;
    } catch (err) {
      try { await client.query("ROLLBACK"); } catch { }
      throw err;
    } finally {
      client.release();
    }
  }

  return {
    mode: "postgres",
    location: "DATABASE_URL",
    async seedIfEmpty({ productsPaths, ordersPaths, adminAuthPath }) {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS products (
          id INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          mm_name TEXT NOT NULL DEFAULT '',
          category TEXT NOT NULL DEFAULT 'skincare',
          concern TEXT NOT NULL DEFAULT 'hydration',
          actives TEXT NOT NULL DEFAULT '',
          price INTEGER NOT NULL DEFAULT 0,
          stock INTEGER NOT NULL DEFAULT 0,
          rating REAL NOT NULL DEFAULT 4.8,
          tag TEXT NOT NULL DEFAULT '',
          image TEXT NOT NULL DEFAULT '',
          studio TEXT NOT NULL DEFAULT '',
          description TEXT NOT NULL DEFAULT ''
        );
        CREATE TABLE IF NOT EXISTS orders (
          id TEXT PRIMARY KEY,
          created_at TEXT NOT NULL,
          status TEXT NOT NULL,
          order_type TEXT NOT NULL DEFAULT 'self',
          customer_name TEXT NOT NULL,
          phone TEXT NOT NULL,
          address TEXT NOT NULL,
          recipient_json TEXT,
          note TEXT NOT NULL DEFAULT '',
          payment TEXT NOT NULL,
          wallet_account_name TEXT NOT NULL DEFAULT '',
          wallet_phone TEXT NOT NULL DEFAULT '',
          has_slip BOOLEAN NOT NULL DEFAULT FALSE,
          delivery_fee INTEGER NOT NULL DEFAULT 0,
          subtotal INTEGER NOT NULL DEFAULT 0,
          total INTEGER NOT NULL DEFAULT 0,
          items_json TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS admin_auth (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          salt TEXT NOT NULL,
          hash TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);

      const pRes = await pool.query("SELECT COUNT(*)::int AS c FROM products");
      if (pRes.rows[0].c === 0) {
        const list = productsPaths.map(readJsonArray).find(a => a.length > 0) || [];
        await withTx(async (client) => {
          for (const p of list) {
            await client.query(`
              INSERT INTO products (id, name, mm_name, category, concern, actives, price, stock, rating, tag, image, studio, description)
              VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
              ON CONFLICT (id) DO NOTHING
            `, [
              Number(p.id), String(p.name || ""), String(p.mmName || ""), String(p.category || "skincare"),
              String(p.concern || "hydration"), String(p.actives || ""), Math.round(Number(p.price) || 0),
              Math.round(Number(p.stock) || 0), Number(p.rating ?? 4.8), String(p.tag || ""),
              String(p.image || ""), String(p.studio || p.image || ""), String(p.description || "")
            ]);
          }
        });
        if (list.length) console.log(`[db:postgres] Seeded ${list.length} products (initial setup).`);
      }

      const oRes = await pool.query("SELECT COUNT(*)::int AS c FROM orders");
      if (oRes.rows[0].c === 0) {
        const list = ordersPaths.map(readJsonArray).find(a => a.length > 0) || [];
        await withTx(async (client) => {
          for (const o of list) {
            const sub = Number(o.subtotal ?? o.total ?? 0);
            const deliv = Number(o.deliveryFee ?? 0);
            await client.query(`
              INSERT INTO orders (id, created_at, status, order_type, customer_name, phone, address, recipient_json, note, payment, wallet_account_name, wallet_phone, has_slip, delivery_fee, subtotal, total, items_json)
              VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
              ON CONFLICT (id) DO NOTHING
            `, [
              String(o.id), String(o.createdAt || new Date().toISOString()), String(o.status || "Pending"),
              String(o.orderType || "self"), String(o.customerName || ""), String(o.phone || ""),
              String(o.address || ""), o.recipient ? JSON.stringify(o.recipient) : null, String(o.note || ""),
              String(o.payment || "COD"), String(o.walletAccountName || ""), String(o.walletPhone || ""),
              Boolean(o.hasSlip), deliv, sub, Number(o.total ?? (sub + deliv)), JSON.stringify(o.items || [])
            ]);
          }
        });
        if (list.length) console.log(`[db:postgres] Seeded ${list.length} orders (initial setup).`);
      }

      const aRes = await pool.query("SELECT COUNT(*)::int AS c FROM admin_auth");
      if (aRes.rows[0].c === 0 && adminAuthPath) {
        const auth = readJsonObject(adminAuthPath);
        if (auth && typeof auth.salt === "string" && typeof auth.hash === "string") {
          await pool.query(
            "INSERT INTO admin_auth (id, salt, hash, updated_at) VALUES (1, $1, $2, $3) ON CONFLICT (id) DO NOTHING",
            [auth.salt, auth.hash, String(auth.updatedAt || new Date().toISOString())]
          );
          console.log("[db:postgres] Migrated admin_auth from legacy file.");
        }
      }
    },
    async getProducts() {
      const res = await pool.query("SELECT * FROM products ORDER BY id ASC");
      return res.rows.map(mapProductRow);
    },
    async createProduct(buildProduct) {
      return withTx(async (client) => {
        const existingRes = await client.query("SELECT * FROM products ORDER BY id ASC FOR UPDATE");
        const existing = existingRes.rows.map(mapProductRow);
        const p = buildProduct(existing);
        await client.query(`
          INSERT INTO products (id, name, mm_name, category, concern, actives, price, stock, rating, tag, image, studio, description)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
        `, [p.id, p.name, p.mmName, p.category, p.concern, p.actives, p.price, p.stock, p.rating, p.tag, p.image, p.studio, p.description]);
        const nextRes = await client.query("SELECT * FROM products ORDER BY id ASC");
        return { product: p, products: nextRes.rows.map(mapProductRow) };
      });
    },
    async updateProducts(updates, applyFn) {
      return withTx(async (client) => {
        const res = await client.query("SELECT * FROM products ORDER BY id ASC FOR UPDATE");
        const rows = res.rows.map(mapProductRow);
        const applied = applyFn(rows, updates);
        for (const p of rows) {
          await client.query(
            "UPDATE products SET name=$1, mm_name=$2, price=$3, stock=$4, image=$5, studio=$6 WHERE id=$7",
            [p.name, p.mmName, p.price, p.stock, p.image, p.studio, p.id]
          );
        }
        return { products: rows, applied };
      });
    },
    async getOrders() {
      const res = await pool.query("SELECT * FROM orders ORDER BY created_at DESC LIMIT 500");
      return res.rows.map(mapOrderRow);
    },
    async createOrderAtomic(validateAndBuildFn) {
      return withTx(async (client) => {
        const res = await client.query("SELECT * FROM products ORDER BY id ASC FOR UPDATE");
        const products = res.rows.map(mapProductRow);
        const saved = validateAndBuildFn(products);
        for (const item of saved.items) {
          const p = products.find(x => x.id === item.id);
          if (p) await client.query("UPDATE products SET stock=$1 WHERE id=$2", [p.stock, p.id]);
        }
        await client.query(`
          INSERT INTO orders (id, created_at, status, order_type, customer_name, phone, address, recipient_json, note, payment, wallet_account_name, wallet_phone, has_slip, delivery_fee, subtotal, total, items_json)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
        `, [
          saved.id, saved.createdAt, saved.status, saved.orderType, saved.customerName, saved.phone, saved.address,
          saved.recipient ? JSON.stringify(saved.recipient) : null, saved.note || "", saved.payment,
          saved.walletAccountName || "", saved.walletPhone || "", Boolean(saved.hasSlip),
          saved.deliveryFee, saved.subtotal, saved.total, JSON.stringify(saved.items)
        ]);
        return { saved, products };
      });
    },
    async updateOrderStatus(id, status) {
      const res = await pool.query("UPDATE orders SET status = $1 WHERE id = $2 RETURNING *", [status, id]);
      return res.rows[0] ? mapOrderRow(res.rows[0]) : null;
    },
    async getAdminAuth() {
      const res = await pool.query("SELECT salt, hash, updated_at FROM admin_auth WHERE id = 1");
      if (!res.rows[0]) return null;
      return { salt: res.rows[0].salt, hash: res.rows[0].hash, updatedAt: res.rows[0].updated_at };
    },
    async setAdminAuth(auth) {
      await pool.query(`
        INSERT INTO admin_auth (id, salt, hash, updated_at) VALUES (1, $1, $2, $3)
        ON CONFLICT(id) DO UPDATE SET salt = EXCLUDED.salt, hash = EXCLUDED.hash, updated_at = EXCLUDED.updated_at
      `, [auth.salt, auth.hash, auth.updatedAt]);
    },
    async close() {
      await pool.end().catch(() => { });
    }
  };
}

function createDb({ dataDir, dbPath, databaseUrl }) {
  const url = String(databaseUrl || "").trim();
  if (url) return createPostgresAdapter(url);
  return createSqliteAdapter(dbPath || path.join(dataDir, "wah.db"));
}

module.exports = { createDb };
