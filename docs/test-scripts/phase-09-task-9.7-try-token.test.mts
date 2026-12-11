// Task 9.7b: the Login tab's "Try a token" (POST …/user-login/try-token): a pasted access token checked with the
// SAVED settings exactly like /v1 does; who it is, when it expires, what the member files hold. Never stored or logged.
//   A  accepted: a member (profile + offers counted), mixed-case email, a non-member (public values); /v1 agrees
//   B  refused, with /v1's status + code: expired 401 TOKEN_EXPIRED, wrong audience / client 401, missing scope 403,
//      forged signature 401, a service token (rtk_) and plain text explained; /v1 answers the same status
//   C  login OFF: a good token says "fine, but /v1 refuses it"; no identity provider saved → 409 USER_LOGIN_NOT_SET
//   D  validation (empty / too long → 400), 31st try in a minute → 429, another account → 404, logged out → 401,
//      the token never in an answer's other fields nor in the server log (LOG_FILE)
//   cd backend && npx tsx ../docs/test-scripts/phase-09-task-9.7-try-token.test.mts     (API=… DB_URL=… LOG_FILE=…)
import { createSign, generateKeyPairSync, randomBytes } from 'node:crypto';
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';

const pg = createRequire(new URL('../../backend/package.json', import.meta.url))('pg') as typeof import('pg');
const API = (process.env.API ?? 'http://localhost:4000/api').replace(/^(?!http)/, 'http://');
const V1 = API.replace(/\/api$/, '/v1');
const CSV = new URL('../test-data/csv/', import.meta.url);
const LOG = process.env.LOG_FILE ?? '/private/tmp/api-platform-backend.log';
const logStart = existsSync(LOG) ? statSync(LOG).size : 0;
const db = new pg.Client({ connectionString: process.env.DB_URL ?? 'postgresql://api_platform:api_platform_dev_pw@localhost:5432/api_platform_dev' });
await db.connect();
let pass = 0, fail = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  ok ? pass++ : fail++;
  console.log(`${ok ? '✔' : '✘'} ${name}${ok ? '' : `\n   got ${JSON.stringify(a)}\n   exp ${JSON.stringify(b)}`}`);
};
function session() {
  let cookie = '';
  return async (method: string, path: string, body?: unknown, form?: FormData) => {
    const r = await fetch(API + path, { method, headers: { cookie, ...(body !== undefined && { 'content-type': 'application/json' }) }, body: form ?? (body !== undefined ? JSON.stringify(body) : undefined) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const text = await r.text(); let json: any = null; try { json = JSON.parse(text); } catch { /* */ }
    return { status: r.status, json, text };
  };
}
const call = session();
const tag = randomBytes(4).toString('hex');
const EMAIL = `tt-${tag}@test.com`;
await call('POST', '/auth/signup', { email: EMAIL, password: 'password123' });
const S = (await call('POST', '/organizations', { name: 'Try token', slug: `tt-${tag}` })).json.organization.slug;
async function upload(file: string, fields: Record<string, string>) {
  const f = new FormData(); f.append('file', new Blob([readFileSync(new URL(file, CSV))]), file); for (const [k, v] of Object.entries(fields)) f.append(k, v);
  const r = (await call('POST', `/organizations/${S}/data-sources`, undefined, f)).json;
  for (let i = 0; i < 300; i++) { const st = (await call('GET', `/organizations/${S}/data-sources/${r.dataSource.id}/imports/${r.import.id}`)).json.import.status; if (st !== 'queued' && st !== 'running') break; await new Promise((ok) => setTimeout(ok, 100)); }
  return r.dataSource.id as string;
}
const PRODUCTS = await upload('e2e-products-v1.csv', { idColumn: 'sku', name: 'Products' });
const PROFILE = await upload('members-profile.csv', { idColumn: 'email', role: 'member_profile', name: 'Profile' });
const OFFERS = await upload('members-offers-merge.csv', { idColumn: 'customer_email', productColumn: 'product_code', role: 'member_offers', name: 'Offers' });

const key = generateKeyPairSync('rsa', { modulusLength: 2048 });
const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
const idp = http.createServer((_q, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ keys: [{ ...key.publicKey.export({ format: 'jwk' }), kid: 'k', alg: 'RS256', use: 'sig' }] })); });
await new Promise<void>((ok) => idp.listen(0, '127.0.0.1', ok));
const ISS = `http://127.0.0.1:${(idp.address() as { port: number }).port}/realms/tt`;
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
function tokenFor(email: string, over: Record<string, unknown> = {}, signer = key.privateKey) {
  const h = b64({ alg: 'RS256', typ: 'JWT', kid: 'k' }), now = Math.floor(Date.now() / 1000);
  const p = b64({ iss: ISS, typ: 'Bearer', azp: 'brandstore-broker', aud: 'brandstore-api', scope: 'openid loyalty.read', email, email_verified: true, sub: `sub-${email}`, iat: now - 10, exp: now + 300, ...over });
  const s = createSign('RSA-SHA256'); s.update(`${h}.${p}`);
  return `${h}.${p}.${s.sign(signer).toString('base64url')}`;
}

const SLUG = 'tt-api', base = `/organizations/${S}/apis/${SLUG}`;
await call('POST', `/organizations/${S}/apis`, { name: SLUG, slug: SLUG, dataSourceId: PRODUCTS });
const tryIt = (token: string) => call('POST', `${base}/user-login/try-token`, { token });
eq('no identity provider saved yet → 409 USER_LOGIN_NOT_SET', [(await tryIt(tokenFor('a@b.c'))).status, (await tryIt(tokenFor('a@b.c'))).json.error.code], [409, 'USER_LOGIN_NOT_SET']);
const login = async (enabled: boolean) => {
  const v = (await call('GET', `${base}/user-login`)).json.userLogin.version;
  return call('PUT', `${base}/user-login`, { version: v, enabled, issuer: ISS, jwksUrl: `${ISS}/certs`, audience: 'brandstore-api', requiredScope: 'loyalty.read', allowedClients: ['brandstore-broker'], userClaim: 'email', memberProfileSourceId: PROFILE, memberOffersSourceId: OFFERS });
};
eq('setup: login ON with both member files', (await login(true)).status, 200);
await call('PUT', `${base}/design`, { version: 0, idField: { responseKey: 'id' }, request: { method: 'GET', query: { ids: '{item_id}' }, maxIdsPerCall: 25 }, fields: [{ jivoxColumn: 'sub_title', sourceColumn: 'Product Name', responseKey: 'name', type: 'string' }] });
await call('POST', `${base}/tokens`, { name: 'svc' }); // publishing needs a token
eq('setup: published', (await call('POST', `${base}/publish`)).status, 200);
const v1Status = async (token: string) => (await fetch(`${V1}/${S}/${SLUG}?ids=SKU-1001`, { headers: { authorization: `Bearer ${token}` } })).status;
const sent: string[] = [];
const T = (email: string, over?: Record<string, unknown>, signer?: typeof key.privateKey) => { const t = tokenFor(email, over, signer); sent.push(t); return t; };

console.log('— A. accepted');
let t = T('anita@brandstore.test');
let r = (await tryIt(t)).json;
eq('a member: ok, the person, expires in ~5 min, profile ✓ + her offer rows', [r.ok, r.status, r.user, Math.round((Date.parse(r.expiresAt) - Date.now()) / 60_000), r.members], [true, 200, 'anita@brandstore.test', 5, { person: 'anita@brandstore.test', profileChosen: true, offersChosen: true, profile: true, offers: 2 }]);
eq('  what the token says (no signature, no token)', [r.check.iss, r.check.azp, r.check.aud, r.check.scope, r.check.alg, 'signature' in r.check], [ISS, 'brandstore-broker', ['brandstore-api'], 'openid loyalty.read', 'RS256', false]);
eq('  /v1 agrees: 200', await v1Status(t), 200);
r = (await tryIt(T('  Rahul@BrandStore.TEST '))).json;
eq('mixed case in the token → the stored key (trimmed + lower-cased), as the merge does', [r.ok, r.members.person], [true, 'rahul@brandstore.test']);
r = (await tryIt(T('jivox-test@brandstore.test'))).json;
eq('a non-member (like Studio\'s Test login account): ok, no rows → public values', [r.ok, r.members.profile, r.members.offers], [true, false, 0]);

console.log('— B. refused, like /v1');
const cases: [string, string, number, string][] = [
  ['expired 2 min ago', T('anita@brandstore.test', { exp: Math.floor(Date.now() / 1000) - 120 }), 401, 'TOKEN_EXPIRED'],
  ['wrong audience', T('anita@brandstore.test', { aud: 'other-api' }), 401, 'UNAUTHORIZED'],
  ['a client not allowed', T('anita@brandstore.test', { azp: 'someone-else' }), 401, 'UNAUTHORIZED'],
  ['scope without loyalty.read', T('anita@brandstore.test', { scope: 'openid' }), 403, 'FORBIDDEN'],
  ['signed with another key', T('anita@brandstore.test', {}, other.privateKey), 401, 'UNAUTHORIZED'],
];
for (const [name, token, status, code] of cases) {
  r = (await tryIt(token)).json;
  eq(`${name} → ${status} ${code}, a reason; /v1 answers ${status} too`, [r.ok, r.status, r.code, r.message.length > 10, r.user, await v1Status(token)], [false, status, code, true, null, status]);
}
r = (await tryIt('rtk_' + 'x'.repeat(43))).json;
eq('a service token (rtk_…) → explained', [r.ok, /service token/.test(r.message)], [false, true]);
r = (await tryIt('hello')).json;
eq('plain text → "isn\'t an access token"', [r.ok, /isn't an access token/.test(r.message)], [false, true]);

console.log('— C. login OFF');
await login(false);
t = T('anita@brandstore.test');
r = (await tryIt(t)).json;
eq('a good token: ok, but /v1 refuses it (401) and says so', [r.ok, r.status, r.loginEnabled, /OFF/.test(r.message), await v1Status(t)], [true, 401, false, true, 401]);
await login(true);

console.log('— D. limits, rights, secrets');
eq('empty → 400; 8193 characters → 400', [(await tryIt('  ')).status, (await tryIt('e'.repeat(8193))).status], [400, 400]);
const other2 = session();
await other2('POST', '/auth/signup', { email: `tt2-${tag}@test.com`, password: 'password123' });
eq('another account → 404; logged out → 401', [(await other2('POST', `${base}/user-login/try-token`, { token: 'x' })).status, (await fetch(`${API}${base}/user-login/try-token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"token":"x"}' })).status], [404, 401]);
const burst = await Promise.all(Array.from({ length: 25 }, () => tryIt('hello')));
eq('more than 30 tries in a minute → 429 TOO_MANY_TOKEN_TRIES', burst.some((b) => b.status === 429 && b.json.error.code === 'TOO_MANY_TOKEN_TRIES'), true);
await new Promise((ok) => setTimeout(ok, 300));
const newLog = () => { // only what this run added (the dev log can be huge)
  if (!existsSync(LOG)) return '';
  const size = statSync(LOG).size, fd = openSync(LOG, 'r'), buf = Buffer.alloc(Math.max(0, size - logStart));
  readSync(fd, buf, 0, buf.length, logStart); closeSync(fd); return buf.toString('utf8');
};
const log = newLog();
eq(`no token (nor its signature) in the server log (${LOG}, ${log.length} new bytes)`, sent.filter((s) => log.includes(s) || log.includes(s.split('.')[2])).length, 0);

idp.close();
await db.query('DELETE FROM users WHERE email = ANY($1)', [[EMAIL, `tt2-${tag}@test.com`]]);
await db.end();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
