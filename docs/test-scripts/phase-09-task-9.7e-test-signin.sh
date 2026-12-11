#!/bin/bash
# Task 9.7e: the Login tab's "Sign in as a test user": Keycloak's PUBLIC client api-platform-tester (keycloak/tester-client.sh)
# driven like the browser does it (PKCE pair → the login page → the form → the code → the token from the app's origin),
# then /v1 with that token gives the person's own values.
#   A the client: public (no secret), PKCE required, only our app's return page, no password logins, CORS only for the
#     app's origins · B the token: aud brandstore-api, azp api-platform-tester, loyalty.read, the email
#   C the platform: allowed clients without the tester → /v1 401; "Allow test sign-ins" (tester added) → 200 with
#     Anita's price; not signed in → the public price; Try a token agrees · D nothing secret printed
# Usage (the Mac's Keycloak running, tester client set up: bash keycloak/tester-client.sh setup http://localhost:5174 http://localhost:5173):
#   bash docs/test-scripts/phase-09-task-9.7e-test-signin.sh        (API=… DB_URL=… KC_URL=… APP_ORIGIN=… for another setup)
# Passwords come from keycloak/.env.local and are never printed.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="${KC_ENV_FILE:-$SCRIPT_DIR/../../keycloak/.env.local}"
[ -f "$ENV_FILE" ] || { echo "No $ENV_FILE"; exit 1; }
set -a; . "$ENV_FILE"; set +a
KC="${KC_URL:-http://localhost:8180}"
REALM="$KC/realms/brandstore"; OIDC="$REALM/protocol/openid-connect"
APP_ORIGIN="${APP_ORIGIN:-http://localhost:5174}"
REDIRECT="$APP_ORIGIN/oauth/test-signin"
CLIENT=api-platform-tester
API="${API:-http://localhost:4000/api}"; V1="${API%/api}/v1"
DB="${DB_URL:-postgresql://api_platform:api_platform_dev_pw@localhost:5432/api_platform_dev}"
CSV="$SCRIPT_DIR/../test-data/csv"
curl -s -o /dev/null --max-time 5 "$REALM/.well-known/openid-configuration" || { echo "Keycloak not reachable at $KC"; exit 1; }

T=$(mktemp -d); PASS=0; FAIL=0
trap 'rm -rf $T' EXIT
exec > >(tee $T/out) 2>&1
check() { if [ "$2" == "$3" ]; then PASS=$((PASS+1)); echo "  ✔ $1"; else FAIL=$((FAIL+1)); echo "  ✘ $1  (expected: $2, got: $3)"; fi; }
ex() { node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{const o=JSON.parse(s);const v=eval(process.argv[1]);console.log(typeof v==='object'?JSON.stringify(v):v)}catch(e){console.log('JSON-ERROR')}})" "$1"; }
claim() { node -e "const t=JSON.parse(require('fs').readFileSync(process.argv[1])).access_token;const p=JSON.parse(Buffer.from(t.split('.')[1],'base64url'));const v=eval(process.argv[2]);console.log(typeof v==='object'?JSON.stringify(v):v)" $T/tokens.json "$1"; }
b64url() { openssl base64 -A | tr '+/' '-_' | tr -d '='; }
enc() { node -e "console.log(encodeURIComponent(process.argv[1]))" "$1"; }

# login USER PASSWORD [REDIRECT] → $T/code ; $T/pagecode = the login page's status
login() {
  local user="$1" pw="$2" redirect="${3:-$REDIRECT}"
  rm -f $T/jar $T/code
  openssl rand -base64 48 | tr -dc 'A-Za-z0-9' | cut -c1-64 > $T/verifier
  local challenge=$(printf %s "$(cat $T/verifier)" | openssl dgst -sha256 -binary | b64url)
  local url="$OIDC/auth?client_id=$CLIENT&response_type=code&scope=$(enc 'openid email loyalty.read')&redirect_uri=$(enc "$redirect")&state=s1&code_challenge=$challenge&code_challenge_method=S256&prompt=login"
  curl -s -c $T/jar -b $T/jar -o $T/page.html -w '%{http_code}' "$url" > $T/pagecode
  local action=$(grep -o 'id="kc-form-login"[^>]*action="[^"]*"\|action="[^"]*"[^>]*id="kc-form-login"' $T/page.html | grep -o 'action="[^"]*"' | head -1 | sed 's/^action="//; s/"$//; s/&amp;/\&/g')
  [ -n "$action" ] || return 1
  curl -s -c $T/jar -b $T/jar -o /dev/null -D $T/after.h -X POST "$action" --data-urlencode "username=$user" --data-urlencode "password=$pw" -d credentialId=
  node -e "const l=require('fs').readFileSync(process.argv[1],'utf8').split(/\r?\n/).find(x=>/^location:/i.test(x));console.log(l?new URL(l.slice(9).trim()).searchParams.get('code')??'':'')" $T/after.h > $T/code
}
# token [verifier] [origin] → $T/tokens.json, $T/tcode, $T/th (headers)
token() {
  curl -s -o $T/tokens.json -D $T/th -w '%{http_code}' -H "Origin: ${2:-$APP_ORIGIN}" -X POST "$OIDC/token" \
    -d grant_type=authorization_code -d client_id=$CLIENT --data-urlencode "code=$(cat $T/code)" \
    --data-urlencode "redirect_uri=$REDIRECT" --data-urlencode "code_verifier=${1:-$(cat $T/verifier)}" > $T/tcode
}
acao() { grep -i '^access-control-allow-origin:' $T/th | cut -d' ' -f2- | tr -d '\r'; }

echo "A. The tester client"
login anita "$KC_PW_ANITA"; token
check "anita signs in through the form; the token comes back to the app's origin (no secret sent)" "200 yes" "$(cat $T/tcode) $([ -s $T/code ] && echo yes || echo no)"
check "  CORS: Keycloak lets the app's page read it ($APP_ORIGIN)" "$APP_ORIGIN" "$(acao)"
cp $T/tokens.json $T/anita.json
login anita "$KC_PW_ANITA"; token "" "https://evil.example"
check "  …but not another site's page (no Access-Control-Allow-Origin for https://evil.example)" "" "$(acao)"
login anita "$KC_PW_ANITA"; token "wrong-verifier-$(openssl rand -hex 20)"
check "PKCE: a wrong verifier → 400 invalid_grant" "400 invalid_grant" "$(cat $T/tcode) $(ex o.error < $T/tokens.json)"
login anita "$KC_PW_ANITA" "https://evil.example/oauth/test-signin"
check "only our app's return page: another redirect → Keycloak refuses (400, no login form)" "400 no" "$(cat $T/pagecode) $([ -s $T/code ] && echo yes || echo no)"
code=$(curl -s -o $T/pw.json -w '%{http_code}' -X POST "$OIDC/token" -d grant_type=password -d client_id=$CLIENT --data-urlencode "username=anita" --data-urlencode "password=$KC_PW_ANITA")
check "no password logins: grant_type=password → 4xx" "4" "${code:0:1}"
login anita "not-the-password"
check "a wrong password → no code" "" "$(cat $T/code)"

echo "B. The token"
cp $T/anita.json $T/tokens.json
check "aud brandstore-api, azp api-platform-tester, loyalty.read, email anita" '["brandstore-api"] api-platform-tester yes anita@brandstore.test' \
  "$(claim '[].concat(p.aud).filter(a=>a==="brandstore-api")') $(claim p.azp) $(claim 'p.scope.split(" ").includes("loyalty.read")?"yes":"no"') $(claim p.email)"
ANITA=$(ex o.access_token < $T/anita.json)

echo "C. The platform with that token"
J=$T/jar-app; H='Content-Type: application/json'
EMAIL="ts-$(openssl rand -hex 4)@test.com"
req() { curl -s -b $J -c $J -o $T/body -w '%{http_code}' -X "$1" "$API$2" ${3:+-H "$H" -d "$3"}; }
req POST /auth/signup "{\"email\":\"$EMAIL\",\"password\":\"password123\"}" > /dev/null
S=$(req POST /organizations "{\"name\":\"Test sign-in\",\"slug\":\"ts-$(openssl rand -hex 3)\"}" >/dev/null; ex o.organization.slug < $T/body)
up() { curl -s -b $J -X POST "$API/organizations/$S/data-sources" -F "file=@$CSV/$1" "${@:2}" > $T/up; local ds=$(ex o.dataSource.id < $T/up) imp=$(ex o.import.id < $T/up)
  for i in $(seq 1 100); do st=$(curl -s -b $J "$API/organizations/$S/data-sources/$ds/imports/$imp" | ex o.import.status); [ "$st" == succeeded ] && break; sleep 0.1; done; echo $ds; }
P=$(up e2e-products-v1.csv -F idColumn=sku -F name=Products)
PR=$(up members-profile.csv -F idColumn=email -F role=member_profile -F name=Profile)
OF=$(up members-offers-merge.csv -F idColumn=customer_email -F productColumn=product_code -F role=member_offers -F name=Offers)
B="/organizations/$S/apis/ts-api"
req POST "/organizations/$S/apis" "{\"name\":\"ts-api\",\"slug\":\"ts-api\",\"dataSourceId\":\"$P\"}" > /dev/null
login_put() { local v=$(req GET "$B/user-login" >/dev/null; ex o.userLogin.version < $T/body)
  req PUT "$B/user-login" "{\"version\":$v,\"enabled\":true,\"issuer\":\"$REALM\",\"jwksUrl\":\"$OIDC/certs\",\"audience\":\"brandstore-api\",\"requiredScope\":\"loyalty.read\",\"allowedClients\":$1,\"userClaim\":\"email\",\"memberProfileSourceId\":\"$PR\",\"memberOffersSourceId\":\"$OF\"}"; }
check "setup: login ON with the Mac's Keycloak, only brandstore-broker allowed" "200" "$(login_put '["brandstore-broker"]')"
# the design's personal value needs the member files chosen first (9.2c)
check "setup: design with a personal price saved, published" "200 200" "$(req PUT "$B/design" '{"version":0,"idField":{"responseKey":"id"},"request":{"method":"GET","query":{"ids":"{item_id}"},"maxIdsPerCall":25},"fields":[{"jivoxColumn":"current_price","sourceColumn":"priceUSD","responseKey":"price","type":"float","member":{"offers":"member_price"}}]}') $(req POST "$B/tokens" '{"name":"svc"}' >/dev/null; req POST "$B/publish")"
v1() { curl -s -o $T/v1.json -w '%{http_code}' "$V1/$S/ts-api?ids=SKU-1001" ${1:+-H "Authorization: Bearer $1"}; }
check "the tester's token while not allowed → 401 (the Login tab offers \"Allow test sign-ins\")" "401" "$(v1 "$ANITA")"
check "\"Allow test sign-ins\" (api-platform-tester added) → saved" "200" "$(login_put '["brandstore-broker","api-platform-tester"]')"
check "/v1 with Anita's token → 200 and her member price 70" "200 70" "$(v1 "$ANITA") $(ex o.data[0].price < $T/v1.json)"
check "  the same call not signed in (Try it) → the public price 79.99" "79.99" "$(req POST "$B/try" '{"ids":["SKU-1001"]}' >/dev/null; ex o.response.body.data[0].price < $T/body)"
req POST "$B/user-login/try-token" "{\"token\":\"$ANITA\"}" > /dev/null
check "Try a token agrees: ok, anita, profile row + offer rows" "true anita@brandstore.test true 2" "$(ex '[o.ok,o.user,o.members.profile,o.members.offers].join(" ")' < $T/body)"

echo "D. Secrets"
psql "$DB" -qtAc "DELETE FROM users WHERE email = '$EMAIL'" > /dev/null
sig=${ANITA##*.}
check "no password, token or signature printed by this test" "0" "$(grep -cF -e "$KC_PW_ANITA" -e "$sig" $T/out)"
echo "RESULT: $PASS passed, $FAIL failed"
[ $FAIL -eq 0 ]
