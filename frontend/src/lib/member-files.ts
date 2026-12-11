// Phase 9 (task 9.4c): the "What's in this file?" upload: kinds, column suggestions and the checks shown before
// uploading. Pure functions over the server's preview (the first rows of the file): no requests here.
// The import checks the WHOLE file again (missing cells, duplicates): these are early hints on the sample.
import type { DesignField, SourcePreview, UserLoginState } from './api-types'

export type FileKind = 'public' | 'member_profile' | 'member_offers'
export const KINDS: { kind: FileKind; title: string; text: string; key: string }[] = [
  { kind: 'public', title: 'Products', text: 'Same for everyone', key: 'key: the product id' },
  { kind: 'member_profile', title: 'Member profile', text: 'One row per person', key: 'key: the person (email)' },
  { kind: 'member_offers', title: 'Member offers', text: 'One row per person + product', key: 'key: person + product' },
]
export const kindLabel = (kind: FileKind | undefined) => KINDS.find((k) => k.kind === (kind ?? 'public'))!.title

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
export const looksLikeEmail = (value: string | null) => value !== null && EMAIL.test(value.trim())
// the person key as the server makes it (D9-9): trimmed + lower-cased
export const personKey = (value: string) => value.trim().toLowerCase()

const valuesOf = (preview: SourcePreview, column: string | null) => {
  const i = column === null ? -1 : preview.columns.indexOf(column)
  return i < 0 ? [] : preview.sampleRows.map((r) => r.values[i] ?? null)
}

// The person column: the one whose filled values are (mostly) emails; best = most emails, then by name.
export function suggestPersonColumn(preview: SourcePreview): string | null {
  const scored = preview.columns.map((column) => {
    const filled = valuesOf(preview, column).filter((v) => v !== null && v.trim() !== '')
    const emails = filled.filter(looksLikeEmail).length
    const byName = /e-?mail|user|customer|member|person/i.test(column) ? 1 : 0
    return { column, score: filled.length ? emails / filled.length : 0, byName }
  })
  const best = scored.filter((s) => s.score >= 0.8).sort((a, b) => b.score - a.score || b.byName - a.byName)[0]
  return best?.column ?? scored.find((s) => s.byName)?.column ?? null
}

// The product column of an offers file: a name like sku / product / item / id (not the person column),
// preferring the exact id column name of the brand's product files ("sku").
export function suggestProductColumn(preview: SourcePreview, personColumn: string | null, productIdColumns: string[]): string | null {
  const candidates = preview.columns.filter((c) => c !== personColumn && valuesOf(preview, c).some((v) => v !== null && v.trim() !== ''))
  const lower = productIdColumns.map((c) => c.toLowerCase())
  return candidates.find((c) => lower.includes(c.toLowerCase()))
    ?? candidates.find((c) => /sku|product|item|article|_id$|^id$/i.test(c) && !/name|title|desc|price/i.test(c))
    ?? null
}

// blocks: the sample already proves the import would refuse the file → Upload stays off
export type Check = { tone: 'ok' | 'warn'; text: string; blocks?: boolean }
// What the sample says about the chosen columns.
export function sampleChecks(preview: SourcePreview, kind: FileKind, personColumn: string | null, productColumn: string | null): Check[] {
  if (kind === 'public' || !personColumn) return []
  const out: Check[] = []
  const people = valuesOf(preview, personColumn)
  const products = kind === 'member_offers' ? valuesOf(preview, productColumn) : []
  const filled = people.filter((v): v is string => v !== null && v.trim() !== '')
  const notEmail = filled.filter((v) => !looksLikeEmail(v)).length
  if (people.length > filled.length) out.push({ tone: 'warn', blocks: true, text: `${people.length - filled.length} of the first ${people.length} rows have no "${personColumn}": the import will refuse the file` })
  if (notEmail) out.push({ tone: 'warn', text: `${notEmail} "${personColumn}" values don't look like emails: they must be the people's login emails (or the claim chosen in the login settings)` })
  if (filled.some((v) => v !== personKey(v))) out.push({ tone: 'ok', text: 'Emails are matched ignoring case and spaces (Anita@BrandStore.test = anita@brandstore.test)' })

  // (products[i] is undefined while no product column is chosen yet: == null covers both)
  const keys = people.map((p, i) => (p === null ? null : kind === 'member_offers' ? (products[i] == null ? null : `${personKey(p)} + ${products[i]!.trim()}`) : personKey(p)))
  const seen = new Set<string>(), dups = new Set<string>()
  for (const k of keys) if (k !== null) (seen.has(k) ? dups : seen).add(k)
  if (kind === 'member_offers') {
    const noProduct = productColumn ? people.filter((p, i) => p !== null && products[i] == null).length : 0
    if (!productColumn) out.push({ tone: 'warn', text: 'Choose the column that identifies the product' })
    else if (noProduct) out.push({ tone: 'warn', blocks: true, text: `${noProduct} rows have no "${productColumn}": the import will refuse the file` })
  }
  if (dups.size) out.push({ tone: 'warn', blocks: true, text: `${kind === 'member_offers' ? 'The same person + product' : 'The same person'} appears more than once (${[...dups].slice(0, 2).join(', ')}): the import will refuse the file` })
  else if (seen.size) {
    const persons = new Set(people.filter((p): p is string => p !== null).map(personKey)).size
    out.push({ tone: 'ok', text: kind === 'member_offers'
      ? `First ${people.length} rows: ${seen.size} different person + product pairs (${persons} ${persons === 1 ? 'person' : 'people'})`
      : `First ${people.length} rows: ${seen.size} different ${seen.size === 1 ? 'person' : 'people'}, one row each` })
  }
  const valueColumns = preview.columns.filter((c) => c !== personColumn && c !== productColumn)
  const emptyCells = valueColumns.reduce((n, c) => n + valuesOf(preview, c).filter((v) => v === null || v.trim() === '').length, 0)
  if (emptyCells) out.push({ tone: 'ok', text: `${emptyCells} empty ${emptyCells === 1 ? 'cell' : 'cells'}: a person with a row gets it empty (the field's default / empty rule), not the product's value` })
  out.push({ tone: 'ok', text: 'People not in this file get the public product values' })
  return out
}

// Sample product ids of an offers file to look up in the brand's product files (≤ 5, distinct, trimmed).
export function productSample(preview: SourcePreview, productColumn: string | null) {
  return [...new Set(valuesOf(preview, productColumn).filter((v): v is string => v !== null && v.trim() !== '').map((v) => v.trim()))].slice(0, 5)
}

// The default name: the file's name without ".csv"
export const defaultName = (fileName: string) => fileName.replace(/\.csv$/i, '').slice(0, 100)

// ── 9.4d: the Design tab's "Personal value" ──
// The member files the API's login settings chose (with their columns); null = none chosen.
export type MemberFiles = { profile: { name: string; columns: string[] } | null; offers: { name: string; columns: string[] } | null }
export function memberFilesOf(state: UserLoginState | undefined): MemberFiles {
  const pick = (id: string | null | undefined) => {
    const s = id ? state?.memberSources.find((m) => m.id === id) : undefined
    // the person / product key columns aren't values to send (the person column isn't even stored in the rows)
    return s ? { name: s.name, columns: s.columns.filter((c) => c !== s.idColumn) } : null
  }
  return { profile: pick(state?.userLogin.memberProfileSourceId), offers: pick(state?.userLogin.memberOffersSourceId) }
}
export const hasMemberFiles = (f: MemberFiles) => f.profile !== null || f.offers !== null

// "offers › member_price → profile › tier → products › priceUSD → default" for a signed-in user (D9-3 / D9-12 / D9-15)
export function personalSteps(field: Pick<DesignField, 'member' | 'sourceColumn' | 'default' | 'onEmpty'>): string[] {
  const steps: string[] = []
  if (field.member?.offers) steps.push(`offers › ${field.member.offers}`)
  if (field.member?.profile) steps.push(`profile › ${field.member.profile}`)
  if (field.sourceColumn) steps.push(`products › ${field.sourceColumn}`)
  steps.push(field.default.trim() ? `default ${field.default.trim()}` : (field.onEmpty ?? 'empty_string') === 'omit' ? 'left out' : '""')
  return steps
}
// A member column named like ANOTHER Jivox field (e.g. current_price picked for the currency field): probably the
// wrong row. Not an error (any column may feed any field), a "did you mean" for the screen.
export function personalLooksMisplaced(field: Pick<DesignField, 'member' | 'jivoxColumn' | 'sourceColumn'>, jivoxNames: Set<string>) {
  return (['offers', 'profile'] as const).flatMap((kind) => {
    const c = field.member?.[kind]
    return c && jivoxNames.has(c) && c !== field.jivoxColumn && c !== field.sourceColumn ? [{ kind, column: c }] : []
  })
}
// A member column the chosen files don't have (any more): shown as a problem next to the picker.
export function missingMemberColumns(field: Pick<DesignField, 'member'>, files: MemberFiles): string[] {
  const out: string[] = []
  if (field.member?.offers && !files.offers?.columns.includes(field.member.offers)) out.push(files.offers ? `the offers file "${files.offers.name}" has no "${field.member.offers}"` : 'no offers file is chosen in the login settings')
  if (field.member?.profile && !files.profile?.columns.includes(field.member.profile)) out.push(files.profile ? `the profile file "${files.profile.name}" has no "${field.member.profile}"` : 'no profile file is chosen in the login settings')
  return out
}
