#!/bin/bash
# Task 9.1b: the environment variables for Keycloak on Render, kept in keycloak/.env.render (git-ignored,
# mode 600). Values are NEVER printed: Render gets them through the clipboard ("Add from .env").
#
#   bash keycloak/render-env.sh init     # new random secrets + asks the service address and the Neon connection (hidden)
#   bash keycloak/render-env.sh neon clipboard   # take the Neon connection from the clipboard (Neon → Copy snippet), then empty it
#   bash keycloak/render-env.sh neon     # or paste it at a hidden prompt
#   bash keycloak/render-env.sh url https://<service>.onrender.com     # the address Render gave the service
#   bash keycloak/render-env.sh check    # which variables are set (names only), Neon reachable, Render reachable
#   bash keycloak/render-env.sh clip     # copy all variables to the clipboard for Render → Environment → Add from .env
#   bash keycloak/render-env.sh clip-one KC_BROKER_SECRET   # one value (e.g. the client secret for Jivox Studio)
#   bash keycloak/render-env.sh unclip   # empty the clipboard afterwards
set -e
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
F="${KC_RENDER_ENV:-$HERE/.env.render}"
rand() { openssl rand -base64 48 | tr -dc 'A-Za-z0-9' | cut -c1-"$1"; }
# set NAME VALUE: replace (or add) one line, file stays 600
put() { umask 077; touch "$F"; grep -v "^$1=" "$F" > "$F.tmp" || true; printf '%s=%s\n' "$1" "$2" >> "$F.tmp"; mv "$F.tmp" "$F"; chmod 600 "$F"; }
get() { grep "^$1=" "$F" 2>/dev/null | head -1 | cut -d= -f2-; }

neon() {
  echo "Neon → Keycloak's project → Connect → Connection pooling OFF (the DIRECT address, no '-pooler')."
  if [ "$1" = clipboard ]; then
    NEON="$(pbpaste)"; printf '' | pbcopy
    echo "Read the connection string from the clipboard ($(printf %s "$NEON" | wc -c | tr -d ' ') characters) and emptied the clipboard."
  else
    printf 'Paste the postgresql://… connection string, then press Enter (hidden: nothing shows while you paste): '; read -rs NEON; echo
  fi
  RAW="$NEON"
  # keep only the postgresql://… part (a snippet may wrap it in quotes or psql '…'; pasting may add escape codes)
  NEON="$(printf %s "$NEON" | tr -d '\r' | perl -0pe 's/\n\s*//g' | sed $'s/\x1b\\[[0-9;]*~//g' | grep -oE "postgres(ql)?://[^'\"[:space:]]+" | head -1)"
  # postgresql://user:pass@host[:port]/db?… → JDBC URL + user + password (no value is printed)
  local out; out=$(NEON="$NEON" node -e '
    let u; try { u = new URL(process.env.NEON.trim().replace(/^postgres(ql)?:/, "http:")); } catch { console.log("BAD"); process.exit(); }  // never echo the input
    if (!u.hostname || !u.username || !u.password || u.pathname.length < 2) { console.log("BAD"); process.exit(); }
    const db = decodeURIComponent(u.pathname.slice(1));
    console.log([`jdbc:postgresql://${u.hostname}:${u.port || 5432}/${db}?sslmode=require`,
      decodeURIComponent(u.username), decodeURIComponent(u.password), db, u.hostname.includes("-pooler") ? "pooler" : "direct"].join("\t"));') || out=BAD
  unset NEON
  if [ "$out" = BAD ]; then
    # say WHICH part is missing, never the text itself
    RAW="$RAW" node -e '
      const r = process.env.RAW, y = b => b ? "yes" : "NO";
      console.log("That does not look like postgresql://user:password@host/database: nothing saved. What it has:");
      console.log("  starts with postgresql://   " + y(/^\s*(psql\s+)?["\x27]?postgres(ql)?:\/\//.test(r)));
      console.log("  user:password@              " + y(/:\/\/[^:@\/\s]+:[^@\s]+@/.test(r)));
      console.log("  a neon.tech host            " + y(/@[^\/\s]*neon\.tech/.test(r)));
      console.log("  /database after the host    " + y(/neon\.tech(:\d+)?\/[A-Za-z0-9_]+/.test(r)));
      console.log("  password still masked (***) " + (/:\*{3,}@/.test(r) ? "YES: click Show password in Neon first" : "no"));
      console.log("  line breaks inside          " + ((r.trim().match(/\n/g) || []).length));'
    unset RAW; exit 1
  fi
  unset RAW
  IFS=$'\t' read -r jdbc user pass db kind <<< "$out"
  [ "$kind" = direct ] || echo "  ! that is the '-pooler' address: Keycloak needs the DIRECT one (prepared statements). Saved anyway: turn pooling OFF in Neon, Copy snippet, then: bash keycloak/render-env.sh neon clipboard"
  [ "$db" = keycloak ] || echo "  · database '$db': fine if this Neon project is used ONLY by Keycloak (never the app's database)."
  put KC_DB_URL "$jdbc"; put KC_DB_USERNAME "$user"; put KC_DB_PASSWORD "$pass"
  echo "Saved the Neon connection (database '$db', $kind address)."
}

case "${1:-}" in
  init)
    if [ -f "$F" ]; then echo "$F exists: keeping its secrets (use 'neon' / 'url' to change those parts)"; exit 0; fi
    put KC_BOOTSTRAP_ADMIN_USERNAME admin
    put KC_BOOTSTRAP_ADMIN_PASSWORD "$(rand 24)"
    put KC_BROKER_SECRET "$(rand 40)"
    put KC_PW_ANITA "$(rand 16)"; put KC_PW_RAHUL "$(rand 16)"; put KC_PW_MEERA "$(rand 16)"; put KC_PW_JIVOX_TEST "$(rand 16)"
    put KC_REDIRECT_JIVOX "$(grep '^KC_REDIRECT_JIVOX=' "$HERE/.env.local" 2>/dev/null | cut -d= -f2- || true)"
    put KC_REDIRECT_TEST "http://127.0.0.1:8199/oauth/test-callback"
    put KC_ACCESS_TOKEN_LIFESPAN 300; put KC_SSO_IDLE 1800; put KC_SSO_MAX 36000
    echo "Created $F (mode 600) with new random secrets (different from the Mac's). Values are never printed."
    printf 'The Render service address, e.g. https://brandstore-keycloak.onrender.com (Enter to set later): '; read -r U
    [ -z "$U" ] || bash "$0" url "$U"
    neon
    ;;
  neon) [ -f "$F" ] || { echo "Run init first"; exit 1; }; neon "${2:-}" ;;
  url)
    [[ "${2:-}" =~ ^https://[a-z0-9.-]+$ ]] || { echo "Give the address like https://<service>.onrender.com (no path, no slash at the end)"; exit 1; }
    put KC_HOSTNAME "$2"; echo "KC_HOSTNAME = $2"   # not a secret
    ;;
  check)
    [ -f "$F" ] || { echo "No $F (bash keycloak/render-env.sh init)"; exit 1; }
    echo "File: $F ($(stat -f %Lp "$F"), git-ignored: $(git -C "$HERE" check-ignore -q "$F" && echo yes || echo NO))"
    for n in KC_HOSTNAME KC_DB_URL KC_DB_USERNAME KC_DB_PASSWORD KC_BOOTSTRAP_ADMIN_USERNAME KC_BOOTSTRAP_ADMIN_PASSWORD KC_BROKER_SECRET \
             KC_PW_ANITA KC_PW_RAHUL KC_PW_MEERA KC_PW_JIVOX_TEST KC_REDIRECT_JIVOX KC_REDIRECT_TEST KC_ACCESS_TOKEN_LIFESPAN KC_SSO_IDLE KC_SSO_MAX; do
      v="$(get $n)"; printf '  %-28s %s\n' "$n" "$([ -n "$v" ] && echo set || echo EMPTY)"
    done
    echo "  (KC_HOSTNAME = $(get KC_HOSTNAME), KC_REDIRECT_JIVOX = $(get KC_REDIRECT_JIVOX): not secrets)"
    url="$(get KC_DB_URL)"
    if [ -n "$url" ]; then
      host=$(echo "$url" | sed -E 's#jdbc:postgresql://([^:/]+).*#\1#'); port=$(echo "$url" | sed -E 's#.*:([0-9]+)/.*#\1#'); db=$(echo "$url" | sed -E 's#.*/([^/?]+)\?.*#\1#')
      tables=$(PGPASSWORD="$(get KC_DB_PASSWORD)" PGCONNECT_TIMEOUT=15 psql "host=$host port=$port dbname=$db user=$(get KC_DB_USERNAME) sslmode=require" -qtAc \
        "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'" 2>/dev/null </dev/null) && echo "Neon: reachable, database '$db', $tables tables (0 before the first start; Keycloak makes ~90)" || echo "Neon: NOT reachable with these values"
    fi
    h="$(get KC_HOSTNAME)"
    [ -z "$h" ] || echo "Render: $h/health/ready → $(curl -s -o /dev/null -w '%{http_code}' --max-time 90 "$h/health/ready") (200 = up; first call may wake it, up to ~1 min)"
    ;;
  clip)
    [ -f "$F" ] || { echo "No $F"; exit 1; }
    missing=$(for n in KC_HOSTNAME KC_DB_URL KC_DB_USERNAME KC_DB_PASSWORD KC_BROKER_SECRET KC_REDIRECT_JIVOX; do [ -n "$(get $n)" ] || echo $n; done | paste -sd' ' -)
    [ -z "$missing" ] || { echo "Still empty: $missing: set them first"; exit 1; }
    grep -E '^KC_[A-Z_]+=' "$F" | pbcopy
    echo "Copied $(grep -cE '^KC_[A-Z_]+=' "$F") variables to the clipboard (values not shown)."
    echo "Render → the service → Environment → Add from .env → paste → Add variables → Save. Then: bash keycloak/render-env.sh unclip"
    ;;
  clip-one)
    [[ "${2:-}" =~ ^KC_[A-Z_]+$ ]] && [ -n "$(get "$2")" ] || { echo "Usage: clip-one KC_NAME (a variable that is set)"; exit 1; }
    printf '%s' "$(get "$2")" | pbcopy; echo "Copied $2 (value not shown). Afterwards: bash keycloak/render-env.sh unclip" ;;
  unclip) printf '' | pbcopy; echo "Clipboard emptied" ;;
  *) sed -n '2,12p' "$0"; exit 2 ;;
esac
