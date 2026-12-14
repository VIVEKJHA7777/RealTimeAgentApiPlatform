// 2026-12-14: which tokens /v1 needs when user login is ON (Login tab: either / both / only a person's).
//   A settings: the default is "either" (existing APIs unchanged), saved + returned, a wrong value → 400
//   B /v1 by mode × what's sent (person / service / both / both with a bad service token / both with an expired
//     person token / nothing), the answer personal or public; login OFF → as before (both headers → the service token)
//   C the contract: either / user_only → the user header only; both → X-Api-Key + Authorization: Bearer; both with the
//     Bearer header style → the checklist's format ✗ (they can't share a header); the live call skipped in both / user_only
//   cd backend && npx tsx ../docs/test-scripts/phase-09-task-9.7f-token-mode.test.mts     (API=… DB_URL=… for another backend)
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
  return { status: r.status, json };
}
const tag = randomBytes(4).toString('hex');
const EMAIL = `tm-${tag}@test.com`;
await call('POST', '/auth/signup', { email: EMAIL, password: 'password123' });
const S = (await call('POST', '/organizations', { name: 'Token mode', slug: `tm-${tag}` })).json.organization.slug;
async function upload(file: string, fields: Record<string, string>) {
  const f = new FormData(); f.append('file', new Blob([readFileSync(new URL(file, CSV))]), file); for (const [k, v] of Object.entries(fields)) f.append(k, v);
  const r = (await call('POST', `/organizations/${S}/data-sources`, undefined, f)).json;
  for (let i = 0; i < 300; i++) { const st = (await call('GET', `/organizations/${S}/data-sources/${r.dataSource.id}/imports/${r.import.id}`)).json.import.status; if (st !== 'queued' && st !== 'running') break; await new Promise((ok) => setTimeout(ok, 100)); }
  return r.dataSource.id as string;
}
const PRODUCTS = await upload('e2e-products-v1.csv', { idColumn: 'sku', name: 'Products' });
const OFFERS = await upload('members-offers-merge.csv', { idColumn: 'customer_email', productColumn: 'product_code', role: 'member_offers', name: 'Offers' });

const key = generateKeyPairSync('rsa', { modulusLength: 2048 });
const idp = http.createServer((_q, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ keys: [{ ...key.publicKey.export({ format: 'jwk' }), kid: 'k', alg: 'RS256', use: 'sig' }] })); });
await new Promise<void>((ok) => idp.listen(0, '127.0.0.1', ok));
const ISS = `http://127.0.0.1:${(idp.address() as { port: number }).port}/realms/tm`;
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
function tokenFor(email: string, expIn = 300) {
  const h = b64({ alg: 'RS256', typ: 'JWT', kid: 'k' }), now = Math.floor(Date.now() / 1000);
  const p = b64({ iss: ISS, typ: 'Bearer', azp: 'b', aud: 'brandstore-api', scope: 'loyalty.read', email, email_verified: true, sub: email, iat: now - 600, exp: now + expIn });
  const s = createSign('RSA-SHA256'); s.update(`${h}.${p}`);
  return `${h}.${p}.${s.sign(key.privateKey).toString('base64url')}`;
}

const SLUG = 'tm-api', base = `/organizations/${S}/apis/${SLUG}`;
await call('POST', `/organizations/${S}/apis`, { name: SLUG, slug: SLUG, dataSourceId: PRODUCTS });
const login = async (patch: Record<string, unknown>) => {
  const v = (await call('GET', `${base}/user-login`)).json.userLogin.version;
  return call('PUT', `${base}/user-login`, { version: v, enabled: true, issuer: ISS, jwksUrl: `${ISS}/certs`, audience: 'brandstore-api', requiredScope: 'loyalty.read', userClaim: 'email', memberOffersSourceId: OFFERS, ...patch });
};

console.log('— A. the setting');
let r = await login({});
eq('saved without a mode → "either" (existing APIs unchanged)', [r.status, r.json.userLogin.tokenMode], [200, 'either']);
eq('a wrong mode → 400', (await login({ tokenMode: 'sometimes' })).status, 400);
eq('"both" saved and returned', (await login({ tokenMode: 'both' })).json.userLogin.tokenMode, 'both');
await login({ tokenMode: 'either' });
await call('PUT', `${base}/design`, { version: 0, idField: { responseKey: 'id' }, request: { method: 'GET', query: { ids: '{item_id}' }, maxIdsPerCall: 25 }, fields: [{ jivoxColumn: 'current_price', sourceColumn: 'priceUSD', responseKey: 'price', type: 'float', member: { offers: 'member_price' } }] });
const svc = (await call('POST', `${base}/tokens`, { name: 'svc' })).json.token as string;
const other = (await call('POST', `${base}/tokens`, { name: 'other' })).json;
await call('DELETE', `${base}/tokens/${other.tokenInfo.id}`); // revoked: a bad service token
await call('POST', `${base}/publish`);
const agentId = (await call('POST', `${base}/agents`, { name: 'A', fields: ['current_price'] })).json.agent.id;

const anita = tokenFor('anita@brandstore.test');
const expired = tokenFor('anita@brandstore.test', -120);
const v1 = async (h: Record<string, string>) => {
  const res = await fetch(`${V1}/${S}/${SLUG}?ids=SKU-1001`, { headers: h });
  const j: any = await res.json();
  return res.status === 200 ? `200 ${j.data[0].price}` : `${res.status} ${j.errors?.[0]?.error_message}`;
};
const SENDS: [string, Record<string, string>][] = [
  ['person', { authorization: `Bearer ${anita}` }],
  ['service', { 'x-api-key': svc }],
  ['both', { 'x-api-key': svc, authorization: `Bearer ${anita}` }],
  ['both, the service token revoked', { 'x-api-key': other.token, authorization: `Bearer ${anita}` }],
  ['both, the person token expired', { 'x-api-key': svc, authorization: `Bearer ${expired}` }],
];
const short = (s: string) => s.slice(0, 7);

console.log('— B. /v1 by mode (70 = Anita\'s offer price, 79.99 = public)');
const expect: Record<string, string[]> = {
  either: ['200 70', '200 79.99', '200 70', '401', '401'],
  both: ['401', '401', '200 70', '401', '401'],
  user_only: ['200 70', '401', '401', '401', '401'],
};
for (const mode of ['either', 'both', 'user_only'] as const) {
  await login({ tokenMode: mode });
  const got = [];
  for (const [, h] of SENDS) got.push(await v1(h));
  eq(`${mode}: ${SENDS.map(([n]) => n).join(' · ')}`, got.map((g, i) => (expect[mode][i].length > 3 ? g : short(g).trim().slice(0, 3))), expect[mode]);
}
await login({ tokenMode: 'both' });
eq('both: the reasons name the missing header', [await v1({ authorization: `Bearer ${anita}` }), await v1({ 'x-api-key': svc })].map((x) => /X-Api-Key|Authorization/.test(x)), [true, true]);
await login({ tokenMode: 'user_only' });
eq('user_only: a service token → "only a signed-in person\'s token"', /only a signed-in person/.test(await v1({ 'x-api-key': svc })), true);
eq('nothing sent → 401 in any mode', (await v1({})).slice(0, 3), '401');
await login({ enabled: false, tokenMode: 'both' });
eq('login OFF (mode ignored): service → public; both headers → the service token, public (as before)', [await v1({ 'x-api-key': svc }), await v1({ 'x-api-key': svc, authorization: `Bearer ${anita}` })], ['200 79.99', '200 79.99']);

console.log('— C. the contract and the checklist');
const doc = async () => (await call('GET', `${base}/agents/${agentId}/contract`)).json.document;
const hk = (d: any) => Object.keys(d).filter((k) => /_header|_value_format|credential/.test(k)).map((k) => `${k}=${d[k]}`);
await login({ tokenMode: 'either' });
eq('either → user header only', hk(await doc()), ['credential=user', 'user_header=Authorization', 'user_value_format=Bearer {token}']);
await login({ tokenMode: 'user_only' });
eq('user_only → user header only', hk(await doc()), ['credential=user', 'user_header=Authorization', 'user_value_format=Bearer {token}']);
await login({ tokenMode: 'both' });
eq('both → X-Api-Key + Authorization: Bearer', hk(await doc()), ['credential=user', 'service_header=X-Api-Key', 'service_value_format={token}', 'user_header=Authorization', 'user_value_format=Bearer {token}']);
await call('PATCH', `${base}/agents/${agentId}`, { tokenId: (await call('GET', `${base}/tokens`)).json.tokens.find((t: any) => t.name === 'svc').id });
let c = (await call('POST', `${base}/agents/${agentId}/contract/check`)).json;
const row = (id: string) => c.checks.find((x: any) => x.id === id);
eq('both: the service token is needed again (its row is the normal one), the live call skipped with the reason', [row('token').label, row('live').status, /person's token on every call/.test(row('live').detail)], ["The agent's token works", 'skip', true]);
eq('  format ✓ names both headers', [row('format').status, /X-Api-Key: \{token\} \+ Authorization: Bearer \{token\}/.test(row('format').detail)], ['pass', true]);
await call('PUT', `${base}/auth-header`, { style: 'bearer' });
c = (await call('POST', `${base}/agents/${agentId}/contract/check`)).json;
eq('both + the Bearer header style → format ✗ (can\'t share Authorization)', [row('format').status, /can't share the Authorization header/.test(row('format').detail)], ['fail', true]);
await call('PUT', `${base}/auth-header`, { style: 'x-api-key' });
await login({ tokenMode: 'either' });
c = (await call('POST', `${base}/agents/${agentId}/contract/check`)).json;
eq('either: the live call runs as before', row('live')?.status ?? 'ran', 'ran');

idp.close();
await db.query('DELETE FROM users WHERE email = $1', [EMAIL]);
await db.end();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
