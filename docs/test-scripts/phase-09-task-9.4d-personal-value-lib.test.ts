// Task 9.4d: the Design tab's "Personal value" helpers (frontend/src/lib/member-files.ts): which member files the
// API's login settings chose (their sendable columns), the "who wins" line per field, and member columns the chosen
// files don't have.
//   cd frontend && npx tsx ../docs/test-scripts/phase-09-task-9.4d-personal-value-lib.test.ts
import type { UserLoginState } from '../../frontend/src/lib/api-types.ts'
import { hasMemberFiles, memberFilesOf, missingMemberColumns, personalLooksMisplaced, personalSteps } from '../../frontend/src/lib/member-files.ts'
let pass = 0, fail = 0
const eq = (name: string, a: unknown, b: unknown) => { const ok = JSON.stringify(a) === JSON.stringify(b); ok ? pass++ : fail++; console.log(`${ok ? '✔' : '✘'} ${name}${ok ? '' : `\n   got ${JSON.stringify(a)}\n   exp ${JSON.stringify(b)}`}`) }

const state = (profileId: string | null, offersId: string | null): UserLoginState => ({
  userLogin: { enabled: true, discoveryUrl: null, issuer: 'i', jwksUrl: 'j', audience: null, requiredScope: null, allowedClients: [], userClaim: 'email', memberProfileSourceId: profileId, memberOffersSourceId: offersId, version: 1, updatedAt: null },
  memberSources: [
    { id: 'p1', name: 'Profile', role: 'member_profile', idColumn: 'email', productColumn: null, columns: ['email', 'tier', 'points'], rowCount: 2, hasData: true },
    { id: 'o1', name: 'Offers', role: 'member_offers', idColumn: 'customer_email', productColumn: 'product_code', columns: ['customer_email', 'product_code', 'member_price', 'offer_text'], rowCount: 3, hasData: true },
  ],
})

console.log('— the chosen member files')
eq('nothing loaded yet / none chosen → no files', [hasMemberFiles(memberFilesOf(undefined)), hasMemberFiles(memberFilesOf(state(null, null)))], [false, false])
eq('both chosen → names + sendable columns (the person column left out; the offers product column kept)', memberFilesOf(state('p1', 'o1')), {
  profile: { name: 'Profile', columns: ['tier', 'points'] },
  offers: { name: 'Offers', columns: ['product_code', 'member_price', 'offer_text'] },
})
eq('only offers chosen → profile null; an id that no longer exists → null', [memberFilesOf(state(null, 'o1')).profile, memberFilesOf(state('gone', null)).profile], [null, null])

console.log('— who wins, for a signed-in user')
const f = (over: object) => ({ member: undefined, sourceColumn: 'priceUSD', default: '', onEmpty: 'empty_string' as const, ...over })
eq('offers + public column, no default → offers › member_price → products › priceUSD → ""', personalSteps(f({ member: { offers: 'member_price' } })), ['offers › member_price', 'products › priceUSD', '""'])
eq('offers + profile, members only, default 0 → no products step', personalSteps(f({ member: { offers: 'pts', profile: 'points' }, sourceColumn: null, default: ' 0 ' })), ['offers › pts', 'profile › points', 'default 0'])
eq('profile only, members only, empty rule omit → "left out"', personalSteps(f({ member: { profile: 'tier' }, sourceColumn: null, onEmpty: 'omit' })), ['profile › tier', 'left out'])

console.log('— member columns the files don\'t have')
const files = memberFilesOf(state('p1', 'o1'))
eq('columns that exist → no problem', missingMemberColumns({ member: { offers: 'member_price', profile: 'tier' } }, files), [])
eq('a column the file lacks / the person column (not sendable) → named', missingMemberColumns({ member: { offers: 'nope', profile: 'email' } }, files), ['the offers file "Offers" has no "nope"', 'the profile file "Profile" has no "email"'])
eq('a personal value but no file chosen → says so', missingMemberColumns({ member: { profile: 'tier' } }, memberFilesOf(state(null, 'o1'))), ['no profile file is chosen in the login settings'])
eq('no personal value → nothing', missingMemberColumns({ member: undefined }, files), [])

console.log('— "is this the right row?" (2026-12-12)')
const names = new Set(['currency', 'current_price', 'sub_title'])
eq('current_price picked for the currency field → flagged', personalLooksMisplaced({ jivoxColumn: 'currency', sourceColumn: 'currency', member: { offers: 'current_price' } }, names), [{ kind: 'offers', column: 'current_price' }])
eq('the same name, the public column, or a non-Jivox name (member_price) → fine', [
  personalLooksMisplaced({ jivoxColumn: 'current_price', sourceColumn: 'priceUSD', member: { offers: 'current_price' } }, names),
  personalLooksMisplaced({ jivoxColumn: 'sub_title', sourceColumn: 'currency', member: { profile: 'currency' } }, names),
  personalLooksMisplaced({ jivoxColumn: 'currency', sourceColumn: 'currency', member: { offers: 'member_price' } }, names)], [[], [], []])

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
