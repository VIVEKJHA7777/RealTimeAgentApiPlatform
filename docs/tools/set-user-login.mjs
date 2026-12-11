#!/usr/bin/env node
// Phase 9 (D9-14): set an API's user-login settings from the terminal, until the Login tab exists (task 9.7).
// It does what the Login tab will do: Test connection on the discovery address (issuer + signing keys), then saves
// the settings (login ON, audience, scope, client, user claim) and which member files personalize the API.
//
//   node docs/tools/set-user-login.mjs --brand <brand-slug> --api <api-slug> [--profile "<file name>"] [--offers "<file name>"]
//        [--discovery <url>] [--server http://localhost:4000] [--off]
//   (defaults: the Render Keycloak's brandstore realm; audience brandstore-api; scope loyalty.read; client brandstore-broker; claim email)
// It asks for YOUR app account's email + password (password hidden, never stored or printed).
import { createInterface } from 'node:readline'

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]] : acc), []))
const SERVER = String(args.server ?? 'http://localhost:4000').replace(/\/$/, '')
const DISCOVERY = String(args.discovery ?? 'https://brandstore-keycloak.onrender.com/realms/brandstore/.well-known/openid-configuration')
if (!args.brand || !args.api) { console.log('Usage: node docs/tools/set-user-login.mjs --brand <brand-slug> --api <api-slug> [--profile "<file>"] [--offers "<file>"] [--discovery <url>] [--server <url>] [--off]'); process.exit(2) }

// One reader for both questions (piped input works too); while the password is typed, nothing is echoed.
const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY })
let muted = false
rl._writeToOutput = (s) => { if (!muted) rl.output.write(s) }
const lines = rl[Symbol.asyncIterator]()
async function ask(question, hidden = false) {
  process.stdout.write(question)
  muted = hidden
  const { value } = await lines.next()
  muted = false
  if (hidden) process.stdout.write('\n')
  return String(value ?? '').trim()
}
let cookie = ''
async function call(method, path, body) {
  const r = await fetch(`${SERVER}/api${path}`, { method, headers: { cookie, ...(body && { 'content-type': 'application/json' }) }, body: body && JSON.stringify(body) })
  const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0]
  const json = await r.json().catch(() => null)
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status} ${json?.error?.code ?? ''}: ${json?.error?.message ?? ''}${json?.error?.details?.length ? ' (' + json.error.details.map((d) => `${d.field}: ${d.message}`).join('; ') + ')' : ''}`)
  return json
}

try {
  const email = await ask('Your app account email: ')
  const password = await ask('Password (hidden): ', true)
  rl.close()
  await call('POST', '/auth/login', { email, password })
  const base = `/organizations/${encodeURIComponent(args.brand)}/apis/${encodeURIComponent(args.api)}/user-login`
  const { userLogin, memberSources } = await call('GET', base)
  const byName = (name, role) => {
    if (!name) return null
    const s = memberSources.find((m) => m.name === name && m.role === role)
    if (!s) throw new Error(`No ${role === 'member_profile' ? 'member profile' : 'member offers'} file named "${name}". This brand's member files: ${memberSources.map((m) => `"${m.name}" (${m.role})`).join(', ') || 'none (upload them on the brand page: Data → Upload file)'}`)
    return s.id
  }
  if (args.off) {
    await call('PUT', base, { ...userLogin, version: userLogin.version, enabled: false, updatedAt: undefined })
    console.log(`Login switched OFF for ${args.brand}/${args.api}. Service tokens work as always.`)
    process.exit(0)
  }
  console.log(`Testing ${DISCOVERY} …`)
  const test = await call('POST', `${base}/test-connection`, { discoveryUrl: DISCOVERY, requiredScope: 'loyalty.read' })
  if (!test.ok) throw new Error(`Test connection failed: ${test.problems.join(' · ')}`)
  for (const w of test.warnings) console.log(`  warning: ${w}`)
  const profile = byName(args.profile, 'member_profile'), offers = byName(args.offers, 'member_offers')
  const { userLogin: saved } = await call('PUT', base, {
    version: userLogin.version, enabled: true, discoveryUrl: DISCOVERY, issuer: test.found.issuer, jwksUrl: test.found.jwksUrl,
    audience: 'brandstore-api', requiredScope: 'loyalty.read', allowedClients: ['brandstore-broker'], userClaim: 'email',
    memberProfileSourceId: args.profile === undefined ? userLogin.memberProfileSourceId : profile,
    memberOffersSourceId: args.offers === undefined ? userLogin.memberOffersSourceId : offers,
  })
  const name = (id) => memberSources.find((m) => m.id === id)?.name ?? 'none'
  console.log(`Saved (version ${saved.version}) for ${args.brand}/${args.api}:`)
  console.log(`  login ON · issuer ${saved.issuer} · audience ${saved.audience} · scope ${saved.requiredScope} · client ${saved.allowedClients.join(', ')} · user = ${saved.userClaim}`)
  console.log(`  member profile: ${name(saved.memberProfileSourceId)} · member offers: ${name(saved.memberOffersSourceId)}`)
  console.log('Next: the Design tab shows each field\'s "Personal value".')
} catch (err) {
  console.error(`Not saved: ${err.message}`)
  process.exit(1)
}
