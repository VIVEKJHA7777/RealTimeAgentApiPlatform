#!/bin/bash
# Whitelist Jivox callback URLs on the brandstore-broker client (Keycloak's "Valid redirect URIs").
# Each Jivox BrandStore app has its own callback: https://auth-broker.<env>.jivox.com/oauth/callback/<app-id>
# (Jivox Studio → Require User Login → "Callback URL for whitelisting"). The realm file is imported only on the
# FIRST start, so later apps are added here, through Keycloak's admin API, as the bootstrap admin.
#
#   bash keycloak/redirects.sh list                      # the Mac's Keycloak (keycloak/.env.local)
#   bash keycloak/redirects.sh add    https://auth-broker.qa-auto5.jivox.com/oauth/callback/<app-id>
#   bash keycloak/redirects.sh remove https://…
#   bash keycloak/redirects.sh allow-env qa-auto5 qa3 prod   # EVERY app of those Jivox environments, now and later:
#        https://auth-broker.qa-auto5.jivox.com/oauth/callback/*   (only Jivox's broker; tokens still need our
#        client secret + PKCE, so another app can't use a code it receives). Undo: remove-env qa-auto5
#   RENDER=1 bash keycloak/redirects.sh list             # Render's Keycloak (keycloak/.env.render, KC_HOSTNAME)
# Prints only URLs (not secrets). The admin token lives in memory for this run only.
set -e
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ -n "$RENDER" ]; then ENV_FILE="$HERE/.env.render"; else ENV_FILE="$HERE/.env.local"; fi
[ -f "$ENV_FILE" ] || { echo "No $ENV_FILE"; exit 1; }
set -a; . "$ENV_FILE"; set +a
if [ -n "$RENDER" ]; then KC="${KC_URL:-$KC_HOSTNAME}"; else KC="${KC_URL:-http://localhost:8180}"; fi
[ -n "$KC" ] || { echo "No Keycloak address (KC_HOSTNAME in $ENV_FILE)"; exit 1; }
CLIENT=brandstore-broker

TOKEN=$(curl -s --max-time 90 -X POST "$KC/realms/master/protocol/openid-connect/token" \
  -d grant_type=password -d client_id=admin-cli \
  --data-urlencode "username=$KC_BOOTSTRAP_ADMIN_USERNAME" --data-urlencode "password=$KC_BOOTSTRAP_ADMIN_PASSWORD" \
  | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{console.log(JSON.parse(s).access_token||'')}catch{console.log('')}})")
[ -n "$TOKEN" ] || { echo "Admin login to $KC failed (is it up? right env file?)"; exit 1; }
api() { curl -s --max-time 60 -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' "$@"; }
ID=$(api "$KC/admin/realms/brandstore/clients?clientId=$CLIENT" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s)[0]?.id||''))")
[ -n "$ID" ] || { echo "Client $CLIENT not found in realm brandstore"; exit 1; }
# the client's settings include its secret: a private temp file, removed on exit
umask 077; TMP=$(mktemp); trap 'rm -f "$TMP"' EXIT
api "$KC/admin/realms/brandstore/clients/$ID" > "$TMP"
list() { node -e "const c=JSON.parse(require('fs').readFileSync(process.argv[1]));c.redirectUris.forEach(u=>console.log('  '+u))" "$TMP"; }

# allow-env / remove-env <env> [<env> …] = add / remove one pattern per Jivox environment
#   qa-auto5 → https://auth-broker.qa-auto5.jivox.com/oauth/callback/*   ·   prod → https://auth-broker.jivox.com/…/*
#   (prod's host is the qa pattern without the prefix: check it against a production app's callback first)
if [ "${1:-}" = allow-env ] || [ "${1:-}" = remove-env ]; then
  op=$([ "$1" = allow-env ] && echo add || echo remove); shift
  [ $# -gt 0 ] || { echo "Give one or more Jivox environments, e.g. qa-auto5 qa3 qa2 qa1 prod"; exit 1; }
  for e in "$@"; do [[ "$e" =~ ^[a-z0-9-]{2,20}$ ]] || { echo "Not an environment name: '$e' (e.g. qa-auto5, qa3, prod)"; exit 1; }; done
  for e in "$@"; do
    if [ "$e" = prod ]; then host=auth-broker.jivox.com; else host="auth-broker.$e.jivox.com"; fi
    r=$(bash "$0" "$op" "https://$host/oauth/callback/*" WILDCARD_OK 2>&1 | sed '1!d; s/\. Allowed callbacks.*$//')
    echo "  $e ($host): $r"
  done
  bash "$0" list; exit 0
fi
case "${1:-}" in
  list) echo "Allowed callbacks on $KC ($CLIENT):"; list ;;
  add|remove)
    U="${2:-}"
    # an exact https URL (no wildcard: Keycloak would then accept any page under it)
    [ "${3:-}" = WILDCARD_OK ] || [[ "$U" =~ ^https://[a-z0-9.-]+(:[0-9]+)?/[A-Za-z0-9._~/-]+$ ]] || [[ "$U" =~ ^http://127\.0\.0\.1:[0-9]+/[A-Za-z0-9._~/-]+$ ]] \
      || { echo "Give one exact callback URL, e.g. https://auth-broker.qa-auto5.jivox.com/oauth/callback/<app-id> (no *)"; exit 1; }
    node -e "
      const fs=require('fs'),[f,op,u]=process.argv.slice(1);const c=JSON.parse(fs.readFileSync(f));
      const has=c.redirectUris.includes(u);
      if(op==='add'&&has){console.log('already allowed');process.exit(3)}
      if(op==='remove'&&!has){console.log('not in the list');process.exit(3)}
      c.redirectUris=op==='add'?[...c.redirectUris,u]:c.redirectUris.filter(x=>x!==u);
      fs.writeFileSync(f,JSON.stringify(c))" "$TMP" "$1" "$U" || { [ $? = 3 ] && { list; exit 0; }; exit 1; }
    code=$(api -o /dev/null -w '%{http_code}' -X PUT --data @"$TMP" "$KC/admin/realms/brandstore/clients/$ID")
    [ "$code" = 204 ] || { echo "Keycloak refused the change (HTTP $code)"; exit 1; }
    api "$KC/admin/realms/brandstore/clients/$ID" > "$TMP"
    [ "$1" = add ] && echo "Added. Allowed callbacks on $KC now:" || echo "Removed. Allowed callbacks on $KC now:"; list ;;
  *) sed -n '2,15p' "$0"; exit 2 ;;
esac
