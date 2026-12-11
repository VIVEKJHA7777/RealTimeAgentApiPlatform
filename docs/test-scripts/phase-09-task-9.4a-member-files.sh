#!/bin/bash
# Task 9.4a: member files: a data file's kind (products / member profile / member offers) + the key columns you choose.
#   A product files exactly as before (no role sent, or role public: same answer shape, same keys)
#   B member profile: the person column you pick; keys trimmed + lower-cased; Anita@ and anita@ = one person (duplicate)
#   C member offers: person + product columns you pick; one row per pair; same person, other products fine
#   D refusals: offers without a product column, the same column twice, a column not in the file, a product
#     column on another kind, an unknown kind, missing cells (person / product), duplicate pairs
#   E new versions (replace / merge) follow the same rules; the Login settings list member files with their columns
# Usage (backend running with `npm run dev`), from the project folder:
#   DB_URL="$(grep -o 'postgresql://[^"]*' backend/.env)" API=localhost:4001/api bash docs/test-scripts/phase-09-task-9.4a-member-files.sh
API="${API:-localhost:4000/api}"
[[ "$API" == http* ]] || API="http://$API"
DB="${DB_URL:-postgresql://api_platform:api_platform_dev_pw@localhost:5432/api_platform_dev}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CSV="$SCRIPT_DIR/../test-data/csv"
H='content-type: application/json'
curl -s -o /dev/null --max-time 3 "$API/health" || { echo "Backend not reachable at $API"; exit 1; }

T=$(mktemp -d); PASS=0; FAIL=0
trap 'rm -rf $T' EXIT
check() { if [ "$2" == "$3" ]; then PASS=$((PASS+1)); echo "  ✔ $1"; else FAIL=$((FAIL+1)); echo "  ✘ $1  (expected: $2, got: $3)"; fi; }
ex() { node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{const o=JSON.parse(s);const v=eval(process.argv[1]);console.log(typeof v==='object'?JSON.stringify(v):v)}catch(e){console.log('JSON-ERROR')}})" "$1"; }
b() { ex "$1" < $T/body; }
sql() { psql "$DB" -qtAc "$1"; }
wait_import() { local st; for i in $(seq 1 300); do st=$(curl -s -b $T/a "$API/organizations/$S/data-sources/$1/imports/$2" | ex 'o.import.status'); [ "$st" == succeeded ] || [ "$st" == failed ] && break; sleep 0.1; done; echo "$st"; }
# create FILE NAME [-F k=v ...] → status in $T/code, body in $T/body
create() { local f=$1 n=$2; shift 2; curl -s -o $T/body -w '%{http_code}' -b $T/a -X POST "$API/organizations/$S/data-sources" -F "file=@$CSV/$f" -F "name=$n" "$@" > $T/code; }
code() { cat $T/code; }
keys() { sql "SELECT string_agg(replace(r.external_id, chr(31), ' + '), ', ' ORDER BY r.position) FROM records r JOIN data_sources d ON d.id = r.data_source_id AND r.generation = d.active_generation WHERE d.id = '$1'"; }
problems() { curl -s -b $T/a "$API/organizations/$S/data-sources/$1/imports/$2" | ex 'o.import.errorCode+" | "+o.import.problems.map(p=>p.message).join(" / ")'; }

EMAIL="mf-$RANDOM$RANDOM@test.com"
curl -s -o /dev/null -c $T/a -X POST $API/auth/signup -H "$H" -d "{\"email\":\"$EMAIL\",\"password\":\"password123\"}"
S=$(curl -s -b $T/a -X POST $API/organizations -H "$H" -d "{\"name\":\"Members\",\"slug\":\"members-$RANDOM$RANDOM\"}" | ex 'o.organization.slug')

echo "A. Product files exactly as before"
create e2e-products-v1.csv Products -F idColumn=sku; P1=$(b 'o.dataSource.id'); wait_import $P1 $(b 'o.import.id') >/dev/null
check "no role sent → 202 (import queued); the answer has the same keys as before (no role / productColumn)" "202 id,name,kind,idColumn,columns,rowCount,hasData,lastImportAt,createdAt" "$(code) $(b 'Object.keys(o.dataSource).join()')"
create e2e-products-v1.csv "Products 2" -F idColumn=sku -F role=public; P2=$(b 'o.dataSource.id'); wait_import $P2 $(b 'o.import.id') >/dev/null
check "role=public sent → the same; stored as public; keys = the sku values as written" "202 public SKU-1001" "$(code) $(sql "SELECT role FROM data_sources WHERE id = '$P2'") $(keys $P2 | cut -d, -f1)"

echo "B. Member profile (person column chosen)"
create members-profile.csv Profile -F idColumn=email -F role=member_profile; PR=$(b 'o.dataSource.id'); I=$(b 'o.import.id')
check "202, the answer says role member_profile (productColumn null)" "202 member_profile null" "$(code) $(b 'o.dataSource.role') $(b 'o.dataSource.productColumn')"
check "  imports; keys = the emails lower-cased; the person column isn't repeated in the data" "succeeded anita@brandstore.test, rahul@brandstore.test tier,points" "$(wait_import $PR $I) $(keys $PR) $(sql "SELECT string_agg(k, ',') FROM (SELECT jsonb_object_keys(data) k FROM records WHERE data_source_id = '$PR' LIMIT 2) x")"
create members-profile-dup.csv "Profile dup" -F idColumn=customer_email -F role=member_profile; D=$(b 'o.dataSource.id')
check "Anita@BrandStore.test and anita@brandstore.test in one file → DUPLICATE_IDS (one person), rows named" "failed DUPLICATE_IDS | \"anita@brandstore.test\" appears more than once (rows 2 and 3)" "$(wait_import $D $(b 'o.import.id')) $(problems $D $(b 'o.import.id'))"

echo "C. Member offers (person + product chosen)"
create members-offers-chosen.csv Offers -F idColumn=customer_email -F productColumn=product_code -F role=member_offers; OF=$(b 'o.dataSource.id'); I=$(b 'o.import.id')
check "202, role member_offers, productColumn product_code" "202 member_offers product_code" "$(code) $(b 'o.dataSource.role') $(b 'o.dataSource.productColumn')"
check "  imports; keys = person (lower-cased) + product; Anita twice with 2 products is fine" "succeeded anita@brandstore.test + SKU-1001, anita@brandstore.test + SKU-1002, rahul@brandstore.test + SKU-1002" "$(wait_import $OF $I) $(keys $OF)"
check "  the product column stays in the data (shown, can be sent); the empty offer cell is kept as empty" '{"offer_text":null,"member_price":"84.50","product_code":"SKU-1002"}' "$(sql "SELECT data FROM records r JOIN data_sources d ON d.id = r.data_source_id AND r.generation = d.active_generation WHERE d.id = '$OF' AND r.position = 2" | ex 'JSON.stringify({offer_text:o.offer_text,member_price:o.member_price,product_code:o.product_code})')"
create members-offers-dup.csv "Offers dup" -F idColumn=customer_email -F productColumn=product_code -F role=member_offers; D=$(b 'o.dataSource.id')
check "the same person + product twice (different case / spaces) → DUPLICATE_IDS naming the pair" "failed DUPLICATE_IDS | \"anita@brandstore.test + SKU-1001\" appears more than once (rows 2 and 3)" "$(wait_import $D $(b 'o.import.id')) $(problems $D $(b 'o.import.id'))"
create members-offers-no-product.csv "Offers no product" -F idColumn=customer_email -F productColumn=product_code -F role=member_offers; D=$(b 'o.dataSource.id')
check "a row without the product → the import fails naming the product column" "failed SOURCE_INVALID | Row 2 has no \"product_code\"" "$(wait_import $D $(b 'o.import.id')) $(problems $D $(b 'o.import.id'))"

echo "D. Refused before importing"
create members-offers-chosen.csv X1 -F idColumn=customer_email -F role=member_offers
check "offers without a product column → 400 (productColumn named)" "400 productColumn" "$(code) $(b 'o.error.details[0].field')"
create members-offers-chosen.csv X2 -F idColumn=customer_email -F productColumn=customer_email -F role=member_offers
check "person and product the same column → 400" "400" "$(code)"
create members-offers-chosen.csv X3 -F idColumn=customer_email -F productColumn=sku -F role=member_offers
check "a product column not in the file → 400 ID_COLUMN_NOT_FOUND (columns listed)" "400 ID_COLUMN_NOT_FOUND yes" "$(code) $(b 'o.error.code') $(b 'o.error.details[0].message.includes("product_code")?"yes":"no"')"
create members-profile.csv X4 -F idColumn=email -F productColumn=tier -F role=member_profile
check "a product column on a profile file / on products → 400 each" "400 400" "$(code) $(create e2e-products-v1.csv X5 -F idColumn=sku -F productColumn=name; code)"
create members-profile.csv X6 -F idColumn=email -F role=vip
check "an unknown kind → 400" "400" "$(code)"
check "  none of the refused ones were created" "0" "$(sql "SELECT count(*) FROM data_sources d JOIN organizations o ON o.id = d.organization_id WHERE o.slug = '$S' AND d.name LIKE 'X%'")"

echo "E. New versions + the login settings' file list"
curl -s -o $T/body -b $T/a -X POST "$API/organizations/$S/data-sources/$OF/imports" -F "file=@$CSV/members-offers-add.csv" -F "mode=merge"
check "merge a file with Meera's offer → kept + added (4 pairs)" "succeeded anita@brandstore.test + SKU-1001, anita@brandstore.test + SKU-1002, meera@brandstore.test + SKU-1003, rahul@brandstore.test + SKU-1002" "$(wait_import $OF $(b 'o.import.id')) $(keys $OF | tr ',' '\n' | sed 's/^ //' | sort | paste -sd, - | sed 's/,/, /g')"
curl -s -o $T/body -b $T/a -X POST "$API/organizations/$S/data-sources/$OF/imports" -F "file=@$CSV/members-offers-dup.csv" -F "mode=replace"
check "replace with duplicate pairs → fails, the old version stays live (4 pairs)" "failed 4" "$(wait_import $OF $(b 'o.import.id')) $(keys $OF | tr ',' '\n' | wc -l | tr -d ' ')"
curl -s -o $T/body -b $T/a -X POST "$API/organizations/$S/data-sources/$OF/imports" -F "file=@$CSV/members-profile.csv" -F "mode=replace"
check "replace with a file that lacks the person / product columns → 400 at once" "400" "$(curl -s -o /dev/null -w '%{http_code}' -b $T/a -X POST "$API/organizations/$S/data-sources/$OF/imports" -F "file=@$CSV/members-profile.csv" -F "mode=replace")"
req=$(curl -s -o $T/body -w '%{http_code}' -b $T/a -X POST "$API/organizations/$S/apis" -H "$H" -d "{\"name\":\"Members API\",\"slug\":\"members-api\",\"dataSourceId\":\"$P1\"}")
curl -s -b $T/a "$API/organizations/$S/apis/members-api/user-login" > $T/body
check "the login settings list the 2 member files that imported (with their columns), not the product files" "Profile,Offers yes" "$(b 'o.memberSources.filter(m=>m.hasData).map(m=>m.name).join()') $(b 'o.memberSources.find(m=>m.name==="Offers").columns.includes("member_price")?"yes":"no"')"
curl -s -b $T/a "$API/organizations/$S/data-sources" > $T/body
check "the Data list: product files without role, member files with it" "Products:-,Products 2:-,Profile:member_profile,Offers:member_offers" "$(b 'o.dataSources.filter(d=>["Products","Products 2","Profile","Offers"].includes(d.name)).reverse().map(d=>d.name+":"+(d.role??"-")).join()')"

echo
echo "RESULT: $PASS passed, $FAIL failed"
