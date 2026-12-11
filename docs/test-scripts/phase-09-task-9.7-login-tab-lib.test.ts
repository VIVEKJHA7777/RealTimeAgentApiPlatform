// Task 9.7: the Login tab's rules (frontend/src/lib/user-login.ts): the form ↔ the saved settings, "Use the
// BrandStore Keycloak", Test connection filling the issuer, when Save is blocked, the values for Jivox Studio.
//   cd frontend && npx tsx ../docs/test-scripts/phase-09-task-9.7-login-tab-lib.test.ts
import type { TestConnectionResult, UserLoginSettings } from '../../frontend/src/lib/api-types.ts'
import { applyTest, BRANDSTORE_KEYCLOAK, clientIdProblem, draftFrom, sameLogin, saveBlockers, studioValues, toLoginInput, withBrandstore } from '../../frontend/src/lib/user-login.ts'
let pass = 0, fail = 0
const eq = (name: string, a: unknown, b: unknown) => { const ok = JSON.stringify(a) === JSON.stringify(b); ok ? pass++ : fail++; console.log(`${ok ? '✔' : '✘'} ${name}${ok ? '' : `\n   got ${JSON.stringify(a)}\n   exp ${JSON.stringify(b)}`}`) }

const never: UserLoginSettings = { enabled: false, discoveryUrl: null, issuer: null, jwksUrl: null, audience: null, requiredScope: null, allowedClients: [], userClaim: 'email', memberProfileSourceId: null, memberOffersSourceId: null, version: 0, updatedAt: null }
const ok: TestConnectionResult = { ok: true, steps: [], problems: [], warnings: [], found: { issuer: 'https://kc/realms/b', jwksUrl: 'https://kc/realms/b/certs', authorizationEndpoint: 'https://kc/auth', tokenEndpoint: 'https://kc/token', userinfoEndpoint: null, scopesSupported: [], pkceS256: true, keys: [], rs256Keys: 1 } }
const bad: TestConnectionResult = { ok: false, steps: [], problems: ['HTTP 404'], warnings: [], found: null }

console.log('— the form and the saved settings')
const d0 = draftFrom(never)
eq('draft = settings without version / updatedAt', Object.keys(d0).includes('version') || Object.keys(d0).includes('updatedAt'), false)
eq('spaces and "" don\'t make it dirty; clients trimmed + de-duplicated', [sameLogin({ ...d0, audience: '  ' }, d0), toLoginInput({ ...d0, allowedClients: [' a ', 'a', ''] }, 3)], [true, { version: 3, enabled: false, discoveryUrl: null, issuer: null, jwksUrl: null, audience: null, requiredScope: null, allowedClients: ['a'], userClaim: 'email', memberProfileSourceId: null, memberOffersSourceId: null }])
eq('a real change is dirty', sameLogin({ ...d0, userClaim: 'sub' }, d0), false)

console.log('— Use the BrandStore Keycloak')
const b = withBrandstore(d0)
eq('fills the address + the usual audience / scope / client when empty', [b.discoveryUrl, b.audience, b.requiredScope, b.allowedClients], [BRANDSTORE_KEYCLOAK, 'brandstore-api', 'loyalty.read', ['brandstore-broker']])
eq('keeps what you already typed', [withBrandstore({ ...d0, audience: 'mine', allowedClients: ['x'] }).audience, withBrandstore({ ...d0, audience: 'mine', allowedClients: ['x'] }).allowedClients], ['mine', ['x']])

console.log('— Test connection')
eq('a good test fills issuer + keys; a failed one changes nothing', [applyTest(d0, ok).issuer, applyTest(d0, ok).jwksUrl, applyTest(d0, bad)], ['https://kc/realms/b', 'https://kc/realms/b/certs', d0])

console.log('— when Save is blocked')
const on = { ...d0, enabled: true }
eq('ON without an address → asks for it', saveBlockers(on, d0, null), ['Enter the discovery address and press Test connection'])
eq('ON with an address but not tested → press Test connection', saveBlockers({ ...on, discoveryUrl: 'https://kc/x' }, d0, null), ['Press Test connection: it finds the issuer and the signing keys'])
const tested = applyTest({ ...on, discoveryUrl: 'https://kc/x' }, ok)
eq('tested for this address → can save', saveBlockers(tested, d0, 'https://kc/x'), [])
eq('the address changed after the test → test again', saveBlockers({ ...tested, discoveryUrl: 'https://kc/y' }, d0, 'https://kc/x'), ['The discovery address changed: press Test connection again'])
eq('the saved address, untouched → no new test needed (e.g. only the scope changed)', saveBlockers({ ...tested, requiredScope: 'other' }, tested, null), [])
eq('the same file for profile and offers → blocked', saveBlockers({ ...d0, memberProfileSourceId: 'f', memberOffersSourceId: 'f' }, d0, null), ['Profile and offers must be two different files'])
eq('login OFF, no address → can save (member files only)', saveBlockers({ ...d0, memberProfileSourceId: 'p' }, d0, null), [])

console.log('— the values for Jivox Studio')
eq('after a good test: URLs, scopes (openid email + the required scope), the user claim', studioValues(ok, { ...d0, requiredScope: 'loyalty.read', userClaim: 'email' }), [
  { label: 'Authorization URL', value: 'https://kc/auth' }, { label: 'Token URL', value: 'https://kc/token' },
  { label: 'Scopes', value: 'openid email loyalty.read' }, { label: 'User ID claim', value: 'email' }])
eq('no test / a failed one → nothing', [studioValues(null, d0), studioValues(bad, d0)], [[], []])

console.log('— client ids')
eq('empty / with a space / fine', [clientIdProblem(' '), clientIdProblem('a b'), clientIdProblem('brandstore-broker')], ['Enter a client id', 'No spaces or special characters', null])

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
