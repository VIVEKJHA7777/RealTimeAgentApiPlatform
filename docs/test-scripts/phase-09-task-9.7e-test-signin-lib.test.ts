// Task 9.7e: the "Sign in as a test user" helpers (frontend/src/lib/test-signin.ts): PKCE pair, the sign-in address,
// the scopes, reading the token for the screen, the ready curl, and not-signed-in vs signed-in per value.
//   cd frontend && npx tsx ../docs/test-scripts/phase-09-task-9.7e-test-signin-lib.test.ts
import { createHash } from 'node:crypto'
import { authorizeUrl, bothImpossible, compareAnswers, curlFor, defaultChoice, headersFor, pkcePair, readToken, scopesFor, TESTER_CLIENT } from '../../frontend/src/lib/test-signin.ts'
let pass = 0, fail = 0
const eq = (name: string, a: unknown, b: unknown) => { const ok = JSON.stringify(a) === JSON.stringify(b); ok ? pass++ : fail++; console.log(`${ok ? '✔' : '✘'} ${name}${ok ? '' : `\n   got ${JSON.stringify(a)}\n   exp ${JSON.stringify(b)}`}`) }

async function main() {
console.log('— PKCE + the sign-in address')
const p = await pkcePair()
eq('verifier 64 url-safe chars; challenge = base64url(sha256(verifier)); a fresh state', [p.verifier.length, /^[A-Za-z0-9_-]+$/.test(p.verifier), p.challenge === createHash('sha256').update(p.verifier).digest('base64url'), p.state.length > 15], [64, true, true, true])
eq('two pairs differ', (await pkcePair()).verifier !== p.verifier, true)
const u = new URL(authorizeUrl('https://kc/realms/b/protocol/openid-connect/auth', { ...p, redirectUri: 'https://app/oauth/test-signin', scope: 'openid email loyalty.read' }))
eq('the sign-in address: our public client, code + S256, our return page, a fresh login', [u.searchParams.get('client_id'), u.searchParams.get('response_type'), u.searchParams.get('code_challenge_method'), u.searchParams.get('redirect_uri'), u.searchParams.get('prompt')], [TESTER_CLIENT, 'code', 'S256', 'https://app/oauth/test-signin', 'login'])
eq('scopes: openid email + the required scope, no duplicates', [scopesFor('loyalty.read'), scopesFor(null), scopesFor(' email ')], ['openid email loyalty.read', 'openid email', 'openid email'])

console.log('— the token, for the screen')
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
eq('email, exp, azp, scope; garbage → nulls', [readToken(`h.${b64({ email: 'a@b.c', exp: 9, azp: 'x', scope: 's' })}.sig`), readToken('nope')], [{ email: 'a@b.c', exp: 9, azp: 'x', scope: 's' }, { email: null, exp: null, azp: null, scope: null }])

console.log('— the ready curl')
eq('GET: the bearer header + the URL, single-quoted', curlFor({ method: 'GET', url: 'https://x/v1/b/a?ids=1,2' }, { Authorization: 'Bearer eyJ.t.s' }), `curl -s -X GET -H 'Authorization: Bearer eyJ.t.s' 'https://x/v1/b/a?ids=1,2'`)
eq('POST: JSON body; a quote in it is escaped for the shell', curlFor({ method: 'POST', url: 'https://x/v1', body: { q: "it's" } }, { Authorization: 'Bearer t' }), `curl -s -X POST -H 'Authorization: Bearer t' -H 'Content-Type: application/json' -d '{"q":"it'\\''s"}' 'https://x/v1'`)

console.log('— what to send (2026-12-14)')
eq('person / service (X-Api-Key style) / both', [headersFor('person', 'P', 'S', 'x-api-key'), headersFor('service', 'P', 'S', 'x-api-key'), headersFor('both', 'P', 'S', 'x-api-key')],
  [{ Authorization: 'Bearer P' }, { 'X-Api-Key': 'S' }, { 'X-Api-Key': 'S', Authorization: 'Bearer P' }])
eq('service in the Bearer style → Authorization: Bearer S; "both" impossible there', [headersFor('service', 'P', 'S', 'bearer'), bothImpossible('bearer'), bothImpossible('x-api-key')], [{ Authorization: 'Bearer S' }, true, false])
eq('the default choice follows the mode', [defaultChoice('either'), defaultChoice('both'), defaultChoice('user_only')], ['person', 'both', 'person'])
eq('curl with both headers', curlFor({ method: 'GET', url: 'https://x/v1' }, { 'X-Api-Key': 'rtk_1', Authorization: 'Bearer eyJ' }), `curl -s -X GET -H 'X-Api-Key: rtk_1' -H 'Authorization: Bearer eyJ' 'https://x/v1'`)

console.log('— not signed in vs signed in')
const diffs = compareAnswers('id', [{ id: 'A', price: 79.99, name: 'Red' }, { id: 'B', price: 129 }], [{ id: 'A', price: 70, name: 'Red', tier: 'Platinum' }, { id: 'B', price: 129 }])
eq('changed values (price, a key only for the member), unchanged ones kept', diffs.map((d) => `${d.id}.${d.key}:${d.changed}`), ['A.price:true', 'A.name:false', 'A.tier:true', 'B.price:false'])
eq('  a key only for the member: public undefined', diffs.find((d) => d.key === 'tier')?.public, undefined)

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
}
void main()
