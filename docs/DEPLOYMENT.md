# Deploying to a live domain

The app needs a **long-running server with Docker or Node + Chromium**. It will not work on a serverless host (Vercel, Netlify): it renders resume PDFs with headless Chromium, writes run screenshots to disk, and some calls wait 90s+ for the CAPTCHA solver.

## One-box deploy (any Linux VM with Docker)

1. DNS: point an `A` record for your domain (e.g. `app.example.com`) at the server. Open ports 80 and 443.
2. `cp .env.example .env` and fill it in. Set `APP_DOMAIN`. Generate secrets:
   `openssl rand -base64 48` (AUTH_SECRET) and `openssl rand -base64 32` (ENCRYPTION_KEY, keep a backup: losing it makes stored portal passwords unreadable).
3. MongoDB Atlas: **Network Access** must allow the server's IP. Use a database user limited to your database.
4. `docker compose up -d --build`. Caddy gets the HTTPS certificate on its own.
5. Once, to create the first admin: `docker compose exec -e NODE_ENV=production app npm run seed` (needs `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` in `.env`).
6. Check: `https://<domain>/api/healthz` returns `{"ok":true}`.

Updates: `git pull && docker compose up -d --build`. The extension zips are rebuilt on every build, so the portal always serves the extension that matches the server.

Without Docker: `npm ci && npm run build && npm start` behind any HTTPS reverse proxy, after `npx playwright install --with-deps chromium`. Set `PDF_CHROMIUM_SANDBOX=1` only if Chromium's sandbox works on that machine.

## How the extensions work on the live site

- Neither extension has a server address baked in. The portal page pairs the extension with **its own origin** (`https://your-domain`), so the same build works on localhost and live.
- Pairing is refused unless the page is **HTTPS** (or localhost). Serving the live site over plain `http://` will make "Connect" fail.
- Extension requests carry `Authorization: Bearer <token>` and no cookie. `proxy.ts` lets Bearer requests to `/api/helper/*` and `/api/agent/*` through, and each route checks the token itself. Do not put another auth layer (Cloudflare Access, basic auth) in front of those paths, or the extension will get 401s.
- Each person downloads the extension from the portal ("Download extension"), unzips it, and loads it unpacked at `chrome://extensions` (Developer mode). After a server update, they download the new zip again; the version number is in the manifest.
- A reverse proxy must allow responses of at least 2 minutes (the Caddyfile does). With nginx set `proxy_read_timeout 300s`.

## Things that live on the server's disk

| Path | What | If lost |
|---|---|---|
| `storage/generated` (Docker volume `generated`) | proof screenshots from runs | screenshots show as missing; applications are unaffected |
| `storage/helper` | the two extension zips, rebuilt at every build | rebuilt by the next build |

Resume PDFs go to Cloudflare R2, not the disk.

## Checklist before announcing it

- [ ] `/api/healthz` is OK over HTTPS and you can log in (the login cookie is `Secure` automatically when the request is HTTPS).
- [ ] Download the extension from the live portal, load it, press Connect, and see "connected".
- [ ] Generate one resume (proves Chromium and R2 work).
- [ ] `CAPTCHA_API_KEY` is set, and the account has a balance.
- [ ] Atlas backups on; `ENCRYPTION_KEY` and `AUTH_SECRET` stored somewhere safe outside the server.
- [ ] Change the seeded admin password.
