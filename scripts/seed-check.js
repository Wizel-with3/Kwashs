#!/usr/bin/env node
"use strict";

// Verifies that runtime data files exist and are usable, and reports whether
// they differ from the tracked seed (seed is only a first-boot fallback).
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const DATA_DIR = path.join(ROOT, "backend", "data");
const SEED_DIR = path.join(ROOT, "backend", "seed");

function load(p) {
  try { return JSON.parse(fs.readFileSync(p, "utf8")); }
  catch (e) { return { error: e.message }; }
}

let failed = false;
function report(label, ok, extra) {
  console.log((ok ? "OK   " : "FAIL ") + label + (extra ? "  [" + extra + "]" : ""));
  if (!ok) failed = true;
}

for (const name of ["products", "orders"]) {
  const runtime = path.join(DATA_DIR, name + ".json");
  const seed = path.join(SEED_DIR, name + ".json");
  const r = load(runtime);
  const s = load(seed);
  const rOk = Array.isArray(r) && r.length > 0;
  report(`backend/data/${name}.json exists and is non-empty`, rOk, rOk ? r.length + " items" : r.error || "empty/missing");
  if (fs.existsSync(seed)) {
    const same = JSON.stringify(r) === JSON.stringify(s);
    report(`${name}.json matches seed (drift ${same ? "none" : "present"})`, true, same ? "identical" : "differs (runtime data intentionally updated?)");
  } else {
    report(`backend/seed/${name}.json present`, false, "missing seed");
  }
}

async function checkPostgres() {
  const databaseUrl = String(process.env.DATABASE_URL || "").trim();
  if (!databaseUrl) {
    console.log("INFO DATABASE_URL not set; skipped live PostgreSQL row-count check.");
    return;
  }
  const { Pool } = require("pg");
  const isLocal = /localhost|127\.0\.0\.1/i.test(databaseUrl);
  const ssl = process.env.PGSSLMODE === "disable" || isLocal ? false : { rejectUnauthorized: false };
  const pool = new Pool({ connectionString: databaseUrl, ssl, max: 2 });
  try {
    for (const table of ["products", "orders"]) {
      try {
        const res = await pool.query(`SELECT COUNT(*)::int AS c FROM ${table}`);
        const count = res.rows[0].c;
        report(`PostgreSQL table "${table}" readable`, true, `${count} rows (seed only runs when 0)`);
      } catch (err) {
        report(`PostgreSQL table "${table}" readable`, false, err.message);
      }
    }
  } finally {
    await pool.end().catch(() => { });
  }
}

checkPostgres()
  .then(() => process.exit(failed ? 1 : 0))
  .catch((err) => {
    console.error("FAIL PostgreSQL check:", err.message);
    process.exit(1);
  });