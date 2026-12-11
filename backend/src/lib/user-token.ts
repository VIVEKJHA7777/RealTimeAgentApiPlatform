// Phase 9 (task 9.3): check a signed-in user's access token (a JWT from the brand's identity provider, e.g.
// our Keycloak) for /v1's user mode. Node's own crypto: no extra package.
//   1. shape: three base64url parts, a JSON header + payload
//   2. signature: alg must be RS256 (never "none", never HS*), the key = the header's kid in the provider's key
//      set (cached 10 min per address; an unknown kid fetches again, at most every 30 s)
//   3. claims: iss = the issuer · typ = Bearer (refresh / ID tokens refused) · exp / nbf (30 s clock slack)
//      · aud includes the audience (if set) · azp one of the allowed clients (if any) → else 401
//      · scope includes the required scope (if set) · the user claim present (email: email_verified) → else 403
// The token itself is never logged or returned; only what was checked (for the call log).
import { createPublicKey, verify, type KeyObject } from 'node:crypto';
import { fetchIdpJson } from './oidc-discovery.js';

export const JWT_SHAPE = /^eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const MAX_TOKEN = 8192;
const CLOCK_SLACK_S = 30;
const KEYS_TTL_MS = 10 * 60_000;
const REFETCH_EVERY_MS = 30_000;

export type UserLoginSettings = {
  issuer: string;
  jwksUrl: string;
  audience: string | null;
  requiredScope: string | null;
  allowedClients: string[];
  userClaim: 'email' | 'sub' | 'preferred_username';
};
// What the call log keeps (no token, no signature)
export type UserCheck = {
  result: 'ok' | 'invalid' | 'expired' | 'forbidden' | 'keys_unavailable';
  reason?: string;
  kid?: string | null;
  alg?: string | null;
  iss?: string | null;
  azp?: string | null;
  aud?: string[];
  scope?: string | null;
  typ?: string | null;
  exp?: number | null;
  sub?: string | null;
  members?: { profile: boolean; offers: number }; // 9.4b: the person's member rows found for this call
};
export type UserTokenResult =
  | { ok: true; user: string; claims: Record<string, unknown>; check: UserCheck }
  | { ok: false; status: 401 | 403 | 503; code: 'UNAUTHORIZED' | 'TOKEN_EXPIRED' | 'FORBIDDEN' | 'SERVICE_BUSY'; message: string; check: UserCheck };

// ── the key set cache (per address) ──
type KeySet = { keys: Map<string, KeyObject>; fetchedAt: number; lastFetchTry: number; inflight?: Promise<void> };
const keySets = new Map<string, KeySet>();
export const keyCacheForTests = { clear: () => keySets.clear(), size: () => keySets.size };

function toKeys(json: Record<string, unknown> | undefined) {
  const keys = new Map<string, KeyObject>();
  const list = Array.isArray(json?.keys) ? (json!.keys as Record<string, unknown>[]) : [];
  for (const k of list) {
    if (!k || k.kty !== 'RSA' || typeof k.kid !== 'string' || (k.use !== undefined && k.use !== 'sig') || (k.alg !== undefined && k.alg !== 'RS256')) continue;
    try { keys.set(k.kid, createPublicKey({ key: { kty: 'RSA', n: k.n as string, e: k.e as string }, format: 'jwk' })); } catch { /* a broken key is skipped */ }
  }
  return keys;
}
async function refresh(url: string, production: boolean, set: KeySet) {
  if (set.inflight) return set.inflight; // one fetch at a time per address
  set.lastFetchTry = Date.now();
  set.inflight = (async () => {
    const r = await fetchIdpJson(url, { production, retries: 1 });
    const keys = toKeys(r.json);
    if (keys.size > 0) { set.keys = keys; set.fetchedAt = Date.now(); } // a failed / empty fetch keeps the old keys
  })().finally(() => { set.inflight = undefined; });
  return set.inflight;
}
async function keyFor(url: string, kid: string, production: boolean): Promise<KeyObject | null | 'unavailable'> {
  let set = keySets.get(url);
  if (!set) {
    if (keySets.size > 200) keySets.clear();
    set = { keys: new Map(), fetchedAt: 0, lastFetchTry: 0 };
    keySets.set(url, set);
  }
  const stale = Date.now() - set.fetchedAt > KEYS_TTL_MS;
  const unknownKid = !set.keys.has(kid) && Date.now() - set.lastFetchTry > REFETCH_EVERY_MS; // a rotated key
  if (set.keys.size === 0 || stale || unknownKid) await refresh(url, production, set);
  if (set.keys.size === 0) return 'unavailable';
  return set.keys.get(kid) ?? null;
}

// ── the check ──
const b64json = (part: string): Record<string, unknown> | null => {
  try { const v = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch { return null; }
};
const str = (v: unknown) => (typeof v === 'string' ? v : null);

export async function checkUserToken(token: string, s: UserLoginSettings, opts: { production: boolean; now?: Date }): Promise<UserTokenResult> {
  const check: UserCheck = { result: 'invalid' };
  const bad = (reason: string, status: 401 | 403 = 401, code: 'UNAUTHORIZED' | 'TOKEN_EXPIRED' | 'FORBIDDEN' = 'UNAUTHORIZED', message?: string): UserTokenResult => {
    check.result = code === 'TOKEN_EXPIRED' ? 'expired' : status === 403 ? 'forbidden' : 'invalid';
    check.reason = reason;
    return { ok: false, status, code, message: message ?? `Invalid user token: ${reason}.`, check };
  };
  if (token.length > MAX_TOKEN || !JWT_SHAPE.test(token)) return bad('not a JWT');
  const [h, p, sig] = token.split('.');
  const header = b64json(h), payload = b64json(p);
  if (!header || !payload) return bad('unreadable header or payload');
  Object.assign(check, {
    kid: str(header.kid), alg: str(header.alg), iss: str(payload.iss), azp: str(payload.azp), typ: str(payload.typ),
    aud: [payload.aud].flat().filter((a): a is string => typeof a === 'string').slice(0, 10),
    scope: str(payload.scope)?.slice(0, 500) ?? null, exp: typeof payload.exp === 'number' ? payload.exp : null, sub: str(payload.sub),
  });
  if (header.alg !== 'RS256') return bad(`signature algorithm ${JSON.stringify(header.alg ?? null)} not accepted (RS256 only)`);
  if (!check.kid) return bad('no key id (kid) in the header');

  const key = await keyFor(s.jwksUrl, check.kid, opts.production);
  if (key === 'unavailable') {
    check.result = 'keys_unavailable'; check.reason = 'the identity provider\'s signing keys can\'t be read';
    return { ok: false, status: 503, code: 'SERVICE_BUSY', message: 'Can\'t check the user token right now (the identity provider\'s keys are unreachable). Try again.', check };
  }
  if (!key) return bad(`unknown signing key "${check.kid}"`);
  if (!verify('RSA-SHA256', Buffer.from(`${h}.${p}`), key, Buffer.from(sig, 'base64url'))) return bad('the signature doesn\'t match');

  // the token is genuine: now what it says
  const now = Math.floor((opts.now ?? new Date()).getTime() / 1000);
  if (check.iss !== s.issuer) return bad(`issued by "${check.iss}", not "${s.issuer}"`);
  if (check.typ && check.typ.toLowerCase() !== 'bearer') return bad(`a ${check.typ} token, not an access token`);
  if (typeof payload.nbf === 'number' && payload.nbf > now + CLOCK_SLACK_S) return bad('not valid yet (nbf)');
  const exp = check.exp;
  if (exp === null || exp === undefined) return bad('no expiry (exp)');
  if (exp <= now - CLOCK_SLACK_S) {
    const when = new Date(exp * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    return bad('expired', 401, 'TOKEN_EXPIRED', `The user token expired at ${when}. Refresh it and call again.`);
  }
  if (s.audience && !check.aud!.includes(s.audience)) return bad(`not meant for "${s.audience}" (aud)`);
  if (s.allowedClients.length && !s.allowedClients.includes(check.azp ?? '')) return bad(`client "${check.azp}" isn't allowed (azp)`);
  if (s.requiredScope && !(check.scope ?? '').split(' ').includes(s.requiredScope)) {
    return bad(`scope "${s.requiredScope}" missing`, 403, 'FORBIDDEN', `The user didn't grant the scope "${s.requiredScope}".`);
  }
  const raw = str(payload[s.userClaim]);
  if (!raw || !raw.trim()) return bad(`no "${s.userClaim}" claim to identify the user`, 403, 'FORBIDDEN', `The user token has no "${s.userClaim}" to identify the user.`);
  if (s.userClaim === 'email' && payload.email_verified !== true) return bad('email not verified', 403, 'FORBIDDEN', 'The user\'s email isn\'t verified.');
  check.result = 'ok';
  return { ok: true, user: raw.trim().toLowerCase(), claims: payload, check }; // trim + lowercase (D9-9)
}
