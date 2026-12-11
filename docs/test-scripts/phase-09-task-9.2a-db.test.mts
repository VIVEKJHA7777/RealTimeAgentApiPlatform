// Task 9.2a: storage for user login (Phase 9). Additions only: what existed must be untouched.
//   1. existing data: every data source is role = public with no product column; no API has login settings
//   2. data_sources.role rules (rolled back): member_offers needs its product column (a real one, not the user
//      column), the other roles must not have one, unknown roles refused
//   3. api_user_login rules (rolled back): defaults (= off), switched on only with issuer + keys, one row per API,
//      the API and both member sources of the SAME brand, two different member files, sizes, claims, version
//   4. deletes (rolled back): API deleted → its settings go; a member file in use can't be deleted;
//      deleting a whole brand still works (everything goes together)
//   5. the new keys: apis (id, organization_id) unique; the /v1 token lookup plan unchanged (still by token hash)
//   cd backend && npx tsx ../docs/test-scripts/phase-09-task-9.2a-db.test.mts      (DB_URL=… for another database)
import { createRequire } from 'node:module';
import { env } from '../../backend/src/config/env.ts';
const pg = createRequire(new URL('../../backend/package.json', import.meta.url))('pg') as typeof import('pg');

let pass = 0, fail = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  ok ? pass++ : fail++;
  console.log(`${ok ? '✔' : '✘'} ${name}${ok ? '' : `\n   got ${JSON.stringify(a)}\n   exp ${JSON.stringify(b)}`}`);
};
const db = new pg.Client({ connectionString: process.env.DB_URL ?? env.DATABASE_URL });
await db.connect();
const q = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows;
const id = (p: string) => `${p}_t92a_${Math.random().toString(36).slice(2, 10)}`;
// SET CONSTRAINTS ALL IMMEDIATE: run the deferred checks (member files in use) now, as COMMIT would
const tryIt = async (sql: string, params: unknown[] = []) => {
  await db.query('SAVEPOINT s');
  try { await db.query(sql, params); await db.query('SET CONSTRAINTS ALL IMMEDIATE'); await db.query('SET CONSTRAINTS ALL DEFERRED'); await db.query('RELEASE SAVEPOINT s'); return 'ok'; }
  catch (e) { await db.query('ROLLBACK TO SAVEPOINT s'); const x = e as { constraint?: string; code?: string }; return x.constraint ?? x.code; }
};
async function brand(sources: { role?: string; product?: string | null }[] = [{}]) {
  const [u, o] = [id('u'), id('o')];
  await q(`INSERT INTO users (id, email, password_hash, updated_at) VALUES ($1, $2, 'x', now())`, [u, `${u}@test.com`]);
  await q(`INSERT INTO organizations (id, owner_id, name, slug, updated_at) VALUES ($1, $2, 'T', $1, now())`, [o, u]);
  const ds: string[] = [];
  for (const s of sources) {
    const d = id('d');
    await q(`INSERT INTO data_sources (id, organization_id, name, kind, id_column, role, product_column, updated_at)
             VALUES ($1, $2, $1, 'upload', 'email', $3::data_source_role, $4, now())`, [d, o, s.role ?? 'public', s.product ?? null]);
    ds.push(d);
  }
  const a = id('a');
  await q(`INSERT INTO apis (id, organization_id, data_source_id, name, slug, updated_at) VALUES ($1, $2, $3, 'A', $1, now())`, [a, o, ds[0]]);
  return { org: o, api: a, ds };
}

// ── 1. existing data ──
console.log('— existing data (this database, nothing written)');
const MIGRATED = `(SELECT finished_at FROM _prisma_migrations WHERE migration_name = '20261211100000_user_login_settings')`;
// only sources that existed BEFORE the migration (later tests, e.g. 9.2b, make member files on purpose)
const [ex] = await q(`SELECT count(*)::int AS n, count(*) FILTER (WHERE role = 'public')::int AS pub, count(*) FILTER (WHERE product_column IS NULL)::int AS nop FROM data_sources WHERE created_at < ${MIGRATED}`);
eq(`every data source that existed before 9.2a (${ex.n}) is role public with no product column`, [ex.pub, ex.nop], [ex.n, ex.n]);
const [lg] = await q(`SELECT count(*)::int AS n FROM api_user_login l JOIN apis a ON a.id = l.api_id WHERE a.created_at < (SELECT finished_at FROM _prisma_migrations WHERE migration_name = '20261211100000_user_login_settings')`);
eq('no API made before 9.2a has login settings', lg.n, 0);
eq('the new column defaults: role = public, product_column = null', (await q(`SELECT column_name, column_default, is_nullable FROM information_schema.columns WHERE table_name = 'data_sources' AND column_name IN ('role', 'product_column') ORDER BY 1`)).map(r => [r.column_name, r.column_default, r.is_nullable]), [['product_column', null, 'YES'], ['role', "'public'::data_source_role", 'NO']]);

// ── 2. role rules ──
console.log('— data_sources.role rules (rolled back)');
await q('BEGIN');
const b = await brand();
const ds = (role: string, product: string | null, idCol = 'email') => tryIt(
  `INSERT INTO data_sources (id, organization_id, name, kind, id_column, role, product_column, updated_at) VALUES ($1, $2, $1, 'upload', $5, $3::data_source_role, $4, now())`,
  [id('d'), b.org, role, product, idCol]);
eq('public / member_profile without a product column → saved', [await ds('public', null), await ds('member_profile', null)], ['ok', 'ok']);
eq('member_offers with a product column (email + sku) → saved', await ds('member_offers', 'sku'), 'ok');
eq('member_offers WITHOUT a product column → refused', await ds('member_offers', null), 'data_sources_product_column');
eq('public / member_profile WITH a product column → refused', [await ds('public', 'sku'), await ds('member_profile', 'sku')], ['data_sources_product_column', 'data_sources_product_column']);
eq('product column = the user column, empty, or over 200 → refused', [await ds('member_offers', 'email'), await ds('member_offers', ''), await ds('member_offers', 'x'.repeat(201))], ['data_sources_product_column', 'data_sources_product_column', 'data_sources_product_column']);
eq('an unknown role → refused (not a role)', await ds('vip', null), '22P02');

// ── 3. api_user_login rules ──
console.log('— api_user_login rules (rolled back)');
const m = await brand([{}, { role: 'member_profile' }, { role: 'member_offers', product: 'sku' }]);
const other = await brand([{}, { role: 'member_profile' }]);
eq('a minimal row (api + its brand) → saved', await tryIt(`INSERT INTO api_user_login (api_id, organization_id, updated_at) VALUES ($1, $2, now())`, [m.api, m.org]), 'ok');
const [d0] = await q(`SELECT enabled, issuer, user_claim, allowed_clients, version, member_profile_source_id FROM api_user_login WHERE api_id = $1`, [m.api]);
eq('its defaults = OFF: enabled false, no issuer, claim email, no clients, version 0, no member file', d0, { enabled: false, issuer: null, user_claim: 'email', allowed_clients: [], version: 0, member_profile_source_id: null });
eq('a second row for the same API → refused (one per API)', await tryIt(`INSERT INTO api_user_login (api_id, organization_id, updated_at) VALUES ($1, $2, now())`, [m.api, m.org]), 'api_user_login_pkey');
const upd = (set: string, p: unknown[] = []) => tryIt(`UPDATE api_user_login SET ${set} WHERE api_id = $1`, [m.api, ...p]);
eq('switched on without issuer / without keys → refused', [await upd(`enabled = true`), await upd(`enabled = true, issuer = 'https://kc/realms/b'`), await upd(`enabled = true, jwks_url = 'https://kc/certs'`)], ['api_user_login_enabled_complete', 'api_user_login_enabled_complete', 'api_user_login_enabled_complete']);
eq('switched on with issuer + keys + audience + scope + clients + claim sub → saved',
  await upd(`enabled = true, issuer = 'https://kc/realms/b', jwks_url = 'https://kc/certs', audience = 'brandstore-api', required_scope = 'loyalty.read', allowed_clients = ARRAY['brandstore-broker'], user_claim = 'sub'`), 'ok');
eq('an unknown claim → refused', await upd(`user_claim = $2::user_claim`, ['phone']), '22P02');
eq('its own brand\'s profile + offers files → saved', await upd(`member_profile_source_id = $2, member_offers_source_id = $3`, [m.ds[1], m.ds[2]]), 'ok');
eq('the same file as profile AND offers → refused', await upd(`member_offers_source_id = member_profile_source_id`), 'api_user_login_two_sources');
eq('a member file of ANOTHER brand → refused (composite key)', await upd(`member_profile_source_id = $2`, [other.ds[1]]), 'api_user_login_member_profile_source_id_organization_id_fkey');
eq('settings for an API under the wrong brand → refused', await tryIt(`INSERT INTO api_user_login (api_id, organization_id, updated_at) VALUES ($1, $2, now())`, [other.api, m.org]), 'api_user_login_api_id_organization_id_fkey');
eq('sizes: issuer 501, audience 201, scope 201, discovery 2001, 21 clients → refused; issuer 500 fine',
  [await upd(`issuer = $2`, ['h'.repeat(501)]), await upd(`audience = $2`, ['a'.repeat(201)]), await upd(`required_scope = $2`, ['s'.repeat(201)]), await upd(`discovery_url = $2`, ['d'.repeat(2001)]),
    await upd(`allowed_clients = $2`, [Array.from({ length: 21 }, (_, i) => `c${i}`)]), await upd(`issuer = $2`, ['h'.repeat(500)])],
  ['api_user_login_sizes', 'api_user_login_sizes', 'api_user_login_sizes', 'api_user_login_sizes', 'api_user_login_sizes', 'ok']);
eq('version below 0 → refused', await upd(`version = -1`), 'api_user_login_version');

// ── 4. deletes ──
console.log('— deletes (rolled back)');
eq('the "member file in use" keys are checked at commit (deferred), so cascades can finish first',
  (await q(`SELECT conname, condeferred FROM pg_constraint WHERE conrelid = 'api_user_login'::regclass AND contype = 'f' ORDER BY 1`)).map(r => [r.conname.replace('api_user_login_', '').replace('_organization_id_fkey', ''), r.condeferred]),
  [['api_id', false], ['member_offers_source_id', true], ['member_profile_source_id', true]]);
eq('a member file in use can\'t be deleted', await tryIt(`DELETE FROM data_sources WHERE id = $1`, [m.ds[1]]), 'api_user_login_member_profile_source_id_organization_id_fkey');
const del = await brand([{}, { role: 'member_profile' }]);
await q(`INSERT INTO api_user_login (api_id, organization_id, member_profile_source_id, updated_at) VALUES ($1, $2, $3, now())`, [del.api, del.org, del.ds[1]]);
await q(`DELETE FROM apis WHERE id = $1`, [del.api]);
eq('API deleted → its login settings go with it; the member file stays (and is free to delete)', [(await q(`SELECT count(*)::int AS n FROM api_user_login WHERE api_id = $1`, [del.api]))[0].n, await tryIt(`DELETE FROM data_sources WHERE id = $1`, [del.ds[1]])], [0, 'ok']);
eq('a whole brand (API + settings + member files) deletes in one go', await tryIt(`DELETE FROM organizations WHERE id = $1`, [m.org]), 'ok');
eq('  … nothing of it left', (await q(`SELECT (SELECT count(*) FROM apis WHERE organization_id = $1)::int + (SELECT count(*) FROM data_sources WHERE organization_id = $1)::int + (SELECT count(*) FROM api_user_login WHERE organization_id = $1)::int AS n`, [m.org]))[0].n, 0);
await q('ROLLBACK');

// ── 5. keys + the /v1 lookup ──
console.log('— keys and the /v1 lookup');
eq('apis has the new unique (id, organization_id) key', (await q(`SELECT count(*)::int AS n FROM pg_indexes WHERE tablename = 'apis' AND indexname = 'apis_id_organization_id_key'`))[0].n, 1);
// The plan itself depends on table sizes (tiny dev tables flip between paths, before AND after 9.2a), so we
// check what 9.2a could have changed: the /v1 lookup doesn't involve the new table or the new key, and the
// token-hash index is still there. /v1 speed itself is the 4.8 load test (run-all).
const plans: string[] = [];
for (const off of ['', 'SET LOCAL enable_seqscan = off', 'SET LOCAL enable_seqscan = off; SET LOCAL enable_nestloop = off']) {
  await q('BEGIN'); for (const st of off.split(';').filter(Boolean)) await q(st);
  plans.push((await q(`EXPLAIN SELECT t.id FROM api_tokens t JOIN apis a ON a.id = t.api_id WHERE t.token_hash = 'x'`)).map(r => r['QUERY PLAN']).join(' '));
  await q('ROLLBACK');
}
eq('the /v1 token lookup never touches api_user_login (3 planner settings)', plans.map((p) => /api_user_login/.test(p)), [false, false, false]);
// With more rows Postgres may reach apis through the NEW (id, organization_id) key instead of apis_pkey: both are
// unique and start with id, so the cost is the same (found in run-all; /v1 speed = the 4.8 load test).
eq('  apis is reached only through a unique key on id (apis_pkey or the new key), never a scan of apis when scans are off',
  plans.slice(1).map((p) => /on apis a/.test(p) ? /(apis_pkey|apis_id_organization_id_key) on apis a/.test(p) : true), [true, true]);
eq('the token-hash unique index is still there', (await q(`SELECT count(*)::int AS n FROM pg_indexes WHERE tablename = 'api_tokens' AND indexname = 'api_tokens_token_hash_key'`))[0].n, 1);
eq('nothing left behind by this test', (await q(`SELECT count(*)::int AS n FROM organizations WHERE id LIKE 'o_t92a_%'`))[0].n, 0);

await db.end();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
