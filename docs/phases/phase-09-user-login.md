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
| 9.2 | Database: per-API login settings, member data (2 kinds), field value source; all optional, defaults = today. Steps 9.2a migration ✅ · 9.2b login-settings API + Test connection ✅ · 9.2c field value source ✅ (§10) | Backend | ✅ |
| 9.3 | `/v1` user mode: check the user's access token (JWKS, issuer, expiry, client, scope, `typ: Bearer`), identify the user, errors, claims in the call log | Backend | ✅ |
| 9.4 | Member data upload + the personalized merge (offers → profile → public → default), fast on big files. 9.4a member files (kind + chosen key columns) · 9.4b `/v1` merge (user mode) · 9.4c Data-tab upload UI · 9.4d Design "Personal value" picker (D9-13); login settings by command until 9.7 (D9-14) | Both | ✅ |
| 9.5 | Design tab: "Preview as member" (the per-field picker moved into 9.4d) | Both | ✅ |
| 9.6 | Contract `credential: user` (user_header / user_value_format) + checklist; Submit / Activate unchanged (Jivox verifies with its Test login token) | Backend | ✅ |
| 9.7 | Login tab (before Jivox): switch, Test connection, token rules, member files, the values to paste into Jivox Studio (9.7a) + Try a token (9.7b) | Both | ✅ |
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
| D9-8 | Member data lives in **data sources** with a `role`: `public` (default, all existing), `member_profile` (key = user), `member_offers` (key = user + product id) | Reuses upload, Data tab, versions, big-file speed (user's choice 2026-12-11) |
| D9-9 | Member keys match the token's user value after **trim + lowercase** (emails) | A capital letter in a CSV must not silently give public data (user's choice 2026-12-11) |
| D9-10 | With login ON, the API's service token (`rtk_…`) **keeps working** exactly as before; a JWT gets user mode | Existing contracts, self-check, Try it and the checklist never break (user's choice 2026-12-11) |
| D9-11 | The call log shows **which user** called by the **full** claim value (e.g. the email); the token itself is never stored | Test accounts; who called is the point of QA (user's choice 2026-12-11) |
| D9-12 | **A member row wins even when its cell is empty**: an offers row for (person, product) is used, blank or not; else the profile row; else the public value. An empty chosen value then follows the field's own empty rules (its default, else "" / left out) | The user's choice 2026-12-11: what the file says is what the person gets |
| D9-13 | Which columns mean what is **chosen on screen**: at upload, the person column (and, for offers, the product column) from the file's header, with suggestions; in the Design, a per-field "Personal value" picker. The picker moved from 9.5 into **9.4** | The user's choice 2026-12-11: nothing hard-coded, clickable end to end |
| D9-14 | Login settings stay **API-only (a command) until the Login tab (9.7)** | The user's choice 2026-12-11: keep 9.4 focused |
| D9-17 | The **Login tab** sits **before Jivox** (Overview · Data · Design · Test · Login · Jivox · Logs): login decides the contract's credential. It has "Use the BrandStore Keycloak" (fills the Render address + the usual audience / scope / client) and **Try a token** (a pasted token checked like /v1, never stored or logged). The command stays as a backup | The user's choices 2026-12-11 |
| D9-18 | **Sign in as a test user** on the Login tab: the real Keycloak login page with a PUBLIC client `api-platform-tester` (Authorization Code + PKCE, no secret, no password logins, only our app's `/oauth/test-signin`, CORS only for the app's origins). Its tokens carry `azp api-platform-tester`, so an API accepts them only after "Allow test sign-ins" (added to Allowed clients). The token lives only in the tab's memory | The user's choice 2026-12-12 (real login window, not passwords through our app) |
| D9-19 | **Which tokens /v1 needs** when login is ON (Login tab): **either** a person's token or a service token (the default: existing APIs unchanged) · **both** in the same call (`X-Api-Key` = this API's token + `Authorization: Bearer` = the person's; both checked) · **only a person's**. When both headers come, both are checked in every mode and the answer is the person's (before, X-Api-Key alone was read). Login OFF: as before. "Both" needs the X-Api-Key style (a warning + "Switch to X-Api-Key") | The user's choices 2026-12-14 (1a all three, 2 default either, 3a warning + button) |
| D9-15 | A field with a **personal value may have no public column** ("Public value: none"): a person with a member row gets theirs; everyone else (and service calls) gets the field's default / empty rule. Fields without a personal value still need a product column (as today) | Member-only fields (tier, promo text) that don't exist in the product feed (found 2026-12-11 explaining feeds to the user) |
| D9-16 | The contract says `credential: "user"` (`user_header: Authorization`, `user_value_format: "Bearer {token}"`, no `service_*` keys) when **user login is ON for the API**, else `"service"` as before. Names as in the October notes (confirmed by the user). Verification uses Studio's Test login token: nothing token-like in our app | The user's choice 2026-12-11 (rule "login ON → user"; the fields-based rule not wanted) |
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

## 10. Task 9.2 plan (agreed 2026-12-11)

Storage only: `/v1` behaviour is unchanged until 9.3 / 9.4.

| Step | What | Compatibility proof |
|---|---|---|
| 9.2a | Migration (additive): table `api_user_login` (api_id PK/FK, enabled false, discovery_url, issuer, jwks_url, audience, required_scope, allowed_clients[], user_claim email/sub/preferred_username, member_profile_source_id, member_offers_source_id (same brand, right role), version, timestamps); `data_sources.role` default `public` (+ the offers key columns) | migration on a copy with 5 lakh rows (timed); snapshot of every API / design / data source before = after; run-all compare = same |
| 9.2b | `GET/PUT /api/apis/:id/user-login` (owner only, version check → 409); **Test connection**: fetch discovery (https only, no private addresses, 60 s + 1 retry for Render wake-up), fill issuer + jwks_url, check RS256 signing keys; consistency rules | new suite; run-all = same |
| 9.2c | Design field optional value source (`member_offers.<col>` / `member_profile.<col>`), validated (column exists, login set up); fields without it stay byte-identical (no new keys written) | old designs re-saved = same JSON; /v1 answers before = after |

### 9.2a results ✅ (2026-12-11)

| Part | What | Where |
|---|---|---|
| Migration | `20261211100000_user_login_settings`: enums `data_source_role`, `user_claim`; `data_sources.role` (default public) + `product_column`; table `api_user_login`; unique `apis (id, organization_id)`; CHECKs (offers need a real product column, others none; enabled only with issuer + keys; sizes; two different member files; version ≥ 0); the two member-file keys **deferred** (checked at commit). No DROP / RENAME / column change | `backend/prisma/migrations/20261211100000_user_login_settings/` |
| Schema | `DataSourceRole`, `UserClaim`, `ApiUserLogin`; `DataSource.role / productColumn`; `Api.userLogin` (+ the unique key). Diff ignoring spaces: 0 lines removed | `backend/prisma/schema.prisma` |
| Test | **30**: existing data untouched (all public, no login rows), role rules, login rules (defaults = off, one per API, same brand for API + member files, sizes, claims, version), deletes (API → settings go; member file in use refused; a whole brand deletes), new key, the /v1 token lookup never touches the new table / key (3 planner settings) | `docs/test-scripts/phase-09-task-9.2a-db.test.mts` |

**Proof nothing changed:**
- **The copy:** a copy of dev plus 5 lakh rows, with every existing table fingerprinted (md5 over all rows). After the migration, all 13 tables were identical. Applying it took 1.4 s, including Prisma start-up. No schema drift.
- **Dev:** the same fingerprints before and after: identical.
- **Your copy:** your own 15 migrations, then this one, on a scratch database: no drift, 29/0.
- **API answers:** they can't change shape. Data sources go out through `toPublicDataSource` and APIs through `toPublicApi`, and every v1 / design query selects explicit fields.

**Found and fixed:** deleting a whole brand that has login settings could fail ("member file in use"). It depended on Postgres' internal cascade order: it passed on the copy and failed on dev. The member-file keys are now `DEFERRABLE INITIALLY DEFERRED`, so they're checked after every cascade step. Prisma shows no drift from that. The migration wasn't shipped yet, so I rolled it back on dev and the copy (both identical to before) and re-applied the fixed one: 29/0 on both.

Safety net (`run-all.sh --big --slow --compare baseline-9.0.tsv`, 12 min 51 s):
- **Every old suite: "same as the baseline"**, 2 031 checks, plus the new 9.1 suites (33 + 2).
- The new 9.2a suite failed 1 check in that run. It asserted the token lookup *plan* uses the token-hash index, but on 3-row tables Postgres picks other valid paths once the big suites change the statistics. That's a test flaw, not a change: the plan is size-dependent before and after 9.2a.
- The check was replaced by what 9.2a could change: the lookup never touches `api_user_login` or the new key (under 3 planner settings), and the token-hash index exists. Now **30/0**, alone and via `run-all.sh --only 9.2a`.
- Only the test file changed after the full run.

### 9.2b results ✅ (2026-12-11)

| Part | What | Where |
|---|---|---|
| Endpoints | `GET /…/apis/:apiSlug/user-login` returns the settings (defaults + version 0 when never saved) and this brand's member files. `PUT` saves the whole settings; the version you loaded must match, else 409 `USER_LOGIN_CHANGED`; a first save makes the row with version 1. `POST …/user-login/test-connection` checks a provider (nothing saved). All owner-only, `no-store` | `modules/apis/user-login/*`, `apis.routes.ts` |
| Rules | **Switching on** needs an issuer + keys address. Addresses: https (http only to localhost in development), no user:pass, no private IPs. Size limits match the database. Client ids / scope / audience: no spaces; duplicate clients are kept once. Claim: email / sub / preferred_username. Unknown keys are refused. **Member files** must be this brand's and of the right kind (profile / offers), and two different files | `user-login.schemas.ts`, `user-login.service.ts` |
| Test connection | `lib/oidc-discovery.ts`: discovery + keys (≥ 1 RS256 signing key), and the issuer must match the address. Warns on no PKCE S256 or a scope not listed. Guarded fetch: every resolved address is checked at **connect time** (no private / loopback / link-local / metadata / CGNAT …; loopback only for an allowed local URL); no redirects; at most 256 KB; JSON only. Waits 30 s, then tries once more on a timeout / 502-504 (Render waking). 20 tests a minute per user | `backend/src/lib/oidc-discovery.ts` |
| Data tab | a member file used by an API's login is "in use": deleting it gives the usual 409 `DATA_SOURCE_IN_USE` naming the API. For APIs without login settings, `apisUsing` returns exactly what it did before | `data-sources.service.ts` |
| Tests | **lib 32** (31 when Render sleeps) (addresses, URL rules, a fake provider for every failure, redirect not followed, 256 KB, retry on 503, timeout, production refuses localhost, public names pointing at 127.0.0.1 / 10.0.0.1 refused at connect, the Mac's Keycloak, Render's with production rules) · **HTTP 30** (defaults, save, 409, validation, member files, 5 + 5 parallel saves → 1 wins each, Test connection, 429, owner only, `/v1` identical apart from `generated_at`, API / data-source answers with no new keys, delete) | `phase-09-task-9.2b-oidc-lib.test.mts`, `phase-09-task-9.2b-user-login.sh` |

**Found:**
- A free Render Keycloak can take **over 60 s** to wake: one try timed out at 60 s, the next answered in 16 s. Test connection says "try again", and so does Jivox's Import. The keep-awake workflow (`KEYCLOAK_URL` repo variable) avoids it, so it should be set.
- The `/v1` envelope's `generated_at` changes every second, so "identical answers" compare everything but that.
- **An old Phase 3 race bug** (the first 9.2b run-all: `3.6-data-guard` failed 1 check, "end state consistent").
  - `updateApi` decided "is the data source changing?" from `api.dataSourceId`, read **before** its transaction.
  - After a parallel PATCH that value is stale, so the request skipped the data guard and its lock, and an API could end on data missing a column its design sends.
  - Reproduced 2 in 18 runs of 3.6 (3 in parallel).
  - Fix: any `dataSourceId` in the request is checked inside the lock, against the row as it is now. After: **30 / 30**. `apis.service.ts`, the only Phase 3 change.
- **The 9.2a test corrected (2 checks):**
  - "existing data sources are public" now counts only sources made before the migration; the 9.2b test makes member files on purpose.
  - With more rows Postgres may reach `apis` through the new `(id, organization_id)` key instead of `apis_pkey`. Both are unique on `id`, the same cost, and the 4.8 load test is ok. The check now says what's true: never `api_user_login`, and `apis` only through a unique key on `id`.

Safety net (`run-all.sh --big --slow --compare baseline-9.0.tsv`, after the fixes, 15 min 19 s): **2 095 passed, 0 failed, "same as the baseline"**. New suites: 9.1 keycloak 33, memory 2, 9.2a 31, 9.2b lib 31 (Render skipped: asleep), 9.2b HTTP 30.

### 9.2c results ✅ (2026-12-11): a field's member value source

**What it means:** a Design field may say where a *signed-in* person's value comes from. The order is: `member.offers` (that person + this product) → `member.profile` (that person) → the public `sourceColumn` → the default (D9-3).
- Example: `price ← offers.member_price`, `tier ← profile.tier`. Anita gets her offer price, Rahul (no offer) the public price, Meera (no rows) the public price and the default tier.
- 9.2c stores and checks it. `/v1` uses it from 9.4; the contract changes in 9.6.

| Part | What | Where |
|---|---|---|
| Shape | optional `member: { offers?, profile? }` per field (at least one; no other keys). A field without it stores **no** `member` key, so old designs are byte-identical | `design.schemas.ts` |
| Design save | the API's login settings must have that member file chosen, and the column must exist → else 400 `DESIGN_INVALID` at `fields.N.member.<kind>`. Checked under the API lock, with the login row + files `FOR SHARE`. Allowed while login is off (prepare first) | `member-sources.ts`, `design.service.ts` |
| GET design | `member` returned only on fields that have it. A problem shows if a member file lost a column behind the guards | `design.service.ts` |
| Guards | **login settings** can't drop / swap a file the design reads (409 `USER_LOGIN_IN_USE`; API row locked first, same order as design saves). **A new version of a member file** must keep those columns (the data guard, `apisMissingColumns`, now covers member files: 409 `COLUMNS_IN_USE` / the import fails). With no login settings the guard returns exactly what it did before | `user-login.service.ts`, `column-guard.ts` |
| Frontend | the type knows `member?`. The editor already copies whole fields (`...f`), so a member source survives UI edits. Its own screen is 9.5 | `frontend/src/lib/api-types.ts` |
| Test | **24**: old designs untouched; validation (none chosen, missing column, `{}`, empty, unknown key, not an object); stored / answered only where set; both guards + the public guard unchanged; GET problem; race (design saves with / without member vs login saves alternating files): no 5xx, end state consistent (4 runs); `/v1`, preview and the agent's **Jivox contract** identical | `phase-09-task-9.2c-value-source.sh` + `docs/test-data/csv/members-*.csv` |

**Found:**
- **A test bug:** the race first shared one request file between parallel requests, which corrupted bodies and gave a stray status. Each request now has its own files, as the older suites do.
- **A hollow check:** the contract comparison read `o.contract`, but the document is `o.document`, so it compared `undefined` with `undefined`. Fixed. The test now also asserts that the contract has its 3 fields and the preview its 2 items before comparing.

Safety net (`run-all.sh --big --slow --compare baseline-9.0.tsv`, 15 min 32 s): **2 119 passed, 0 failed, "same as the baseline"**; new: 9.2c 24.

## 11. Task 9.3 results ✅ (2026-12-11): `/v1` user mode

**How a call is told apart (no guessing, no extra work for service calls):**
- `rtk_…` in the API's header → **service mode, unchanged**. It's the same single query; the new branch sits *before* the old "not shaped like our token" refusal.
- A JWT in `Authorization: Bearer` → **user mode**. That's one query by the URL (API + brand + data + switches + login settings), then the token check.
- With login off, or no settings, user mode gives the same 401 as an unknown token. Service tokens keep working with login on (D9-10).

| Check (`lib/user-token.ts`, Node `crypto`, no new package) | Refused as |
|---|---|
| JWT shape (≤ 8 KB); `alg` must be **RS256** (`none` / HS256 refused); `kid` in the provider's keys; signature | 401 `UNAUTHORIZED` |
| keys: cached 10 min per address; an unknown `kid` fetches again (key rotation), at most every 30 s, one fetch at a time; a failed fetch keeps the old keys; **no keys at all** → 503 `SERVICE_BUSY` + `Retry-After` | |
| `iss` = issuer · `typ` Bearer (refresh / ID tokens refused) · `nbf` · `exp` (30 s clock slack) | 401 (expired: `TOKEN_EXPIRED`) |
| `aud` includes the audience · `azp` an allowed client | 401 |
| `scope` includes the required scope · the user claim present · email: `email_verified` true | 403 `FORBIDDEN` |

401 / 403 answers carry `WWW-Authenticate: Bearer error="invalid_token"` or `"insufficient_scope"` (RFC 6750), so Jivox's broker knows to refresh or re-login. The user is the chosen claim, trimmed and lower-cased (D9-9).

**The answer:** the public values, identical to a service call. The personal merge is 9.4.

**Call log** (migration `20261211200000_call_log_user`):
- `user_ref` (the full email, D9-11) and `user_check` (result, reason, kid, alg, iss, azp, aud, scope, typ, exp, sub). Never the token.
- `token_kind` now also allows `user`. The rule was widened; every old value is still allowed.
- Existing rows are identical, apart from the two empty columns, and there's no drift.
- Logs tab / Recent calls: "anita@brandstore.test" as Who; a refused user call shows "signed-in user" in red with the reason in the drawer. The misleading "header this API doesn't expect" note is skipped for user calls (they always use Bearer).

**Tests: `phase-09-task-9.3-user-mode.test.mts`, 42:**
- A fake identity provider whose keys we control:
  - every claim, including the 30 s slack and `aud` as a string;
  - forgeries: alg none, HS256 with the public key, tampered payload, unknown key;
  - key cache (20 calls, 0 fetches), rotation (1 fetch), 5 unknown kids (still 1), provider down with / without cached keys.
- Login off / no settings / the wrong header / a missing API all look like any unknown token.
- The call log has no trace of the token. A whole-API switch applies to user calls; a token-scoped one doesn't.
- 40 parallel user calls.
- **Service calls not slower**: median 1.3 ms with or without login; user 1.8 ms.
- **The real Keycloak**: Anita / Meera log in (PKCE) → 200, named in the log; Rahul without `loyalty.read` → 403; Anita's refresh / ID token → 401.
- Checked in the browser: the Logs tab list and drawer.

Safety net (`run-all.sh --big --slow --compare baseline-9.0.tsv`, 17 min 15 s): **2 161 passed, 0 failed, "same as the baseline"**; new: 9.3 42.

## 12. Task 9.4 (in progress): member files + the personal merge

### 9.4a ✅ member files: kind + the key columns you choose (D9-8, D9-13)

| Part | What | Where |
|---|---|---|
| Create | `POST /data-sources` takes `role` (`public` default = exactly as before · `member_profile` · `member_offers`) and, for offers, `productColumn`. `idColumn` is the **person** column for member files. Both are checked against the header (named in 400s); person and product must be two columns; a product column only for offers | `data-sources.schemas.ts`, `data-sources.service.ts` |
| Keys | `rowKeyer` (shared by the import, its duplicate finder and, from 9.4b, `/v1`). **Products**: the id value as written, unchanged. **Profile**: the person trimmed and lower-cased (`Anita@…` = `anita@…`, so both in one file is a duplicate). **Offers**: person + U+001F + product, one row per pair. The person column isn't repeated in the data; the offers' product column stays (shown / sendable). A missing person / product cell, or a duplicate person / pair, fails the import with rows named | `source-rules.ts`, `import/import-engine.ts` |
| Answers | data sources: **only member files** add `role` + `productColumn`; product files answer exactly as before. The login settings' `memberSources` now include `columns` (for the 9.4d picker) | `data-sources.service.ts`, `user-login.service.ts` |
| Versions | replace / merge follow the same rules. A failed replace keeps the old version live. A file without the person / product column → 400 at once | |
| Test | **21**: product files unchanged (keys, answer shape), profile (lower-cased keys, case-duplicate), offers (pairs, empty cell kept, duplicate pair, missing product), 6 refusals with nothing created, merge / replace, the login settings' file list, the Data list. The 9.2b check "no role keys" now targets product files only | `phase-09-task-9.4a-member-files.sh` + `members-*.csv` |

Safety net (`run-all.sh --big --slow --compare baseline-9.0.tsv`):
- **Run 1: 2 181 passed, 1 failed.** `6.4-endpoints` "Jivox silent for 60 s → timeout" came back `interrupted`. That outcome is only set by a server start or by `interruptRunningOnBoot()`, which marks **every** running action in the database; test 6.3 calls it directly.
  - The log shows the submit took 60 060 ms with no backend restart. No second backend was on this database, and suites ran one at a time (6.3 ended 16 s before).
  - The suite passed alone (41/0) and in all 7 earlier full runs. 9.4a touches no Jivox code.
  - Cause not found. Suggested hardening (not done): 6.3 should interrupt only its own rows.
- **Run 2: 2 182 passed, 0 failed, "same as the baseline"** (17 min 4 s).

### 9.4b ✅ the personal merge in `/v1` + member-only fields (D9-12, D9-15)

| Part | What | Where |
|---|---|---|
| Member-only fields | `sourceColumn` may be **null**, only on a field with a `member` source (schema refine, 400 at `fields.N.sourceColumn`). Readers treat null as "no value": `buildResponse` (→ default / empty rule), preview / Try it samples (""), design rules (no column check), data guard (not a column). Old designs are unchanged (always strings) | `design.schemas.ts`, `build-response.ts`, `design-rules.ts`, `column-guard.ts`, `preview.ts`, `testing.service.ts` |
| Merge | user mode only, when the API's login has a member file. **Two indexed lookups in parallel**: offers rows for exactly (person, asked ids), and the profile row (each in the file's live version). Per personal field: the offers row exists and the field names an offers column → that cell, **even blank** (D9-12); else the profile row → its cell; else the public value. The value goes through the **same** `buildResponse` (type, mismatch, default, empty rule) via a private column on a copied row; the run-time design is cached per design version | `modules/v1/member-merge.ts`, `v1.service.ts` |
| Service calls | untouched: no merge code runs; "Try it" / self-check stay public | |
| Call log | `user_check.members = { profile, offers }`: what was found for this person on this call | `lib/user-token.ts` |
| Test | **20**: the design rules (member-only needs a personal value; GET null; the contract lists the fields with defaults) · per person (Anita in any email case: offer, blank row wins, no offer; Rahul: other offer, mismatch sent as written; Meera / jivox-test: public; service: defaults / omit) · log counts · a new profile version used at once · only a profile file · 40 mixed parallel calls, no mixing · **100 001-row offers file: imported 4.2 s, member call median 2.0 ms** (service 1.2) | `phase-09-task-9.4b-merge.test.mts` + `members-offers-merge.csv` |

**For 9.4d:** the Design editor must handle `sourceColumn: null` ("Public value: none"), and leave such fields out of `check-values`, whose schema requires a column.

Safety net (`run-all.sh --big --slow --compare baseline-9.0.tsv`, 18 min 4 s): **2 202 passed, 0 failed, "same as the baseline"**; new: 9.4b 20.

### 9.4c ✅ the Data-tab upload: "What's in this file?" + the columns you choose (D9-13)

| Part | What | Where |
|---|---|---|
| Upload a file | the brand page's Data section → **Upload file** dialog: kind cards (Products / Member profile / Member offers) → drop zone + the first rows (the wizard's own pieces) → columns: products use the wizard's id picker; member files pick the **person column** (suggested: values that look like emails, else a person-like name); offers also pick the **product column** (suggested: the brand's product id name, else sku / product / item…). Name prefilled from the file. Upload with progress; the import runs in the background | `components/apis/data/UploadFileDialog.tsx`, `pages/BrandPage.tsx` |
| Checks (on the first rows) | email case note · how many people / pairs · values that don't look like emails (a warning only: sub / username claims allowed) · empty cells (sent empty, D9-12) · people not in the file get public values. **Blocking** (Upload off, reason shown): a missing person / product cell, the same person (case / spaces ignored) or the same pair twice, since the sample already proves the import would fail. Offers: up to 5 sampled product values looked up in the brand's product files ("All 2 sampled products exist in Products" / "0 of 2 found: SKU-1001 ≠ sku-1001") | `lib/member-files.ts` |
| Data list | member files: a kind badge, the key in words ("person + product: customer_email + product_code"), "Member data" instead of "Not used". ⋯ adds **Upload new version** for member files (no API Data tab owns them) | `DataSourceList.tsx`, `DataSourceActions.tsx` |
| New versions | the "Upload new version" dialog takes `api: null`; for **offers** the person column may repeat (pairs are checked by the import) but the product column must be there; wording "person column / product column" | `UploadVersionDialog.tsx` |
| Test | **19** (helpers: suggestions, every check, blocking vs warning, the product sample, names). Checked in the browser (dark + light, desktop + phone, no sideways scroll): the list, the dialog with the real offers file, Member profile blocked by the duplicate Anita, the wrong-case product warning, a real upload (3 rows), **Upload new version** of the offers file (v2 live: 71.00 / 8.00 / 88.00), an offers file with no product-like column | `phase-09-task-9.4c-member-files-lib.test.ts` |

**Found by the test:** choosing "Member offers" before any product column (nothing suggested) crashed the checks (`products[i]` undefined), which would have broken the dialog. Fixed (`== null`) and confirmed in the browser.

Safety net (`run-all.sh --big --slow --compare baseline-9.0.tsv`, 17 min 40 s, incl. the frontend type-check + build): **2 221 passed, 0 failed, "same as the baseline"**; new: 9.4c 19.

### 9.4d ✅ the Design tab's "Personal value" (+ members-only fields, D9-15)

| Part | What | Where |
|---|---|---|
| Per field | under each row (and in the phone sheet), a **Personal value** bar. It's shown when the API's login settings chose member files, or the field already has one. **Unset:** "none: everyone gets the product value · Add". **Set:** "Signed-in users: offers › member_price → products › priceUSD → \"\"". Editing opens two pickers: offers column / profile column, each with "(none)", listing only the chosen files' **sendable** columns (the person column is left out). A "No public value (members only)" switch is available only with a personal value; clearing the last personal value gives the column back. A column the files don't have shows as a red line. Compact cards show the same summary | `ResponseFields.tsx` |
| Members-only cell | `sourceColumn: null` shows "none · members only ×" instead of the column picker (× = choose a column again) | `ResponseFields.tsx` |
| Loading | the Design tab reads `GET …/user-login` (the member files + their columns); value checks skip members-only fields | `DesignTab.tsx`, `lib/api.ts`, `lib/api-types.ts` |
| No files chosen | when the brand has member files but this API chose none: a hint naming them, with the command for this API | `DesignTab.tsx` |
| The command (D9-14) | `node docs/tools/set-user-login.mjs --brand … --api … --profile "…" --offers "…"` [`--discovery`, `--server`, `--off`]: asks for your app email + password (hidden; never printed), runs Test connection, saves login ON (audience brandstore-api, scope loyalty.read, client brandstore-broker, claim email) + the files by name. An unknown file name lists the real ones; a wrong password stops | `docs/tools/set-user-login.mjs` |
| Test | **10** (the chosen files and their sendable columns, the who-wins line in 3 shapes, missing columns). In the browser: cards (narrow) and rows (wide) for the 9.4b design; a real edit (Add → offers › offer_text → summary → **Save design** → stored `{"offers":"offer_text"}`, `category` still without a `member` key); the hint on a fresh API. The command: saved, unknown file refused, wrong password refused, the password nowhere in the output | `phase-09-task-9.4d-personal-value-lib.test.ts` |

**9.4 complete.** A signed-in user now gets their own values end to end:
1. Upload member files (Data → Upload file).
2. Choose them for an API (the command, until 9.7).
3. Mark fields personal in the Design.
4. `/v1` merges per user.

Safety net (`run-all.sh --big --slow --compare baseline-9.0.tsv`, 17 min 22 s, incl. the frontend type-check + build): **2 231 passed, 0 failed, "same as the baseline"**; new: 9.4d 10.

### 9.5 ✅ Design preview "as a member"

| Part | What | Where |
|---|---|---|
| Preview as | in the Design tab's Preview card: **Not signed in** / **A member**. A member = an email box with suggestions from the chosen member files (typed with any case / spaces: trimmed + lowercased like `/v1`, D9-9). Under it: "anita@…: profile row ✓ · 1 offer row for these ids", or "not in the member files: gets the public values" | `PreviewPanel.tsx`, `DesignTab.tsx`, `lib/use-design-checks.ts`, `lib/api.ts` |
| Preview | `POST …/design/preview` takes `asMember`. It runs the SAME merge as `/v1` (`mergeMembers`) on the **unsaved draft** (no plan cache: `designVersion: null`), so a personal value just picked shows before Save. Answer gets `member: {user, filesChosen, profile, offers}`; notes name where a personal value came from ("offers › offer_text"), never the internal column; no member files chosen → a warning | `design/preview.ts`, `v1/member-merge.ts` |
| Member list | `GET …/design/members?search=` → `{members, filesChosen}`: the people in both chosen files, distinct, sorted, at most 20, prefix search (case-insensitive; `%` `_` are plain characters). Owner-only like the rest of the Design | `design/members-list.ts`, `design.controller.ts`, routes |
| Test | **21**: preview as X == `/v1` with X's real token (fake identity provider) for 5 people (in files, mixed case, offers only, not in files); not signed in == the service-token answer; a draft-only personal value shows while `/v1` keeps the saved design; notes only where a rule applied; empty `asMember` → 400; the list (20 cap, sort, prefix, wildcards, no files, another account → 404). In the browser: wide + phone width, light + dark | `phase-09-task-9.5-preview-as.test.mts` |

Test fix found by the 9.5 safety net: `phase-02-task-2.4` checked "cancelled downloads gave their slots back" after a fixed 1 s, counting COPY queries in EVERY database. Under the full run's load Postgres took longer to notice the closed sockets (95/3 once; alone 98/0). Now it waits up to 10 s and counts only its own database. No app code changed.

Safety net (`run-all.sh --big --slow --compare baseline-9.0.tsv`, 18 min 5 s, incl. the frontend type-check + build): **2 252 passed, 0 failed, "same as the baseline"**; new: 9.5 21.

### 9.6 ✅ the contract's credential follows the API's login (D9-16)

| Part | What | Where |
|---|---|---|
| Contract | login ON → `credential: "user"`, `user_header: "Authorization"`, `user_value_format: "Bearer {token}"` (what `/v1` reads a person's token from; the API's own service-header setting doesn't matter). Login OFF → exactly as before. Switching login marks copied contracts **Out of date** ("Credential: service → user", "Token header: X-Api-Key: {token} → Authorization: Bearer {token}"); a design save never lists a credential change (both sides use the same login state, read inside the save's lock) | `agents/contract.ts`, `agents/contract-shape.ts`, `design/design.service.ts`, `testing/testing.service.ts` (loads the login settings) |
| Checklist | **Same credential as the agent**: shown for a user contract, or when Jivox's agent says something else (✗ with the fix: Studio, or the login command). A plain service contract for a service agent shows exactly the 5.4 rows. For a user contract, Token group: **/v1 can check the person's token** (the provider's RSA signing keys reachable; ✗ "Jivox would get 503"), **Studio Test login** (a reminder: its token is what Jivox verifies with; 5 min on the Render Keycloak → Test login again just before Submit), **A service token for the live call below** (only a skip without one), "A token is registered in Studio" skipped. The live call still runs with the service token (`/v1` takes both, D9-10) | `agents/contract-check.ts` |
| Jivox answers | `CREDENTIAL` from Jivox now explains the rule (login ON → user) instead of "we always send service" | `agents/jivox-answers.ts` |
| Submit / Activate | unchanged: we send no token; Jivox uses its saved Test-login token | — |
| Test | **26**: OFF as before (keys, rows); ON (keys, no token in the document, rest identical, out of date + the agents list, bearer setting irrelevant); the checklist rows; Jivox's side differs both ways; OFF again = the starting rows, not out of date; Jivox's verification simulated (sample_request + a non-member Test-login token → 200, no-store, success, every id once; an old token → 401 TOKEN_EXPIRED); provider down → ✗; a design save while ON. In the browser: the Token group for a user contract | `phase-09-task-9.6-credential-user.test.mts` |

Safety net (`run-all.sh --big --slow --compare baseline-9.0.tsv`, 18 min 28 s, incl. the frontend type-check + build): **2 278 passed, 0 failed, "same as the baseline"**; new: 9.6 26.

### 9.7 ✅ the Login tab (D9-17)

| Part | What | Where |
|---|---|---|
| Tab | `/brands/:slug/apis/:apiSlug/login`, between Test and Jivox | `pages/ApiPage.tsx`, `App.tsx` |
| Switch | User login ON / OFF (role switch + "On/Off"). When it changes and the API has agents: "Saving changes the contract of N Jivox agents (credential service → user)"; after the save a toast with "Open Jivox tab" | `components/apis/login/LoginTab.tsx` |
| Identity provider | discovery address + **Test connection** (steps ✓/✗ with ms, problems, warnings; "a sleeping free server can take up to a minute"); a good test fills the issuer + signing keys address. **Use the BrandStore Keycloak** fills the Render address (+ audience brandstore-api, scope loyalty.read, client brandstore-broker where empty). Saved settings are tested once when the tab opens | same |
| Token rules | audience, required scope, allowed clients (chips: Enter / Add, × to remove, same rule as the server), who the person is (email / sub / username) | same |
| Member files | two pickers (only member files of that kind; "Profile · 1 person", "Offers · 100,001 rows"); links to the brand page and the Design tab | same |
| Paste into Jivox Studio | Authorization URL, Token URL, Scopes (openid email + the required scope), User ID claim, each with Copy (after a good test) | same, `lib/user-login.ts` (`studioValues`) |
| Save bar | sticky: Saved / Unsaved changes / the first reason it can't save (ON without a tested address; the address changed after the test; the same file twice); Discard; 409 → "Someone saved these settings" → Reload; server details under their field; leaving with unsaved changes asks | same, `lib/user-login.ts` (`saveBlockers`, `toLoginInput`, `sameLogin`) |
| Try a token (9.7b) | `POST …/user-login/try-token {token}` → with the SAVED settings, exactly `checkUserToken` (/v1's check): ok / what /v1 would answer (status + code + reason), the person, when it expires, what the token says (iss, aud, azp, scope, typ, alg, sub: never the token or its signature), the member rows (profile ✓, N offer rows; none → public values). Login OFF → "fine, but /v1 refuses it". An `rtk_` token or plain text is explained. 409 `USER_LOGIN_NOT_SET` before a provider is saved; 30 tries / minute / user (429 `TOO_MANY_TOKEN_TRIES`); bodies are never logged | `user-login.{schemas,service,controller}.ts`, `apis.routes.ts`, the tab's TryToken card |
| Design tab | the "member files not chosen" hint now links to the Login tab (no command) | `design/DesignTab.tsx` |
| Tests | **16** helper rules (`phase-09-task-9.7-login-tab-lib.test.ts`) + **20** Try a token (`phase-09-task-9.7-try-token.test.mts`: member / mixed case / non-member; expired, audience, client, scope, forged → the same status as /v1; rtk_ / text; login OFF; 409; 400; 404 / 401; 429; nothing in the server log). In the browser: load + automatic test, OFF → warning → Save (contract became "service") → ON → Save, the BrandStore Keycloak button (blocked until tested; the Render Keycloak woke in ~8 s) → Discard; a refused token; phone width + dark mode | |

Safety net (`run-all.sh --big --slow --compare baseline-9.0.tsv`, 18 min 37 s): **2 314 passed, 0 failed, "same as the baseline"**; new: 9.7 16 + 20. The Design-tab hint edit came after the run's build check: `npm run build` again afterwards ✓.

**Follow-up (the user, 2026-12-11): "in the Data tab I don't see member profile / offers".** The API's Data tab now has a note: it's the product file; member files are uploaded on the brand page, then chosen on the Login tab, with **Upload member file** → `/brands/:slug?upload=member_profile`, which opens the brand page's upload dialog with Member profile picked (the param is removed, so a reload doesn't reopen it). The Login tab's member-files link opens the same. Files: `data/DataTab.tsx`, `pages/BrandPage.tsx`, `data/UploadFileDialog.tsx` (`initialKind`), `login/LoginTab.tsx`.
Safety net after the follow-up: **2 315 passed, 0 failed, "same as the baseline"** (17 min 43 s).

### 9.7e ✅ Sign in as a test user (D9-18)

The user asked (2026-12-12): "how can I check that I get personalized data… let a user generate their token and curl with it".

| Part | What | Where |
|---|---|---|
| Keycloak | public client `api-platform-tester` (PKCE S256, aud brandstore-api mapper, loyalty.read optional, password logins off). `bash keycloak/tester-client.sh setup <app origin>…` creates it or replaces its app addresses through the admin API (no redeploy; `RENDER=1` for Render's); `show` lists them. Also in `realm-brandstore.json` (localhost:5173 / 5174) for a fresh Keycloak | `keycloak/tester-client.sh`, `keycloak/realm-brandstore.json` |
| Card "Test as a signed-in person" | **Sign in as a test user** → a pop-up with Keycloak's login page (pop-ups blocked or a browser without them → the same tab, and the return page brings you back) → "Signed in as anita@…", a countdown, **Copy token**, **Sign in again**, **Forget**; a ready **curl** (the Test tab's request with `Authorization: Bearer <token>`); **Call /v1 now** → HTTP status + a table: per id and key, not signed in vs this person, changed values first and highlighted. Warnings: login OFF; the tester not in Allowed clients → **Allow test sign-ins** (then Save); a draft API (404) | `components/apis/login/TestSignIn.tsx`, `lib/test-signin.ts` |
| Return page | `/oauth/test-signin` (no app layout): a pop-up posts the code to the Login tab (same origin, the state must match) and closes; the same tab finishes the exchange with the PKCE verifier kept in sessionStorage, hands the token over once, and goes back | `pages/TestSignInCallback.tsx`, `App.tsx` |
| Dev server | `/v1` proxied to the backend (the card calls /v1 from the page) | `frontend/vite.config.ts` |
| Tests | **16** the real flow on the Mac's Keycloak (`phase-09-task-9.7e-test-signin.sh`: the client's rules incl. CORS / PKCE / redirect / no password grant; the token's claims; 401 until allowed, then Anita's 70 vs the public 79.99; Try a token agrees; nothing secret printed) + **9** helpers (`phase-09-task-9.7e-test-signin-lib.test.ts`). In the browser: Allow test sign-ins → Save; Sign in opens Keycloak's page with our client, PKCE and return page; the return page refuses a sign-in it didn't start. The password step itself is the user's (Claude doesn't type test passwords) | |

Safety net (`run-all.sh --big --slow --compare baseline-9.0.tsv`, 17 min 31 s): **2 340 passed, 0 failed, "same as the baseline"**; new: 9.7e 16 + 9.

**Follow-up (2026-12-12): the Personal value box made understandable** (the user: "it is not looking good, fix it so the user can understand"). Under each row: "Signed-in shoppers get [their offer member_price] · if they have no row: the product value (priceUSD)". Open: "Personal value for `current_price`", numbered steps ① Their offer for this product (the file named) ② Their profile ③ No row for them, or not signed in → they get … + "Members only: don't send the product value to anyone". New warning when a member column is named like ANOTHER Jivox field (the user had put offers › current_price on the currency row): "set it on that row instead" (`personalLooksMisplaced`, 9.4d test now 12). The phone card says "Signed-in: their offer …, else the product value". Files: `design/ResponseFields.tsx`, `lib/member-files.ts`, `phase-09-task-9.4d-personal-value-lib.test.ts`.
Safety net after it: **2 342 passed, 0 failed, "same as the baseline"** (17 min 44 s).

### 9.7f ✅ which tokens /v1 needs (D9-19)

| Part | What | Where |
|---|---|---|
| DB | `api_user_login.token_mode` (`either` default · `both` · `user_only`) | migration `20261214100000_user_login_token_mode` |
| /v1 | reads both headers apart (the service token: X-Api-Key, or Bearer rtk_…; a person's: a JWT in Bearer). Only a person's → user mode, refused in "both" ("add X-Api-Key"); only a service token → as before, refused in "both" ("add Authorization: Bearer …") and "user_only"; both → BOTH checked (revoked / expired either one → 401), the person's answer, the service token counted as used. Login OFF → as before. The mode comes from the same query as the token (no extra round trip) | `v1/v1.service.ts` (`readTokens`, `resolveService`) |
| Settings | `tokenMode` saved / returned (wrong value → 400) | `user-login.{schemas,service}.ts` |
| Contract | "both" → `service_header` (the API's style) + `user_header`; "Out of date" names "X-Api-Key: {token} + Authorization: Bearer {token}" | `agents/contract.ts`, `contract-shape.ts`, `design.service.ts`, `testing.service.ts` |
| Checklist | "both": the service token rows are the normal ones again (Jivox sends it); both + the Bearer style → format ✗ ("can't share the Authorization header"); "both" / "user_only": the live call is skipped (it can't sign in as Studio's Test login: use the Login tab's test card) | `agents/contract-check.ts` |
| Login tab | "Which tokens /v1 needs" (3 choices with a line each) under the switch; both + Bearer style → warning + **Switch to X-Api-Key**; the agent warning also when "both" comes / goes; the test card's **Send: The person's token / The service token / Both** (the default follows the mode; the service token picked from the API's tokens, its value fetched only when sent; "Both" off for the Bearer style) → the curl and Call /v1 now use it | `login/LoginTab.tsx`, `login/TestSignIn.tsx`, `lib/test-signin.ts` (`headersFor`), `lib/user-login.ts`, `lib/api-types.ts` |
| Tests | **17** (`phase-09-task-9.7f-token-mode.test.mts`: default, 400, every mode × person / service / both / both with a revoked service token / both with an expired person token / nothing, login OFF, the contract in 3 modes, the checklist) + the 9.7e helper test now 13 (headers, both impossible with Bearer, curl with two headers). In the browser: the setting, the text per mode, the agent warning | |

Safety net (`run-all.sh --big --slow --compare baseline-9.0.tsv`, 18 min 48 s): **2 362 passed, 0 failed, "same as the baseline"**; new: 9.7f 17.

**Follow-up (2026-12-14): long JSON lines no longer stretch the Jivox tab** (the user: "when Jivox's answer block is open it breaks the UI"). The shared `JsonBlock` wraps long lines inside its box (pre-wrap, indentation kept); the details blocks are `min-w-0`. Jivox's qa-auto5 answer `TEST_TOKEN_REQUIRED` ("credential is user, so the one verification call needs a dummy token in test_user_token…") now gets its own hint instead of the catch-all "Our API refused Jivox's token". **Finding:** with credential "user", Jivox's Submit DOES need `test_user_token` (D9-7 assumed Studio's Test login token): next change. Files: `test/result-bits.tsx`, `jivox/JivoxSection.tsx`, `agents/jivox-answers.ts`.
Safety net (clean rerun; the first run was hit by a dev-server restart from an edit during it, 2.3 alone 56/0): **2 363 passed, 0 failed, "same as the baseline"**.
