"use strict";

const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { randomUUID, timingSafeEqual } = require("node:crypto");
const https = require("node:https");
const nodeCrypto = require("node:crypto");

const ROOT = path.resolve(__dirname, "..");

function loadEnvFile(filePath) {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const m = trimmed.match(/^([A-Z_][A-Z0-9_]*)\s*=\s*(.*)$/);
      if (!m) continue;
      const key = m[1];
      if (process.env[key] !== undefined && process.env[key] !== "") continue;
      let value = m[2] || "";
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      process.env[key] = value;
    }
  } catch {
    // no env file is fine (expected on Render)
  }
}

loadEnvFile(path.join(ROOT, ".env"));
loadEnvFile(path.join(__dirname, ".env"));

const { S3Client, PutObjectCommand } = require("@aws-sdk/client-s3");
const { createDb } = require("./db");

const PUBLIC_DIR = path.join(ROOT, "wash");
const ADMIN_DIR = path.join(ROOT, "admin");
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, "data"));
const PRODUCTS_PATH = path.join(DATA_DIR, "products.json");
const ORDERS_PATH = path.join(DATA_DIR, "orders.json");
const ADMIN_AUTH_PATH = path.join(DATA_DIR, "admin-auth.json");
const UPLOADS_DIR = path.join(DATA_DIR, "uploads");
const PRODUCTS_SEED_PATH = path.join(__dirname, "seed", "products.json");
const ORDERS_SEED_PATH = path.join(__dirname, "seed", "orders.json");
const IMAGE_DIR = path.join(PUBLIC_DIR, "img");
const DATABASE_URL = String(process.env.DATABASE_URL || "").trim();
const DB_PATH = process.env.DB_PATH ? path.resolve(process.env.DB_PATH) : path.join(DATA_DIR, "wah.db");
const db = createDb({ dataDir: DATA_DIR, dbPath: DB_PATH, databaseUrl: DATABASE_URL });
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const PORT_RAW = process.env.PORT || "3000";
const PORT_PARSED = Number.parseInt(PORT_RAW, 10);
const PORT = Number.isInteger(PORT_PARSED) && PORT_PARSED >= 1 && PORT_PARSED <= 65535 ? PORT_PARSED : 3000;
const HOST = process.env.HOST || "0.0.0.0";
const ADMIN_PASSCODE = String(process.env.ADMIN_PASSCODE || "");
const TELEGRAM_BOT_TOKEN = String(process.env.TELEGRAM_BOT_TOKEN || "").trim();
const TELEGRAM_CHAT_ID = String(process.env.TELEGRAM_CHAT_ID || "").trim();
const DEFAULT_R2_BASE_URL = "https://pub-4236f3a094e24f33bba7020e83fc89ee.r2.dev";
const R2_PUBLIC_BASE_URL = String(process.env.R2_PUBLIC_BASE_URL || DEFAULT_R2_BASE_URL).trim().replace(/\/+$/, "");
const R2_ACCOUNT_ID = String(process.env.R2_ACCOUNT_ID || "").trim();
const R2_ACCESS_KEY_ID = String(process.env.R2_ACCESS_KEY_ID || "").trim();
const R2_SECRET_ACCESS_KEY = String(process.env.R2_SECRET_ACCESS_KEY || "").trim();
const R2_BUCKET_NAME = String(process.env.R2_BUCKET_NAME || "kodex-wash-media").trim() || "kodex-wash-media";

let _r2Client = null;
function getR2Client() {
  if (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY) return null;
  if (!_r2Client) {
    _r2Client = new S3Client({
      region: "auto",
      endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId: R2_ACCESS_KEY_ID,
        secretAccessKey: R2_SECRET_ACCESS_KEY
      }
    });
  }
  return _r2Client;
}
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const TRUST_PROXY = process.env.TRUST_PROXY === "1";
const IS_PRODUCTION = process.env.NODE_ENV === "production";

if (!Number.isInteger(PORT_PARSED) || PORT_PARSED < 1 || PORT_PARSED > 65535) {
  console.error(`[config] Invalid PORT "${PORT_RAW}"; falling back to 3000.`);
}

const MIME_TYPES = new Map([
  [".css", "text/css; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".webp", "image/webp"],
  [".ico", "image/x-icon"]
]);

function securityHeaders(extra) {
  const base = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "SAMEORIGIN",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Cross-Origin-Resource-Policy": "same-origin",
    "X-Permitted-Cross-Domain-Policies": "none"
  };
  if (IS_PRODUCTION) {
    const cspNonce = nodeCrypto.randomBytes(8).toString("hex");
    base["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains; preload";
    base["Content-Security-Policy"] = [
      "default-src 'self'",
      `script-src 'self' 'nonce-${cspNonce}' https://cdn.tailwindcss.com https://cdn.jsdelivr.net https://unpkg.com/lucide@0.469.0/dist/umd/lucide.min.js`,
      `style-src 'self' 'nonce-${cspNonce}' https://fonts.googleapis.com https://cdn.jsdelivr.net`,
      "font-src 'self' https://fonts.gstatic.com data:",
      "img-src 'self' data: https: blob:",
      "connect-src 'self' https://cdn.jsdelivr.net",
      "object-src 'none'",
      "frame-ancestors 'self'",
      "base-uri 'self'",
      "form-action 'self'"
    ].join("; ");
  }
  return { ...base, ...(extra || {}) };
}

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, securityHeaders({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  }));
  res.end(body);
}

function generateSessionToken() {
  return nodeCrypto.randomBytes(32).toString("hex");
}

function parseCookies(req) {
  const header = req.headers.cookie;
  const map = new Map();
  if (typeof header !== "string" || !header) return map;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try {
      map.set(k, decodeURIComponent(v));
    } catch {
      map.set(k, v);
    }
  }
  return map;
}

function getClientIp(req) {
  if (TRUST_PROXY) {
    const fwd = req.headers["x-forwarded-for"];
    if (typeof fwd === "string" && fwd.trim()) return fwd.split(",")[0].trim().slice(0, 100);
  }
  return (req.socket && req.socket.remoteAddress) || "unknown";
}

const rateBuckets = new Map();
function rateLimit(req, res, { windowMs, max, key }) {
  const now = Date.now();
  const ip = getClientIp(req);
  const bucketKey = `${key}:${ip}`;
  let b = rateBuckets.get(bucketKey);
  if (!b || now > b.resetAt) b = { count: 0, resetAt: now + windowMs };
  b.count += 1;
  rateBuckets.set(bucketKey, b);
  if (rateBuckets.size > 5000) {
    for (const [k, v] of rateBuckets) if (now > v.resetAt) rateBuckets.delete(k);
  }
  if (b.count > max) {
    res.setHeader("Retry-After", String(Math.ceil((b.resetAt - now) / 1000)));
    sendJson(res, 429, { error: "Too many requests. Please try again later." });
    return false;
  }
  return true;
}

function safeEqual(a, b) {
  const aa = Buffer.from(String(a || ""), "utf8");
  const bb = Buffer.from(String(b || ""), "utf8");
  if (aa.length !== bb.length) {
    try { timingSafeEqual(aa, aa); } catch { }
    return false;
  }
  try { return timingSafeEqual(aa, bb); } catch { return false; }
}

async function readAdminAuth() {
  try {
    const parsed = await db.getAdminAuth();
    if (
      parsed &&
      typeof parsed === "object" &&
      typeof parsed.salt === "string" &&
      typeof parsed.hash === "string" &&
      parsed.salt.length >= 16 &&
      parsed.hash.length >= 64
    ) {
      return parsed;
    }
  } catch { }
  return null;
}

function hashPasscode(passcode, saltHex) {
  const salt = saltHex || nodeCrypto.randomBytes(16).toString("hex");
  const hash = nodeCrypto.scryptSync(String(passcode || ""), salt, 64).toString("hex");
  return { salt, hash, updatedAt: new Date().toISOString() };
}

async function isAdminPassConfigured() {
  return Boolean(await readAdminAuth()) || (typeof ADMIN_PASSCODE === "string" && ADMIN_PASSCODE.length >= 12);
}

async function verifyAdminPasscode(passcode) {
  if (typeof passcode !== "string" || !passcode) return false;
  const stored = await readAdminAuth();
  if (stored) {
    try {
      const candidate = nodeCrypto.scryptSync(passcode, stored.salt, 64);
      const expected = Buffer.from(stored.hash, "hex");
      if (candidate.length !== expected.length) return false;
      return timingSafeEqual(candidate, expected);
    } catch {
      return false;
    }
  }
  if (typeof ADMIN_PASSCODE === "string" && ADMIN_PASSCODE.length >= 12) {
    return safeEqual(passcode, ADMIN_PASSCODE);
  }
  return false;
}

const adminSessions = new Map();
function cleanupSessions() {
  const now = Date.now();
  for (const [token, s] of adminSessions) {
    if (!s || now > s.expiresAt) adminSessions.delete(token);
  }
}

function createAdminSession() {
  cleanupSessions();
  const token = generateSessionToken();
  adminSessions.set(token, { expiresAt: Date.now() + SESSION_TTL_MS });
  return token;
}

function getAdminToken(req) {
  const cookies = parseCookies(req);
  const headerToken = req.headers["x-admin-token"];
  if (typeof headerToken === "string" && headerToken) return headerToken;
  const cookieToken = cookies.get("x-admin-token");
  if (typeof cookieToken === "string" && cookieToken) return cookieToken;
  const auth = req.headers.authorization;
  if (typeof auth === "string" && /^Bearer\s+/i.test(auth)) {
    const token = auth.replace(/^Bearer\s+/i, "").trim();
    if (token) return token;
  }
  return null;
}

function isAdminSession(req) {
  const token = getAdminToken(req);
  if (typeof token !== "string" || !token || token.length > 200) return false;
  const s = adminSessions.get(token);
  if (!s) return false;
  if (Date.now() > s.expiresAt) {
    adminSessions.delete(token);
    return false;
  }
  return true;
}

function revokeAdminSession(req) {
  const token = getAdminToken(req);
  if (typeof token === "string" && token) adminSessions.delete(token);
}

async function requireAdmin(req, res) {
  if (!(await isAdminPassConfigured())) {
    sendJson(res, 503, { error: "Admin is not configured. Set ADMIN_PASSCODE (min 12 chars) on the server." });
    return false;
  }
  if (isAdminSession(req)) return true;
  sendJson(res, 401, { error: "Unauthorized." });
  return false;
}

function isTrustedOrigin(req) {
  const host = String(req.headers.host || "").toLowerCase();
  const origin = req.headers.origin;
  if (origin) {
    try {
      return new URL(origin).host.toLowerCase() === host;
    } catch {
      return false;
    }
  }
  const referer = req.headers.referer;
  if (referer) {
    try {
      return new URL(referer).host.toLowerCase() === host;
    } catch {
      return false;
    }
  }
  return true;
}

function requireTrustedOrigin(req, res) {
  if (isTrustedOrigin(req)) return true;
  sendJson(res, 403, { error: "Forbidden origin." });
  return false;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    let tooLarge = false;
    req.on("data", (chunk) => {
      bytes += chunk.length;
      if (bytes > MAX_BODY_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      if (!tooLarge) chunks.push(chunk);
    });
    req.on("end", () => {
      if (tooLarge) {
        reject(Object.assign(new Error("Request body is too large (max 2MB)."), { statusCode: 413 }));
        return;
      }
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) {
        resolve({});
        return;
      }
      // Prefer JSON. Accept it regardless of Content-Type because some clients
      // send text/plain or omit the header. Only fall back to form-encoding
      // when the body is not JSON at all (no JSON object/array), which is the
      // classic urlencoded/FormData fallback path.
      try {
        resolve(JSON.parse(raw));
        return;
      } catch { }
      if (raw.trim().startsWith("{") || raw.trim().startsWith("[")) {
        reject(Object.assign(new Error("Request body must be valid JSON."), { statusCode: 400 }));
        return;
      }
      try {
        const params = Object.fromEntries(new URLSearchParams(raw));
        // FormData/urlencoded may nest a JSON "items" field; decode it.
        if (typeof params.items === "string") {
          try { params.items = JSON.parse(params.items); } catch { }
        }
        resolve(params);
      } catch {
        reject(Object.assign(new Error("Request body must be valid JSON."), { statusCode: 400 }));
      }
    });
    req.on("error", reject);
  });
}

function readJsonFile(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (err) {
    console.error(`[data] Failed to read ${path.basename(filePath)}: ${err.message}`);
    return fallback;
  }
}

function writeJsonFileAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  let tmp;
  try {
    tmp = `${filePath}.${randomUUID()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try { if (tmp && fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch { }
    console.error(`[write] Failed to write ${filePath}: ${err.message}`);
    throw new Error(`Failed to write ${filePath} to disk: ${err.message}`);
  }
}

let writeQueue = Promise.resolve();
function withWriteLock(fn) {
  const task = writeQueue.then(() => fn());
  writeQueue = task.then(() => undefined, () => undefined);
  return task;
}

function readProducts() {
  const data = readJsonFile(PRODUCTS_PATH, []);
  if (!Array.isArray(data)) throw new Error("products.json is invalid");
  return data;
}

function readOrders() {
  const data = readJsonFile(ORDERS_PATH, []);
  return Array.isArray(data) ? data : [];
}

function isUsableArrayFile(filePath) {
  try {
    const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return Array.isArray(data) && data.length > 0;
  } catch {
    return false;
  }
}

function seedFrom(prodSeed, ordersSeed) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  } catch (err) {
    console.error(`[seed] Cannot create data directory ${DATA_DIR}: ${err.message}`);
    return;
  }
  const entries = [
    [PRODUCTS_PATH, prodSeed, "products"],
    [ORDERS_PATH, ordersSeed, "orders"]
  ];
  for (const [target, seed, label] of entries) {
    if (isUsableArrayFile(target)) continue;
    if (!fs.existsSync(seed)) {
      console.warn(`[seed] No usable data for ${label} and no seed at ${path.relative(process.cwd(), seed)}; leaving ${path.basename(target)} as-is.`);
      continue;
    }
    try {
      fs.copyFileSync(seed, target);
      console.log(`[seed] Initialized ${path.basename(target)} from seed (${label}).`);
    } catch (err) {
      console.error(`[seed] Failed to initialize ${path.basename(target)}: ${err.message}`);
    }
  }
}

function detectImageMagic(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "png";
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
  if (buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") return "webp";
  return null;
}

const IMAGE_CONTENT_TYPES = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp"
};

async function saveDataUrlImage(dataUrl) {
  const m = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/i.exec(String(dataUrl || "").trim());
  if (!m) throw Object.assign(new Error("Unsupported image format. Use PNG, JPG, or WEBP."), { statusCode: 400 });
  const buf = Buffer.from(m[2], "base64");
  if (buf.length === 0 || buf.length > 1.5 * 1024 * 1024) {
    throw Object.assign(new Error("Uploaded image must be under 1.5MB."), { statusCode: 400 });
  }
  const ext = detectImageMagic(buf);
  if (!ext) throw Object.assign(new Error("Invalid image file content."), { statusCode: 400 });

  const filename = `${randomUUID()}.${ext}`;
  const r2 = getR2Client();
  if (r2) {
    const key = `products/${filename}`;
    await r2.send(new PutObjectCommand({
      Bucket: R2_BUCKET_NAME,
      Key: key,
      Body: buf,
      ContentType: IMAGE_CONTENT_TYPES[ext] || "application/octet-stream",
      CacheControl: "public, max-age=31536000, immutable"
    }));
    return R2_PUBLIC_BASE_URL ? `${R2_PUBLIC_BASE_URL}/${key}` : `/${key}`;
  }

  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  const target = path.join(UPLOADS_DIR, filename);
  fs.writeFileSync(target, buf);
  return `uploads/${filename}`;
}

async function normalizeProductImage(raw) {
  const val = typeof raw === "string" ? raw.trim() : "";
  if (!val) return "";
  if (val.startsWith("data:image/")) return saveDataUrlImage(val);
  if (/^https:\/\//i.test(val) && val.length <= 500) return val;
  const cleaned = val.replace(/^\/+/, "");
  if (/^(img|uploads)\/[a-zA-Z0-9._\/-]+$/.test(cleaned) && !cleaned.includes("..")) {
    return cleaned;
  }
  throw Object.assign(new Error("Image must be an uploaded PNG/JPG/WEBP, https:// URL, or path like img/file.jpg."), { statusCode: 400 });
}

function validateNewProduct(body, products, resolvedImages) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw Object.assign(new Error("Invalid product data."), { statusCode: 400 });
  }
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const mmName = typeof body.mmName === "string" ? body.mmName.trim() : "";
  const category = typeof body.category === "string" ? body.category.trim().toLowerCase() : "";
  const concern = typeof body.concern === "string" ? body.concern.trim().toLowerCase() : "";
  const actives = typeof body.actives === "string" ? body.actives.trim() : "";
  const tag = typeof body.tag === "string" ? body.tag.trim() : "";
  const description = typeof body.description === "string" ? body.description.trim() : "";
  const image = resolvedImages.image;
  const studio = resolvedImages.studio;
  const price = Number(body.price);
  const stock = Number(body.stock);
  const rating = body.rating === undefined || body.rating === "" ? 4.8 : Number(body.rating);

  if (name.length < 2 || name.length > 120) throw Object.assign(new Error("Name is required (2-120 chars)."), { statusCode: 400 });
  if (mmName.length > 200) throw Object.assign(new Error("Myanmar name is too long."), { statusCode: 400 });
  if (!["skincare", "wash", "lotion"].includes(category)) throw Object.assign(new Error("Category must be skincare, wash, or lotion."), { statusCode: 400 });
  const allowedConcerns = ["brightening", "hydration", "soothing", "anti-aging", "acne", "repair"];
  if (concern && !allowedConcerns.includes(concern)) throw Object.assign(new Error("Invalid concern."), { statusCode: 400 });
  if (actives.length > 300) throw Object.assign(new Error("Actives text is too long."), { statusCode: 400 });
  if (tag.length > 40) throw Object.assign(new Error("Tag is too long."), { statusCode: 400 });
  if (description.length > 1000) throw Object.assign(new Error("Description is too long."), { statusCode: 400 });
  if (!Number.isFinite(price) || price < 0 || price > 100000000) throw Object.assign(new Error("Invalid price."), { statusCode: 400 });
  if (!Number.isInteger(stock) || stock < 0 || stock > 1000000) throw Object.assign(new Error("Invalid stock."), { statusCode: 400 });
  if (!Number.isFinite(rating) || rating < 0 || rating > 5) throw Object.assign(new Error("Rating must be between 0 and 5."), { statusCode: 400 });

  const maxId = products.reduce((m, p) => Math.max(m, Number(p.id) || 0), 0);
  return {
    id: maxId + 1,
    name,
    mmName,
    category,
    concern: concern || "hydration",
    actives,
    price: Math.round(price),
    stock,
    rating: Math.round(rating * 10) / 10,
    tag,
    image,
    studio: studio || image,
    description
  };
}

const DELIVERY_FEE = 2500;

function validateOrder(body, productsById) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw Object.assign(new Error("Order data is invalid."), { statusCode: 400 });
  }
  const orderType = typeof body.orderType === "string" ? body.orderType.trim() : "self";
  if (!["self", "other"].includes(orderType)) {
    throw Object.assign(new Error("Invalid order type."), { statusCode: 400 });
  }

  const name = typeof body.customerName === "string" ? body.customerName.trim() : "";
  const phoneRaw = typeof body.phone === "string" ? body.phone.trim() : "";
  const phone = phoneRaw.replace(/[\s-]/g, "");
  const note = typeof body.note === "string" ? body.note.trim() : "";
  const payment = typeof body.payment === "string" ? body.payment.trim() : "COD";
  const paymentMethod = payment === "Wave" ? "WavePay" : payment;

  if (name.length < 2 || name.length > 80) throw Object.assign(new Error("Invalid name."), { statusCode: 400 });
  if (!/^09\d{7,10}$/.test(phone)) throw Object.assign(new Error("Invalid phone."), { statusCode: 400 });
  if (note.length > 250) throw Object.assign(new Error("Invalid note."), { statusCode: 400 });
  if (!["COD", "KPay", "WavePay"].includes(paymentMethod)) throw Object.assign(new Error("Invalid payment method."), { statusCode: 400 });

  let address = "";
  let recipient = null;
  if (orderType === "self") {
    address = typeof body.address === "string" ? body.address.trim() : "";
    if (address.length < 5 || address.length > 300) {
      throw Object.assign(new Error("Invalid address."), { statusCode: 400 });
    }
  } else {
    const rec = body.recipient;
    if (!rec || typeof rec !== "object" || Array.isArray(rec)) {
      throw Object.assign(new Error("Recipient details are required."), { statusCode: 400 });
    }
    const rName = typeof rec.name === "string" ? rec.name.trim() : "";
    const rContact = typeof rec.contact === "string" ? rec.contact.trim() : "";
    const rAddress = typeof rec.address === "string" ? rec.address.trim() : "";
    if (rName.length < 2 || rName.length > 80) throw Object.assign(new Error("Invalid recipient name."), { statusCode: 400 });
    if (rContact.length < 5 || rContact.length > 120) throw Object.assign(new Error("Invalid recipient contact."), { statusCode: 400 });
    if (rAddress.length < 5 || rAddress.length > 300) throw Object.assign(new Error("Invalid recipient address."), { statusCode: 400 });
    address = rAddress;
    recipient = { name: rName, contact: rContact, address: rAddress };
  }

  const isWallet = paymentMethod === "KPay" || paymentMethod === "WavePay";
  let walletDetails = null;
  if (isWallet) {
    const walletAccountName = typeof body.walletAccountName === "string" ? body.walletAccountName.trim() : "";
    const walletPhoneRaw = typeof body.walletPhone === "string" ? body.walletPhone.trim() : "";
    const walletPhone = walletPhoneRaw.replace(/[\s-]/g, "");
    const hasSlip = Boolean(body.hasSlip);
    if (walletAccountName.length < 2 || walletAccountName.length > 80) {
      throw Object.assign(new Error("Invalid wallet account name."), { statusCode: 400 });
    }
    if (!/^09\d{7,10}$/.test(walletPhone)) {
      throw Object.assign(new Error("Invalid wallet phone."), { statusCode: 400 });
    }
    walletDetails = { walletAccountName, walletPhone, hasSlip };
  }

  if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > 50) {
    throw Object.assign(new Error("Order items are invalid."), { statusCode: 400 });
  }

  const qtyById = new Map();
  for (const item of body.items) {
    const id = Number(item && item.id);
    const qty = Number(item && item.qty);
    if (!Number.isInteger(id) || !productsById.has(id) || !Number.isInteger(qty) || qty < 1 || qty > 99) {
      throw Object.assign(new Error("Invalid order item."), { statusCode: 400 });
    }
    qtyById.set(id, (qtyById.get(id) || 0) + qty);
  }

  const items = [];
  let subtotal = 0;
  for (const [id, qty] of qtyById) {
    const p = productsById.get(id);
    const stock = Number(p.stock) || 0;
    if (stock < qty) {
      throw Object.assign(new Error(`Not enough stock for ${p.name}.`), { statusCode: 400 });
    }
    const price = Number(p.price) || 0;
    items.push({ id, name: p.name, qty, price });
    subtotal += price * qty;
  }

  const deliveryFee = DELIVERY_FEE;
  const total = subtotal + deliveryFee;

  return {
    orderType,
    customerName: name,
    phone,
    address,
    ...(recipient ? { recipient } : {}),
    ...(note ? { note } : {}),
    payment: paymentMethod,
    ...(walletDetails || {}),
    deliveryFee,
    subtotal,
    total,
    items
  };
}

function sanitizeForTelegram(text) {
  return String(text || "").replace(/[\u0000-\u001f]/g, " ").slice(0, 500);
}

async function sendTelegramNotification(message) {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) return;
  const payload = JSON.stringify({
    chat_id: TELEGRAM_CHAT_ID,
    text: String(message).slice(0, 3900),
    disable_web_page_preview: true
  });
  await new Promise((resolve) => {
    const req = https.request({
      hostname: "api.telegram.org",
      path: `/bot${TELEGRAM_BOT_TOKEN}/sendMessage`,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(payload)
      },
      timeout: 5000
    }, (res) => {
      res.on("data", () => { });
      res.on("end", resolve);
    });
    req.on("timeout", () => { req.destroy(); resolve(); });
    req.on("error", () => resolve());
    req.write(payload);
    req.end();
  });
}

function notifyNewOrder(order) {
  const lines = [
    "New order received",
    `Order: ${order.id}`,
    `Payment: ${order.payment}`,
    `Total: ${Number(order.total).toLocaleString("en-US")} MMK`,
    `Items: ${order.items.map(i => `${sanitizeForTelegram(i.name)} x${i.qty}`).join(", ")}`
  ];
  sendTelegramNotification(lines.join("\n")).catch(() => { });
}

async function serveFile(req, res, filePath) {
  const stat = await fs.promises.stat(filePath).catch(() => null);
  if (!stat || !stat.isFile()) {
    sendJson(res, 404, { error: "Not found." });
    return;
  }
  const type = MIME_TYPES.get(path.extname(filePath).toLowerCase());
  if (!type) {
    sendJson(res, 404, { error: "Not found." });
    return;
  }
  const headers = securityHeaders({
    "Content-Type": type,
    "Cache-Control": "no-cache"
  });
  if (type.startsWith("text/html")) {
    headers["Content-Security-Policy"] = [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' https://cdn.tailwindcss.com https://cdn.jsdelivr.net https://unpkg.com/lucide@0.469.0/dist/umd/lucide.min.js",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdn.jsdelivr.net",
      "font-src 'self' https://fonts.gstatic.com data:",
      "img-src 'self' data: https: blob:",
      "connect-src 'self' https://cdn.jsdelivr.net",
      "object-src 'none'",
      "frame-ancestors 'self'",
      "base-uri 'self'",
      "form-action 'self'"
    ].join("; ");
  }
  res.writeHead(200, headers);
  if (req.method === "HEAD") { res.end(); return; }
  fs.createReadStream(filePath).pipe(res);
}

function safeJoin(base, requestPath) {
  const rel = String(requestPath || "").replace(/^[/\\]+/, "");
  const target = path.resolve(base, rel);
  if (target !== base && !target.startsWith(base + path.sep)) return null;
  return target;
}

const server = http.createServer(async (req, res) => {
  const requestUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const requestPath = requestUrl.pathname;
  try {
    const pathname = requestPath;

    if (pathname.startsWith("/api/")) {
      const allowed = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "OPTIONS"]);
      if (!allowed.has(req.method)) {
        res.setHeader("Allow", "GET, HEAD, POST, PUT, PATCH, OPTIONS");
        sendJson(res, 405, { error: "Method not allowed." });
        return;
      }
      if (req.method === "OPTIONS") {
        res.writeHead(204, securityHeaders({ "Allow": "GET, HEAD, POST, PUT, PATCH, OPTIONS" }));
        res.end();
        return;
      }
      if (["POST", "PUT", "PATCH"].includes(req.method)) {
        if (!requireTrustedOrigin(req, res)) return;
      }
    }

    if (pathname === "/api/health" && req.method === "GET") {
      sendJson(res, 200, { ok: true, db: db.mode });
      return;
    }

    if (pathname === "/api/admin/auth-status" && req.method === "GET") {
      if (!rateLimit(req, res, { windowMs: 60 * 1000, max: 60, key: "admin-auth-status" })) return;
      const custom = Boolean(await readAdminAuth());
      sendJson(res, 200, { ok: true, configured: await isAdminPassConfigured(), hasCustomPasscode: custom });
      return;
    }

    if (pathname === "/api/admin/setup" && req.method === "POST") {
      if (!rateLimit(req, res, { windowMs: 15 * 60 * 1000, max: 10, key: "admin-setup" })) return;
      if (await isAdminPassConfigured()) {
        sendJson(res, 409, { error: "Admin passcode is already configured." });
        return;
      }
      const body = await readJsonBody(req);
      const passcode = body && typeof body.passcode === "string" ? body.passcode : "";
      const confirm = body && typeof body.confirmPasscode === "string" ? body.confirmPasscode : "";
      if (passcode.length < 12 || passcode.length > 128) {
        sendJson(res, 400, { error: "Passcode must be between 12 and 128 characters." });
        return;
      }
      if (confirm && passcode !== confirm) {
        sendJson(res, 400, { error: "Passcodes do not match." });
        return;
      }
      await withWriteLock(async () => {
        if (await isAdminPassConfigured()) {
          throw Object.assign(new Error("Admin passcode is already configured."), { statusCode: 409 });
        }
        await db.setAdminAuth(hashPasscode(passcode));
      });
      const token = createAdminSession();
      sendJson(res, 200, { ok: true, token, expiresInMs: SESSION_TTL_MS });
      return;
    }

    if (pathname === "/api/admin/passcode" && req.method === "POST") {
      if (!rateLimit(req, res, { windowMs: 15 * 60 * 1000, max: 10, key: "admin-passcode-change" })) return;
      if (!(await requireAdmin(req, res))) return;
      const body = await readJsonBody(req);
      const currentPasscode = body && typeof body.currentPasscode === "string" ? body.currentPasscode : "";
      const newPasscode = body && typeof body.newPasscode === "string" ? body.newPasscode : "";
      if (!(await verifyAdminPasscode(currentPasscode))) {
        sendJson(res, 401, { error: "Current passcode is incorrect." });
        return;
      }
      if (newPasscode.length < 12 || newPasscode.length > 128) {
        sendJson(res, 400, { error: "New passcode must be between 12 and 128 characters." });
        return;
      }
      await withWriteLock(async () => {
        await db.setAdminAuth(hashPasscode(newPasscode));
      });
      adminSessions.clear();
      const token = createAdminSession();
      sendJson(res, 200, { ok: true, token, expiresInMs: SESSION_TTL_MS });
      return;
    }

    if (pathname === "/api/admin/login" && req.method === "POST") {
      if (!rateLimit(req, res, { windowMs: 15 * 60 * 1000, max: 10, key: "admin-login" })) return;
      if (!(await isAdminPassConfigured())) {
        sendJson(res, 503, { error: "Admin is not configured. Set a custom passcode first." });
        return;
      }
      const body = await readJsonBody(req);
      const pass = body && typeof body.passcode === "string" ? body.passcode : "";
      if (!(await verifyAdminPasscode(pass))) {
        console.warn(`[auth] Failed admin login from ${getClientIp(req)}`);
        sendJson(res, 401, { error: "Wrong passcode." });
        return;
      }
      const token = createAdminSession();
      sendJson(res, 200, { ok: true, token, expiresInMs: SESSION_TTL_MS });
      return;
    }

    if (pathname === "/api/admin/logout" && req.method === "POST") {
      if (!rateLimit(req, res, { windowMs: 15 * 60 * 1000, max: 30, key: "admin-logout" })) return;
      revokeAdminSession(req);
      sendJson(res, 200, { ok: true });
      return;
    }

    if (pathname === "/api/products" && req.method === "GET") {
      if (!rateLimit(req, res, { windowMs: 60 * 1000, max: 120, key: "products-read" })) return;
      sendJson(res, 200, await db.getProducts());
      return;
    }

    if (pathname === "/data/products.json" && req.method === "GET") {
      if (!rateLimit(req, res, { windowMs: 60 * 1000, max: 120, key: "products-static" })) return;
      sendJson(res, 200, await db.getProducts());
      return;
    }

    if (pathname === "/config.js" && req.method === "GET") {
      const cfg = [
        `window.KODEX_R2_BASE_URL = ${JSON.stringify(R2_PUBLIC_BASE_URL)};`,
        `window.resolveProductImg = function(raw) {`,
        `  var v = String(raw || "").trim();`,
        `  if (!v) return "";`,
        `  if (/^(https?:|data:|blob:)/i.test(v)) return v;`,
        `  var cleaned = v.replace(/^\\/+/, "");`,
        `  if (/^img\\//i.test(cleaned) && window.KODEX_R2_BASE_URL) {`,
        `    return window.KODEX_R2_BASE_URL + "/products/" + cleaned.slice(4);`,
        `  }`,
        `  return "/" + cleaned;`,
        `};`
      ].join("\n");
      res.writeHead(200, securityHeaders({
        "Content-Type": "text/javascript; charset=utf-8",
        "Cache-Control": "no-store"
      }));
      res.end(cfg);
      return;
    }

    if (pathname === "/favicon.ico" && req.method === "GET") {
      // Prevent repeated 404 console noise; serve an empty 204 so browsers stop
      // requesting it and no favicon file is needed.
      res.writeHead(204, securityHeaders({ "Cache-Control": "public, max-age=86400" }));
      res.end();
      return;
    }

    if (pathname === "/api/orders" && req.method === "GET") {
      if (!rateLimit(req, res, { windowMs: 15 * 60 * 1000, max: 60, key: "admin-orders-read" })) return;
      if (!(await requireAdmin(req, res))) return;
      sendJson(res, 200, await db.getOrders());
      return;
    }

    if (pathname === "/api/orders" && req.method === "POST") {
      if (!rateLimit(req, res, { windowMs: 10 * 60 * 1000, max: 20, key: "order-create" })) return;
      const body = await readJsonBody(req);
      const result = await withWriteLock(() => db.createOrderAtomic((products) => {
        const byId = new Map(products.map(p => [Number(p.id), p]));
        const order = validateOrder(body, byId);
        for (const item of order.items) {
          const p = byId.get(item.id);
          p.stock = Math.max(0, (Number(p.stock) || 0) - item.qty);
        }
        return {
          id: "ORD-" + randomUUID().replace(/-/g, "").slice(0, 12).toUpperCase(),
          createdAt: new Date().toISOString(),
          status: "Pending",
          ...order
        };
      }));

      notifyNewOrder(result.saved);
      sendJson(res, 201, { ok: true, order: result.saved, products: result.products });
      return;
    }

    if (pathname.startsWith("/api/orders/") && req.method === "PATCH") {
      if (!rateLimit(req, res, { windowMs: 15 * 60 * 1000, max: 60, key: "admin-order-update" })) return;
      if (!(await requireAdmin(req, res))) return;
      const id = decodeURIComponent(pathname.slice("/api/orders/".length)).slice(0, 80);
      const body = await readJsonBody(req);
      const status = body && body.status;
      if (!["Pending", "Confirmed", "Delivered", "Cancelled"].includes(status)) {
        sendJson(res, 400, { error: "Invalid status." });
        return;
      }
      const order = await withWriteLock(() => db.updateOrderStatus(id, status));
      if (!order) { sendJson(res, 404, { error: "Order not found." }); return; }
      sendJson(res, 200, { ok: true, order });
      return;
    }

    if (pathname === "/api/products" && req.method === "POST") {
      if (!rateLimit(req, res, { windowMs: 15 * 60 * 1000, max: 40, key: "admin-products-create" })) return;
      if (!(await requireAdmin(req, res))) return;
      const body = await readJsonBody(req);
      const resolvedImages = {
        image: await normalizeProductImage(body && body.image),
        studio: await normalizeProductImage(body && body.studio)
      };
      const result = await withWriteLock(() => db.createProduct((products) => validateNewProduct(body, products, resolvedImages)));
      sendJson(res, 201, { ok: true, product: result.product, products: result.products });
      return;
    }

    if (pathname === "/api/products" && req.method === "PUT") {
      if (!rateLimit(req, res, { windowMs: 15 * 60 * 1000, max: 40, key: "admin-products-update" })) return;
      if (!(await requireAdmin(req, res))) return;
      const body = await readJsonBody(req);
      const updates = Array.isArray(body && body.updates) ? body.updates : null;
      if (!updates || updates.length > 200) { sendJson(res, 400, { error: "updates array is required." }); return; }
      const resolvedUpdates = [];
      for (const u of updates) {
        if (u && u.image !== undefined) {
          resolvedUpdates.push({ ...u, image: await normalizeProductImage(u.image) });
        } else {
          resolvedUpdates.push(u);
        }
      }
      const result = await withWriteLock(() => db.updateProducts(resolvedUpdates, (products, list) => {
        const byId = new Map(products.map(p => [Number(p.id), p]));
        const applied = [];
        for (const u of list) {
          const id = Number(u && u.id);
          if (!byId.has(id)) {
            const err = new Error(`Unknown product: ${String(u && u.id).slice(0, 20)}`);
            err.statusCode = 400;
            throw err;
          }
          const p = byId.get(id);
          if (u.name !== undefined) {
            const name = typeof u.name === "string" ? u.name.trim() : "";
            if (name.length < 2 || name.length > 120) {
              throw Object.assign(new Error("Name must be between 2 and 120 characters."), { statusCode: 400 });
            }
            p.name = name;
          }
          if (u.mmName !== undefined) {
            const mmName = typeof u.mmName === "string" ? u.mmName.trim() : "";
            if (mmName.length > 200) {
              throw Object.assign(new Error("Myanmar name is too long."), { statusCode: 400 });
            }
            p.mmName = mmName;
          }
          if (u.image !== undefined) {
            const nextImage = u.image;
            p.image = nextImage;
            p.studio = nextImage;
          }
          if (u.price !== undefined) {
            const price = Number(u.price);
            if (!Number.isFinite(price) || price < 0 || price > 100000000) {
              const err = new Error("Invalid price.");
              err.statusCode = 400;
              throw err;
            }
            p.price = Math.round(price);
          }
          if (u.stock !== undefined) {
            const stock = Number(u.stock);
            if (!Number.isInteger(stock) || stock < 0 || stock > 1000000) {
              const err = new Error("Invalid stock.");
              err.statusCode = 400;
              throw err;
            }
            p.stock = stock;
          }
          applied.push({ id: p.id, name: p.name, mmName: p.mmName, image: p.image, price: p.price, stock: p.stock });
        }
        return applied;
      }));
      sendJson(res, 200, { ok: true, products: result.products, updated: result.applied });
      return;
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      res.setHeader("Allow", "GET, HEAD");
      sendJson(res, 405, { error: "Method not allowed." });
      return;
    }

    if (pathname === "/" || pathname === "/index.html") {
      await serveFile(req, res, path.join(PUBLIC_DIR, "wash.html"));
      return;
    }
    if (pathname === "/order" || pathname === "/order.html") {
      await serveFile(req, res, path.join(PUBLIC_DIR, "order.html"));
      return;
    }
    if (pathname === "/admin" || pathname === "/admin/") {
      await serveFile(req, res, path.join(ADMIN_DIR, "index.html"));
      return;
    }
    if (pathname.startsWith("/admin/")) {
      const rel = pathname.slice("/admin/".length);
      const target = safeJoin(ADMIN_DIR, rel);
      if (!target) { sendJson(res, 404, { error: "Not found." }); return; }
      await serveFile(req, res, target);
      return;
    }
    // Shared theme/base CSS lives at the repo root in /css (e.g. /css/themes.css).
    if (pathname.startsWith("/css/")) {
      const rel = pathname.slice("/css/".length);
      const target = safeJoin(path.join(ROOT, "css"), rel);
      if (!target) { sendJson(res, 404, { error: "Not found." }); return; }
      await serveFile(req, res, target);
      return;
    }
    // Storefront assets under wash/ (e.g. /wash/css/order.css, /wash/img/*).
    if (pathname.startsWith("/wash/")) {
      const rel = pathname.slice("/wash/".length);
      const target = safeJoin(PUBLIC_DIR, rel);
      if (!target) { sendJson(res, 404, { error: "Not found." }); return; }
      await serveFile(req, res, target);
      return;
    }
    // Local third-party copies (e.g. /vendor/bootstrap.min.css).
    if (pathname.startsWith("/vendor/")) {
      const rel = pathname.slice("/vendor/".length);
      const target = safeJoin(path.join(ROOT, "vendor"), rel);
      if (!target) { sendJson(res, 404, { error: "Not found." }); return; }
      await serveFile(req, res, target);
      return;
    }
    if (pathname.startsWith("/img/")) {
      const rel = pathname.slice("/img/".length);
      const target = safeJoin(IMAGE_DIR, rel);
      if (!target) { sendJson(res, 404, { error: "Not found." }); return; }
      await serveFile(req, res, target);
      return;
    }
    if (pathname.startsWith("/uploads/")) {
      const rel = pathname.slice("/uploads/".length);
      const target = safeJoin(UPLOADS_DIR, rel);
      if (!target) { sendJson(res, 404, { error: "Not found." }); return; }
      await serveFile(req, res, target);
      return;
    }

    const rel = pathname.replace(/^\/+/, "");
    const target = safeJoin(PUBLIC_DIR, rel);
    if (target) {
      const stat = await fs.promises.stat(target).catch(() => null);
      if (stat && stat.isFile()) { await serveFile(req, res, target); return; }
    }

    sendJson(res, 404, { error: "Not found." });
  } catch (err) {
    const status = Number.isInteger(err.statusCode) ? err.statusCode : 500;
    if (status === 400 || status === 413 || status === 422) {
      // Helpful diagnostics for clients, but never log secrets or full bodies.
      console.warn(`[http] ${req.method} ${requestPath} -> ${status}: ${err.message}`);
    } else if (status >= 500) {
      console.error(`[error] ${req.method} ${requestPath}: ${err.message}`);
    }
    if (!res.headersSent) sendJson(res, status, { error: status === 500 ? "Internal server error." : err.message });
  }
});

server.requestTimeout = 30_000;
server.headersTimeout = 35_000;

async function start() {
  await db.seedIfEmpty({
    productsPaths: [PRODUCTS_PATH, PRODUCTS_SEED_PATH],
    ordersPaths: [ORDERS_PATH, ORDERS_SEED_PATH],
    adminAuthPath: ADMIN_AUTH_PATH
  });

  server.listen(PORT, HOST, async () => {
    if (!(await isAdminPassConfigured())) {
      const reason = ADMIN_PASSCODE.length === 0
        ? "ADMIN_PASSCODE is not set"
        : `ADMIN_PASSCODE is too short (length ${ADMIN_PASSCODE.length}, minimum 12)`;
      console.warn(`[security] ${reason}. Admin endpoints are disabled until configured.`);
      if (IS_PRODUCTION) {
        console.error("[security] Production requires ADMIN_PASSCODE >= 12 chars or a custom passcode in DB.");
      }
    }
    if (ADMIN_PASSCODE.length > 0 && ADMIN_PASSCODE.length < 12) {
      console.warn("[security] Use a strong random passcode of 12+ characters in production.");
    }
    if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) {
      console.warn("[telegram] Telegram notifications are disabled (set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID).");
    }
    console.log(`KodeX Wash server running at http://${HOST}:${PORT}`);
    console.log(`Admin panel: http://${HOST}:${PORT}/admin`);
    console.log(`Database: ${db.mode} (${db.location})`);
  });
}

start().catch((err) => {
  console.error("[fatal] Failed to start server:", err);
  process.exit(1);
});
