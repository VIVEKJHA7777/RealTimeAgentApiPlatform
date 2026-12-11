# Phase 9: User Login + Personalized Data (Jivox "User Login Support")

**Status:** 🔄 9.0 ✅ · 9.1 ✅ on the Mac (2026-12-11: Keycloak 26.8.2 + realm, login-flow test 31/0, memory measured, Render Dockerfile) · next 9.1b Keycloak on Render + Neon (together) · 9.0b waits for the MCP access
**Roadmap:** [../ROADMAP.md](../ROADMAP.md) · **Depends on:** Phases 4–7 (live `/v1`, contracts, Jivox writes, call log)

---

## 0. Progress tracker

| # | Task | Side | Status |
|---|---|---|---|
| 9.0 | Groundwork: this plan, the **safety net** (`run-all.sh` + baseline), the read-only **discovery script** (tested on the fake) | Docs / tests | ✅ |
| 9.0b | Run the discovery on qa-auto5 / qa3 (the user gives the MCP destination + key) → findings here (§6) | Both | ⬜ |
| 9.1 | Keycloak on the Mac (no Docker: same production mode + Postgres) + the realm file (client, scopes, refresh tokens, lifetimes, test users, the Jivox test account); the broker's login flow tested; memory measured for 512 MB; the Render Dockerfile | Infra | ✅ |
| 9.1b | Keycloak on Render free (own workspace) + Neon; the same flow test against it; Jivox Studio's OAuth settings; keep-awake ping (GitHub Actions, user's choice) | Infra (with the user) | ✅ Keycloak live at https://brandstore-keycloak.onrender.com; **Jivox Studio Test login succeeded** (qa-auto5 app `vivektest-40fdd`, 2026-12-11) |
| 9.2 | Database: per-API login settings, member data (2 kinds), field value source; all optional, defaults = today | Backend | ⬜ |
| 9.3 | `/v1` user mode: check the user's access token (JWKS, issuer, expiry, client, scope, `typ: Bearer`), identify the user, errors, claims in the call log | Backend | ⬜ |
| 9.4 | Member data upload + the personalized merge (offers → profile → public → default), fast on big files | Backend | ⬜ |
| 9.5 | Design tab: value source per field, "Preview as member" | Frontend | ⬜ |
| 9.6 | Contract `credential: user` (user_header / user_value_format) + Submit / Activate as discovery says + checklist | Both | ⬜ |
| 9.7 | Login tab: settings, Test connection (discovery URL), test users, the values to paste into Jivox Studio | Frontend | ⬜ |
| 9.8 | End to end on qa-auto5: real login through ChatGPT; two users see different values; token refresh; logout | Both | ⬜ |
| 9.9 | Later: "Log in with Google" inside Keycloak; creating realms / users from our UI | Both | ⬜ |

## 1. Goal (simple words)

Jivox's new **User Login Support**: a BrandStore app can ask the ChatGPT user to sign in with the brand's own
account (OAuth 2.0 / OpenID Connect). After that, the brand's Real Time Agent API receives **that person's token**
and can answer with **their** data: member prices, loyalty tier and points, personal discounts, member-only
offers, availability for them. Our platform plays two parts of that story for QA:

| Role | Who | Does |
|---|---|---|
| **Identity provider (IdP)** | **Keycloak** (we host it) | The brand's login page: users, sign-in, issues access + refresh tokens. Everything the requirement lists is built in (Authorization Code, PKCE, client registration, client ID + secret, redirect URI checks, discovery, userinfo, refresh tokens, token expiry, test users, scopes) |
| **Jivox auth broker** | Jivox | Configured in Studio ("Require User Login": discovery / auth / token / userinfo URLs, client ID + secret, scopes, PKCE). Sends the user to Keycloak, keeps their access + refresh tokens, refreshes them |
| **Personalized data API** (the requirement's "Mock Personalized Data API") | **Our `/v1`** | Receives the user's access token, checks it, identifies the user, answers from product data + that user's member data |

"Log in with Google" is **not** OAuth built into our app: it's an optional sign-in button inside Keycloak (9.9).
Our own admin login (brand owners) doesn't change.

## 2. The flow

1. A ChatGPT user asks about a product; the BrandStore app requires login → the Jivox broker sends them to
   **Keycloak**; they sign in.
2. Keycloak gives the broker an **access token** (short-lived signed JWT: `sub`, `email`, `scope … loyalty.read`,
   `exp`) **and a refresh token** (longer-lived). Only the broker holds the refresh token.
3. Jivox calls our `/v1/<brand>/<api>?ids=…` with the **access token** in the contract's `user_header`
   (e.g. `Authorization: Bearer <access token>`). A `credential: user` call carries ONLY the user's token
   (not our `rtk_…` token).
4. `/v1` checks it with Keycloak's public keys (JWKS from the discovery URL, cached): signature, issuer, not
   expired, issued for the right client, required scope, and that it IS an access token (`typ: Bearer`;
   Keycloak's refresh tokens are JWTs too → refused).
5. The user is identified by `email` (default; setting: `email` / `sub` / `preferred_username`).
6. One query reads the product rows + that user's member rows; each field takes the first value found:
   member offers (person + product) → member profile (person) → product data (public) → the field's default.
7. Contract/1 envelope, `Cache-Control: no-store`. Errors: no / bad token → 401, expired → 401
   `TOKEN_EXPIRED` (the broker then refreshes), missing scope → 403. A user without member rows gets the
   public values (a complete answer).
8. When the access token expires the broker uses the refresh token at Keycloak's token URL and calls again
   with the new access token (whether it refreshes before the expiry or after our 401: discovery / 9.8).

**Verification (corrected by the user, 2026-12-11):** Jivox does NOT verify user contracts with a dummy token.
In Studio, **Test login** signs in once with a **test account**; that real token is kept and used for the
verification calls. So: no special "verification token" in our app; Keycloak gets a dedicated **Jivox test
account** whose answers must be complete (its own member rows, or the public fallback). The October MCP
snapshot still shows a `test_user_token` argument: 9.0b checks what the live tools say now.

## 3. Decisions (agreed 2026-12-11)

| # | Decision | Why |
|---|---|---|
| D9-1 | **Keycloak** as the identity provider, not our own OAuth code | Established, complete, the requirement suggests it; switching IdPs later only changes the discovery URL |
| D9-2 | Hosting: **Render free, in its OWN Render workspace** (750 free hours are counted per workspace) + a **free Neon** database for Keycloak; kept awake by a ping every ~10 min. If it doesn't run well in 512 MB: a small paid instance (budget check) or Auth0 free | Free; doesn't sleep; restarts are harmless (all state in Neon). Netlify can't run it (no Docker / Java / long-running servers) |
| D9-3 | Member data: **two kinds**: *member profile* (one row per person: tier, points, member since) and *member offers* (one row per person + product: member price, discount, offer, availability). Fallback: offers → profile → public product value → default | The two real shapes of personal data; a user without rows still gets a complete answer |
| D9-4 | The token only **identifies** the user; personal values live in our member CSVs (claims as a value source: later, if needed) | Easy to edit / re-upload for many test users; visible in the Data tab |
| D9-5 | Identify users by **`email`** by default (per-API setting: `email` / `sub` / `preferred_username`); only from a token whose signature + issuer were checked; option to require `email_verified` | Readable CSVs and logs; `sub` available for stricter setups |
| D9-6 | The broker holds access **and** refresh tokens; only access tokens reach `/v1`; `/v1` refuses refresh tokens; Keycloak's client must issue refresh tokens; short lifetimes for testing | The user's point (2026-12-11) |
| D9-7 | Verification uses Jivox's **Test login** token (a real test account), not a dummy token | The user's correction (2026-12-11) |

## 4. Compatibility rules: what exists must keep working exactly

Checked in EVERY Phase 9 task; a task is done only when `run-all.sh` matches the baseline (§5).

1. **Opt-in per API.** Every API stays in today's "service" mode (our `rtk_…` token) unless switched to "user
   login". New settings default to off → existing APIs answer exactly as now.
2. **Additive database changes only.** New tables or new optional columns whose defaults equal today's
   behaviour. Nothing renamed or removed; existing rows untouched. Each migration applied to a fresh database
   AND to a copy of current data.
3. **Existing endpoints keep their exact answers.** New information only as new optional fields.
4. **`/v1` in service mode doesn't change**, including speed (load test before / after).
5. **Existing contracts stay valid.** A service API generates the same contract byte for byte; agents active on
   qa3 (e.g. `newsubtitle` Agent 1) keep working, nothing to resubmit.
6. **The user's copy**: patches / copy commands checked against it (type-check + build) every task, as before.

## 5. The safety net (task 9.0)

`docs/test-scripts/run-all.sh` runs every suite (bash scenarios from the project folder; backend `.mts` / `.ts`
from `backend/`; frontend `.ts` from `frontend/`), plus the backend + frontend type-checks and the frontend
production build, each with a time limit in its own process group, and prints one table. Never run there:
1.4 (stops PostgreSQL, deletes all users), 1.5 (deletes all users; `ALLOW_DELETE_ALL_USERS=1`), 6.0 (needs a
production server, `BASE=…`). `--big` creates the 5-lakh-row CSVs in `/tmp` and runs those suites; `--slow`
adds the long waits; `--compare <baseline>` lists every suite whose result changed.

    bash docs/test-scripts/run-all.sh --big --slow --compare docs/test-results/baseline-9.0.tsv

Baseline (2026-12-11, before any Phase 9 code): see §7 (results file `docs/test-results/baseline-9.0.tsv`).

## 6. Discovery (task 9.0 / 9.0b)

`docs/test-scripts/phase-09-task-9.0-discovery.mjs` (READ-ONLY): initialize, tools/list and only
`get_contract_spec`, `get_canonical_schema`, `list_contracts` (any other tool is refused before a request is
sent). The access key is asked at a hidden prompt (or `JIVOX_MCP_KEY`), scrubbed, never saved. Saves
`docs/jivox/mcp-snapshot-<date>/` + `FINDINGS.md`: tools / args added or removed, spec and schema changes since
October, and the Phase 9 questions in Jivox's own words:

- how `credential: user` is described (user_header, user_value_format);
- does submit / activate still take `test_user_token`, or rely on Studio's Test login;
- refresh tokens / expiry;
- which fields are login-powered (e.g. Price).

    node docs/test-scripts/phase-09-task-9.0-discovery.mjs https://brandstore-data-mcp.<env>.jivox.com/mcp
    node docs/test-scripts/phase-09-task-9.0-discovery.mjs --compare-only <old snapshot> <new snapshot>

Tested on our fake Jivox MCP server: `phase-09-task-9.0-discovery.test.sh` (§7).

Findings of the real run (9.0b): *(waiting for the MCP access)*

## 7. Task 9.0 results ✅ (2026-12-11)

| Part | What | Where |
|---|---|---|
| Plan | this document: roles, flow, decisions D9-1…D9-7, compatibility rules, tasks 9.0–9.9 | `docs/phases/phase-09-user-login.md` |
| Safety net | `run-all.sh`: every suite + backend / frontend type-checks + frontend production build, one table; `--big` (creates the 5-lakh-row CSVs in `/tmp`), `--slow`, `--only`, `--save`, `--compare`; each suite in its own process group (perl `setpgrp`) with a time limit; never runs 1.4 / 1.5 / 6.0 | `docs/test-scripts/run-all.sh` |
| **Baseline** | **1 968 checks passed, 0 failed: 58 suites + 3 build checks, 10 min 54 s** (`--big --slow`); skipped by design: 1.4, 1.5, 6.0 | `docs/test-results/baseline-9.0.tsv` |
| Discovery | read-only MCP discovery + diff against October + the Phase 9 questions | `docs/test-scripts/phase-09-task-9.0-discovery.mjs` |
| Its test | **16** (3 runs green) against the fake MCP: snapshot equal to October's files, "no change", no key anywhere, only read tools reached the server, write tools refused before sending, wrong key / no key / bad URL stop cleanly, the offline compare finds a new tool, args added / removed, a new spec rule, a changed version, a new + a changed schema field, and the Phase 9 questions pick them up | `docs/test-scripts/phase-09-task-9.0-discovery.test.sh` |
| Docs | ROADMAP (status table was stale: Phases 1, 3–7 now right; Phase 9 added; change log), HANDOFF (Phase 9, array / date types, run-all, tests table) | |

**Found while building the safety net** (all pre-existing, none caused by Phase 9; the app code is unchanged):

| Found | Cause | Fix |
|---|---|---|
| 4.8 load test: no result | the runner passed `localhost:4000/api` without `http://`; Node's `fetch` refuses it | the runner gives `.mts` / `.ts` suites the address with its scheme |
| 6.2 never ran | the runner skipped every file with "fake" in its name: `6.2-fake-writes.sh` is a real suite | helpers listed by exact name |
| 6.4: "6 submits at once → 1 sent, 5 × 409" got 2 / 4 (once) | NOT an app bug: the database allows only one running action per agent (partial unique index), so two successes ran one after the other; the fake Jivox answers in ms, so on a busy machine the first submit finished before the 6th curl started | the test makes the fake slow (5 s) for that burst, so all 6 overlap: 41/41, 3 runs |
| 5.1: "the agent list uses the (api_id, created_at) index" failed every time after the big imports | Postgres rightly picked the (api_id, name) index + a sort on a 2-row table (statistics-dependent) | the check also turns bitmap scans + sorts off: only an index already in `created_at` order can answer (37/37, 5 runs). The same hardening for 6.3's history index (43/43, 3 runs). 4.1 (unique hash index) and 7.1 (small API in a big table) are already exact |
| bash "setpgid: Operation not permitted" warnings mixed into the table | job control (`set -m`) racing quick children | perl `setpgrp` instead |
| `--compare` with `--only` listed every suite not chosen as MISSING | | MISSING only on full runs; proved it reports a changed suite (`CHANGED … was 25/0, now 24/0`) |

**How every later Phase 9 task checks itself:**

    bash docs/test-scripts/run-all.sh --big --slow --compare docs/test-results/baseline-9.0.tsv

New Phase 9 suites show as `NEW`; anything else must say "same as the baseline" (counts may only grow when a
suite gains checks, and every such change is explained in that task's section).

## 8. Task 9.1 results ✅ (2026-12-11): Keycloak on the Mac

| Part | What | Where |
|---|---|---|
| Keycloak | **26.8.2** + Temurin **Java 25** (project-only downloads, checksums verified, git-ignored), **production mode** on the local Postgres (`keycloak_dev`, own role); `:8180`, health `/health/ready` on the same port (as Render) | `keycloak/local.sh`, `keycloak/local/` |
| Secrets | random admin / DB / client secret / 4 user passwords in `keycloak/.env.local` (mode 600, git-ignored, never printed); `.env.render` git-ignored for 9.1b | `.gitignore` |
| Realm | `brandstore`: client `brandstore-broker` (confidential, code flow only, **PKCE S256 required**, refresh tokens), scope **`loyalty.read`** (optional), audience mapper **`brandstore-api`**, lifetimes from env, users anita / rahul / meera / jivox-test (email-verified) | `keycloak/realm-brandstore.json` |
| Flow test | **31** (33 with `SLOW=1`): the broker's real login with curl; discovery, PKCE login, the access-token claims our `/v1` will check (iss, `typ: Bearer`, azp, aud, email, sub, scope, 120 s, **signature checked with the JWKS key**), userinfo, refresh, `loyalty.read` only when asked, 4 users = 4 identities, 7 refusals (wrong secret, wrong verifier, code reused, unregistered redirect, no PKCE, wrong password, unknown client), logout ends the refresh, an expired token refused while refresh still works; the last check scans its own output for the 7 real secret values (proved: a deliberate leak fails it) | `docs/test-scripts/phase-09-task-9.1-keycloak.sh` |
| Memory test | 8 waves × 8 parallel flow runs (**768 logins in ~1 min**), samples RSS every second, heap after, health after; the 512 MB verdict only with Render's caps | `docs/test-scripts/phase-09-task-9.1-memory.sh` |
| Render image | optimized build (Postgres, health on main port, local cache) + the realm + Render's memory caps; runbook for 9.1b | `keycloak/Dockerfile`, `keycloak/README.md` |
| run-all | the flow test runs when Keycloak is up (else skipped); the memory test only with `--big`; NEW suites no longer hide "same as the baseline" | `docs/test-scripts/run-all.sh` |

**Memory (the go / no-go for Render free, 512 MB in total):**

| Setting | Under 768 logins / min |
|---|---|
| heap 300 + metaspace 160 MB | ❌ `OutOfMemoryError: Metaspace`: Keycloak's loaded code needs **~157 MB** |
| heap 256 + metaspace 320 | ✅ peak 580 MB |
| **heap 160 + metaspace 192 (G1)** | ✅ **peak ~498 MB** (twice, incl. a fresh database with the exact Render settings); heap 151–154 of 160 MB |
| the same with Serial GC | ✅ peak 520 MB: no gain, so Keycloak's default G1 stays |

Light use sits around 430 MB. **Decision (the user, 2026-12-11): try Render free** with heap 160 + metaspace 192;
the 9.1b flow test runs against Render itself. If Render restarts it for memory → hosted Keycloak free plan,
2 GB instance (paid; Starter is also 512 MB), or another OIDC provider.

**Found and fixed while building:**

| Found | Cause | Fix |
|---|---|---|
| "Multiple garbage collectors selected" | kc.sh already sets G1 | no GC flag in the heap options (Serial is a `GC=serial` choice that replaces kc.sh's options) |
| `local.sh start` said ready while health was DOWN | `curl` without `-f` counts a 503 as success | `curl -sf` |
| The realm imported with **no default scopes** (tokens without email / profile) | a realm file that defines `clientScopes` replaces Keycloak's built-in ones | the 7 standard scopes (taken from a throw-away realm of the same version) are in the file, default lists explicit |
| Keycloak crashed under load | metaspace cap 160 MB < the ~157 MB + growth it needs | 192 MB for Render, 256 on the Mac |
| Health on the main port ignored | `http-management-health-enabled` is a **build-time** option | in the build (local + Dockerfile) |
| Wrong client secret answers `unauthorized_client` | Keycloak 26's wording (RFC says `invalid_client`) | the test accepts either; status 401 checked |

Safety net (`run-all.sh --big --slow --compare docs/test-results/baseline-9.0.tsv`): **2 003 passed, 0 failed,
14 min 55 s: "same as the baseline"**; new: 9.1-keycloak 33 (with `--slow`), 9.1-memory 2. No app code changed in 9.1.

## 9. Task 9.1b: Keycloak on Render ✅ (2026-12-11)

| Step | Result |
|---|---|
| Secrets | `keycloak/render-env.sh`: Render's own random secrets in git-ignored `.env.render`; Neon string read at a hidden prompt (or the clipboard), never printed; bad input never echoed (shape diagnosis only); `clip` → Render's "Add from .env" |
| Neon | separate project `keycloak` (db `neondb`, direct address); `idle_in_transaction_session_timeout` 30 min for this database |
| 1st Render try (Oregon) | ❌ Render restarted the deploy on detecting port 8080 during Keycloak's first schema build → half-built schema → every restart failed ("constraint already exists"), plus Neon's 5-min idle-tx cut-off; the failed service kept restarting. Deleted (also wrong region, 60 ms from Neon) |
| Database | reset (user-approved), then seeded from the Mac: local Keycloak with Render's secrets → `pg_dump` → Neon in one transaction (212 s); all 101 tables' row counts equal |
| 2nd Render service (Ohio) | live; "Realm 'brandstore' already exists. Import skipped"; start ~90 s + bootstrap ~60 s |
| Found | `KC_CACHE=local` is a **run-time** option in 26.x (the build ignored it): Keycloak ran as a JGroups cluster on Render AND on the Mac → fixed (Dockerfile runtime ENV, `local.sh start --cache=local`, Render env); Mac peak under 768 logins 498 → **483 MB** (heap 133 of 160) |
| Tests on Render | flow test **31/0** (`expires_in` may read lifespan − 1 on the slow CPU: the test allows 5 s); 12 parallel flow runs (~150 logins / 2 min) **12/12**, health 200 throughout, no restart (DB connection age) |
| Callbacks | `keycloak/redirects.sh`: list / add / remove one callback, `allow-env qa-auto5 qa3 … prod` = `https://auth-broker.<env>.jivox.com/oauth/callback/*` (prod: `auth-broker.jivox.com`, to confirm), via the admin API: live at once, stored in Neon, **no redeploy**. Tested: other envs / sites / paths / look-alike hosts refused. Render now allows qa-auto5 (all apps) |
| Jivox Studio (qa-auto5, app `vivektest-40fdd`) | discovery import, Authorization Code + PKCE, client `brandstore-broker` + secret (clipboard), Basic auth header, scopes openid profile email loyalty.read; Advanced untouched (fallback lifetime unused: Keycloak sends `expires_in`; no extra audience: our mapper adds `brandstore-api`) |
| **Test login** | ✅ "Logged in with your test account" (jivox-test); token type JWT; **User ID claim = `email`** (Jivox suggests `sub`; email chosen per D9-4: the same on the Mac's and Render's Keycloak, readable in member-data files, our realm has fixed verified emails; `sub` for a real brand IdP). Jivox keeps this login to verify contracts |
