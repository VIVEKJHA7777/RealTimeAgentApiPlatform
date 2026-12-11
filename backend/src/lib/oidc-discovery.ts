// Phase 9 (task 9.2b): read an identity provider's discovery document + signing keys ("Test connection").
// The user types the URL, so the SERVER fetches an address chosen by a user: guarded like this:
//   - https only; plain http only to localhost / 127.0.0.1 / [::1] and only outside production (the Mac's Keycloak)
//   - no user:password@ in the URL; ≤ 2 000 characters
//   - every address the name resolves to is checked AT CONNECT TIME (our own DNS lookup inside the request,
//     so a name can't resolve to a public address for the check and a private one for the request):
//     private, loopback, link-local (cloud metadata 169.254.x), CGNAT, multicast, ULA … are refused
//   - redirects are not followed (reported); answers over 256 KB are cut off; JSON only
//   - a free Render instance takes ~25-60 s to wake: each attempt waits up to 30 s, and a timeout / connection
//     error / 502-504 is tried once more
// Nothing is saved here; the caller decides.
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

export const MAX_URL_LENGTH = 2000;
const MAX_BYTES = 256 * 1024;
const ATTEMPT_TIMEOUT_MS = 30_000;
const LOCAL_NAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

// ── addresses ──
function v4ToInt(ip: string) {
  return ip.split('.').reduce((n, p) => (n << 8) + Number(p), 0) >>> 0;
}
const V4_BLOCKED: [string, number][] = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
];
// true = an address the server must not be sent to (anything not plainly on the public internet)
export function isBlockedAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const n = v4ToInt(ip);
    return V4_BLOCKED.some(([base, bits]) => (n >>> (32 - bits)) === (v4ToInt(base) >>> (32 - bits)));
  }
  if (net.isIPv6(ip)) {
    const a = ip.toLowerCase();
    const mapped = a.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isBlockedAddress(mapped[1]);
    if (a === '::' || a === '::1') return true;
    const first = parseInt(a.split(':')[0] || '0', 16);
    if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
    if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    if (a.startsWith('64:ff9b:') || a.startsWith('2001:db8:') || a.startsWith('100::')) return true; // NAT64 / docs / discard
    return false;
  }
  return true; // not an IP at all
}

// ── the URL rules (no network) ──
export type UrlCheck = { ok: true; url: URL; local: boolean } | { ok: false; reason: string };
export function checkIdpUrl(raw: string, production: boolean): UrlCheck {
  if (typeof raw !== 'string' || !raw.trim()) return { ok: false, reason: 'Enter the address' };
  if (raw.length > MAX_URL_LENGTH) return { ok: false, reason: `At most ${MAX_URL_LENGTH} characters` };
  let url: URL;
  try { url = new URL(raw.trim()); } catch { return { ok: false, reason: 'Not a valid address (https://…)' }; }
  if (url.username || url.password) return { ok: false, reason: 'The address must not contain a user name or password' };
  const host = url.hostname.toLowerCase();
  const local = LOCAL_NAMES.has(host);
  if (url.protocol === 'http:') {
    if (!local) return { ok: false, reason: 'Use https:// (plain http only for a Keycloak on this computer)' };
    if (production) return { ok: false, reason: 'Use https:// (http://localhost is only allowed on a development server)' };
  } else if (url.protocol !== 'https:') {
    return { ok: false, reason: 'Use https://' };
  }
  if (local && production) return { ok: false, reason: 'This server can\'t reach its own machine as an identity provider' };
  const bare = host.replace(/^\[|\]$/g, '');
  if (!local && net.isIP(bare) && isBlockedAddress(bare)) return { ok: false, reason: 'That address is private or internal: use the provider\'s public https address' };
  return { ok: true, url, local };
}

// ── one guarded GET ──
type GetResult = { status: number; body: string; location?: string; truncated: boolean };
class FetchError extends Error {
  constructor(public readonly kind: 'blocked' | 'timeout' | 'network' | 'too_big', message: string) { super(message); }
}
function guardedGet(url: URL, local: boolean, timeoutMs: number): Promise<GetResult> {
  return new Promise((resolve, reject) => {
    // our own lookup: every resolved address must be public (or loopback for an allowed local URL)
    const lookup: net.LookupFunction = (hostname, options, cb) => {
      dns.lookup(hostname, { all: true }, (err, addresses) => {
        if (err) return cb(err, '', 4);
        const list = addresses as dns.LookupAddress[];
        const bad = list.find((a) => (local ? !(a.address === '127.0.0.1' || a.address === '::1') : isBlockedAddress(a.address)));
        if (bad || !list.length) return cb(new FetchError('blocked', `${hostname} resolves to a private or internal address`) as NodeJS.ErrnoException, '', 4);
        if ((options as { all?: boolean }).all) return (cb as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, list);
        cb(null, list[0].address, list[0].family);
      });
    };
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.request(url, { method: 'GET', lookup, headers: { accept: 'application/json', 'user-agent': 'api-platform-oidc-check/1' }, timeout: timeoutMs }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0, truncated = false;
      res.on('data', (c: Buffer) => {
        if (truncated) return;
        size += c.length;
        if (size > MAX_BYTES) { truncated = true; res.destroy(); return; }
        chunks.push(c);
      });
      const done = () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8'), location: res.headers.location, truncated });
      res.on('end', done);
      res.on('close', () => { if (truncated) done(); });
      res.on('error', (e) => reject(new FetchError('network', e.message)));
    });
    req.on('timeout', () => req.destroy(new FetchError('timeout', `No answer within ${Math.round(timeoutMs / 1000)} s`)));
    req.on('error', (e) => reject(e instanceof FetchError ? e : new FetchError('network', (e as NodeJS.ErrnoException).code ?? e.message)));
    req.end();
  });
}

export type Step = { step: 'discovery' | 'keys'; ok: boolean; ms: number; attempts: number; message: string };
async function getJson(url: URL, local: boolean, step: Step['step'], retries: number, timeoutMs: number): Promise<{ json?: Record<string, unknown>; step: Step }> {
  const t0 = Date.now();
  let attempts = 0;
  const fail = (message: string) => ({ step: { step, ok: false, ms: Date.now() - t0, attempts, message } });
  for (;;) {
    attempts++;
    let r: GetResult;
    try {
      r = await guardedGet(url, local, timeoutMs);
    } catch (e) {
      const err = e as FetchError;
      if (err.kind === 'blocked') return fail(err.message);
      if (attempts <= retries) continue; // asleep / waking up: once more
      return fail(err.kind === 'timeout' ? `${err.message} (a sleeping free server can take a minute: try again)` : `Can't reach ${url.host}: ${err.message}`);
    }
    if ([502, 503, 504].includes(r.status) && attempts <= retries) continue;
    if (r.status >= 300 && r.status < 400) return fail(`It redirects (HTTP ${r.status}${r.location ? ` to ${safeHost(r.location, url)}` : ''}); enter the final address`);
    if (r.status !== 200) return fail(`HTTP ${r.status} from ${url.host}`);
    if (r.truncated) return fail('The answer is too big for this document (over 256 KB)');
    try {
      const json = JSON.parse(r.body);
      if (!json || typeof json !== 'object' || Array.isArray(json)) return fail('The answer is not a JSON object');
      return { json, step: { step, ok: true, ms: Date.now() - t0, attempts, message: 'OK' } };
    } catch {
      return fail('The answer is not JSON');
    }
  }
}
function safeHost(location: string, base: URL) {
  try { return new URL(location, base).host; } catch { return 'another address'; }
}

// One guarded JSON GET (same address rules + connect-time checks), for the /v1 key cache (task 9.3).
export async function fetchIdpJson(raw: string, opts: { production: boolean; retries?: number; attemptTimeoutMs?: number }) {
  const u = checkIdpUrl(raw, opts.production);
  if (!u.ok) return { json: undefined, message: u.reason };
  const r = await getJson(u.url, u.local, 'keys', opts.retries ?? 0, opts.attemptTimeoutMs ?? 10_000);
  return { json: r.json, message: r.step.message };
}

// ── Test connection ──
export type KeyInfo = { kid: string | null; kty: string | null; alg: string | null; use: string | null };
export type TestConnectionResult = {
  ok: boolean;
  steps: Step[];
  problems: string[]; // any → not usable
  warnings: string[]; // usable, but worth knowing
  found: null | {
    issuer: string;
    jwksUrl: string;
    authorizationEndpoint: string | null;
    tokenEndpoint: string | null;
    userinfoEndpoint: string | null;
    scopesSupported: string[];
    pkceS256: boolean;
    keys: KeyInfo[];
    rs256Keys: number;
  };
};
const str = (v: unknown) => (typeof v === 'string' && v ? v : null);

// attemptTimeoutMs: only tests change it (the default suits a waking Render instance)
export async function testConnection(discoveryUrl: string, opts: { production: boolean; requiredScope?: string | null; retries?: number; attemptTimeoutMs?: number }): Promise<TestConnectionResult> {
  const retries = opts.retries ?? 1, timeoutMs = opts.attemptTimeoutMs ?? ATTEMPT_TIMEOUT_MS;
  const out: TestConnectionResult = { ok: false, steps: [], problems: [], warnings: [], found: null };
  const u = checkIdpUrl(discoveryUrl, opts.production);
  if (!u.ok) { out.problems.push(`Discovery address: ${u.reason}`); return out; }

  const d = await getJson(u.url, u.local, 'discovery', retries, timeoutMs);
  out.steps.push(d.step);
  if (!d.json) { out.problems.push(`Discovery document: ${d.step.message}`); return out; }
  const doc = d.json;
  const issuer = str(doc.issuer), jwksUri = str(doc.jwks_uri);
  if (!issuer) out.problems.push('The discovery document has no "issuer"');
  if (!jwksUri) out.problems.push('The discovery document has no "jwks_uri" (where the signing keys are)');
  if (issuer && u.url.href.replace(/\/$/, '') !== `${issuer.replace(/\/$/, '')}/.well-known/openid-configuration`) {
    // OpenID Connect: the discovery address IS issuer + /.well-known/openid-configuration. A mismatch usually
    // means a wrong public hostname on the provider: its tokens would carry that other issuer.
    out.problems.push(`The issuer "${issuer}" doesn't match this address (expected the address to be issuer + /.well-known/openid-configuration)`);
  }
  const scopes = Array.isArray(doc.scopes_supported) ? doc.scopes_supported.filter((s): s is string => typeof s === 'string') : [];
  const pkce = Array.isArray(doc.code_challenge_methods_supported) && doc.code_challenge_methods_supported.includes('S256');
  if (!pkce) out.warnings.push('The provider doesn\'t list PKCE S256 (Jivox\'s "Authorization Code + PKCE" needs it)');
  if (opts.requiredScope && scopes.length && !scopes.includes(opts.requiredScope)) out.warnings.push(`The provider doesn't list the scope "${opts.requiredScope}"`);

  let keys: KeyInfo[] = [];
  let rs256 = 0;
  if (jwksUri) {
    const k = checkIdpUrl(jwksUri, opts.production);
    if (!k.ok) out.problems.push(`Signing keys address: ${k.reason}`);
    else {
      const j = await getJson(k.url, k.local, 'keys', retries, timeoutMs);
      out.steps.push(j.step);
      if (!j.json) out.problems.push(`Signing keys: ${j.step.message}`);
      else {
        const list = Array.isArray(j.json.keys) ? j.json.keys.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : [];
        keys = list.slice(0, 20).map((x) => ({ kid: str(x.kid), kty: str(x.kty), alg: str(x.alg), use: str(x.use) }));
        rs256 = list.filter((x) => x.kty === 'RSA' && (x.alg === undefined || x.alg === 'RS256') && (x.use === undefined || x.use === 'sig') && typeof x.n === 'string' && typeof x.e === 'string').length;
        if (!rs256) out.problems.push('No RS256 signing key in the key set (tokens could not be checked)');
      }
    }
  }
  if (issuer && jwksUri) {
    out.found = {
      issuer, jwksUrl: jwksUri,
      authorizationEndpoint: str(doc.authorization_endpoint), tokenEndpoint: str(doc.token_endpoint), userinfoEndpoint: str(doc.userinfo_endpoint),
      scopesSupported: scopes.slice(0, 100), pkceS256: pkce, keys, rs256Keys: rs256,
    };
  }
  out.ok = out.problems.length === 0;
  return out;
}
