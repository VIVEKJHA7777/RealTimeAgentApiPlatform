#!/bin/bash
# Task 9.2c: a design field's member value source (offers → profile → public column → default), stored + checked.
#   A old designs untouched (no `member` stored or answered) · B validation (needs the login's member files, the
#   column must exist; shape rules) · C stored + answered only on fields that have one · D guards: login settings
#   can't drop / swap a member file the design reads (409); a new version of a member file must keep those
#   columns (409 / the import fails); GET shows a problem if a file changed anyway · E race: design saves vs
#   login saves → always consistent · F nothing else changed: /v1, preview and the Jivox contract identical
# Usage (backend running with `npm run dev`), from the project folder:
#   DB_URL="$(grep -o 'postgresql://[^"]*' backend/.env)" API=localhost:4001/api bash docs/test-scripts/phase-09-task-9.2c-value-source.sh
API="${API:-localhost:4000/api}"
[[ "$API" == http* ]] || API="http://$API"
V="${API%/api}/v1"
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
code() { cat $T/code; }
req() { if [ -n "$3" ]; then printf '%s' "$3" > $T/req.json; curl -s -o $T/body -w '%{http_code}' -b $T/a -X $1 "$API/organizations/$S/$2" -H "$H" -d @$T/req.json > $T/code; else curl -s -o $T/body -w '%{http_code}' -b $T/a -X $1 "$API/organizations/$S/$2" > $T/code; fi; }
sql() { psql "$DB" -qtAc "$1"; }
wait_import() { local st; for i in $(seq 1 300); do st=$(curl -s -b $T/a "$API/organizations/$S/data-sources/$1/imports/$2" | ex 'o.import.status'); [ "$st" == succeeded ] || [ "$st" == failed ] && break; sleep 0.1; done; echo "$st"; }
upload() { local r=$(curl -s -b $T/a -X POST "$API/organizations/$S/data-sources" -F "file=@$1" -F "idColumn=$2" -F "name=$3"); local d=$(echo "$r" | ex 'o.dataSource.id'); wait_import $d $(echo "$r" | ex 'o.import.id') >/dev/null; echo $d; }

EMAIL="vs-$RANDOM$RANDOM@test.com"
curl -s -o /dev/null -c $T/a -X POST $API/auth/signup -H "$H" -d "{\"email\":\"$EMAIL\",\"password\":\"password123\"}"
S=$(curl -s -b $T/a -X POST $API/organizations -H "$H" -d "{\"name\":\"Values\",\"slug\":\"values-$RANDOM$RANDOM\"}" | ex 'o.organization.slug')
DS=$(upload "$CSV/e2e-products-v1.csv" sku Products)
PROF=$(upload "$CSV/members-profile.csv" email Profile); PROF2=$(upload "$CSV/members-profile-no-tier.csv" email "Profile without tier"); OFF=$(upload "$CSV/members-offers.csv" email Offers)
# member files can't be uploaded as such before 9.4: marked in the database
sql "UPDATE data_sources SET role = 'member_profile' WHERE id IN ('$PROF', '$PROF2'); UPDATE data_sources SET role = 'member_offers', product_column = 'sku' WHERE id = '$OFF'" >/dev/null
P=vs-api; UL="apis/$P/user-login"
req POST apis "{\"name\":\"$P\",\"slug\":\"$P\",\"dataSourceId\":\"$DS\"}"
F_SUB='{"jivoxColumn":"sub_title","sourceColumn":"Product Name","responseKey":"sub","type":"string"}'
F_PRICE='{"jivoxColumn":"current_price","sourceColumn":"priceUSD","responseKey":"price","type":"float"}'
REQ='"request":{"method":"GET","query":{"ids":"{item_id}","market":"US"},"maxIdsPerCall":25}'
design() { local v=$(curl -s -b $T/a "$API/organizations/$S/apis/$P/design" | ex 'o.design.version'); req PUT "apis/$P/design" "{\"version\":$v,\"idField\":{\"responseKey\":\"id\"},\"fields\":[$1],$REQ}"; }
stored() { sql "SELECT design::text FROM apis a JOIN organizations o ON o.id = a.organization_id WHERE o.slug = '$S' AND a.slug = '$P'"; }
login() { local v=$(curl -s -b $T/a "$API/organizations/$S/$UL" | ex 'o.userLogin.version'); req PUT $UL "{\"version\":$v,$1}"; }
withPrice() { echo "{\"jivoxColumn\":\"current_price\",\"sourceColumn\":\"priceUSD\",\"responseKey\":\"price\",\"type\":\"float\",\"member\":$1}"; }

echo "A. Old designs untouched"
design "$F_SUB,$F_PRICE"
check "a design without member → 200; stored JSON has no \"member\" anywhere" "200 0" "$(code) $(stored | grep -c '"member"')"
req GET "apis/$P/design"
check "  GET: no field has a member key; no problems" "0 0" "$(b 'o.design.fields.filter(f=>"member" in f).length') $(b 'o.problems.length')"
req POST "apis/$P/tokens" '{"name":"t"}'; TOK=$(b 'o.token'); TID=$(b 'o.tokenInfo.id')
req POST "apis/$P/agents" "{\"name\":\"Agent\",\"tokenId\":\"$TID\",\"fields\":[\"sub_title\",\"current_price\"]}"; AG=$(b 'o.agent.id')
req POST "apis/$P/publish"
v1() { curl -s -D $T/v1h -o $T/v1 -H "X-Api-Key: $TOK" "$V/$S/$P?ids=SKU-1001,SKU-1002,NOPE&market=US"; echo "$(head -1 $T/v1h | tr -d '\r') $(node -e "const o=JSON.parse(require('fs').readFileSync(process.argv[1]));delete o.generated_at;console.log(require('crypto').createHash('md5').update(JSON.stringify(o)).digest('hex'))" $T/v1)"; }
contractJson() { curl -s -b $T/a "$API/organizations/$S/apis/$P/agents/$AG/contract" | ex 'JSON.stringify({f:o.document.fields,r:o.document.request,c:o.document.credential,b:o.document.base_url})'; }
contract() { contractJson | md5 -q; }
preview() { curl -s -b $T/a -X POST "$API/organizations/$S/apis/$P/design/preview" -H "$H" -d '{"ids":["SKU-1001","SKU-1002"]}' | ex 'JSON.stringify(o.response.data)' | md5 -q; }
V1_0=$(v1); C_0=$(contract); P_0=$(preview)
check "  (baseline: /v1 200; the contract has 3 fields (id, sub_title, current_price); the preview 2 items)" "yes 3 2" "$(echo "$V1_0" | grep -q ' 200 ' && echo yes || echo no) $(contractJson | ex 'o.f.length') $(curl -s -b $T/a -X POST "$API/organizations/$S/apis/$P/design/preview" -H "$H" -d '{"ids":["SKU-1001","SKU-1002"]}' | ex 'o.response.data.length')"

echo "B. Validation"
design "$F_SUB,$(withPrice '{"offers":"member_price"}')"
check "member.offers with NO login settings → 400 DESIGN_INVALID at fields.1.member.offers ('none chosen')" "400 DESIGN_INVALID fields.1.member.offers yes" "$(code) $(b 'o.error.code') $(b 'o.error.details.find(d=>d.field.includes("member")).field') $(b 'o.error.details.find(d=>d.field.includes("member")).message.includes("none chosen")?"yes":"no"')"
login "\"memberProfileSourceId\":\"$PROF\",\"memberOffersSourceId\":\"$OFF\""
check "  (login settings: profile + offers files chosen, login still off)" "200 false" "$(code) $(b 'o.userLogin.enabled')"
design "$F_SUB,$(withPrice '{"offers":"member_price","profile":"tier"}')"
check "member.offers member_price + profile tier (both exist) → 200, while login is OFF (prepare first)" "200" "$(code)"
design "$F_SUB,$(withPrice '{"offers":"nope"}')"
check "a column the offers file doesn't have → 400 naming file + column" "400 yes" "$(code) $(b 'o.error.details.some(d=>d.message.includes("\"Offers\" has no column \"nope\""))?"yes":"no"')"
for m in '{}' '{"offers":""}' '{"offers":"member_price","vip":"x"}' '"member_price"'; do design "$F_SUB,$(withPrice "$m")"; echo "$(code)" >> $T/bad; done
check "member {} / empty column / an unknown key / not an object → 400 each" "400,400,400,400" "$(paste -sd, $T/bad)"

echo "C. Stored + answered only where set"
design "$F_SUB,$(withPrice '{"offers":"member_price","profile":"tier"}')"
req GET "apis/$P/design"
check "GET: price has member {offers, profile}; sub has no member key; no problems" '{"offers":"member_price","profile":"tier"} false 0' "$(b 'o.design.fields[1].member') $(b '"member" in o.design.fields[0]') $(b 'o.problems.length')"
check "stored JSON: exactly one \"member\"" "1" "$(stored | grep -o '"member"' | wc -l | tr -d ' ')"

echo "D. Guards"
login "\"memberProfileSourceId\":\"$PROF\",\"memberOffersSourceId\":null"
check "login settings dropping the offers file the design reads → 409 USER_LOGIN_IN_USE (names member_price)" "409 USER_LOGIN_IN_USE yes" "$(code) $(b 'o.error.code') $(b 'o.error.details[0].message.includes("member_price")?"yes":"no"')"
login "\"memberProfileSourceId\":\"$PROF2\",\"memberOffersSourceId\":\"$OFF\""
check "swapping the profile file for one without \"tier\" → 409 (names the file and tier)" "409 yes" "$(code) $(b 'o.error.details[0].message.includes("Profile without tier")&&o.error.details[0].message.includes("tier")?"yes":"no"')"
login "\"memberProfileSourceId\":\"$PROF\",\"memberOffersSourceId\":\"$OFF\",\"audience\":\"brandstore-api\""
check "keeping the files (other changes) → 200" "200" "$(code)"
curl -s -o $T/body -w '%{http_code}' -b $T/a -X POST "$API/organizations/$S/data-sources/$PROF/imports" -F "file=@$CSV/members-profile-no-tier.csv" -F "mode=replace" > $T/code
check "a NEW version of the profile file without \"tier\" (replace) → 409 COLUMNS_IN_USE naming the API" "409 COLUMNS_IN_USE yes" "$(code) $(b 'o.error.code') $(b 'JSON.stringify(o.error).includes("vs-api")?"yes":"no"')"
curl -s -o $T/body -b $T/a -X POST "$API/organizations/$S/data-sources/$PROF/imports" -F "file=@$CSV/members-profile.csv" -F "mode=replace"
check "  a new version that keeps the columns → imports fine" "succeeded" "$(wait_import $PROF $(b 'o.import.id'))"
check "  (the public file's guard is untouched: replacing Products without priceUSD → 409)" "409" "$(curl -s -o /dev/null -w '%{http_code}' -b $T/a -X POST "$API/organizations/$S/data-sources/$DS/imports" -F "file=@$CSV/products-no-price.csv" -F "mode=replace")"
sql "UPDATE data_sources SET columns = '[\"email\",\"points\"]' WHERE id = '$PROF'" >/dev/null   # as if changed behind the guards
req GET "apis/$P/design"
check "GET shows a problem when a member file lost a column anyway (behind the guards)" "yes" "$(b 'o.problems.some(p=>p.field==="fields.1.member.profile")?"yes":"no"')"
sql "UPDATE data_sources SET columns = '[\"email\",\"tier\",\"points\"]' WHERE id = '$PROF'" >/dev/null

echo "E. Race: design saves vs login saves"
: > $T/race
# (own files per request: parallel requests must not share $T/req.json / $T/code)
MEMBER_PRICE=$(withPrice '{"offers":"member_price","profile":"tier"}')
for i in $(seq 1 8); do
  ( v=$(curl -s -b $T/a "$API/organizations/$S/apis/$P/design" | ex 'o.design.version'); printf '%s' "{\"version\":$v,\"idField\":{\"responseKey\":\"id\"},\"fields\":[$F_SUB,$MEMBER_PRICE],$REQ}" > $T/m$i.json
    echo "design $(curl -s -o /dev/null -w '%{http_code}' -b $T/a -X PUT "$API/organizations/$S/apis/$P/design" -H "$H" -d @$T/m$i.json)" >> $T/race ) &
  if [ $((i%2)) -eq 0 ]; then
    PF=$([ $((i%4)) -eq 0 ] && echo $PROF2 || echo $PROF)   # alternate: the file without tier / the one with it
    ( v=$(curl -s -b $T/a "$API/organizations/$S/$UL" | ex 'o.userLogin.version'); printf '%s' "{\"version\":$v,\"memberProfileSourceId\":\"$PF\",\"memberOffersSourceId\":\"$OFF\"}" > $T/l$i.json
      echo "login $(curl -s -o /dev/null -w '%{http_code}' -b $T/a -X PUT "$API/organizations/$S/$UL" -H "$H" -d @$T/l$i.json)" >> $T/race ) &
  else
    ( v=$(curl -s -b $T/a "$API/organizations/$S/apis/$P/design" | ex 'o.design.version'); printf '%s' "{\"version\":$v,\"idField\":{\"responseKey\":\"id\"},\"fields\":[$F_SUB,$F_PRICE],$REQ}" > $T/d$i.json
      echo "design $(curl -s -o /dev/null -w '%{http_code}' -b $T/a -X PUT "$API/organizations/$S/apis/$P/design" -H "$H" -d @$T/d$i.json)" >> $T/race ) &
  fi
done; wait
check "no 500s (design 200/400/409, login 200/409)" "0" "$(grep -Evc '^(design (200|400|409)|login (200|409))$' $T/race)"
req GET "apis/$P/design"
check "end state consistent: GET design has no member problems" "0" "$(b 'o.problems.filter(p=>p.field.includes("member")).length')"
echo "    (what happened: $(sort $T/race | uniq -c | tr -s ' ' | paste -sd, -))"
check "  the login file chosen at the end has every member column the design reads" "yes" "$(sql "SELECT CASE WHEN a.design::text NOT LIKE '%\"profile\": \"tier\"%' AND a.design::text NOT LIKE '%\"profile\":\"tier\"%' THEN 'yes' WHEN d.columns ? 'tier' THEN 'yes' ELSE 'no' END FROM apis a JOIN api_user_login l ON l.api_id = a.id JOIN data_sources d ON d.id = l.member_profile_source_id JOIN organizations o ON o.id = a.organization_id WHERE o.slug = '$S' AND a.slug = '$P'")"

echo "F. Nothing else changed"
design "$F_SUB,$F_PRICE"; login "\"memberProfileSourceId\":\"$PROF\",\"memberOffersSourceId\":\"$OFF\""   # back to the files with tier
design "$F_SUB,$(withPrice '{"offers":"member_price","profile":"tier"}')" ; v=$(code)
check "with a member value source saved: /v1 answer identical (everything but generated_at)" "200 $V1_0" "$v $(v1)"
check "  preview identical (member values are used from 9.4)" "$P_0" "$(preview)"
check "  the agent's Jivox contract (fields, request, credential, base_url) identical" "$C_0" "$(contract)"
design "$F_SUB,$F_PRICE"
check "removing member again → stored JSON without \"member\"" "0" "$(stored | grep -c '"member"')"

echo
echo "RESULT: $PASS passed, $FAIL failed"
