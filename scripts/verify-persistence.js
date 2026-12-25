#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wah-persist-"));
const dbPath = path.join(tmpDir, "test-wah.db");
const port = 3456;
const base = `http://127.0.0.1:${port}`;
const passcode = "persist-test-passcode-123";

function startServer() {
  const child = spawn(process.execPath, [path.join(ROOT, "backend", "server.js")], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      DB_PATH: dbPath,
      DATA_DIR: tmpDir,
      DATABASE_URL: "",
      ADMIN_PASSCODE: passcode
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  return new Promise((resolve, reject) => {
    let out = "";
    const timer = setTimeout(() => reject(new Error("Server start timeout: " + out)), 8000);
    child.stdout.on("data", (d) => {
      out += d.toString();
      if (out.includes("running at")) {
        clearTimeout(timer);
        resolve(child);
      }
    });
    child.stderr.on("data", (d) => { out += d.toString(); });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited early (${code}): ${out}`));
    });
  });
}

async function stopServer(child) {
  if (!child || child.killed) return;
  child.kill("SIGTERM");
  await new Promise((r) => child.once("exit", r));
}

(async () => {
  let srv = await startServer();
  let updatedId;
  let initialStock;
  let createdOrderId;
  try {
    const health = await (await fetch(`${base}/api/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.db, "sqlite");

    const loginRes = await fetch(`${base}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ passcode })
    });
    const { token } = await loginRes.json();
    assert.ok(token, "Expected admin token");

    const products = await (await fetch(`${base}/api/products`)).json();
    assert.ok(products.length > 0, "Expected seeded products");
    updatedId = products[0].id;
    initialStock = products[0].stock;

    const putRes = await fetch(`${base}/api/products`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", "X-Admin-Token": token },
      body: JSON.stringify({ updates: [{ id: updatedId, name: "Persisted Product Name", price: 12345 }] })
    });
    assert.equal(putRes.status, 200);

    const orderRes = await fetch(`${base}/api/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        orderType: "self",
        customerName: "Persist Tester",
        phone: "0912345678",
        address: "Yangon Persistence Rd",
        payment: "COD",
        items: [{ id: updatedId, qty: 2 }]
      })
    });
    assert.equal(orderRes.status, 201);
    const orderData = await orderRes.json();
    createdOrderId = orderData.order.id;
  } finally {
    await stopServer(srv);
  }

  // Restart server against the same DB_PATH and verify changes survived without seed overwrite
  srv = await startServer();
  try {
    const loginRes = await fetch(`${base}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ passcode })
    });
    const { token } = await loginRes.json();

    const productsAfter = await (await fetch(`${base}/api/products`)).json();
    const p = productsAfter.find(x => x.id === updatedId);
    assert.equal(p.name, "Persisted Product Name", "Product name must persist across restart");
    assert.equal(p.price, 12345, "Product price must persist across restart");
    assert.equal(p.stock, initialStock - 2, "Decremented stock must persist across restart");

    const ordersAfter = await (await fetch(`${base}/api/orders`, {
      headers: { "X-Admin-Token": token }
    })).json();
    assert.ok(ordersAfter.some(o => o.id === createdOrderId), "Created order must persist across restart");

    console.log("OK   Persistence verified across server restart (no seed overwrite).");
  } finally {
    await stopServer(srv);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
})().catch((err) => {
  console.error("FAIL", err);
  process.exit(1);
});
