# Keycloak: the brand's login server (Phase 9)

For the BrandStore **user-login** tests, Jivox's auth broker logs ChatGPT users in at a brand identity
provider. This folder is that provider: **Keycloak 26.8.2** with one realm, `brandstore`.

| Piece | What it is |
|---|---|
| `realm-brandstore.json` | The realm: client `brandstore-broker` (Jivox's broker), scope `loyalty.read`, audience `brandstore-api`, 4 test users. Secrets are `${KC_…}` placeholders, filled from the environment on the **first** start. |
| `local.sh` | Keycloak on the Mac: the same production mode and Postgres as Render. |
| `Dockerfile` | The image Render runs: an optimized build plus the realm and the memory caps. |
| `.env.local` | Secrets for the Mac (git-ignored, mode 600, **never printed**). Created by `local.sh secrets`. |
| `local/` | Keycloak and Java 25 downloads, the pid file and the log (git-ignored). |

## The realm in one look

- **Client `brandstore-broker`:** confidential (client secret), Authorization Code only, **PKCE S256 required**, refresh tokens on.
  - Redirect URIs: Jivox's callback (`KC_REDIRECT_JIVOX`) and our test callback (`KC_REDIRECT_TEST`).
- **Access token:**
  - `typ: Bearer`, `azp: brandstore-broker`, `aud` includes **`brandstore-api`**;
  - the user's `email`, `email_verified`, `preferred_username` and `sub`;
  - `scope` includes `loyalty.read` only when the broker asks for it.
- **Lifetime:** `KC_ACCESS_TOKEN_LIFESPAN` seconds (120 on the Mac, so expiry is easy to test). The refresh token lasts the session (`KC_SSO_IDLE` / `KC_SSO_MAX`).
- **Users:** each has a password in `KC_PW_<NAME>` and is email-verified.

  | User | Email | Purpose |
  |---|---|---|
  | anita | anita@brandstore.test | gold member |
  | rahul | rahul@brandstore.test | silver member |
  | meera | meera@brandstore.test | no member data, to test the fallback |
  | jivox-test | jivox-test@brandstore.test | the account for Jivox Studio's **Test login** |

## On the Mac

One-time setup:

1. Download Keycloak 26.8.2 (`keycloak-26.8.2.tar.gz` from GitHub releases) and Temurin JDK 25 (macOS aarch64 tar.gz).
2. Verify both checksums, then unpack them into `keycloak/local/keycloak/` and `keycloak/local/jdk25/`.
3. Run these:

```bash
bash keycloak/local.sh secrets   # make .env.local (random passwords + client secret)
bash keycloak/local.sh db        # role keycloak + database keycloak_dev in the local Postgres
bash keycloak/local.sh build     # optimized build (Postgres, health on the main port)
```

Day to day:

```bash
bash keycloak/local.sh start     # http://localhost:8180 · admin console http://localhost:8180/admin
bash keycloak/local.sh status    # up? memory now?
bash keycloak/local.sh stop
bash keycloak/local.sh reset     # drop the database and re-import the realm (after editing realm-brandstore.json)
HEAP_MB=160 META_MB=192 bash keycloak/local.sh start   # Render's exact memory caps
```

Tests:

```bash
bash docs/test-scripts/phase-09-task-9.1-keycloak.sh          # the broker's full login flow, 31 checks
SLOW=1 bash docs/test-scripts/phase-09-task-9.1-keycloak.sh   # + expiry (waits for the token's lifetime)
bash docs/test-scripts/phase-09-task-9.1-memory.sh            # 768 logins in about a minute; peak memory
```

`run-all.sh` runs the flow test whenever Keycloak is up. The memory test runs only with `--big`.

## Memory (why the caps)

Render free has **512 MB in total**. Measured on the Mac (task 9.1):

- Keycloak's loaded code (metaspace) needs about **157 MB**. A 160 MB cap crashed with `OutOfMemoryError: Metaspace`.
- Heap 160 MB + metaspace 192 MB held **768 logins in a minute**, peaking at **about 498 MB**.
- Under light load it sits around 430 MB.

That is tight. If Render ever restarts it for memory, the fallbacks are, in this order:
1. a hosted Keycloak free plan;
2. a 2 GB instance (paid);
3. another OIDC provider.

## On Render (task 9.1b, done together)

Secrets never pass through chat or git. `render-env.sh` keeps them in `keycloak/.env.render` (git-ignored, mode 600) and hands them to Render through the clipboard.

1. **Neon** (console → your project):
   - Databases → **New database** `keycloak`, owner = the project's role. It is Keycloak's own database, never the app's.
   - Connect → database `keycloak` → copy the **direct** connection string (not the `-pooler` one).
2. **Secrets** (Mac):
   - Run `bash keycloak/render-env.sh init`. It makes new random secrets, different from the Mac's.
   - Type the Render address you plan to use, then paste the Neon string at the hidden prompt.
   - Run `bash keycloak/render-env.sh check`. Expect every variable `set` and "Neon: reachable … 0 tables".
3. **GitHub:** push this repo (it includes `keycloak/Dockerfile` + `realm-brandstore.json`; `local/` and `.env.*` are ignored).
4. **Render:**
   - Create a NEW workspace (its own 750 free hours).
   - *New → Web Service* → the repo, then set:
     - Name = the one from step 2;
     - **Root Directory `keycloak`**, Language **Docker**, Instance **Free**;
     - Advanced → Health Check Path `/health/ready`.
   - Environment → **Add from .env**:
     1. run `bash keycloak/render-env.sh clip`, paste, then *Add variables*;
     2. *Deploy*;
     3. run `bash keycloak/render-env.sh unclip`.
   - If Render gave a different address: `bash keycloak/render-env.sh url https://…onrender.com`, then clip again and replace `KC_HOSTNAME` in Render.
5. **First start: build the database from the Mac, not on Render.**
   - Keycloak's first start runs 237 setup steps. On Render's 0.1 CPU, plus Neon's 5-minute idle-transaction cut-off, that failed. Render also restarts the deploy once when it detects port 8080, killing the setup half-way and leaving a half-built schema ("constraint … already exists").
   - What worked (9.1b, 2026-12-11), done once:
     1. Run a local Keycloak with `.env.render`'s secrets against a temporary local database: realm imported in 14 s.
     2. Copy it to Neon in one transaction: `pg_dump --no-owner --no-privileges` → `psql -1`, about 3.5 minutes.
     3. Compare every table's row count.
   - Render then only starts Keycloak (about 90 s start + about 60 s set-up) and logs "Realm 'brandstore' already exists. Import skipped".
   - Neon's `idle_in_transaction_session_timeout` for this database is raised to 30 min.
   - Render env also has `KC_CACHE=local` (single server; it's in the Dockerfile too from the next push) and `PORT=8080`.
6. **Test from the Mac:**
   `KC_URL=https://<service>.onrender.com KC_ENV_FILE=keycloak/.env.render bash docs/test-scripts/phase-09-task-9.1-keycloak.sh`
7. **Jivox Studio's OAuth settings:**
   - discovery URL `https://<service>.onrender.com/realms/brandstore/.well-known/openid-configuration`;
   - client `brandstore-broker` + the secret (`bash keycloak/render-env.sh clip-one KC_BROKER_SECRET`, then `unclip`);
   - scopes `openid profile email loyalty.read`.
8. **Keep it awake:** a free instance sleeps after 15 minutes idle, and waking takes about a minute.
   - `.github/workflows/keycloak-keepalive.yml` pings `/realms/brandstore` every 10 minutes (about 744 h a month, inside the workspace's 750).
   - Set it up: GitHub → repo Settings → Secrets and variables → Actions → **Variables** → `KEYCLOAK_URL` = `https://<service>.onrender.com`.
   - Then Actions → *Keycloak keep-awake* → **Run workflow** once to see it go green.
   - Without the variable, the workflow does nothing.

**Neon sleeps too.** Its compute pauses after about 5 minutes idle and wakes on the next connection. Keycloak's pool
re-opens connections; the first login after a pause can be about 1 s slower.

**Jivox callbacks (each BrandStore app has its own):**
- Allow whole Jivox environments once, and every app there works, including future ones:
  `RENDER=1 bash keycloak/redirects.sh allow-env qa-auto5 qa3 qa2 qa1`.
  - Each environment adds `https://auth-broker.<env>.jivox.com/oauth/callback/*`: only Jivox's broker, only that path.
  - **`prod`** adds `https://auth-broker.jivox.com/oauth/callback/*` (production has no prefix). Check a production app's callback first.
  - Tested: other environments, sites, paths and look-alike hosts are still refused. `remove-env` takes them out.
- Or allow one app at a time: `RENDER=1 bash keycloak/redirects.sh add <callback URL>`. See them all with `RENDER=1 bash keycloak/redirects.sh list`.
- Changes are live at once and stored in Keycloak's database: **no redeploy**, and they survive restarts. Without `RENDER=1` the command acts on the Mac's Keycloak.

**Changing the realm later:** the import runs only when the realm doesn't exist yet. Either change it in the admin console, or wipe the `keycloak` database so the next start re-imports it.

## Test sign-in client (`api-platform-tester`, task 9.7e)

The app's Login tab signs a test user in with this **public** client (no secret, PKCE, no password logins) to try
`/v1` with their token. It may only return to the app's `/oauth/test-signin`, and only the app's pages may read the
token (CORS). Add or change the app addresses (no redeploy):

    bash keycloak/tester-client.sh setup http://localhost:5174 http://localhost:5173
    RENDER=1 bash keycloak/tester-client.sh setup https://api-platform-phnn.onrender.com http://localhost:5173
    RENDER=1 bash keycloak/tester-client.sh show

An API accepts these tokens only when its Allowed clients include `api-platform-tester` (Login tab → "Allow test sign-ins").
