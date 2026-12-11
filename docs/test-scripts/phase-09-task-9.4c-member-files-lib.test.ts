// Task 9.4c: the "Upload a file" dialog's pure helpers (frontend/src/lib/member-files.ts): which column is the person
// (emails) / the product, the checks shown before uploading (and which ones block Upload), the product sample,
// the default name; plus the Logs label for a signed-in user (9.3) still right.
//   cd frontend && npx tsx ../docs/test-scripts/phase-09-task-9.4c-member-files-lib.test.ts
import type { SourcePreview } from '../../frontend/src/lib/api-types.ts'
import { defaultName, kindLabel, looksLikeEmail, productSample, sampleChecks, suggestPersonColumn, suggestProductColumn } from '../../frontend/src/lib/member-files.ts'
let pass = 0, fail = 0
const eq = (name: string, a: unknown, b: unknown) => { const ok = JSON.stringify(a) === JSON.stringify(b); ok ? pass++ : fail++; console.log(`${ok ? '✔' : '✘'} ${name}${ok ? '' : `\n   got ${JSON.stringify(a)}\n   exp ${JSON.stringify(b)}`}`) }
const preview = (columns: string[], rows: (string | null)[][]): SourcePreview => ({
  kind: 'csv', fileName: 'f.csv', fileSize: 1, columns, sampleRows: rows.map((values, i) => ({ rowNumber: i + 2, values })),
  rowsScanned: rows.length, totalRows: rows.length, estimatedTotalRows: null, idCandidates: [], suggestedIdColumn: null, problems: [],
})
const offers = preview(['customer_email', 'product_code', 'member_price', 'offer_text'], [
  ['Anita@BrandStore.test', 'SKU-1001', '79.99', '10% off'],
  ['anita@brandstore.test', 'SKU-1002', '84.50', null],
  ['rahul@brandstore.test', 'SKU-1002', '89.99', 'Free shipping'],
])

console.log('— suggestions')
eq('emails: plain yes, with spaces around yes, no @ / no dot / empty no', [looksLikeEmail('a@b.co'), looksLikeEmail(' a@b.co '), looksLikeEmail('anita'), looksLikeEmail('a@b'), looksLikeEmail(null)], [true, true, false, false, false])
eq('person column = the one whose values are emails (customer_email)', suggestPersonColumn(offers), 'customer_email')
eq('  no email column → a column NAMED like a person (member_id)', suggestPersonColumn(preview(['member_id', 'tier'], [['m1', 'Gold']])), 'member_id')
eq('  emails in a column with an unrelated name still win (contact)', suggestPersonColumn(preview(['tier', 'contact'], [['Gold', 'x@y.test'], ['Silver', 'z@y.test']])), 'contact')
eq('  nothing person-like → null (the user chooses)', suggestPersonColumn(preview(['tier', 'points'], [['Gold', '1']])), null)
eq('product column = the brand\'s product id column name if present ("sku")', suggestProductColumn(preview(['email', 'SKU', 'price'], [['a@b.co', 'S1', '1']]), 'email', ['sku']), 'SKU')
eq('  else a product-like name (product_code), never the person column / a name / a price', suggestProductColumn(offers, 'customer_email', ['sku']), 'product_code')
eq('  "product_name" / "price" alone are not product ids → null', suggestProductColumn(preview(['email', 'product_name', 'price'], [['a@b.co', 'Shoe', '1']]), 'email', ['sku']), null)
eq('  an empty column isn\'t suggested', suggestProductColumn(preview(['email', 'sku'], [['a@b.co', null]]), 'email', ['sku']), null)

console.log('— checks')
const texts = (cs: { tone: string; text: string; blocks?: boolean }[]) => cs.map((c) => `${c.tone}${c.blocks ? '!' : ''}: ${c.text.split(' ').slice(0, 4).join(' ')}`)
eq('products: no member checks', sampleChecks(offers, 'public', 'customer_email', null), [])
eq('offers (the real test file): case note, 3 pairs of 2 people, 1 empty cell, the public fallback; nothing blocks', texts(sampleChecks(offers, 'member_offers', 'customer_email', 'product_code')), [
  'ok: Emails are matched ignoring',
  'ok: First 3 rows: 3',
  'ok: 1 empty cell: a',
  'ok: People not in this',
])
eq('the same file as a PROFILE: Anita twice (case ignored) → a blocking warning', sampleChecks(offers, 'member_profile', 'customer_email', null).filter((c) => c.blocks).map((c) => c.text), ['The same person appears more than once (anita@brandstore.test): the import will refuse the file'])
const dupPair = preview(['email', 'sku'], [['A@x.test', 'S1'], [' a@x.test ', 'S1'], ['a@x.test', 'S2']])
eq('offers: the same person + product twice (case / spaces) → blocks, names the pair', sampleChecks(dupPair, 'member_offers', 'email', 'sku').filter((c) => c.blocks).map((c) => c.text.includes('(a@x.test + S1)')), [true])
const holes = preview(['email', 'sku', 'p'], [[null, 'S1', '1'], ['b@x.test', null, '2']])
eq('a row without the person / without the product → both block', sampleChecks(holes, 'member_offers', 'email', 'sku').filter((c) => c.blocks).length, 2)
eq('values that aren\'t emails → a warning that does NOT block (sub / username claims are allowed)', sampleChecks(preview(['member_id', 'tier'], [['m1', 'Gold']]), 'member_profile', 'member_id', null).filter((c) => c.tone === 'warn').map((c) => !!c.blocks), [false])
eq('offers without a product column chosen yet → a "Choose…" warning, no crash, nothing else blocks', sampleChecks(offers, 'member_offers', 'customer_email', null).filter((c) => c.tone === 'warn').map((c) => `${c.text}${c.blocks ? ' (blocks)' : ''}`), ['Choose the column that identifies the product'])

console.log('— the rest')
eq('product sample: distinct, trimmed, at most 5', productSample(preview(['sku'], [[' S1 '], ['S1'], ['S2'], ['S3'], ['S4'], ['S5'], ['S6']]), 'sku'), ['S1', 'S2', 'S3', 'S4', 'S5'])
eq('default name: the file name without .csv (any case), ≤ 100 characters', [defaultName('loyalty_offers.CSV'), defaultName('x'.repeat(120) + '.csv').length], ['loyalty_offers', 100])
eq('kind labels (a product file has no role)', [kindLabel(undefined), kindLabel('member_profile'), kindLabel('member_offers')], ['Products', 'Member profile', 'Member offers'])

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
