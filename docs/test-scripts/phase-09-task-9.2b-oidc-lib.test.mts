// Task 9.2b: lib/oidc-discovery.ts ("Test connection" + the guard on addresses the server fetches).
//   1. addresses: private / loopback / link-local (cloud metadata) / CGNAT / multicast / ULA … blocked; public allowed
//   2. URL rules: https only; http only to localhost outside production; no user:pass; private IP literals refused
//   3. a fake identity provider on 127.0.0.1 (allowed: development): good document + keys; and every way it can
//      be wrong: issuer mismatch, no jwks_uri, not JSON, an array, a redirect (not followed), too big, HTTP 500,
//      no RS256 key, keys address over http to another host; PKCE / scope warnings; 503 → retried once; a hang → timeout
//   4. a name that resolves to a private address is refused at connect time (needs DNS: skipped offline)
//   5. the real Keycloaks: the Mac's (if running) and Render's (if reachable; SKIP_NET=1 skips)
//   cd backend && npx tsx ../docs/test-scripts/phase-09-task-9.2b-oidc-lib.test.mts
import http from 'node:http';
import { checkIdpUrl, isBlockedAddress, testConnection } from '../../backend/src/lib/oidc-discovery.ts';

let pass = 0, fail = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  ok ? pass++ : fail++;
  console.log(`${ok ? '✔' : '✘'} ${name}${ok ? '' : `\n   got ${JSON.stringify(a)}\n   exp ${JSON.stringify(b)}`}`);
};

console.log('— 1. addresses');
eq('blocked: 10/8, 172.16/12, 192.168/16, 127/8, 169.254.169.254, 100.64/10, 0.0.0.0, 224/4, 240/4',
  ['10.1.2.3', '172.20.0.1', '192.168.1.1', '127.0.0.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255'].map(isBlockedAddress), Array(9).fill(true));
eq('blocked IPv6: ::1, ::, fc00::/7, fe80::/10, ff02::1, ::ffff:10.0.0.1, 2001:db8::1',
  ['::1', '::', 'fd12::1', 'fe80::1', 'ff02::1', '::ffff:10.0.0.1', '2001:db8::1'].map(isBlockedAddress), Array(7).fill(true));
eq('allowed: public v4 (8.8.8.8, 216.24.57.16 = Render), public v6, edges 172.15.255.255 / 172.32.0.0 / 11.0.0.0',
  ['8.8.8.8', '216.24.57.16', '2606:4700::1111', '172.15.255.255', '172.32.0.0', '11.0.0.0'].map(isBlockedAddress), Array(6).fill(false));
eq('not an IP → blocked', isBlockedAddress('example.com'), true);

console.log('— 2. URL rules');
const r = (u: string, prod = false) => { const c = checkIdpUrl(u, prod); return c.ok ? 'ok' : c.reason; };
eq('https public → ok (dev and production)', [r('https://brandstore-keycloak.onrender.com/realms/b/.well-known/openid-configuration'), r('https://kc.example.com/x', true)], ['ok', 'ok']);
eq('http://localhost / 127.0.0.1 / [::1] → ok in development', [r('http://localhost:8180/x'), r('http://127.0.0.1:8180/x'), r('http://[::1]:8180/x')], ['ok', 'ok', 'ok']);
eq('… but refused in production (http and https localhost)', [r('http://localhost:8180/x', true), r('https://localhost/x', true)].map((x) => x !== 'ok'), [true, true]);
eq('http to any other host → refused', r('http://kc.example.com/x') !== 'ok', true);
eq('other schemes (ftp, file, javascript) → refused', ['ftp://a.com/x', 'file:///etc/passwd', 'javascript:alert(1)'].map((u) => r(u) !== 'ok'), [true, true, true]);
eq('user:password@ in the address → refused', r('https://u:p@kc.example.com/x') !== 'ok', true);
eq('private / metadata IP literals over https → refused', ['https://10.0.0.5/x', 'https://169.254.169.254/latest', 'https://[fd00::1]/x', 'https://192.168.1.10/x'].map((u) => r(u) !== 'ok'), [true, true, true, true]);
eq('empty, not a URL, over 2 000 characters → refused', ['', 'kc example', 'https://a.com/' + 'x'.repeat(2000)].map((u) => r(u) !== 'ok'), [true, true, true]);

console.log('— 3. a fake identity provider on 127.0.0.1');
type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void;
const routes = new Map<string, Handler>();
const srv = http.createServer((req, res) => (routes.get(req.url!.split('?')[0]) ?? ((_q, s) => { s.statusCode = 404; s.end(); }))(req, res));
await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
const rsaKey = { kid: 'k1', kty: 'RSA', alg: 'RS256', use: 'sig', n: 'xyz', e: 'AQAB' };
const json = (o: unknown, status = 200): Handler => (_q, s) => { s.writeHead(status, { 'content-type': 'application/json' }); s.end(JSON.stringify(o)); };
const realm = (name: string, over: Record<string, unknown> = {}, keys: unknown = { keys: [rsaKey] }) => {
  const issuer = `${base}/realms/${name}`;
  routes.set(`/realms/${name}/.well-known/openid-configuration`, json({ issuer, jwks_uri: `${issuer}/certs`, authorization_endpoint: `${issuer}/auth`, token_endpoint: `${issuer}/token`, userinfo_endpoint: `${issuer}/userinfo`, scopes_supported: ['openid', 'email', 'loyalty.read'], code_challenge_methods_supported: ['S256'], ...over }));
  routes.set(`/realms/${name}/certs`, json(keys));
  return `${issuer}/.well-known/openid-configuration`;
};
const tc = (u: string, o: Partial<Parameters<typeof testConnection>[1]> = {}) => testConnection(u, { production: false, attemptTimeoutMs: 1500, ...o });

let t = await tc(realm('good'), { requiredScope: 'loyalty.read' });
eq('a good provider → ok: issuer, keys address, endpoints, PKCE, 1 RS256 key, no problems / warnings',
  [t.ok, t.found?.issuer, t.found?.jwksUrl.endsWith('/realms/good/certs'), !!t.found?.tokenEndpoint, t.found?.pkceS256, t.found?.rs256Keys, t.problems, t.warnings],
  [true, `${base}/realms/good`, true, true, true, 1, [], []]);
eq('  two steps reported (discovery, keys), each 1 attempt', t.steps.map((s) => [s.step, s.ok, s.attempts]), [['discovery', true, 1], ['keys', true, 1]]);
t = await tc(realm('mismatch', { issuer: 'https://other.example.com/realms/x' }));
eq('issuer ≠ the address → problem (a wrong public hostname on the provider)', [t.ok, t.problems.some((p) => p.includes("doesn't match"))], [false, true]);
t = await tc(realm('nojwks', { jwks_uri: undefined }));
eq('no jwks_uri → problem, nothing found', [t.ok, t.problems.some((p) => p.includes('jwks_uri')), t.found], [false, true, null]);
routes.set('/notjson', (_q, s) => s.end('<html>login</html>'));
routes.set('/array', json([1, 2]));
routes.set('/redirect', (_q, s) => { s.writeHead(302, { location: 'https://evil.example.com/steal' }); s.end(); });
routes.set('/big', (_q, s) => { s.writeHead(200); s.end('x'.repeat(300 * 1024)); });
routes.set('/err', json({ error: 'boom' }, 500));
for (const [path, word, name] of [['/notjson', 'not JSON', 'an HTML page'], ['/array', 'not a JSON object', 'a JSON array'], ['/redirect', 'redirects', 'a redirect (NOT followed, target host named)'], ['/big', 'too big', 'over 256 KB'], ['/err', 'HTTP 500', 'HTTP 500']] as const) {
  t = await tc(base + path);
  eq(`${name} → problem "${word}"`, [t.ok, t.problems.some((p) => p.includes(word))], [false, true]);
}
eq('  the redirect names only the target host', (await tc(base + '/redirect')).problems.join().includes('evil.example.com'), true);
t = await tc(realm('nors', {}, { keys: [{ kid: 'e1', kty: 'EC', alg: 'ES256', use: 'sig', x: 'a', y: 'b' }, { kid: 'r1', kty: 'RSA', alg: 'RSA-OAEP', use: 'enc', n: 'x', e: 'AQAB' }] }));
eq('keys without an RS256 signing key (EC sig, RSA enc) → problem; the 2 keys still listed', [t.ok, t.found?.rs256Keys, t.found?.keys.length, t.problems.some((p) => p.includes('RS256'))], [false, 0, 2, true]);
t = await tc(realm('httpkeys', { jwks_uri: 'http://kc.example.com/certs' }));
eq('keys address over http to another host → problem (same rules as the discovery address)', [t.ok, t.problems.some((p) => p.startsWith('Signing keys address'))], [false, true]);
t = await tc(realm('nopkce', { code_challenge_methods_supported: ['plain'], scopes_supported: ['openid'] }), { requiredScope: 'loyalty.read' });
eq('no PKCE S256 / scope not listed → still ok, with 2 warnings', [t.ok, t.warnings.length], [true, 2]);
let hits = 0;
const waking = realm('waking');
const real = routes.get('/realms/waking/.well-known/openid-configuration')!;
routes.set('/realms/waking/.well-known/openid-configuration', (q, s) => (++hits === 1 ? json({}, 503)(q, s) : real(q, s)));
t = await tc(waking);
eq('503 (Render waking up) → tried again → ok, 2 attempts', [t.ok, t.steps[0].attempts, hits], [true, 2, 2]);
routes.set('/hang', () => { /* never answers */ });
const t0 = Date.now(); t = await tc(base + '/hang');
eq('no answer → timeout after 2 attempts × 1.5 s, says to try again', [t.ok, t.steps[0].attempts, t.problems[0].includes('No answer'), Date.now() - t0 >= 3000 && Date.now() - t0 < 6000], [false, 2, true, true]);
t = await tc(base + '/realms/good/.well-known/openid-configuration', { production: true });
eq('the same local provider in PRODUCTION mode → refused before any request', [t.ok, t.steps.length, t.problems[0].startsWith('Discovery address')], [false, 0, true]);
srv.closeAllConnections(); srv.close();

console.log('— 4. a public name that resolves to a private address');
const resolves = (name: string, ip: string) => import('node:dns/promises').then((d) => d.lookup(name, { all: true }).then((a) => a.some((x) => x.address === ip)).catch(() => false));
for (const [name, ip] of [['localtest.me', '127.0.0.1'], ['10.0.0.1.nip.io', '10.0.0.1']] as const) {
  if (!(await resolves(name, ip))) { console.log(`  (skipped: no DNS for ${name})`); continue; }
  t = await tc(`https://${name}/realms/x/.well-known/openid-configuration`);
  eq(`https://${name} (→ ${ip}) → refused at connect time, never requested`, [t.ok, t.problems[0].includes('private or internal')], [false, true]);
}

console.log('— 5. the real Keycloaks');
const localUp = await fetch('http://localhost:8180/realms/brandstore').then((x) => x.ok).catch(() => false);
if (!localUp) console.log('  (skipped: the Mac\'s Keycloak isn\'t running)');
else {
  t = await testConnection('http://localhost:8180/realms/brandstore/.well-known/openid-configuration', { production: false, requiredScope: 'loyalty.read' });
  eq('the Mac\'s Keycloak → ok, issuer = the realm, ≥ 1 RS256 key, PKCE, no warnings', [t.ok, t.found?.issuer, (t.found?.rs256Keys ?? 0) >= 1, t.found?.pkceS256, t.warnings], [true, 'http://localhost:8180/realms/brandstore', true, true, []]);
}
if (process.env.SKIP_NET) console.log('  (skipped: Render, SKIP_NET)');
else {
  t = await testConnection('https://brandstore-keycloak.onrender.com/realms/brandstore/.well-known/openid-configuration', { production: true, requiredScope: 'loyalty.read' });
  if (!t.ok && t.problems.join().match(/reach|No answer/)) console.log(`  (skipped: Render not reachable now: ${t.problems[0]})`);
  else eq('Render\'s Keycloak (checked with PRODUCTION rules) → ok, https issuer, RS256 key, PKCE', [t.ok, t.found?.issuer, (t.found?.rs256Keys ?? 0) >= 1, t.found?.pkceS256], [true, 'https://brandstore-keycloak.onrender.com/realms/brandstore', true, true]);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
