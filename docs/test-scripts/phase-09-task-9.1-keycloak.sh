#!/bin/bash
# Task 9.1: our Keycloak realm behaves like the brand identity provider the Jivox auth broker expects.
# Drives the REAL OAuth flow with curl, exactly like the broker: PKCE pair → the login page → the HTML form
# → the redirect with the code → code + verifier for tokens (client secret sent as a Basic auth header,
# the setting in Jivox Studio) → claims, userinfo, refresh, logout, and every kind of refusal.
#   A discovery + keys · B a full login (claims the /v1 user mode will check) · C userinfo · D refresh ·
#   E scope loyalty.read only when asked · F four users, different identities · G refusals (wrong secret,
#   wrong redirect, no PKCE, wrong verifier, code reused, wrong password, unknown client) · H logout ends the
#   refresh · I (SLOW=1) an expired access token is refused, a refresh still works.
# Usage (Keycloak running: bash keycloak/local.sh start), from the project folder:
#   bash docs/test-scripts/phase-09-task-9.1-keycloak.sh            KC_URL=https://… for another Keycloak
# Secrets come from keycloak/.env.local (never printed).
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="${KC_ENV_FILE:-$SCRIPT_DIR/../../keycloak/.env.local}"
[ -f "$ENV_FILE" ] || { echo "No $ENV_FILE (bash keycloak/local.sh secrets)"; exit 1; }
set -a; . "$ENV_FILE"; set +a
KC="${KC_URL:-http://localhost:8180}"
REALM="$KC/realms/brandstore"
OIDC="$REALM/protocol/openid-connect"
CLIENT=brandstore-broker
REDIRECT="$KC_REDIRECT_TEST"
curl -s -o /dev/null --max-time 5 "$REALM/.well-known/openid-configuration" || { echo "Keycloak not reachable at $KC"; exit 1; }

T=$(mktemp -d); PASS=0; FAIL=0
trap 'rm -rf $T' EXIT
exec > >(tee $T/out) 2>&1   # a copy of everything printed, for the last check
check() { if [ "$2" == "$3" ]; then PASS=$((PASS+1)); echo "  ✔ $1"; else FAIL=$((FAIL+1)); echo "  ✘ $1  (expected: $2, got: $3)"; fi; }
ex() { node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{const o=JSON.parse(s);const v=eval(process.argv[1]);console.log(typeof v==='object'?JSON.stringify(v):v)}catch(e){console.log('JSON-ERROR')}})" "$1"; }
# jwt N EXPR → evaluate EXPR on the payload of JWT number N in $T/tokens.json (access / refresh / id)
claims() { node -e "const t=JSON.parse(require('fs').readFileSync(process.argv[1]))[process.argv[2]];const p=JSON.parse(Buffer.from(t.split('.')[1],'base64url'));const v=eval(process.argv[3]);console.log(typeof v==='object'?JSON.stringify(v):v)" "$1" "$2" "$3"; }
b64url() { openssl base64 -A | tr '+/' '-_' | tr -d '='; }

# login USER PASSWORD [SCOPE] [extra auth params] → $T/code (the code), $T/state, $T/verifier, $T/loc (the Location)
login() {
  local user="$1" pw="$2" scope="${3:-openid profile email loyalty.read}" extra="$4"
  rm -f $T/jar $T/code $T/loc
  openssl rand -base64 48 | tr -dc 'A-Za-z0-9' | cut -c1-64 > $T/verifier
  local challenge=$(printf %s "$(cat $T/verifier)" | openssl dgst -sha256 -binary | b64url)
  openssl rand -hex 8 > $T/state
  local url="$OIDC/auth?client_id=$CLIENT&response_type=code&scope=$(node -e "console.log(encodeURIComponent(process.argv[1]))" "$scope")&redirect_uri=$(node -e "console.log(encodeURIComponent(process.argv[1]))" "$REDIRECT")&state=$(cat $T/state)&code_challenge=$challenge&code_challenge_method=S256$extra"
  curl -s -c $T/jar -b $T/jar -o $T/page.html -w '%{http_code}' "$url" > $T/pagecode
  local action=$(grep -o 'id="kc-form-login"[^>]*action="[^"]*"\|action="[^"]*"[^>]*id="kc-form-login"' $T/page.html | grep -o 'action="[^"]*"' | head -1 | sed 's/^action="//; s/"$//; s/&amp;/\&/g')
  [ -n "$action" ] || return 1
  curl -s -c $T/jar -b $T/jar -o $T/after.html -D $T/after.h -w '%{http_code}' -X POST "$action" \
    --data-urlencode "username=$user" --data-urlencode "password=$pw" -d credentialId= > $T/postcode
  grep -i '^location:' $T/after.h | cut -d' ' -f2- | tr -d '\r' > $T/loc
  node -e "const u=new URL(require('fs').readFileSync(process.argv[1],'utf8').trim()||'http://x');console.log(u.searchParams.get('code')??'')" $T/loc > $T/code 2>/dev/null
  node -e "const u=new URL(require('fs').readFileSync(process.argv[1],'utf8').trim()||'http://x');console.log(u.searchParams.get('state')??'')" $T/loc > $T/gotstate 2>/dev/null
}
# token [verifier] [secret] → $T/tokens.json + its HTTP status in $T/tcode
token() {
  local verifier="${1:-$(cat $T/verifier)}" secret="${2:-$KC_BROKER_SECRET}"
  curl -s -o $T/tokens.json -w '%{http_code}' -u "$CLIENT:$secret" -X POST "$OIDC/token" \
    -d grant_type=authorization_code --data-urlencode "code=$(cat $T/code)" --data-urlencode "redirect_uri=$REDIRECT" \
    --data-urlencode "code_verifier=$verifier" > $T/tcode
}
refresh() { curl -s -o $T/refreshed.json -w '%{http_code}' -u "$CLIENT:$KC_BROKER_SECRET" -X POST "$OIDC/token" -d grant_type=refresh_token --data-urlencode "refresh_token=$1"; }
tok() { ex "o.$1" < ${2:-$T/tokens.json}; }

echo "A. Discovery (what Jivox's \"Import from discovery URL\" reads)"
curl -s "$REALM/.well-known/openid-configuration" > $T/disc.json
check "issuer = the realm's address" "$REALM" "$(ex 'o.issuer' < $T/disc.json)"
check "authorization / token / userinfo / jwks / end-session endpoints listed" "yes" "$(ex '["authorization_endpoint","token_endpoint","userinfo_endpoint","jwks_uri","end_session_endpoint","revocation_endpoint"].every(k=>o[k]&&o[k].startsWith(o.issuer))?"yes":"no"' < $T/disc.json)"
check "PKCE S256, Authorization Code + refresh grants, loyalty.read offered, Basic client auth accepted" "yes yes yes yes" "$(ex '[o.code_challenge_methods_supported.includes("S256"),o.grant_types_supported.includes("authorization_code")&&o.grant_types_supported.includes("refresh_token"),o.scopes_supported.includes("loyalty.read"),o.token_endpoint_auth_methods_supported.includes("client_secret_basic")].map(x=>x?"yes":"no").join(" ")' < $T/disc.json)"
check "signing keys (JWKS): an RS256 key our /v1 can check tokens with" "yes" "$(curl -s "$(ex 'o.jwks_uri' < $T/disc.json)" | ex 'o.keys.some(k=>k.alg==="RS256"&&k.use==="sig"&&k.kid)?"yes":"no"')"

echo "B. A full login as the broker does it (Anita)"
login anita "$KC_PW_ANITA"
check "the login page opens (200, the HTML form)" "200 yes" "$(cat $T/pagecode) $(grep -q 'kc-form-login' $T/page.html && echo yes || echo no)"
check "right password → 302 back to the registered callback, with a code and the SAME state" "302 yes yes yes" "$(cat $T/postcode) $(grep -q "^${REDIRECT}?" $T/loc && echo yes || echo no) $( [ -n "$(cat $T/code)" ] && echo yes || echo no) $( [ "$(cat $T/gotstate)" = "$(cat $T/state)" ] && echo yes || echo no)"
token
# expires_in counts down from the moment the token was made: a slow server (Render's 0.1 CPU) may say lifespan − 1..3
check "code + PKCE verifier + Basic client auth → 200: access, refresh and id tokens, type Bearer, expires_in ≈ KC_ACCESS_TOKEN_LIFESPAN" "200 yes Bearer yes" "$(cat $T/tcode) $(ex '[o.access_token,o.refresh_token,o.id_token].every(Boolean)?"yes":"no"' < $T/tokens.json) $(tok token_type) $(L=${KC_ACCESS_TOKEN_LIFESPAN:-120}; E=$(tok expires_in); [ "$E" -le "$L" ] && [ "$E" -ge $((L - 5)) ] && echo yes || echo "no:$E")"
check "  the granted scope includes loyalty.read (+ openid profile email)" "yes" "$(ex '["openid","profile","email","loyalty.read"].every(s=>o.scope.split(" ").includes(s))?"yes":"no"' < $T/tokens.json)"
cp $T/tokens.json $T/anita.json
A="claims $T/anita.json access_token"
check "access token: issuer = the realm, typ = Bearer, azp = brandstore-broker" "$REALM Bearer brandstore-broker" "$($A 'p.iss') $($A 'p.typ') $($A 'p.azp')"
check "  audience includes brandstore-api (what our /v1 will require)" "yes" "$($A '[].concat(p.aud).includes("brandstore-api")?"yes":"no"')"
check "  identity: email + verified + username + a sub (user id)" "anita@brandstore.test true anita yes" "$($A 'p.email') $($A 'p.email_verified') $($A 'p.preferred_username') $($A '/^[0-9a-f-]{36}$/.test(p.sub)?"yes":"no"')"
check "  scope claim carries loyalty.read; lives exactly KC_ACCESS_TOKEN_LIFESPAN s" "yes ${KC_ACCESS_TOKEN_LIFESPAN:-120}" "$($A 'p.scope.split(" ").includes("loyalty.read")?"yes":"no"') $($A 'p.exp-p.iat')"
check "  signed with the JWKS key (RS256, its kid listed, signature valid)" "yes" "$(curl -s "$(ex 'o.jwks_uri' < $T/disc.json)" > $T/jwks.json; node -e 'const fs=require("fs"),crypto=require("crypto");const keys=JSON.parse(fs.readFileSync(process.argv[1])).keys;const t=JSON.parse(fs.readFileSync(process.argv[2])).access_token;const [hh,pp,ss]=t.split(".");const h=JSON.parse(Buffer.from(hh,"base64url"));const k=keys.find(x=>x.kid===h.kid);console.log(k&&h.alg==="RS256"&&crypto.verify("RSA-SHA256",Buffer.from(hh+"."+pp),crypto.createPublicKey({key:k,format:"jwk"}),Buffer.from(ss,"base64url"))?"yes":"no")' $T/jwks.json $T/anita.json)"
check "refresh token is a JWT of typ Refresh (our /v1 must refuse it), longer-lived than the access token" "Refresh yes" "$(claims $T/anita.json refresh_token 'p.typ') $( [ "$(claims $T/anita.json refresh_token 'p.exp-p.iat')" -gt ${KC_ACCESS_TOKEN_LIFESPAN:-120} ] && echo yes || echo no)"

echo "C. Userinfo"
check "access token → 200 with Anita's email" "200 anita@brandstore.test" "$(curl -s -o $T/ui.json -w '%{http_code}' -H "Authorization: Bearer $(tok access_token $T/anita.json)" "$OIDC/userinfo") $(ex 'o.email' < $T/ui.json)"
check "the REFRESH token used as a bearer → refused (401)" "401" "$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $(tok refresh_token $T/anita.json)" "$OIDC/userinfo")"

echo "D. Refresh (what the broker does when the access token expires)"
check "refresh grant → 200, a NEW access token for the same user, loyalty.read kept" "200 yes yes yes" "$(refresh "$(tok refresh_token $T/anita.json)") $( [ "$(tok access_token $T/refreshed.json)" != "$(tok access_token $T/anita.json)" ] && echo yes || echo no) $( [ "$(claims $T/refreshed.json access_token 'p.sub')" = "$($A 'p.sub')" ] && echo yes || echo no) $(claims $T/refreshed.json access_token 'p.scope.split(" ").includes("loyalty.read")?"yes":"no"')"

echo "E. loyalty.read only when asked"
login rahul "$KC_PW_RAHUL" "openid profile email"; token
check "Rahul logs in WITHOUT asking loyalty.read → his token has no loyalty.read (our /v1 can answer 403)" "200 no" "$(cat $T/tcode) $(claims $T/tokens.json access_token 'p.scope.split(" ").includes("loyalty.read")?"yes":"no"')"

echo "F. Four users, four identities"
for u in anita rahul meera jivox-test; do
  v="KC_PW_$(echo $u | tr 'a-z-' 'A-Z_')"; login "$u" "${!v}"; token
  echo "$(cat $T/tcode) $(claims $T/tokens.json access_token 'p.email') $(claims $T/tokens.json access_token 'p.sub')" >> $T/users
done
check "each signs in (200) with their own email" "200 anita@brandstore.test,200 rahul@brandstore.test,200 meera@brandstore.test,200 jivox-test@brandstore.test" "$(cut -d' ' -f1,2 $T/users | paste -sd, -)"
check "  four different subs (user ids)" "4" "$(cut -d' ' -f3 $T/users | sort -u | wc -l | tr -d ' ')"

echo "G. Refusals"
login meera "$KC_PW_MEERA"; token "$(cat $T/verifier)" "wrong-secret-$RANDOM"
check "wrong client secret → 401 (Keycloak 26 says unauthorized_client)" "401 yes" "$(cat $T/tcode) $(ex '["invalid_client","unauthorized_client"].includes(o.error)?"yes":"no"' < $T/tokens.json)"
token "wrong-verifier-$(openssl rand -hex 24)"
check "wrong PKCE verifier → 400 invalid_grant" "400 invalid_grant" "$(cat $T/tcode) $(tok error)"
login meera "$KC_PW_MEERA"; token; FIRST=$(cat $T/tcode); token
check "a code works once: the second exchange → 400 invalid_grant" "200 400 invalid_grant" "$FIRST $(cat $T/tcode) $(tok error)"
check "a redirect_uri that isn't registered → 400 on Keycloak's own page, no redirect anywhere" "400 no" "$(curl -s -o $T/bad.html -D $T/bad.h -w '%{http_code}' "$OIDC/auth?client_id=$CLIENT&response_type=code&scope=openid&redirect_uri=https%3A%2F%2Fevil.example%2Fcb&state=x&code_challenge=abc&code_challenge_method=S256") $(grep -qi '^location:' $T/bad.h && echo yes || echo no)"
check "no PKCE challenge → refused (the client requires S256)" "yes" "$(curl -s -o /dev/null -D $T/np.h "$OIDC/auth?client_id=$CLIENT&response_type=code&scope=openid&redirect_uri=$(node -e "console.log(encodeURIComponent(process.argv[1]))" "$REDIRECT")&state=x"; grep -i '^location:' $T/np.h | grep -q 'error=invalid_request' && echo yes || echo no)"
login anita "wrong-password-$RANDOM"
check "wrong password → the login page again with an error, no code" "200 yes no" "$(cat $T/postcode) $(grep -qi 'Invalid username or password' $T/after.html && echo yes || echo no) $( [ -n "$(cat $T/code)" ] && echo yes || echo no)"
check "an unknown client → 400, no redirect" "400 no" "$(curl -s -o /dev/null -D $T/uc.h -w '%{http_code}' "$OIDC/auth?client_id=not-a-client&response_type=code&scope=openid&redirect_uri=$(node -e "console.log(encodeURIComponent(process.argv[1]))" "$REDIRECT")&state=x") $(grep -qi '^location:' $T/uc.h && echo yes || echo no)"

echo "H. Logout ends the login: the refresh stops working"
login jivox-test "$KC_PW_JIVOX_TEST"; token; cp $T/tokens.json $T/jt.json
check "logout (end the session, client authenticated) → 204" "204" "$(curl -s -o /dev/null -w '%{http_code}' -u "$CLIENT:$KC_BROKER_SECRET" -X POST "$OIDC/logout" --data-urlencode "refresh_token=$(tok refresh_token $T/jt.json)")"
check "  the refresh token → 400 invalid_grant (the user must sign in again)" "400 invalid_grant" "$(refresh "$(tok refresh_token $T/jt.json)") $(tok error $T/refreshed.json)"
check "  userinfo with the old access token → 401 (its session is gone)" "401" "$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $(tok access_token $T/jt.json)" "$OIDC/userinfo")"

if [ -n "$SLOW" ]; then
  echo "I. Expiry (waits the access token's lifetime)"
  login anita "$KC_PW_ANITA"; token; cp $T/tokens.json $T/exp.json
  sleep $(( $(tok expires_in $T/exp.json) + 3 ))
  check "after its lifetime the access token is refused (userinfo 401)" "401" "$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $(tok access_token $T/exp.json)" "$OIDC/userinfo")"
  check "  the refresh token still gets a new one (the broker's way back), which works" "200 200" "$(refresh "$(tok refresh_token $T/exp.json)") $(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $(tok access_token $T/refreshed.json)" "$OIDC/userinfo")"
fi

echo "Z. Nothing secret printed"
LEAKS=0; for v in KC_BROKER_SECRET KC_PW_ANITA KC_PW_RAHUL KC_PW_MEERA KC_PW_JIVOX_TEST KC_BOOTSTRAP_ADMIN_PASSWORD KC_DB_PASSWORD; do
  [ -n "${!v}" ] && grep -qF -- "${!v}" $T/out && LEAKS=$((LEAKS+1)); done
check "this run's output contains none of the 7 secrets (checked against the real values)" "0" "$LEAKS"

echo
echo "RESULT: $PASS passed, $FAIL failed"
