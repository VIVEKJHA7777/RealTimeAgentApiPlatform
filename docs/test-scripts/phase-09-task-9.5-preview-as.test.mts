// Task 9.5: the Design preview "as a member" + the member list for its picker.
//   A  preview as X == what /v1 answers X with a real token (fake identity provider), for 5 people incl. not-in-files
//      and one typed in mixed case; not signed in == the service answer (unchanged)
//   B  an UNSAVED draft is what's previewed (a personal value added only in the draft shows; the saved design doesn't
//      change; /v1 still answers the saved design) · notes name where a personal value came from
//   C  the members list: sorted, prefix search (case-insensitive), wildcards escaped, at most 20, both files together;
//      an API with no member files → [] + filesChosen false and a preview warning; another account → 404
//   cd backend && npx tsx ../docs/test-scripts/phase-09-task-9.5-preview-as.test.mts     (API=… DB_URL=… for another backend)
import { createSign, generateKeyPairSync, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';

const API = (process.env.API ?? 'http://localhost:4000/api').replace(/^(?!http)/, 'http://');
const V1 = API.replace(/\/api$/, '/v1');
const CSV = new URL('../test-data/csv/', import.meta.url);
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
    return { status: r.status, json };
  };
}
const call = session();
const tag = randomBytes(4).toString('hex');
await call('POST', '/auth/signup', { email: `pa-${tag}@test.com`, password: 'password123' });
const S = (await call('POST', '/organizations', { name: 'Preview as', slug: `pa-${tag}` })).json.organization.slug;
async function upload(file: string, fields: Record<string, string>, content?: string) {
  const f = new FormData(); f.append('file', new Blob([content ?? readFileSync(new URL(file, CSV))]), file); for (const [k, v] of Object.entries(fields)) f.append(k, v);
  const r = (await call('POST', `/organizations/${S}/data-sources`, undefined, f)).json;
  for (let i = 0; i < 300; i++) { const st = (await call('GET', `/organizations/${S}/data-sources/${r.dataSource.id}/imports/${r.import.id}`)).json.import.status; if (st !== 'queued' && st !== 'running') break; await new Promise((ok) => setTimeout(ok, 100)); }
  return r.dataSource.id as string;
}
const PRODUCTS = await upload('e2e-products-v1.csv', { idColumn: 'sku', name: 'Products' });
const PROFILE = await upload('members-profile.csv', { idColumn: 'email', role: 'member_profile', name: 'Profile' });
// 25 extra people (user00…user24) + the merge file's people, for the list's limit
const extra = Array.from({ length: 25 }, (_, i) => `user${String(i).padStart(2, '0')}@brandstore.test,SKU-1001,${i + 1}.00,o${i}`).join('\n');
const OFFERS = await upload('offers.csv', { idColumn: 'customer_email', productColumn: 'product_code', role: 'member_offers', name: 'Offers' },
  readFileSync(new URL('members-offers-merge.csv', CSV), 'utf8').trimEnd() + '\n' + extra + '\nper%cent_x@brandstore.test,SKU-1001,5.00,pct\n');

const key = generateKeyPairSync('rsa', { modulusLength: 2048 });
const idp = http.createServer((_q, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ keys: [{ ...key.publicKey.export({ format: 'jwk' }), kid: 'k', alg: 'RS256', use: 'sig' }] })); });
await new Promise<void>((ok) => idp.listen(0, '127.0.0.1', ok));
const ISS = `http://127.0.0.1:${(idp.address() as { port: number }).port}/realms/p`;
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
function tokenFor(email: string) {
  const h = b64({ alg: 'RS256', typ: 'JWT', kid: 'k' }), now = Math.floor(Date.now() / 1000);
  const p = b64({ iss: ISS, typ: 'Bearer', azp: 'b', aud: 'brandstore-api', scope: 'loyalty.read', email, email_verified: true, sub: email, iat: now, exp: now + 300 });
  const s = createSign('RSA-SHA256'); s.update(`${h}.${p}`);
  return `${h}.${p}.${s.sign(key.privateKey).toString('base64url')}`;
}

const SLUG = 'pa-api';
await call('POST', `/organizations/${S}/apis`, { name: SLUG, slug: SLUG, dataSourceId: PRODUCTS });
const v = (await call('GET', `/organizations/${S}/apis/${SLUG}/user-login`)).json.userLogin.version;
await call('PUT', `/organizations/${S}/apis/${SLUG}/user-login`, { version: v, enabled: true, issuer: ISS, jwksUrl: `${ISS}/certs`, audience: 'brandstore-api', requiredScope: 'loyalty.read', userClaim: 'email', memberProfileSourceId: PROFILE, memberOffersSourceId: OFFERS });
const REQ = { method: 'GET', query: { ids: '{item_id}', market: 'US' }, maxIdsPerCall: 25 };
const FIELDS = [
  { jivoxColumn: 'sub_title', sourceColumn: 'Product Name', responseKey: 'name', type: 'string' },
  { jivoxColumn: 'current_price', sourceColumn: 'priceUSD', responseKey: 'price', type: 'float', member: { offers: 'member_price' } },
  { jivoxColumn: 'custom_badge_1_value', sourceColumn: null, responseKey: 'offer', type: 'string', default: 'none', member: { offers: 'offer_text' } },
  { jivoxColumn: 'custom_badge_2_value', sourceColumn: null, responseKey: 'tier', type: 'string', onEmpty: 'omit', member: { profile: 'tier' } },
];
eq('setup: login settings with both member files, design saved, published', [(await call('PUT', `/organizations/${S}/apis/${SLUG}/design`, { version: 0, idField: { responseKey: 'id' }, fields: FIELDS, request: REQ })).status], [200]);
const tok = (await call('POST', `/organizations/${S}/apis/${SLUG}/tokens`, { name: 'svc' })).json.token;
await call('POST', `/organizations/${S}/apis/${SLUG}/publish`);

const IDS = ['SKU-1001', 'SKU-1002', 'SKU-1005', 'NOPE'];
const preview = (body: Record<string, unknown>) => call('POST', `/organizations/${S}/apis/${SLUG}/design/preview`, { ids: IDS, ...body });
const v1As = async (headers: Record<string, string>) => {
  const r = await fetch(`${V1}/${S}/${SLUG}?ids=${IDS.join(',')}&market=US`, { headers });
  const j: any = await r.json(); return JSON.stringify({ data: j.data, errors: j.errors });
};
const bodyOf = (p: any) => JSON.stringify({ data: p.json.response.data, errors: p.json.response.errors });

console.log('— A. preview as X == /v1 as X');
for (const who of ['anita@brandstore.test', 'Rahul@BrandStore.TEST', 'meera@brandstore.test', 'user07@brandstore.test', 'nobody@x.test']) {
  const p = await preview({ asMember: who });
  eq(`preview as ${who} == /v1 with ${who}'s token`, bodyOf(p), await v1As({ authorization: `Bearer ${tokenFor(who)}` }));
}
const pub = await preview({});
eq('not signed in: member null, == the service-token answer', [pub.json.member, bodyOf(pub)], [null, await v1As({ 'x-api-key': tok })]);
const asAnita = await preview({ asMember: '  Anita@BrandStore.test ' });
eq('as Anita: who + what was found (profile ✓, 2 offer rows for these ids: SKU-1001 + her blank SKU-1002 row)', asAnita.json.member, { user: 'anita@brandstore.test', filesChosen: true, profile: true, offers: 2 });
eq('  notes name where a personal value came from (offers › offer_text), never a private column', asAnita.json.notes.map((n: any) => n.column).filter((c: string) => c.includes('\u0000')).length, 0);

console.log('— B. the unsaved draft is what\'s previewed');
const draft = FIELDS.map((f) => (f.responseKey === 'name' ? { ...f, member: { offers: 'offer_text' } } : f));
const d = await preview({ asMember: 'anita@brandstore.test', design: { idField: { responseKey: 'id' }, fields: draft, request: REQ } });
eq('a personal value only in the DRAFT (name ← offers › offer_text) shows for Anita\'s SKU-1001', d.json.response.data[0].name, '10% off for Gold');
eq('  …notes only where a rule applied: SKU-1001 none; her BLANK SKU-1002 row → "offers › offer_text"', d.json.notes.filter((n: any) => n.responseKey === 'name').map((n: any) => [n.id, n.column]), [['SKU-1002', 'offers › offer_text']]);
eq('  the saved design / /v1 are untouched: /v1 still sends the product name for Anita', JSON.parse(await v1As({ authorization: `Bearer ${tokenFor('anita@brandstore.test')}` })).data[0].name, 'Red Runner');
const blank = await preview({ asMember: 'anita@brandstore.test' });
eq('Anita\'s BLANK offer row for SKU-1002: offer default "none", the note says offers › offer_text', blank.json.notes.find((n: any) => n.id === 'SKU-1002' && n.responseKey === 'offer')?.column, 'offers › offer_text');
eq('an empty asMember → 400 (validation)', (await preview({ asMember: '   ' })).status, 400);

console.log('— C. the members list');
const list = async (q: string) => (await call('GET', `/organizations/${S}/apis/${SLUG}/design/members?search=${encodeURIComponent(q)}`)).json;
const all = await list('');
eq('no search → 20 people, sorted, from both files (anita first)', [all.members.length, all.members[0], [...all.members].sort().join() === all.members.join(), all.filesChosen], [20, 'anita@brandstore.test', true, true]);
eq('prefix search, case-insensitive: "RA" → rahul', (await list('RA')).members, ['rahul@brandstore.test']);
eq('"user1" → user10…user19 (10)', (await list('user1')).members.length, 10);
eq('"%" and "_" are plain characters: "per%" → the one email with a %, "_" → none', [(await list('per%')).members, (await list('_')).members], [['per%cent_x@brandstore.test'], []]);
const NOFILES = 'pa-nofiles';
await call('POST', `/organizations/${S}/apis`, { name: NOFILES, slug: NOFILES, dataSourceId: PRODUCTS });
eq('an API without member files: [] + filesChosen false', (await call('GET', `/organizations/${S}/apis/${NOFILES}/design/members`)).json, { members: [], filesChosen: false });
const nf = await call('POST', `/organizations/${S}/apis/${NOFILES}/design/preview`, { asMember: 'anita@brandstore.test', design: { idField: { responseKey: 'id' }, fields: [FIELDS[0]], request: REQ } });
eq('  previewing as a member there → public answer + a warning to choose member files', [nf.json.member?.filesChosen, nf.json.warnings.some((w: string) => w.includes('no member files'))], [false, true]);
const other = session();
await other('POST', '/auth/signup', { email: `pa2-${tag}@test.com`, password: 'password123' });
eq('another account → 404 for the list and the preview', [(await other('GET', `/organizations/${S}/apis/${SLUG}/design/members`)).status, (await other('POST', `/organizations/${S}/apis/${SLUG}/design/preview`, { asMember: 'anita@brandstore.test' })).status], [404, 404]);

idp.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
