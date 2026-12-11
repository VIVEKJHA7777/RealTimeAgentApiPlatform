#!/bin/bash
# The Login tab's "Sign in as a test user" (task 9.7e): a PUBLIC Keycloak client (no secret; Authorization Code +
# PKCE S256, like Jivox's broker but in the browser) that may only send people back to our app's own pages.
# Its tokens carry aud brandstore-api and (when asked) the loyalty.read scope, exactly like the broker's; their azp is
# api-platform-tester, so an API accepts them only when its Login tab allows that client ("Allow test sign-ins").
#
#   bash keycloak/tester-client.sh setup http://localhost:5174 http://localhost:5173      # the Mac's Keycloak
#   RENDER=1 bash keycloak/tester-client.sh setup https://api-platform-phnn.onrender.com    # Render's Keycloak
#   [RENDER=1] bash keycloak/tester-client.sh show
# `setup` creates the client or REPLACES its app addresses with the ones given (each → <origin>/oauth/test-signin).
# Prints only addresses (the client has no secret). The admin token lives in memory for this run only.
set -e
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ -n "$RENDER" ]; then ENV_FILE="$HERE/.env.render"; else ENV_FILE="$HERE/.env.local"; fi
[ -f "$ENV_FILE" ] || { echo "No $ENV_FILE"; exit 1; }
set -a; . "$ENV_FILE"; set +a
if [ -n "$RENDER" ]; then KC="${KC_URL:-$KC_HOSTNAME}"; else KC="${KC_URL:-http://localhost:8180}"; fi
[ -n "$KC" ] || { echo "No Keycloak address (KC_HOSTNAME in $ENV_FILE)"; exit 1; }
CLIENT=api-platform-tester
CALLBACK=/oauth/test-signin

case "${1:-}" in
  setup)
    shift
    [ $# -gt 0 ] || { echo "Give the app's address(es), e.g. https://api-platform-phnn.onrender.com http://localhost:5174"; exit 1; }
    for o in "$@"; do
      [[ "$o" =~ ^https://[a-z0-9.-]+(:[0-9]+)?$ ]] || [[ "$o" =~ ^http://(localhost|127\.0\.0\.1):[0-9]+$ ]] \
        || { echo "Not an app address: '$o' (https://host, or http://localhost:<port>; no path, no / at the end)"; exit 1; }
    done ;;
  show) ;;
  *) sed -n '2,12p' "$0"; exit 2 ;;
esac

TOKEN=$(curl -s --max-time 90 -X POST "$KC/realms/master/protocol/openid-connect/token" \
  -d grant_type=password -d client_id=admin-cli \
  --data-urlencode "username=$KC_BOOTSTRAP_ADMIN_USERNAME" --data-urlencode "password=$KC_BOOTSTRAP_ADMIN_PASSWORD" \
  | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{console.log(JSON.parse(s).access_token||'')}catch{console.log('')}})")
[ -n "$TOKEN" ] || { echo "Admin login to $KC failed (is it up? right env file?)"; exit 1; }
api() { curl -s --max-time 60 -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' "$@"; }
ID=$(api "$KC/admin/realms/brandstore/clients?clientId=$CLIENT" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s)[0]?.id||''))")
show() {
  [ -n "$ID" ] || { echo "No $CLIENT client on $KC yet (run setup)"; return; }
  echo "$CLIENT on $KC: sign-in returns to"
  api "$KC/admin/realms/brandstore/clients/$ID" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const c=JSON.parse(s);c.redirectUris.forEach(u=>console.log('  '+u));console.log('  (public: '+c.publicClient+', PKCE: '+c.attributes['pkce.code.challenge.method']+', password logins: '+c.directAccessGrantsEnabled+')')})"
}
[ "$1" = show ] && { show; exit 0; }

BODY=$(node -e '
  const [client, callback, ...origins] = process.argv.slice(1);
  console.log(JSON.stringify({
    clientId: client, name: "API Platform: test sign-in",
    description: "The Login tab signs a test user in (Authorization Code + PKCE, no secret) to try /v1 with their token.",
    enabled: true, protocol: "openid-connect", publicClient: true,
    standardFlowEnabled: true, implicitFlowEnabled: false, directAccessGrantsEnabled: false, serviceAccountsEnabled: false,
    redirectUris: origins.map((o) => o + callback), webOrigins: origins,
    attributes: { "pkce.code.challenge.method": "S256", "post.logout.redirect.uris": "+" },
    protocolMappers: [{ name: "audience: brandstore-api", protocol: "openid-connect", protocolMapper: "oidc-audience-mapper",
      config: { "included.custom.audience": "brandstore-api", "access.token.claim": "true", "id.token.claim": "false", "introspection.token.claim": "true" } }],
    defaultClientScopes: ["basic", "profile", "email", "roles", "web-origins", "acr"],
    optionalClientScopes: ["loyalty.read"],
  }));' "$CLIENT" "$CALLBACK" "$@")
if [ -z "$ID" ]; then
  code=$(api -o /dev/null -w '%{http_code}' -X POST --data "$BODY" "$KC/admin/realms/brandstore/clients")
  [ "$code" = 201 ] || { echo "Keycloak refused to create $CLIENT (HTTP $code)"; exit 1; }
  ID=$(api "$KC/admin/realms/brandstore/clients?clientId=$CLIENT" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s)[0]?.id||''))")
  echo "Created."
else
  # PUT doesn't replace protocol mappers / client scopes: only the addresses + flags change on an existing client
  code=$(api -o /dev/null -w '%{http_code}' -X PUT --data "$BODY" "$KC/admin/realms/brandstore/clients/$ID")
  [ "$code" = 204 ] || { echo "Keycloak refused the change (HTTP $code)"; exit 1; }
  echo "Updated."
fi
show
