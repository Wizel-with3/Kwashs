# KodeX Wash

## Structure

```
backend/server.js          # entry point (also package.json "main" / "start")
backend/data/              # runtime JSON (products.json, orders.json) -- Render persistent disk mounts here
backend/seed/              # tracked first-boot seeds; copied in only when runtime data is missing/empty
wash/                      # public storefront (wash.html, order.html, img/)
admin/index.html           # admin panel
render.yaml                # Render web service + persistent disk config
```

`npm start` runs `node backend/server.js`. All paths are resolved from `__dirname`, so the
app works from any checkout/working directory and under Render's
`/opt/render/project/src` layout.

## Run locally

1. Copy `.env.example` to `.env` and set a strong `ADMIN_PASSCODE` (min 12 chars).
   Generate one: `node -e "console.log(require('crypto').randomBytes(18).toString('base64url'))"`.
2. Start the server:

   ```powershell
   npm start
   # or: node backend/server.js
   ```

3. Open `http://localhost:3000/` (store), `http://localhost:3000/order` (order form),
   `http://localhost:3000/admin` (admin).

## Data & seeding

- `backend/data/products.json` and `backend/data/orders.json` are the runtime data.
  They are **tracked** as first-deploy baselines and are never overwritten at runtime
  (writes are atomic and guarded by a lock).
- On boot, if a runtime file is missing, empty, or invalid, `server.js` copies the
  matching file from `backend/seed/` — **only then**. Existing data is preserved.
  This makes a fresh Render persistent disk (or a cleared mount) come up with the full
  catalog instead of blank.
- Check drift with: `npm run seed:check` (exits non-zero if runtime data is missing/invalid or a seed is missing).

## Render deployment

- `render.yaml` defines a web service that starts `node backend/server.js`, mounts a
  persistent disk at `/opt/render/project/src/backend/data`, and sets `HOST=0.0.0.0`,
  `TRUST_PROXY=1`, `NODE_ENV=production`.
- Set `ADMIN_PASSCODE` (use `generateValue: true` in `render.yaml`, or set it in the
  Render dashboard) and optionally `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID`.
- The server reads env from the process environment; a local `.env` is only a fallback
  and real env vars always win. Do **not** commit `.env`.

## Security notes

- **Rotate the Telegram bot token** if it was ever shared. Set the new token only via
  environment variable.
- `ADMIN_PASSCODE` is required (min 12 chars). If it is missing/short, admin endpoints
  return `503` (no fallback passcode is ever used). The value is never logged.
- Admin auth uses a server-issued session token (in-memory, expires after 8h, cleared on
  restart). Passcode is not stored by the browser.
- Order/customer PII is stored in `backend/data/orders.json` for order fulfillment;
  protect server access/backups and define retention. Telegram notifications contain
  order ID/payment/total/items only (no name/phone/address).
- Run behind HTTPS (reverse proxy). Set `TRUST_PROXY=1` only behind a trusted proxy.
- No external npm dependencies; keep Node.js updated.