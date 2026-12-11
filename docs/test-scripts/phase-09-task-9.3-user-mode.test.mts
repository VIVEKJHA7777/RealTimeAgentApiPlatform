// Task 9.3: /v1 user mode — a signed-in user's access token (JWT) instead of the API token.
//   A  service tokens untouched: same answer with login off / on (D9-10); a JWT never needs the API token
//   B  a fake identity provider on 127.0.0.1 (our own keys) → every check exactly: good token (user = claim,
//      trimmed + lower-cased), expiry (+ 30 s slack), nbf, issuer, audience, client, typ (refresh / ID), scope
//      (403), email_verified, no claim; forged: alg none, HS256 with the public key, tampered payload, unknown kid
//   C  keys: cached (one fetch for many calls), rotation (an unknown kid fetches again), at most every 30 s,
//      provider down → 503 (no keys) / still fine (keys cached)
//   D  where it's refused like any unknown token: login off, no settings, wrong header (X-Api-Key), another API
//   E  the call log: token_kind user, user_ref = the email, user_check, never the token; switches (whole API applies,
//      a token-scoped one doesn't); 40 parallel user calls; service calls not slower
//   F  the real Keycloak on the Mac (if running): Anita / Meera log in (PKCE) → 200; Rahul without loyalty.read
//      → 403; his refresh token / ID token as bearer → 401
//   cd backend && npx tsx ../docs/test-scripts/phase-09-task-9.3-user-mode.test.mts     (API=… DB_URL=… for another backend)
import { createHmac, createSign, generateKeyPairSync, randomBytes, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
const pg = createRequire(new URL('../../backend/package.json', import.meta.url))('pg') as typeof import('pg');

const API = (process.env.API ?? 'http://localhost:4000/api').replace(/^(?!http)/, 'http://');
const V1 = API.replace(/\/api$/, '/v1');
const db = new pg.Client({ connectionString: process.env.DB_URL ?? 'postgresql://api_platform:api_platform_dev_pw@localhost:5432/api_platform_dev' });
await db.connect();
const CSV = new URL('../test-data/csv/', import.meta.url);

let pass = 0, fail = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  ok ? pass++ : fail++;
  console.log(`${ok ? '✔' : '✘'} ${name}${ok ? '' : `\n   got ${JSON.stringify(a)}\n   exp ${JSON.stringify(b)}`}`);
};

// ── the app over HTTP ──
let cookie = '';
async function call(method: string, path: string, body?: unknown, form?: FormData) {
  const r = await fetch(API + path, { method, headers: { cookie, ...(body !== undefined && { 'content-type': 'application/json' }) }, body: form ?? (body !== undefined ? JSON.stringify(body) : undefined) });
  const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
  const text = await r.text();
  let json: any = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, json };
}
const tag = randomBytes(4).toString('hex');
await call('POST', '/auth/signup', { email: `um-${tag}@test.com`, password: 'password123' });
const S = (await call('POST', '/organizations', { name: 'User mode', slug: `um-${tag}` })).json.organization.slug;
async function upload(file: string, idColumn: string, name: string) {
  const f = new FormData(); f.append('file', new Blob([readFileSync(new URL(file, CSV))]), file); f.append('idColumn', idColumn); f.append('name', name);
  const r = (await call('POST', `/organizations/${S}/data-sources`, undefined, f)).json;
  for (let i = 0; i < 100; i++) { if ((await call('GET', `/organizations/${S}/data-sources/${r.dataSource.id}/imports/${r.import.id}`)).json.import.status === 'succeeded') break; await new Promise((ok) => setTimeout(ok, 100)); }
  return r.dataSource.id as string;
}
const DS = await upload('e2e-products-v1.csv', 'sku', 'Products');
async function makeApi(slug: string) {
  await call('POST', `/organizations/${S}/apis`, { name: slug, slug, dataSourceId: DS });
  await call('PUT', `/organizations/${S}/apis/${slug}/design`, { version: 0, idField: { responseKey: 'id' }, fields: [{ jivoxColumn: 'sub_title', sourceColumn: 'Product Name', responseKey: 'sub', type: 'string' }, { jivoxColumn: 'current_price', sourceColumn: 'priceUSD', responseKey: 'price', type: 'float' }], request: { method: 'GET', query: { ids: '{item_id}', market: 'US' }, maxIdsPerCall: 25 } });
  const t = (await call('POST', `/organizations/${S}/apis/${slug}/tokens`, { name: 'svc' })).json;
  await call('POST', `/organizations/${S}/apis/${slug}/publish`);
  return { slug, token: t.token as string, tokenId: t.tokenInfo.id as string };
}
async function login(slug: string, settings: Record<string, unknown>) {
  const v = (await call('GET', `/organizations/${S}/apis/${slug}/user-login`)).json.userLogin.version;
  return call('PUT', `/organizations/${S}/apis/${slug}/user-login`, { version: v, ...settings });
}
const Q = '?ids=SKU-1001,SKU-1002,NOPE&market=US';
async function v1(slug: string, headers: Record<string, string>, n?: string) {
  const r = await fetch(`${V1}/${S}/${slug}${Q}`, { headers: { ...headers, ...(n && { 'x-test-n': n }) } });
  const json: any = await r.json().catch(() => null);
  const body = json ? (({ generated_at, ...rest }) => rest)(json) : null;
  return { status: r.status, code: json?.errors?.[0]?.error_code ?? null, body: JSON.stringify(body), www: r.headers.get('www-authenticate'), retry: r.headers.get('retry-after'), json };
}
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });
async function logOf(n: string) {
  for (let i = 0; i < 40; i++) {
    const { rows } = await db.query(`SELECT token_kind, user_ref, user_check, token_id, status, row_to_json(l)::text AS all FROM api_call_logs l WHERE request_headers->>'x-test-n' = $1 LIMIT 1`, [n]);
    if (rows[0]) return rows[0];
    await new Promise((ok) => setTimeout(ok, 100));
  }
  return null;
}

// ── a fake identity provider ──
const keys = { k1: generateKeyPairSync('rsa', { modulusLength: 2048 }), k2: generateKeyPairSync('rsa', { modulusLength: 2048 }), k3: generateKeyPairSync('rsa', { modulusLength: 2048 }) };
const published = new Set(['k1', 'k2']);
let jwksHits = 0, idpUp = true;
const idp = http.createServer((req, res) => {
  if (!idpUp) { res.destroy(); return; }
  if (req.url?.endsWith('/certs')) {
    jwksHits++;
    const list = [...published].map((kid) => ({ ...keys[kid as keyof typeof keys].publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' }));
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ keys: list })); return;
  }
  res.statusCode = 404; res.end();
});
await new Promise<void>((ok) => idp.listen(0, '127.0.0.1', ok));
const ISS = `http://127.0.0.1:${(idp.address() as { port: number }).port}/realms/test`;
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const nowS = () => Math.floor(Date.now() / 1000);
const good = () => ({ iss: ISS, typ: 'Bearer', azp: 'brandstore-broker', aud: ['brandstore-api', 'account'], scope: 'openid email loyalty.read', email: ' Anita@BrandStore.TEST ', email_verified: true, sub: 'u-anita', iat: nowS(), exp: nowS() + 300 });
function sign(claims: Record<string, unknown>, kid: keyof typeof keys = 'k1', alg = 'RS256') {
  const h = b64({ alg, typ: 'JWT', kid }), p = b64(claims);
  const s = createSign('RSA-SHA256'); s.update(`${h}.${p}`);
  return `${h}.${p}.${s.sign(keys[kid].privateKey).toString('base64url')}`;
}
const FAKE = { enabled: true, discoveryUrl: `${ISS}/.well-known/openid-configuration`, issuer: ISS, jwksUrl: `${ISS}/certs`, audience: 'brandstore-api', requiredScope: 'loyalty.read', allowedClients: ['brandstore-broker'], userClaim: 'email' };

console.log('— A. service tokens untouched');
const A = await makeApi('um-a');
const before = await v1(A.slug, { 'x-api-key': A.token });
eq('service token, no login settings → 200', before.status, 200);
eq('login settings saved + switched ON (fake provider) → 200', (await login(A.slug, FAKE)).status, 200);
const after = await v1(A.slug, { 'x-api-key': A.token });
eq('service token with login ON → 200, the same answer (D9-10)', [after.status, after.body], [200, before.body]);
const u0 = await v1(A.slug, bearer(sign(good())), 'u0');
eq('a user token alone (no API token) → 200, the same items as the service answer (members merge in 9.4)', [u0.status, u0.body], [200, before.body]);

console.log('— B. every check (fake provider)');
const tryClaims = async (over: Record<string, unknown>, n: string, kid: keyof typeof keys = 'k1') => v1(A.slug, bearer(sign({ ...good(), ...over }, kid)), n);
let r = await tryClaims({ exp: nowS() - 120 }, 'b1');
eq('expired 2 min ago → 401 TOKEN_EXPIRED, WWW-Authenticate invalid_token', [r.status, r.code, r.www], [401, 'TOKEN_EXPIRED', 'Bearer error="invalid_token"']);
eq('expired 10 s ago (inside the 30 s clock slack) → 200', (await tryClaims({ exp: nowS() - 10 }, 'b2')).status, 200);
eq('no exp → 401', (await tryClaims({ exp: undefined }, 'b3')).status, 401);
eq('nbf 5 min ahead → 401', (await tryClaims({ nbf: nowS() + 300 }, 'b4')).status, 401);
eq('another issuer → 401', (await tryClaims({ iss: 'https://evil.example.com/realms/x' }, 'b5')).status, 401);
eq('audience without brandstore-api → 401', (await tryClaims({ aud: 'account' }, 'b6')).status, 401);
eq('audience as a single string "brandstore-api" → 200', (await tryClaims({ aud: 'brandstore-api' }, 'b6b')).status, 200);
eq('another client (azp) → 401', (await tryClaims({ azp: 'other-app' }, 'b7')).status, 401);
eq('a refresh token (typ Refresh) / an ID token (typ ID) → 401', [(await tryClaims({ typ: 'Refresh' }, 'b8')).status, (await tryClaims({ typ: 'ID' }, 'b9')).status], [401, 401]);
r = await tryClaims({ scope: 'openid email' }, 'b10');
eq('scope without loyalty.read → 403 FORBIDDEN, WWW-Authenticate insufficient_scope', [r.status, r.code, r.www], [403, 'FORBIDDEN', 'Bearer error="insufficient_scope"']);
eq('email_verified false / no email → 403', [(await tryClaims({ email_verified: false }, 'b11')).status, (await tryClaims({ email: undefined }, 'b12')).status], [403, 403]);
const g = sign(good()); const [gh, gp, gs] = g.split('.');
eq('alg none (no signature) → 401', (await v1(A.slug, bearer(`${b64({ alg: 'none', kid: 'k1' })}.${gp}.x`), 'b13')).status, 401);
const pubPem = keys.k1.publicKey.export({ format: 'pem', type: 'spki' }) as string;
const hh = b64({ alg: 'HS256', kid: 'k1' });
eq('HS256 "signed" with the public key (the classic confusion attack) → 401', (await v1(A.slug, bearer(`${hh}.${gp}.${createHmac('sha256', pubPem).update(`${hh}.${gp}`).digest('base64url')}`), 'b14')).status, 401);
eq('payload changed after signing (email = rahul) → 401', (await v1(A.slug, bearer(`${gh}.${b64({ ...good(), email: 'rahul@brandstore.test' })}.${gs}`), 'b15')).status, 401);
eq('signed by a key the provider doesn\'t publish (k3) → 401', (await tryClaims({}, 'b16', 'k3')).status, 401);
eq('the reason is kept for the log (b16: unknown signing key)', ((await logOf('b16'))?.user_check?.reason ?? '').includes('unknown signing key'), true);

console.log('— C. keys: cache, rotation, provider down');
jwksHits = 0;
for (let i = 0; i < 20; i++) await v1(A.slug, bearer(sign(good())));
eq('20 calls → the keys fetched 0 more times (cached)', jwksHits, 0);
published.add('k3');
await new Promise((ok) => setTimeout(ok, 31_000)); // past the 30 s "refetch at most every" since b16's try
r = await tryClaims({}, 'c1', 'k3');
eq('the provider rotates in k3 → the unknown kid fetches the keys again → 200', [r.status, jwksHits], [200, 1]);
for (let i = 0; i < 5; i++) await v1(A.slug, bearer(`${b64({ alg: 'RS256', kid: `nope${i}` })}.${gp}.${gs}`));
eq('5 more unknown kids at once → still only 1 fetch (at most every 30 s), each 401', jwksHits, 1);
idpUp = false;
eq('provider down, keys cached → still 200', (await tryClaims({}, 'c2')).status, 200);
const B = await makeApi('um-b');
await login(B.slug, { ...FAKE, jwksUrl: `${ISS}/other-certs` }); // never fetched before
r = await v1(B.slug, bearer(sign(good())), 'c3');
eq('provider down and NO keys yet → 503 SERVICE_BUSY with Retry-After', [r.status, r.code, r.retry], [503, 'SERVICE_BUSY', '5']);
idpUp = true;

console.log('— D. refused like any unknown token');
const unknownMsg = (await v1(A.slug, bearer('rtk_' + 'x'.repeat(43)))).json?.errors?.[0]?.error_message;
const C = await makeApi('um-c');
r = await v1(C.slug, bearer(sign(good())), 'd1');
eq('an API without login settings → 401, the same message as an unknown token', [r.status, r.json?.errors?.[0]?.error_message], [401, unknownMsg]);
await login(C.slug, { ...FAKE, enabled: false });
eq('login saved but OFF → 401', (await v1(C.slug, bearer(sign(good())), 'd2')).status, 401);
eq('a user token in X-Api-Key (not Authorization: Bearer) → 401', (await v1(A.slug, { 'x-api-key': sign(good()) }, 'd3')).status, 401);
eq('a brand / API that doesn\'t exist → 401 (nothing to probe)', (await fetch(`${V1}/no-such-brand/${A.slug}${Q}`, { headers: bearer(sign(good())) })).status, 401);

console.log('— E. log, switches, load, speed');
const l0 = await logOf('u0');
eq('log: token_kind user, user_ref = the email trimmed + lower-cased, check ok, no API token id', [l0?.token_kind, l0?.user_ref, l0?.user_check?.result, l0?.token_id], ['user', 'anita@brandstore.test', 'ok', null]);
const tok = sign(good()); await v1(A.slug, bearer(tok), 'e1');
const l1 = await logOf('e1');
eq('  the token (or its signature) appears nowhere in the log row; no authorization header kept', [l1?.all.includes(tok.split('.')[2]), l1?.all.includes(tok.split('.')[1]), l1?.all.toLowerCase().includes('authorization')], [false, false, false]);
eq('  a refused call is logged too: b10 → 403, check forbidden', [(await logOf('b10'))?.status, (await logOf('b10'))?.user_check?.result], [403, 'forbidden']);
await call('PUT', `/organizations/${S}/apis/${A.slug}/switches/status_failure`, { minutes: 5 });
eq('a whole-API test switch applies to user calls (status_failure)', (await v1(A.slug, bearer(sign(good())))).json?.status, 'failure');
await call('DELETE', `/organizations/${S}/apis/${A.slug}/switches/status_failure`);
await call('PUT', `/organizations/${S}/apis/${A.slug}/switches/status_failure`, { minutes: 5, tokenId: A.tokenId });
eq('  a switch scoped to the service token doesn\'t (user call: success, service call: failure)', [(await v1(A.slug, bearer(sign(good())))).json?.status, (await v1(A.slug, { 'x-api-key': A.token })).json?.status], ['success', 'failure']);
await call('DELETE', `/organizations/${S}/apis/${A.slug}/switches`);
const many = await Promise.all(Array.from({ length: 40 }, () => v1(A.slug, bearer(sign(good())))));
eq('40 user calls at once → all 200', many.filter((m) => m.status === 200).length, 40);
const time = async (headers: Record<string, string>, slug: string, n = 60) => { const t: number[] = []; for (let i = 0; i < n; i++) { const s = performance.now(); await v1(slug, headers); t.push(performance.now() - s); } t.sort((a, b) => a - b); return t[Math.floor(n / 2)]; };
const svcNoLogin = await time({ 'x-api-key': C.token }, C.slug), svcLogin = await time({ 'x-api-key': A.token }, A.slug), user = await time(bearer(sign(good())), A.slug);
console.log(`    median ms: service (API without login) ${svcNoLogin.toFixed(1)} · service (login on) ${svcLogin.toFixed(1)} · user ${user.toFixed(1)}`);
eq('service calls on a login API are not slower (median within 2 ms or 50 %)', svcLogin <= Math.max(svcNoLogin * 1.5, svcNoLogin + 2), true);

console.log('— F. the real Keycloak on the Mac');
const KC = 'http://localhost:8180/realms/brandstore';
const kcUp = await fetch(KC).then((x) => x.ok).catch(() => false);
if (!kcUp) console.log('  (skipped: the Mac\'s Keycloak isn\'t running)');
else {
  const envText = readFileSync(new URL('../../keycloak/.env.local', import.meta.url), 'utf8');
  const envv = (k: string) => (envText.match(new RegExp(`^${k}=(.*)$`, 'm'))?.[1] ?? '').trim();
  const OIDC = `${KC}/protocol/openid-connect`, REDIRECT = envv('KC_REDIRECT_TEST');
  // the broker's flow: PKCE → the login form → the code → tokens (secrets never printed)
  async function kcLogin(user: string, pw: string, scope: string) {
    const verifier = randomBytes(48).toString('base64url'), challenge = createHash('sha256').update(verifier).digest('base64url');
    const jar = new Map<string, string>();
    const keep = (res: Response) => { for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar.set(kv.slice(0, i), kv.slice(i + 1)); } };
    const cookies = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const page = await fetch(`${OIDC}/auth?client_id=brandstore-broker&response_type=code&scope=${encodeURIComponent(scope)}&redirect_uri=${encodeURIComponent(REDIRECT)}&state=s&code_challenge=${challenge}&code_challenge_method=S256`, { redirect: 'manual' });
    keep(page);
    const action = (await page.text()).match(/action="([^"]+)"/)![1].replace(/&amp;/g, '&');
    const posted = await fetch(action, { method: 'POST', redirect: 'manual', headers: { cookie: cookies(), 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ username: user, password: pw, credentialId: '' }) });
    const code = new URL(posted.headers.get('location')!).searchParams.get('code')!;
    const tok = await fetch(`${OIDC}/token`, { method: 'POST', headers: { authorization: 'Basic ' + Buffer.from(`brandstore-broker:${envv('KC_BROKER_SECRET')}`).toString('base64'), 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: verifier }) });
    return (await tok.json()) as { access_token: string; refresh_token: string; id_token: string };
  }
  const K = await makeApi('um-kc');
  const kcSettings = { enabled: true, discoveryUrl: `${KC}/.well-known/openid-configuration`, issuer: KC, jwksUrl: `${OIDC}/certs`, audience: 'brandstore-api', requiredScope: 'loyalty.read', allowedClients: ['brandstore-broker'], userClaim: 'email' };
  eq('an API pointed at the Mac\'s Keycloak (login on) → saved', (await login(K.slug, kcSettings)).status, 200);
  const anita = await kcLogin('anita', envv('KC_PW_ANITA'), 'openid profile email loyalty.read');
  const ra = await v1(K.slug, bearer(anita.access_token), 'f1');
  eq('Anita\'s real access token → 200; the log names anita@brandstore.test', [ra.status, (await logOf('f1'))?.user_ref], [200, 'anita@brandstore.test']);
  const meera = await kcLogin('meera', envv('KC_PW_MEERA'), 'openid profile email loyalty.read');
  eq('Meera\'s → 200, logged as meera@brandstore.test', [(await v1(K.slug, bearer(meera.access_token), 'f2')).status, (await logOf('f2'))?.user_ref], [200, 'meera@brandstore.test']);
  const rahul = await kcLogin('rahul', envv('KC_PW_RAHUL'), 'openid profile email');
  eq('Rahul logged in WITHOUT loyalty.read → 403 FORBIDDEN', [(await v1(K.slug, bearer(rahul.access_token))).status, (await v1(K.slug, bearer(rahul.access_token))).code], [403, 'FORBIDDEN']);
  eq('Anita\'s REFRESH token / ID token as the bearer → 401 / 401', [(await v1(K.slug, bearer(anita.refresh_token))).status, (await v1(K.slug, bearer(anita.id_token))).status], [401, 401]);
  eq('Anita\'s token on the fake-provider API (another issuer) → 401', (await v1(A.slug, bearer(anita.access_token))).status, 401);
}

idp.close(); await db.end();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
