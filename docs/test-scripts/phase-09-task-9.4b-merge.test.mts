// Task 9.4b: /v1 answers a signed-in user with their own values (offers → profile → public → default) and
// member-only fields ("Public value: none", D9-15). Service calls: the public answer, as before.
//   A  the design: a member-only field needs a personal value; saved / answered with sourceColumn null; contract lists it
//   B  per person (fake identity provider: tokens for any email):
//      Anita: offer row (70.00, text) · offer row with BLANK cells (D9-12: wins → the field's default / "") · no offer
//      Rahul: other offers · a value that doesn't fit the type (sent as written) · Meera: no profile, only an offer for a
//      product not asked → public · jivox-test: no rows → public · service token → public; member-only fields → default / omit
//   C  the call log names what was found (profile yes/no, offers n); a new version of a member file is used at once;
//      only a profile file chosen → offers ignored; 40 mixed users at once → each their own values
//   D  speed: an offers file of 100 000 rows → a member call stays fast (two indexed lookups)
//   cd backend && npx tsx ../docs/test-scripts/phase-09-task-9.4b-merge.test.mts     (API=… DB_URL=… for another backend)
import { createSign, generateKeyPairSync, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

let cookie = '';
async function call(method: string, path: string, body?: unknown, form?: FormData) {
  const r = await fetch(API + path, { method, headers: { cookie, ...(body !== undefined && { 'content-type': 'application/json' }) }, body: form ?? (body !== undefined ? JSON.stringify(body) : undefined) });
  const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
  const text = await r.text(); let json: any = null; try { json = JSON.parse(text); } catch { /* */ }
  return { status: r.status, json };
}
const tag = randomBytes(4).toString('hex');
await call('POST', '/auth/signup', { email: `mg-${tag}@test.com`, password: 'password123' });
const S = (await call('POST', '/organizations', { name: 'Merge', slug: `mg-${tag}` })).json.organization.slug;
async function waitImport(ds: string, imp: string) {
  for (let i = 0; i < 600; i++) { const st = (await call('GET', `/organizations/${S}/data-sources/${ds}/imports/${imp}`)).json.import.status; if (st === 'succeeded' || st === 'failed') return st; await new Promise((ok) => setTimeout(ok, 100)); }
}
async function upload(path: string | URL, fields: Record<string, string>) {
  const f = new FormData(); f.append('file', new Blob([readFileSync(path)]), 'f.csv'); for (const [k, v] of Object.entries(fields)) f.append(k, v);
  const r = (await call('POST', `/organizations/${S}/data-sources`, undefined, f)).json;
  await waitImport(r.dataSource.id, r.import.id);
  return r.dataSource.id as string;
}
const PRODUCTS = await upload(new URL('e2e-products-v1.csv', CSV), { idColumn: 'sku', name: 'Products' });
const PROFILE = await upload(new URL('members-profile.csv', CSV), { idColumn: 'email', role: 'member_profile', name: 'Profile' });
const OFFERS = await upload(new URL('members-offers-merge.csv', CSV), { idColumn: 'customer_email', productColumn: 'product_code', role: 'member_offers', name: 'Offers' });

// a fake identity provider (tokens for any email)
const key = generateKeyPairSync('rsa', { modulusLength: 2048 });
const idp = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ keys: [{ ...key.publicKey.export({ format: 'jwk' }), kid: 'k', alg: 'RS256', use: 'sig' }] })); });
await new Promise<void>((ok) => idp.listen(0, '127.0.0.1', ok));
const ISS = `http://127.0.0.1:${(idp.address() as { port: number }).port}/realms/m`;
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
function tokenFor(email: string) {
  const h = b64({ alg: 'RS256', typ: 'JWT', kid: 'k' }), now = Math.floor(Date.now() / 1000);
  const p = b64({ iss: ISS, typ: 'Bearer', azp: 'brandstore-broker', aud: 'brandstore-api', scope: 'openid email loyalty.read', email, email_verified: true, sub: email, iat: now, exp: now + 300 });
  const s = createSign('RSA-SHA256'); s.update(`${h}.${p}`);
  return `${h}.${p}.${s.sign(key.privateKey).toString('base64url')}`;
}

const SLUG = 'merge-api';
await call('POST', `/organizations/${S}/apis`, { name: SLUG, slug: SLUG, dataSourceId: PRODUCTS });
const loginWith = async (files: Record<string, string | null>) => {
  const v = (await call('GET', `/organizations/${S}/apis/${SLUG}/user-login`)).json.userLogin.version;
  return call('PUT', `/organizations/${S}/apis/${SLUG}/user-login`, { version: v, enabled: true, issuer: ISS, jwksUrl: `${ISS}/certs`, audience: 'brandstore-api', requiredScope: 'loyalty.read', allowedClients: ['brandstore-broker'], userClaim: 'email', ...files });
};
eq('login settings: on, both member files chosen → 200', (await loginWith({ memberProfileSourceId: PROFILE, memberOffersSourceId: OFFERS })).status, 200);

console.log('— A. the design');
const REQ = { method: 'GET', query: { ids: '{item_id}', market: 'US' }, maxIdsPerCall: 25 };
const FIELDS = [
  { jivoxColumn: 'sub_title', sourceColumn: 'Product Name', responseKey: 'name', type: 'string' },
  { jivoxColumn: 'current_price', sourceColumn: 'priceUSD', responseKey: 'price', type: 'float', member: { offers: 'member_price' } },
  { jivoxColumn: 'custom_badge_1_value', sourceColumn: null, responseKey: 'offer', type: 'string', default: 'none', member: { offers: 'offer_text' } },
  { jivoxColumn: 'custom_badge_2_value', sourceColumn: null, responseKey: 'tier', type: 'string', onEmpty: 'omit', member: { profile: 'tier' } },
  { jivoxColumn: 'rating_count', sourceColumn: null, responseKey: 'points', type: 'int', default: '0', member: { profile: 'points' } },
  { jivoxColumn: 'category', sourceColumn: 'category', responseKey: 'category', type: 'string' },
];
// (a field the Jivox agent uses may be taken away only when confirmed: the 5.6 rule, answered here)
const save = async (fields: unknown[]) => {
  const v = (await call('GET', `/organizations/${S}/apis/${SLUG}/design`)).json.design.version;
  const body = { version: v, idField: { responseKey: 'id' }, fields, request: REQ };
  const r1 = await call('PUT', `/organizations/${S}/apis/${SLUG}/design`, body);
  if (r1.json?.error?.code !== 'AGENT_FIELDS_DROPPED') return r1;
  const confirmDroppedFields = r1.json.error.extra.agents.flatMap((a: any) => a.fields.map((field: string) => ({ agentId: a.id, field })));
  return call('PUT', `/organizations/${S}/apis/${SLUG}/design`, { ...body, confirmDroppedFields });
};
let r = await save([{ jivoxColumn: 'custom_badge_1_value', sourceColumn: null, responseKey: 'offer', type: 'string' }]);
eq('a field with NO public column and no personal value → 400 at fields.0.sourceColumn', [r.status, r.json?.error?.details?.[0]?.field], [400, 'fields.0.sourceColumn']);
eq('the full design (3 member-only fields) → 200', (await save(FIELDS)).status, 200);
const got = (await call('GET', `/organizations/${S}/apis/${SLUG}/design`)).json;
eq('GET design: the member-only fields come back with sourceColumn null, no problems', [got.design.fields.filter((f: any) => f.sourceColumn === null).map((f: any) => f.responseKey), got.problems.length], [['offer', 'tier', 'points'], 0]);
const tok = (await call('POST', `/organizations/${S}/apis/${SLUG}/tokens`, { name: 'svc' })).json;
await call('POST', `/organizations/${S}/apis/${SLUG}/publish`);
const agent = (await call('POST', `/organizations/${S}/apis/${SLUG}/agents`, { name: 'A', tokenId: tok.tokenInfo.id, fields: ['current_price', 'custom_badge_1_value', 'custom_badge_2_value', 'rating_count'] })).json.agent;
const doc = (await call('GET', `/organizations/${S}/apis/${SLUG}/agents/${agent.id}/contract`)).json.document;
eq('the Jivox contract lists the member-only fields (with their defaults), like any field', doc.fields.map((f: any) => `${f.column_name}=${JSON.stringify(f.default_value)}`), ['item_id=""', 'current_price=""', 'custom_badge_1_value="none"', 'custom_badge_2_value=""', 'rating_count="0"']);

console.log('— B. per person');
const IDS = 'SKU-1001,SKU-1002,SKU-1005,NOPE';
async function v1(headers: Record<string, string>, n?: string) {
  const res = await fetch(`${V1}/${S}/${SLUG}?ids=${IDS}&market=US`, { headers: { ...headers, ...(n && { 'x-test-n': n }) } });
  const json: any = await res.json();
  return { status: res.status, items: json.data.map(({ category, name, ...rest }: any) => rest), notFound: json.errors.map((e: any) => e.error_id), full: json.data };
}
const asUser = (email: string, n?: string) => v1({ authorization: `Bearer ${tokenFor(email)}` }, n);
const svc = await v1({ 'x-api-key': tok.token });
const PUBLIC = [
  { id: 'SKU-1001', price: 79.99, offer: 'none', points: 0 },
  { id: 'SKU-1002', price: 129, offer: 'none', points: 0 },
  { id: 'SKU-1005', price: 9.5, offer: 'none', points: 0 },
];
eq('service token → the public answer: member-only fields at their default (offer "none", points 0), tier left out (omit)', [svc.status, svc.items], [200, PUBLIC]);
eq('  unknown id NOPE in errors; name / category from products', [svc.notFound, svc.full[0].name, svc.full[0].category], [['NOPE'], 'Red Runner', 'shoes']);
const anita = await asUser('Anita@BrandStore.test', 'anita');
eq('Anita (her token email in any case): 1001 her offer 70 + text · 1002 her BLANK offer row wins (price "", offer default) · 1005 no offer → public price; tier Gold, 5200 points everywhere', anita.items, [
  { id: 'SKU-1001', price: 70, offer: '10% off for Gold', tier: 'Gold', points: 5200 },
  { id: 'SKU-1002', price: '', offer: 'none', tier: 'Gold', points: 5200 },
  { id: 'SKU-1005', price: 9.5, offer: 'none', tier: 'Gold', points: 5200 },
]);
eq('  Anita still gets the product name / category / not-found like everyone', [anita.full[0].name, anita.full[2].category, anita.notFound], ['Red Runner', 'socks', ['NOPE']]);
eq('Rahul: 1001 public · 1002 his offer 111.11 · 1005 "abc" (not a float: sent as written, the field\'s rule); Silver, 800', (await asUser('rahul@brandstore.test')).items, [
  { id: 'SKU-1001', price: 79.99, offer: 'none', tier: 'Silver', points: 800 },
  { id: 'SKU-1002', price: 111.11, offer: 'Free shipping', tier: 'Silver', points: 800 },
  { id: 'SKU-1005', price: 'abc', offer: 'Weird price', tier: 'Silver', points: 800 },
]);
eq('Meera (no profile; an offer only for SKU-9999, not asked) → exactly the public answer', (await asUser('meera@brandstore.test', 'meera')).items, PUBLIC);
eq('jivox-test (no rows at all) → the public answer', (await asUser('jivox-test@brandstore.test')).items, PUBLIC);

console.log('— C. log, new versions, one file, many users');
const logOf = async (n: string) => { for (let i = 0; i < 40; i++) { const { rows } = await db.query(`SELECT user_ref, user_check FROM api_call_logs WHERE request_headers->>'x-test-n' = $1`, [n]); if (rows[0]) return rows[0]; await new Promise((ok) => setTimeout(ok, 100)); } return null; };
const mem = (row: any) => row ? `${row.user_check?.members?.profile}/${row.user_check?.members?.offers}` : null;
eq('the log: Anita → profile found, 2 offer rows (for the 3 asked products)', [(await logOf('anita'))?.user_ref, mem(await logOf('anita'))], ['anita@brandstore.test', 'true/2']);
eq('  Meera → no profile, 0 offers (SKU-9999 wasn\'t asked)', mem(await logOf('meera')), 'false/0');
const f = new FormData(); f.append('file', new Blob(['email,tier,points\nanita@brandstore.test,Platinum,9000\n']), 'p2.csv'); f.append('mode', 'replace');
const imp = (await call('POST', `/organizations/${S}/data-sources/${PROFILE}/imports`, undefined, f)).json.import;
await waitImport(PROFILE, imp.id);
eq('a new version of the profile (Anita Platinum 9000, Rahul removed) → used at once', [(await asUser('anita@brandstore.test')).items[0].tier, (await asUser('rahul@brandstore.test')).items[0].tier], ['Platinum', undefined]);
eq('only the profile file chosen (offers cleared in the login settings) → the design must drop its offers values first (409)', (await loginWith({ memberProfileSourceId: PROFILE, memberOffersSourceId: null })).status, 409);
await save(FIELDS.map((x) => (x.member?.offers ? (x.sourceColumn ? { ...x, member: undefined } : null) : x)).filter(Boolean));
eq('  design without offers values, then only the profile → 200; Anita: public price 79.99, profile tier', [(await loginWith({ memberProfileSourceId: PROFILE, memberOffersSourceId: null })).status, (await asUser('anita@brandstore.test')).items[0]], [200, { id: 'SKU-1001', price: 79.99, tier: 'Platinum', points: 9000 }]);
await loginWith({ memberProfileSourceId: PROFILE, memberOffersSourceId: OFFERS }); await save(FIELDS);
const who = ['anita@brandstore.test', 'rahul@brandstore.test', 'meera@brandstore.test', 'jivox-test@brandstore.test'];
const many = await Promise.all(Array.from({ length: 40 }, (_, i) => asUser(who[i % 4]).then((x) => [who[i % 4], x.items[0].tier ?? '-', x.items[1].price] as const)));
const expectOf: Record<string, string> = { 'anita@brandstore.test': 'Platinum,', 'rahul@brandstore.test': '-,111.11', 'meera@brandstore.test': '-,129', 'jivox-test@brandstore.test': '-,129' };
eq('40 calls at once from 4 users → every answer is that user\'s own (no mixing)', many.every(([w, t, p]) => `${t},${p}` === expectOf[w]), true);

console.log('— D. speed with a big offers file');
const big = join(tmpdir(), `offers-100k-${tag}.csv`);
writeFileSync(big, 'customer_email,product_code,member_price,offer_text\n' + Array.from({ length: 100_000 }, (_, i) => `user${i}@brandstore.test,SKU-1001,${(i % 90) + 1}.00,o${i}`).join('\n') + '\nanita@brandstore.test,SKU-1001,70.00,big file\n');
const t0 = Date.now();
const BIG = await upload(big, { idColumn: 'customer_email', productColumn: 'product_code', role: 'member_offers', name: 'Offers 100k' });
console.log(`    100 001-row offers file imported in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
await save(FIELDS.map((x) => (x.member?.offers ? (x.sourceColumn ? { ...x, member: undefined } : null) : x)).filter(Boolean));
await loginWith({ memberProfileSourceId: PROFILE, memberOffersSourceId: BIG }); await save(FIELDS);
eq('the big file: user77777 gets their own price (18.00 = 77777 % 90 + 1), Anita hers', [(await asUser('user77777@brandstore.test')).items[0].price, (await asUser('anita@brandstore.test')).items[0].offer], [18, 'big file']);
const median = async (fn: () => Promise<unknown>, n = 40) => { const t: number[] = []; for (let i = 0; i < n; i++) { const s = performance.now(); await fn(); t.push(performance.now() - s); } t.sort((a, b) => a - b); return t[n >> 1]; };
const ms = { svc: await median(() => v1({ 'x-api-key': tok.token })), member: await median(() => asUser('user12345@brandstore.test')) };
console.log(`    median ms: service ${ms.svc.toFixed(1)} · member (100 001-row offers) ${ms.member.toFixed(1)}`);
eq('a member call on the 100 001-row file stays fast (median < 25 ms)', ms.member < 25, true);

idp.close(); await db.end();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
