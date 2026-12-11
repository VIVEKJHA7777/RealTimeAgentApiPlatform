// Task 9.6: the contract's credential follows the API's user login (D9-16).
//   A  login OFF: credential "service" + the service header, exactly as before (no user_* keys, no new checklist rows)
//   B  login ON: credential "user", user_header Authorization, user_value_format "Bearer {token}", no service_* keys,
//      no token in the document; the agent's contract is "out of date" (credential + header changes named)
//   C  the checklist for a "user" contract: credential row, the provider's signing keys, the Test login reminder,
//      the service token only for the live call (and only a skip without one), the live call still runs
//   D  Jivox's side differs: agent "service" while login ON → ✗ (fix in Studio); agent "user" while OFF → ✗ (fix: login)
//   E  Jivox's verification, simulated: the contract's sample_request sent to /v1 with a signed-in person's token
//      (not a member: public values) → 2xx, no-store, success, every id once; an expired Test login → 401 TOKEN_EXPIRED
//   F  provider down → the keys row ✗, not ready; a design save while ON doesn't list a credential change
//   cd backend && npx tsx ../docs/test-scripts/phase-09-task-9.6-credential-user.test.mts     (API=… DB_URL=… for another backend)
import { createSign, generateKeyPairSync, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';

const pg = createRequire(new URL('../../backend/package.json', import.meta.url))('pg') as typeof import('pg');
const API = (process.env.API ?? 'http://localhost:4000/api').replace(/^(?!http)/, 'http://');
const V1 = API.replace(/\/api$/, '/v1');
const CSV = new URL('../test-data/csv/', import.meta.url);
const db = new pg.Client({ connectionString: process.env.DB_URL ?? 'postgresql://api_platform:api_platform_dev_pw@localhost:5432/api_platform_dev' });
await db.connect();
let pass = 0, fail = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  ok ? pass++ : fail++;
  console.log(`${ok ? '✔' : '✘'} ${name}${ok ? '' : `\n   got ${JSON.stringify(a)}\n   exp ${JSON.stringify(b)}`}`);
};
let cookie = '';
async function call(method: string, path: string, body?: unknown, form?: FormData) {
  const r = await fetch(API + path, { method, headers: { cookie, ...(body !== undefined && { 'content-type': 'application/json' }) }, body: form ?? (body !== undefined ? JSON.stringify(body) : undefined) });
  const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
  const text = await r.text(); let json: any = null; try { json = JSON.parse(text); } catch { /* */ }
  return { status: r.status, json, text };
}
const tag = randomBytes(4).toString('hex');
const EMAIL = `cu-${tag}@test.com`;
await call('POST', '/auth/signup', { email: EMAIL, password: 'password123' });
const S = (await call('POST', '/organizations', { name: 'Credential user', slug: `cu-${tag}` })).json.organization.slug;
const f = new FormData(); f.append('file', new Blob([readFileSync(new URL('e2e-products-v1.csv', CSV))]), 'p.csv'); f.append('idColumn', 'sku'); f.append('name', 'Products');
const up = (await call('POST', `/organizations/${S}/data-sources`, undefined, f)).json;
for (let i = 0; i < 300; i++) { const st = (await call('GET', `/organizations/${S}/data-sources/${up.dataSource.id}/imports/${up.import.id}`)).json.import.status; if (st !== 'queued' && st !== 'running') break; await new Promise((ok) => setTimeout(ok, 100)); }

// A fake identity provider (its signing keys), and tokens like Keycloak's for a signed-in person
const key = generateKeyPairSync('rsa', { modulusLength: 2048 });
let idpUp = true;
const idp = http.createServer((_q, res) => {
  if (!idpUp) { res.writeHead(503); res.end(); return; }
  res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ keys: [{ ...key.publicKey.export({ format: 'jwk' }), kid: 'k', alg: 'RS256', use: 'sig' }] }));
});
await new Promise<void>((ok) => idp.listen(0, '127.0.0.1', ok));
const ISS = `http://127.0.0.1:${(idp.address() as { port: number }).port}/realms/cu`;
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
function tokenFor(email: string, expIn = 300) {
  const h = b64({ alg: 'RS256', typ: 'JWT', kid: 'k' }), now = Math.floor(Date.now() / 1000);
  const p = b64({ iss: ISS, typ: 'Bearer', azp: 'b', aud: 'brandstore-api', scope: 'loyalty.read', email, email_verified: true, sub: email, iat: now - 600, exp: now + expIn });
  const s = createSign('RSA-SHA256'); s.update(`${h}.${p}`);
  return `${h}.${p}.${s.sign(key.privateKey).toString('base64url')}`;
}

const SLUG = 'cu-api', base = `/organizations/${S}/apis/${SLUG}`;
await call('POST', `/organizations/${S}/apis`, { name: SLUG, slug: SLUG, dataSourceId: up.dataSource.id });
const DESIGN = { idField: { responseKey: 'id' }, request: { method: 'GET', query: { ids: '{item_id}', market: 'US' }, maxIdsPerCall: 25 }, fields: [
  { jivoxColumn: 'sub_title', sourceColumn: 'Product Name', responseKey: 'name', type: 'string' },
  { jivoxColumn: 'current_price', sourceColumn: 'priceUSD', responseKey: 'price', type: 'float' },
] };
await call('PUT', `${base}/design`, { version: 0, ...DESIGN });
const tok = (await call('POST', `${base}/tokens`, { name: 'svc' })).json;
await call('POST', `${base}/publish`);
const agentId = (await call('POST', `${base}/agents`, { name: 'Agent 1', tokenId: tok.tokenInfo.id, fields: ['sub_title', 'current_price'] })).json.agent.id;
const contract = async () => (await call('GET', `${base}/agents/${agentId}/contract`)).json;
const check = async () => (await call('POST', `${base}/agents/${agentId}/contract/check`)).json;
const row = (c: any, id: string) => c.checks.find((x: any) => x.id === id);
const ids = (c: any) => c.checks.map((x: any) => x.id).join(' ');
const login = async (enabled: boolean) => {
  const v = (await call('GET', `${base}/user-login`)).json.userLogin.version;
  return call('PUT', `${base}/user-login`, { version: v, enabled, issuer: ISS, jwksUrl: `${ISS}/certs`, audience: 'brandstore-api', requiredScope: 'loyalty.read', userClaim: 'email' });
};
const headerKeys = (d: any) => Object.keys(d).filter((k) => /credential|_header|_value_format/.test(k));

console.log('— A. login OFF: as before');
const off = await contract();
eq('credential "service" + X-Api-Key: {token}; no user_* keys', [off.document.credential, off.document.service_header, off.document.service_value_format, headerKeys(off.document)], ['service', 'X-Api-Key', '{token}', ['credential', 'service_header', 'service_value_format']]);
const offCheck = await check();
const OFF_IDS = ids(offCheck);
eq('the checklist has no credential / login rows (exactly the 5.4 rows)', ['credential', 'login_keys', 'test_login'].filter((id) => row(offCheck, id)), []);
await call('POST', `${base}/agents/${agentId}/contract/taken`, { how: 'copy', designVersion: off.designVersion, document: off.document });

console.log('— B. login ON: credential user');
eq('login switched ON', (await login(true)).status, 200);
const on = await contract();
eq('credential "user", Authorization: Bearer {token}, no service_* keys', [on.document.credential, on.document.user_header, on.document.user_value_format, headerKeys(on.document)], ['user', 'Authorization', 'Bearer {token}', ['credential', 'user_header', 'user_value_format']]);
eq('  no token in the document', JSON.stringify(on.document).includes(tok.token) || /eyJ|rtk_/.test(JSON.stringify(on.document)), false);
eq('  the rest is unchanged (fields, request, call rules)', [on.document.fields, on.document.request, on.document.call_rules], [off.document.fields, off.document.request, off.document.call_rules]);
eq('  the copied contract is out of date: credential + header named', on.contract.changes, ['Credential: service → user', 'Token header: X-Api-Key: {token} → Authorization: Bearer {token}']);
const listed = (await call('GET', `${base}/agents`)).json.agents.find((a: any) => a.id === agentId);
eq('  …also in the agents list', [listed.contract.outOfDate, listed.contract.changes.length], [true, 2]);
eq('  the API\'s own header setting doesn\'t matter: bearer service header → still Authorization: Bearer {token}', await (async () => {
  await call('PATCH', base, { authHeader: 'bearer' }); const d = (await contract()).document; await call('PATCH', base, { authHeader: 'x_api_key' }); return [d.credential, d.user_header, d.user_value_format];
})(), ['user', 'Authorization', 'Bearer {token}']);

console.log('— C. the checklist for a user contract');
const c1 = await check();
eq('credential row: skipped (agent not read from Jivox), says "user"', [row(c1, 'credential').status, row(c1, 'credential').detail.startsWith('The contract says "user"')], ['skip', true]);
eq('/v1 can check the person\'s token: keys found', [row(c1, 'login_keys').status, row(c1, 'login_keys').detail], ['pass', `Signing keys of ${ISS}: 1 RSA key`]);
eq('Test login: a reminder (skip), mentions expiry', [row(c1, 'test_login').status, /expires/.test(row(c1, 'test_login').detail)], ['skip', true]);
eq('the service token is "for the live call below" ✓; Studio token row skipped', [row(c1, 'token').label, row(c1, 'token').status, row(c1, 'token_in_studio').status], ['A service token for the live call below', 'pass', 'skip']);
eq('the live call still runs (with the service token) and passes; refused without a token', ['status_2xx', 'no_store', 'success', 'ids_once', 'fields_typed', 'needs_token'].map((id) => row(c1, id)?.status), ['pass', 'pass', 'pass', 'pass', 'pass', 'pass']);
eq('format row names the credential', /credential user, Authorization: Bearer \{token\}/.test(row(c1, 'format').detail), true);
await call('PATCH', `${base}/agents/${agentId}`, { tokenId: null });
const c2 = await check();
eq('no service token linked: token row is a SKIP (Jivox doesn\'t need it), live call skipped with the reason', [row(c2, 'token').status, row(c2, 'live').status, /Test login token/.test(row(c2, 'live').detail)], ['skip', 'skip', true]);
await call('PATCH', `${base}/agents/${agentId}`, { tokenId: tok.tokenInfo.id });

console.log('— D. Jivox\'s side differs');
const setInfo = (credential: string | null) => db.query(`UPDATE jivox_agents SET agent_info = $1, agent_info_at = now() WHERE id = $2`, [{ feedType: 'product', idColumn: 'item_id', boundFields: ['sub_title', 'current_price'], credential, serviceTokenRegistered: true, schema: [], contracts: { activeVersion: null, versions: [] } }, agentId]);
await setInfo('service');
let c = await check();
eq('agent "service" while login ON → ✗ with a Studio fix, not ready', [row(c, 'credential').status, row(c, 'credential').fix.place, c.ready], ['fail', 'studio', false]);
await setInfo('user');
eq('agent "user" while login ON → ✓', row(await check(), 'credential').status, 'pass');
await login(false);
c = await check();
eq('agent "user" while login OFF → ✗, fix: switch login ON', [row(c, 'credential').status, row(c, 'credential').fix.place], ['fail', 'settings']);
await setInfo('service');
eq('agent "service" while OFF → no credential row (as before 9.6)', row(await check(), 'credential'), undefined);
await db.query(`UPDATE jivox_agents SET agent_info = NULL, agent_info_at = NULL WHERE id = $1`, [agentId]);
eq('login OFF again: the same checklist rows as at the start', ids(await check()), OFF_IDS);
eq('  and the contract is back to the copied one (not out of date)', (await contract()).contract.outOfDate, false);

console.log('— E. Jivox\'s verification, simulated');
await login(true);
const sample = (await contract()).document.sample_request as Record<string, string>;
const url = `${V1}/${S}/${SLUG}?${new URLSearchParams(sample)}`;
const r = await fetch(url, { headers: { authorization: `Bearer ${tokenFor('jivox-test@brandstore.test')}` } });
const body: any = await r.json();
const sent = sample.ids.split(',');
eq('Test-login token (not a member) → 200, no-store, success, every sample id once', [r.status, /no-store/.test(r.headers.get('cache-control') ?? ''), body.status, sent.every((id) => body.data.filter((d: any) => d.id === id).length === 1)], [200, true, 'success', true]);
const old = await fetch(url, { headers: { authorization: `Bearer ${tokenFor('jivox-test@brandstore.test', -120)}` } });
eq('a Test login older than its lifespan → 401 TOKEN_EXPIRED (do Test login again)', [old.status, ((await old.json()) as any).errors?.[0]?.error_code], [401, 'TOKEN_EXPIRED']);

console.log('— F. provider down · design save');
idpUp = false;
await new Promise((ok) => setTimeout(ok, 50));
c = await check();
eq('keys unreachable → login_keys ✗ (says 503 for Jivox), not ready', [row(c, 'login_keys').status, /503/.test(row(c, 'login_keys').detail), c.ready], ['fail', true, false]);
idpUp = true;
const d = (await call('GET', `${base}/design`)).json;
const saved = await call('PUT', `${base}/design`, { version: d.design.version, ...DESIGN, fields: [...DESIGN.fields].map((x) => (x.responseKey === 'name' ? { ...x, default: 'n/a' } : x)) });
const impact = saved.json.agentImpact?.changed ?? [];
eq('a design save while ON: changes named, never a credential change', [saved.status, JSON.stringify(impact).includes('Credential')], [200, false]);
await login(false);

idp.close();
await db.query(`DELETE FROM users WHERE email = $1`, [EMAIL]);
await db.end();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
