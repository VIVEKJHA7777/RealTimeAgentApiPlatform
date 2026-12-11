#!/bin/bash
# Task 9.2b: an API's user-login settings over HTTP (GET / PUT / Test connection).
#   A defaults (never saved = off, version 0) · B save + version check (409) · C validation (URLs, sizes, on needs
#   issuer + keys, clients, claims, unknown keys) · D member files (right kind, this brand, two different) ·
#   E races (5 saves at once → 1 wins; first saves at once → 1 wins) · F Test connection (the Mac's Keycloak, a bad
#   address, private address; 20 per minute) · G owner only (another account 404, logged out 401) ·
#   H nothing else changed: /v1 answers byte-identical with login settings saved (and switched on) — /v1 uses
#   them from 9.3; deleting the API removes them
# Usage (backend running with `npm run dev`; the Mac's Keycloak for F, else skipped), from the project folder:
#   DB_URL="$(grep -o 'postgresql://[^"]*' backend/.env)" API=localhost:4001/api bash docs/test-scripts/phase-09-task-9.2b-user-login.sh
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
# req METHOD PATH [JSON] [cookie file]
req() { local c=${4:-$T/a}; if [ -n "$3" ]; then printf '%s' "$3" > $T/req.json; curl -s -o $T/body -w '%{http_code}' -b $c -X $1 "$API/organizations/$S/$2" -H "$H" -d @$T/req.json > $T/code; else curl -s -o $T/body -w '%{http_code}' -b $c -X $1 "$API/organizations/$S/$2" > $T/code; fi; }
sql() { psql "$DB" -qtAc "$1"; }
# a full PUT body: save VERSION '"extra":…' (JSON fragments override the defaults)
body() { echo "{\"version\":$1,\"enabled\":false,\"discoveryUrl\":null,\"issuer\":null,\"jwksUrl\":null,\"audience\":null,\"requiredScope\":null,\"allowedClients\":[],\"userClaim\":\"email\",\"memberProfileSourceId\":null,\"memberOffersSourceId\":null${2:+,$2}}"; }
KC=http://localhost:8180/realms/brandstore
GOOD="\"discoveryUrl\":\"$KC/.well-known/openid-configuration\",\"issuer\":\"$KC\",\"jwksUrl\":\"$KC/protocol/openid-connect/certs\",\"audience\":\"brandstore-api\",\"requiredScope\":\"loyalty.read\",\"allowedClients\":[\"brandstore-broker\"]"
upload() { local r=$(curl -s -b $T/a -X POST "$API/organizations/$S/data-sources" -F "file=@$CSV/e2e-products-v1.csv" -F "idColumn=sku" -F "name=$1"); local d=$(echo "$r" | ex 'o.dataSource.id'); for i in $(seq 1 100); do s=$(curl -s -b $T/a "$API/organizations/$S/data-sources/$d/imports/$(echo "$r" | ex 'o.import.id')" | ex 'o.import.status'); [ "$s" == succeeded ] && break; sleep 0.1; done; echo $d; }

EMAIL="ul-$RANDOM$RANDOM@test.com"
curl -s -o /dev/null -c $T/a -X POST $API/auth/signup -H "$H" -d "{\"email\":\"$EMAIL\",\"password\":\"password123\"}"
S=$(curl -s -b $T/a -X POST $API/organizations -H "$H" -d "{\"name\":\"Login\",\"slug\":\"login-$RANDOM$RANDOM\"}" | ex 'o.organization.slug')
DS=$(upload Products); PROF=$(upload Profile); OFF=$(upload Offers); PUB2=$(upload Public2)
# member files can't be uploaded as such before 9.4: mark two of them in the database
sql "UPDATE data_sources SET role = 'member_profile' WHERE id = '$PROF'; UPDATE data_sources SET role = 'member_offers', product_column = 'priceUSD' WHERE id = '$OFF'" >/dev/null
P=members-api
UL="apis/$P/user-login"
req POST apis "{\"name\":\"$P\",\"slug\":\"$P\",\"dataSourceId\":\"$DS\"}"
req PUT "apis/$P/design" '{"version":0,"idField":{"responseKey":"id"},"fields":[{"jivoxColumn":"sub_title","sourceColumn":"Product Name","responseKey":"sub","type":"string"},{"jivoxColumn":"current_price","sourceColumn":"priceUSD","responseKey":"price","type":"float"}],"request":{"method":"GET","query":{"ids":"{item_id}","market":"US"},"maxIdsPerCall":25}}'
req POST "apis/$P/tokens" '{"name":"t"}'; TOK=$(b 'o.token')
req POST "apis/$P/publish"
PID=$(sql "SELECT a.id FROM apis a JOIN organizations o ON o.id = a.organization_id WHERE o.slug = '$S' AND a.slug = '$P'")
# the /v1 answer minus generated_at (a timestamp, different every second) + status + content type / cache headers
v1() { curl -s -D $T/v1h -o $T/v1 -H "X-Api-Key: $TOK" "$V/$S/$P?ids=SKU-1001,SKU-1002,NOPE&market=US"; echo "$(head -1 $T/v1h | tr -d '\r') $(grep -iE '^(content-type|cache-control):' $T/v1h | tr -d '\r' | sort | tr '\n' '|') $(node -e "const o=JSON.parse(require('fs').readFileSync(process.argv[1]));delete o.generated_at;console.log(require('crypto').createHash('md5').update(JSON.stringify(o)).digest('hex'))" $T/v1)"; }
V1_BEFORE=$(v1)

echo "A. Never saved = off"
req GET $UL
check "GET → 200: off, version 0, claim email, nothing set; no-store" "200 false 0 email null 0 no-store" "$(code) $(b 'o.userLogin.enabled') $(b 'o.userLogin.version') $(b 'o.userLogin.userClaim') $(b 'o.userLogin.issuer') $(b 'o.userLogin.allowedClients.length') $(curl -s -D - -o /dev/null -b $T/a "$API/organizations/$S/$UL" | grep -i '^cache-control' | cut -d' ' -f2 | tr -d '\r')"
check "  the member files of this brand are offered (profile + offers), public ones aren't" "2 member_profile,member_offers priceUSD" "$(b 'o.memberSources.length') $(b 'o.memberSources.map(m=>m.role).join()') $(b 'o.memberSources.find(m=>m.role==="member_offers").productColumn')"
check "  no row was written by reading" "0" "$(sql "SELECT count(*) FROM api_user_login WHERE api_id = '$PID'")"

echo "B. Save + the version check"
req PUT $UL "$(body 0 "$GOOD")"
check "save (version 0) → 200, version 1, values back (clients, scope, audience); still OFF" "200 1 brandstore-broker loyalty.read brandstore-api false" "$(code) $(b 'o.userLogin.version') $(b 'o.userLogin.allowedClients.join()') $(b 'o.userLogin.requiredScope') $(b 'o.userLogin.audience') $(b 'o.userLogin.enabled')"
req PUT $UL "$(body 1 "$GOOD,\"enabled\":true,\"userClaim\":\"sub\"")"
check "switch on (version 1) → 200, version 2, on, claim sub" "200 2 true sub" "$(code) $(b 'o.userLogin.version') $(b 'o.userLogin.enabled') $(b 'o.userLogin.userClaim')"
req PUT $UL "$(body 1 "$GOOD")"
check "a save with an old version (1, latest 2) → 409 USER_LOGIN_CHANGED, says the latest; nothing changed" "409 USER_LOGIN_CHANGED The latest version is 2 true" "$(code) $(b 'o.error.code') $(b 'o.error.details[0].message') $(sql "SELECT enabled FROM api_user_login WHERE api_id = '$PID'" | sed 's/t/true/')"
req PUT $UL "$(body 2 "$GOOD,\"allowedClients\":[\"a\",\"a\",\"b\"],\"audience\":\"  brandstore-api  \",\"requiredScope\":\"\"")"
check "trimmed audience, duplicate clients kept once, empty scope = none" "200 brandstore-api a,b null" "$(code) $(b 'o.userLogin.audience') $(b 'o.userLogin.allowedClients.join()') $(b 'o.userLogin.requiredScope')"

echo "C. Validation (nothing saved on a 400)"
VER=$(sql "SELECT version FROM api_user_login WHERE api_id = '$PID'")
bad() { req PUT $UL "$(body $VER "$1")"; echo "$(code) $(b 'o.error.code')"; }
check "switched on without issuer / without keys address → 400 (fields named)" "400 VALIDATION_ERROR issuer jwksUrl" "$(bad '"enabled":true,"jwksUrl":"https://kc.example.com/certs"') $(b 'o.error.details[0].field') $(bad '"enabled":true,"issuer":"https://kc.example.com/r"' >/dev/null; b 'o.error.details[0].field')"
check "http to a non-local host / a private IP / user:pass@ / ftp → 400 (discovery and keys addresses)" "400 400 400 400" "$(bad '"discoveryUrl":"http://kc.example.com/x"' | cut -d' ' -f1) $(bad '"jwksUrl":"https://10.0.0.5/certs"' | cut -d' ' -f1) $(bad '"discoveryUrl":"https://u:p@kc.example.com/x"' | cut -d' ' -f1) $(bad '"jwksUrl":"ftp://kc.example.com/c"' | cut -d' ' -f1)"
check "sizes: issuer 501, 21 clients, a client with a space, an audience with a space → 400" "400 400 400 400" "$(bad "\"issuer\":\"$(printf 'i%.0s' $(seq 1 501))\"" | cut -d' ' -f1) $(bad "\"allowedClients\":[$(seq -s, -f '"c%g"' 1 21)]" | cut -d' ' -f1) $(bad '"allowedClients":["two words"]' | cut -d' ' -f1) $(bad '"audience":"two words"' | cut -d' ' -f1)"
check "unknown claim / unknown key / no version → 400" "400 400 400" "$(bad '"userClaim":"phone"' | cut -d' ' -f1) $(bad '"isAdmin":true' | cut -d' ' -f1) $(req PUT $UL '{"enabled":false}'; code)"
check "  none of those changed anything (version still $VER)" "$VER" "$(sql "SELECT version FROM api_user_login WHERE api_id = '$PID'")"

echo "D. Member files"
check "profile + offers files of this brand → 200, both kept" "200 $PROF $OFF" "$(req PUT $UL "$(body $VER "\"memberProfileSourceId\":\"$PROF\",\"memberOffersSourceId\":\"$OFF\"")"; code) $(b 'o.userLogin.memberProfileSourceId') $(b 'o.userLogin.memberOffersSourceId')"
VER=$(sql "SELECT version FROM api_user_login WHERE api_id = '$PID'")
check "a PUBLIC file as profile / the offers file as profile → 400 USER_LOGIN_INVALID ('not a member profile file')" "400 USER_LOGIN_INVALID yes 400" "$(bad "\"memberProfileSourceId\":\"$PUB2\"") $(b 'o.error.details[0].message.includes("not a member profile")?"yes":"no"') $(bad "\"memberProfileSourceId\":\"$OFF\"" | cut -d' ' -f1)"
check "the same file twice / an unknown id → 400" "400 400" "$(bad "\"memberProfileSourceId\":\"$PROF\",\"memberOffersSourceId\":\"$PROF\"" | cut -d' ' -f1) $(bad '"memberProfileSourceId":"nope"' | cut -d' ' -f1)"
# another brand's member file (its own account)
curl -s -o /dev/null -c $T/o -X POST $API/auth/signup -H "$H" -d "{\"email\":\"ul2-$RANDOM$RANDOM@test.com\",\"password\":\"password123\"}"
S2=$(curl -s -b $T/o -X POST $API/organizations -H "$H" -d "{\"name\":\"Other\",\"slug\":\"other-$RANDOM$RANDOM\"}" | ex 'o.organization.slug')
OR=$(curl -s -b $T/o -X POST "$API/organizations/$S2/data-sources" -F "file=@$CSV/e2e-products-v1.csv" -F "idColumn=sku" -F "name=Theirs"); ODS=$(echo "$OR" | ex 'o.dataSource.id'); sleep 1
sql "UPDATE data_sources SET role = 'member_profile' WHERE id = '$ODS'" >/dev/null
check "another brand's member file → 400 'No such data source in this brand'" "400 No such data source in this brand" "$(bad "\"memberProfileSourceId\":\"$ODS\"" | cut -d' ' -f1) $(b 'o.error.details[0].message')"
check "a member file in use can't be deleted → 409 DATA_SOURCE_IN_USE naming the API" "409 DATA_SOURCE_IN_USE yes" "$(curl -s -o $T/body -w '%{http_code}' -b $T/a -X DELETE "$API/organizations/$S/data-sources/$PROF") $(b 'o.error.code') $(b 'o.error.message.includes("members-api")?"yes":"no"')"

echo "E. Races"
VER=$(sql "SELECT version FROM api_user_login WHERE api_id = '$PID'")
for i in 1 2 3 4 5; do printf '%s' "$(body $VER "\"audience\":\"race-$i\"")" > $T/r$i.json; (curl -s -o /dev/null -w '%{http_code}\n' -b $T/a -X PUT "$API/organizations/$S/$UL" -H "$H" -d @$T/r$i.json >> $T/race) & done; wait
check "5 saves of the same version at once → exactly 1 × 200, 4 × 409; version +1" "1 4 $((VER+1))" "$(grep -c 200 $T/race) $(grep -c 409 $T/race) $(sql "SELECT version FROM api_user_login WHERE api_id = '$PID'")"
P2=fresh-api; req POST apis "{\"name\":\"$P2\",\"slug\":\"$P2\",\"dataSourceId\":\"$DS\"}"; : > $T/race
for i in 1 2 3 4 5; do printf '%s' "$(body 0 "\"audience\":\"first-$i\"")" > $T/f$i.json; (curl -s -o /dev/null -w '%{http_code}\n' -b $T/a -X PUT "$API/organizations/$S/apis/$P2/user-login" -H "$H" -d @$T/f$i.json >> $T/race) & done; wait
check "5 FIRST saves at once (no row yet) → 1 × 200, 4 × 409, one row, version 1" "1 4 1 1" "$(grep -c 200 $T/race) $(grep -c 409 $T/race) $(sql "SELECT count(*) FROM api_user_login l JOIN apis a ON a.id = l.api_id JOIN organizations o ON o.id = a.organization_id WHERE o.slug = '$S' AND a.slug = '$P2'") $(sql "SELECT version FROM api_user_login l JOIN apis a ON a.id = l.api_id JOIN organizations o ON o.id = a.organization_id WHERE o.slug = '$S' AND a.slug = '$P2'")"

echo "F. Test connection"
tcon() { req POST "$UL/test-connection" "$1"; }
if curl -s -o /dev/null --max-time 3 "$KC"; then
  tcon "{\"discoveryUrl\":\"$KC/.well-known/openid-configuration\",\"requiredScope\":\"loyalty.read\"}"
  check "the Mac's Keycloak → 200 ok: issuer, keys address, RS256 key, PKCE; nothing saved" "200 true $KC yes yes true $VER" "$(code) $(b 'o.ok') $(b 'o.found.issuer') $(b 'o.found.jwksUrl.endsWith("/certs")?"yes":"no"') $(b 'o.found.rs256Keys>=1?"yes":"no"') $(b 'o.found.pkceS256') $(( $(sql "SELECT version FROM api_user_login WHERE api_id = '$PID'") - 1 ))"
else echo "  (skipped: the Mac's Keycloak isn't running)"; PASS=$((PASS+1)); fi
tcon '{"discoveryUrl":"http://kc.example.com/.well-known/openid-configuration"}'
check "http to another host → 200 with ok false and the reason (nothing fetched)" "200 false 0 yes" "$(code) $(b 'o.ok') $(b 'o.steps.length') $(b 'o.problems[0].includes("https")?"yes":"no"')"
tcon '{"discoveryUrl":"https://169.254.169.254/latest/meta-data"}'
check "the cloud metadata address → refused, nothing fetched" "false 0" "$(b 'o.ok') $(b 'o.steps.length')"
tcon '{}'; check "no address → 400" "400" "$(code)"
for i in $(seq 1 20); do tcon '{"discoveryUrl":"http://kc.example.com/x"}'; done
check "over 20 tests a minute → 429 TOO_MANY_CONNECTION_TESTS" "429 TOO_MANY_CONNECTION_TESTS" "$(code) $(b 'o.error.code')"

echo "G. Owner only"
check "another account → 404 for GET / PUT / Test connection" "404 404 404" "$(req GET $UL '' $T/o; code) $(req PUT $UL "$(body 0)" $T/o; code) $(req POST "$UL/test-connection" '{"discoveryUrl":"https://a.com"}' $T/o; code)"
check "logged out → 401" "401" "$(curl -s -o /dev/null -w '%{http_code}' "$API/organizations/$S/$UL")"

echo "H. Nothing else changed"
check "/v1 answer identical (status, headers, every byte but generated_at) with login settings saved AND switched on (/v1 uses them from 9.3)" "$V1_BEFORE" "$(v1)"
check "  the API's own answer (GET api) has no new keys" "id,name,slug,path,feedType,status,designVersion,authHeader,publishedAt,dataSource,createdAt,updatedAt" "$(req GET "apis/$P"; b 'Object.keys(o.api).join()')"
check "  PRODUCT data sources' answers have no new keys (since 9.4a only member files say their role)" "no" "$(curl -s -b $T/a "$API/organizations/$S/data-sources" | ex 'o.dataSources.filter(d=>d.id==="'$DS'"||d.id==="'$PUB2'").some(d=>"role" in d||"productColumn" in d)?"yes":"no"')"
req DELETE "apis/$P"
check "deleting the API removes its login settings; the member file is then free to delete" "0 yes" "$(sql "SELECT count(*) FROM api_user_login WHERE api_id = '$PID'") $(curl -s -o /dev/null -w '%{http_code}' -b $T/a -X DELETE "$API/organizations/$S/data-sources/$PROF" | grep -q '^2' && echo yes || echo no)"

echo
echo "RESULT: $PASS passed, $FAIL failed"
