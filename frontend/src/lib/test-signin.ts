// The Login tab's "Sign in as a test user" (task 9.7e): Authorization Code + PKCE in the browser with Keycloak's
// public client api-platform-tester (keycloak/tester-client.sh), the way Jivox's broker signs a shopper in. The
// token stays in this tab's memory only. Pure parts tested in docs/test-scripts/phase-09-task-9.7e-test-signin-lib.test.ts.
export const TESTER_CLIENT = 'api-platform-tester'
export const SIGNIN_PATH = '/oauth/test-signin'
export const SIGNIN_MESSAGE = 'api-platform:test-signin'

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const random = (n: number) => b64url(crypto.getRandomValues(new Uint8Array(n)))

export async function pkcePair() {
  const verifier = random(48) // 64 characters (43–128 allowed)
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))
  return { verifier, challenge: b64url(digest), state: random(16) }
}

export function scopesFor(requiredScope: string | null) {
  return [...new Set(['openid', 'email', ...(requiredScope?.trim() ? [requiredScope.trim()] : [])])].join(' ')
}

export function authorizeUrl(authorizationEndpoint: string, p: { challenge: string; state: string; redirectUri: string; scope: string }) {
  const u = new URL(authorizationEndpoint)
  u.search = new URLSearchParams({
    client_id: TESTER_CLIENT, response_type: 'code', redirect_uri: p.redirectUri, scope: p.scope,
    state: p.state, code_challenge: p.challenge, code_challenge_method: 'S256', prompt: 'login',
  }).toString()
  return u.toString()
}

export async function exchangeCode(tokenEndpoint: string, p: { code: string; verifier: string; redirectUri: string }) {
  const res = await fetch(tokenEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', client_id: TESTER_CLIENT, code: p.code, code_verifier: p.verifier, redirect_uri: p.redirectUri }),
  })
  const json = (await res.json().catch(() => ({}))) as { access_token?: string; error?: string; error_description?: string }
  if (!res.ok || !json.access_token) throw new Error(json.error_description || json.error || `Keycloak answered HTTP ${res.status}`)
  return json.access_token
}

// What the token says, for the screen only (the SERVER checks it: Try a token / /v1)
export function readToken(token: string): { email: string | null; exp: number | null; azp: string | null; scope: string | null } {
  try {
    const p = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))) as Record<string, unknown>
    const str = (v: unknown) => (typeof v === 'string' ? v : null)
    return { email: str(p.email), exp: typeof p.exp === 'number' ? p.exp : null, azp: str(p.azp), scope: str(p.scope) }
  } catch {
    return { email: null, exp: null, azp: null, scope: null }
  }
}

// The call Jivox would make, with the chosen headers (a person's token, the service token, or both)
export function curlFor(req: { method: 'GET' | 'POST'; url: string; body?: unknown }, headers: Record<string, string>) {
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
  const parts = [`curl -s -X ${req.method}`, ...Object.entries(headers).map(([k, v]) => `-H ${q(`${k}: ${v}`)}`)]
  if (req.method === 'POST') parts.push(`-H 'Content-Type: application/json'`, `-d ${q(JSON.stringify(req.body ?? {}))}`)
  parts.push(q(req.url))
  return parts.join(' ')
}

// What to send: a person's token, the service token, or both. The service token goes in the API's header style;
// both in "Authorization" can't work (one header), so "both" needs the X-Api-Key style.
export type SendChoice = 'person' | 'service' | 'both'
export function headersFor(choice: SendChoice, person: string | null, service: string | null, serviceStyle: 'x-api-key' | 'bearer') {
  const h: Record<string, string> = {}
  if ((choice === 'service' || choice === 'both') && service) {
    if (serviceStyle === 'x-api-key') h['X-Api-Key'] = service
    else if (choice === 'service') h.Authorization = `Bearer ${service}`
  }
  if ((choice === 'person' || choice === 'both') && person) h.Authorization = `Bearer ${person}`
  return h
}
export const bothImpossible = (serviceStyle: 'x-api-key' | 'bearer') => serviceStyle === 'bearer'
// the send choice that fits the API's mode (either: the person's token, as Jivox would send)
export const defaultChoice = (mode: 'either' | 'both' | 'user_only'): SendChoice => (mode === 'both' ? 'both' : 'person')

// Not signed in vs signed in, per item and key: which values the person's token changed
export type Diff = { id: string; key: string; public: unknown; personal: unknown; changed: boolean }
export function compareAnswers(idKey: string, publicData: Record<string, unknown>[], personalData: Record<string, unknown>[]): Diff[] {
  const out: Diff[] = []
  const byId = new Map(publicData.map((d) => [String(d[idKey]), d]))
  for (const item of personalData) {
    const id = String(item[idKey])
    const pub = byId.get(id) ?? {}
    const keys = [...new Set([...Object.keys(pub), ...Object.keys(item)])].filter((k) => k !== idKey)
    for (const key of keys) {
      const a = pub[key], b = item[key]
      out.push({ id, key, public: a, personal: b, changed: JSON.stringify(a) !== JSON.stringify(b) })
    }
  }
  return out
}

// Same-tab fallback (pop-ups blocked, or a browser without them): the sign-in we started is kept in this tab's
// sessionStorage, so the return page can finish it and hand the token back to the Login tab once.
const PENDING_KEY = 'api-platform:test-signin:pending'
const TOKEN_KEY = 'api-platform:test-signin:token'
export type Pending = { verifier: string; state: string; redirectUri: string; tokenEndpoint: string; returnTo: string }
const storage = () => { try { return window.sessionStorage } catch { return null } }
export function savePending(p: Pending) { storage()?.setItem(PENDING_KEY, JSON.stringify(p)) }
export function takePending(): Pending | null {
  const s = storage(); const raw = s?.getItem(PENDING_KEY) ?? null; s?.removeItem(PENDING_KEY)
  try { return raw ? (JSON.parse(raw) as Pending) : null } catch { return null }
}
export function handOverToken(token: string) { storage()?.setItem(TOKEN_KEY, token) }
export function takeHandedToken(): string | null {
  const s = storage(); const t = s?.getItem(TOKEN_KEY) ?? null; s?.removeItem(TOKEN_KEY); return t
}
