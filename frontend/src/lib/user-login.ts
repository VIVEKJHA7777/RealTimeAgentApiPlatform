// The Login tab's rules (task 9.7), kept apart from the screen so they can be tested on their own:
// docs/test-scripts/phase-09-task-9.7-login-tab-lib.test.ts.
import type { TestConnectionResult, UserLoginSettings } from './api-types'

// What the form edits: the settings minus what the server owns (version, updatedAt).
export type LoginDraft = Omit<UserLoginSettings, 'version' | 'updatedAt'>
export type SaveLoginInput = LoginDraft & { version: number }

// The Keycloak on Render (task 9.1b) and the values the command (set-user-login.mjs) uses.
export const BRANDSTORE_KEYCLOAK = 'https://brandstore-keycloak.onrender.com/realms/brandstore/.well-known/openid-configuration'
export const BRANDSTORE_DEFAULTS = { audience: 'brandstore-api', requiredScope: 'loyalty.read', allowedClients: ['brandstore-broker'] }

export function draftFrom(s: UserLoginSettings): LoginDraft {
  const { version: _v, updatedAt: _u, ...draft } = s
  return { ...draft, allowedClients: [...draft.allowedClients] }
}

// Trimmed, "" → null, clients de-duplicated: what the server would store (so "dirty" ignores spaces).
export function toLoginInput(d: LoginDraft, version: number): SaveLoginInput {
  const text = (v: string | null) => (v && v.trim() ? v.trim() : null)
  return {
    version,
    enabled: d.enabled,
    discoveryUrl: text(d.discoveryUrl),
    issuer: text(d.issuer),
    jwksUrl: text(d.jwksUrl),
    audience: text(d.audience),
    requiredScope: text(d.requiredScope),
    allowedClients: [...new Set(d.allowedClients.map((c) => c.trim()).filter(Boolean))],
    userClaim: d.userClaim,
    tokenMode: d.tokenMode,
    memberProfileSourceId: d.memberProfileSourceId,
    memberOffersSourceId: d.memberOffersSourceId,
  }
}
export const sameLogin = (a: LoginDraft, b: LoginDraft) => JSON.stringify(toLoginInput(a, 0)) === JSON.stringify(toLoginInput(b, 0))

// "Use the BrandStore Keycloak": the address, plus the usual token rules where they're still empty.
export function withBrandstore(d: LoginDraft): LoginDraft {
  return {
    ...d,
    discoveryUrl: BRANDSTORE_KEYCLOAK,
    audience: d.audience?.trim() ? d.audience : BRANDSTORE_DEFAULTS.audience,
    requiredScope: d.requiredScope?.trim() ? d.requiredScope : BRANDSTORE_DEFAULTS.requiredScope,
    allowedClients: d.allowedClients.length ? d.allowedClients : [...BRANDSTORE_DEFAULTS.allowedClients],
  }
}

// A successful Test connection fills the issuer + signing keys address (what /v1 checks tokens with).
export function applyTest(d: LoginDraft, r: TestConnectionResult): LoginDraft {
  return r.ok && r.found ? { ...d, issuer: r.found.issuer, jwksUrl: r.found.jwksUrl } : d
}

// Why Save can't go yet (empty = it can). `testedUrl`: the discovery address of the last SUCCESSFUL test.
export function saveBlockers(d: LoginDraft, saved: LoginDraft, testedUrl: string | null): string[] {
  const out: string[] = []
  const url = d.discoveryUrl?.trim() || null
  if (d.enabled && !url) out.push('Enter the discovery address and press Test connection')
  else if (d.enabled && (!d.issuer || !d.jwksUrl)) out.push('Press Test connection: it finds the issuer and the signing keys')
  else if (url && url !== (saved.discoveryUrl ?? null) && url !== testedUrl) out.push('The discovery address changed: press Test connection again')
  if (d.memberProfileSourceId && d.memberProfileSourceId === d.memberOffersSourceId) out.push('Profile and offers must be two different files')
  return out
}

// The values to paste into Jivox Studio's OAuth settings (from the last successful test).
export function studioValues(r: TestConnectionResult | null, d: LoginDraft) {
  if (!r?.ok || !r.found) return []
  const scopes = ['openid', 'email', d.requiredScope?.trim()].filter((s): s is string => !!s)
  return [
    { label: 'Authorization URL', value: r.found.authorizationEndpoint },
    { label: 'Token URL', value: r.found.tokenEndpoint },
    { label: 'Scopes', value: [...new Set(scopes)].join(' ') },
    { label: 'User ID claim', value: d.userClaim },
  ].filter((v): v is { label: string; value: string } => !!v.value)
}

// A client id as typed into the chips box: printable, no spaces (the server's rule).
export const clientIdProblem = (v: string) =>
  !v.trim() ? 'Enter a client id' : !/^[\x21-\x7e]+$/.test(v.trim()) ? 'No spaces or special characters' : v.trim().length > 200 ? 'At most 200 characters' : null
