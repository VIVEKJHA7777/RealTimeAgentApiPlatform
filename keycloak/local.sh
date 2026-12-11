#!/bin/bash
# Keycloak on this Mac (Phase 9, task 9.1): the same PRODUCTION mode + Postgres as on Render, so what we
# measure here (start-up, memory) is what Render will see. No Docker needed: Keycloak 26.8.2 + Java 25 live in
# keycloak/local/ (git-ignored, downloaded once, checksums verified).
#
#   bash keycloak/local.sh secrets   # create keycloak/.env.local once (random passwords + client secret; git-ignored)
#   bash keycloak/local.sh db        # create the role + database keycloak_dev in the local Postgres (once)
#   bash keycloak/local.sh build     # Keycloak's optimized build for Postgres (after changing build options)
#   bash keycloak/local.sh start     # start in the background: http://localhost:8180 (health: /health/ready)
#   bash keycloak/local.sh stop      # stop it (only the Keycloak this script started: its pid file)
#   bash keycloak/local.sh reset     # stop + drop keycloak_dev + db + start: re-imports realm-brandstore.json
#   bash keycloak/local.sh status    # up or not, and its memory (RSS) now
# Memory: HEAP_MB caps the Java heap, META_MB its class space (metaspace); Render's free instance has 512 MB in total.
set -e
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LOCAL="$HERE/local"
KC="$LOCAL/keycloak"
export JAVA_HOME="$LOCAL/jdk25/Contents/Home"
ENV_FILE="$HERE/.env.local"
PID_FILE="$LOCAL/keycloak.pid"
LOG="$LOCAL/keycloak.log"
PORT=8180
MGMT_PORT=9180
HEAP_MB="${HEAP_MB:-256}"
META_MB="${META_MB:-256}"
GC="${GC:-g1}"   # g1 (Keycloak's default) or serial (less memory; fine on Render's 0.1 CPU)

need() { [ -x "$JAVA_HOME/bin/java" ] && [ -x "$KC/bin/kc.sh" ] || { echo "Keycloak / Java 25 not in $LOCAL (see keycloak/README.md: download step)"; exit 1; }; }
load_env() { [ -f "$ENV_FILE" ] || { echo "No $ENV_FILE: run 'bash keycloak/local.sh secrets' first"; exit 1; }; set -a; . "$ENV_FILE"; set +a; }
pid() { [ -f "$PID_FILE" ] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null && cat "$PID_FILE"; }
rand() { openssl rand -base64 48 | tr -dc 'A-Za-z0-9' | cut -c1-"$1"; }

case "${1:-}" in
  secrets)
    if [ -f "$ENV_FILE" ]; then echo "$ENV_FILE exists: keeping it (delete it to make new secrets)"; exit 0; fi
    umask 077
    cat > "$ENV_FILE" <<EOF
# Keycloak secrets for THIS Mac (git-ignored). Render gets its own, set in its dashboard.
KC_BOOTSTRAP_ADMIN_USERNAME=admin
KC_BOOTSTRAP_ADMIN_PASSWORD=$(rand 24)
KC_DB_USERNAME=keycloak
KC_DB_PASSWORD=$(rand 24)
# the realm file reads these (placeholders \${...})
KC_BROKER_SECRET=$(rand 40)
KC_PW_ANITA=$(rand 16)
KC_PW_RAHUL=$(rand 16)
KC_PW_MEERA=$(rand 16)
KC_PW_JIVOX_TEST=$(rand 16)
# the broker's callback(s): Jivox's for the BrandStore app + one for our tests (comma-free, see the realm file)
KC_REDIRECT_JIVOX=https://auth-broker.qa-auto5.jivox.com/oauth/callback/jivox-303ff
KC_REDIRECT_TEST=http://127.0.0.1:8199/oauth/test-callback
# token lifetimes in seconds (short for testing; Render sets its own)
KC_ACCESS_TOKEN_LIFESPAN=120
KC_SSO_IDLE=1800
KC_SSO_MAX=36000
EOF
    echo "Created $ENV_FILE (mode 600). Values are never printed."
    ;;
  db)
    load_env
    psql -d postgres -v ON_ERROR_STOP=1 -q <<EOF
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '$KC_DB_USERNAME') THEN
    CREATE ROLE $KC_DB_USERNAME LOGIN PASSWORD '$KC_DB_PASSWORD';
  ELSE
    ALTER ROLE $KC_DB_USERNAME PASSWORD '$KC_DB_PASSWORD';
  END IF;
END \$\$;
EOF
    psql -d postgres -qtAc "SELECT 1 FROM pg_database WHERE datname = 'keycloak_dev'" | grep -q 1 \
      || psql -d postgres -qc "CREATE DATABASE keycloak_dev OWNER $KC_DB_USERNAME"
    echo "Role $KC_DB_USERNAME + database keycloak_dev ready"
    ;;
  build)
    need
    # build-time options (baked into the optimized server, exactly like keycloak/Dockerfile; health on the main port)
    "$KC/bin/kc.sh" build --db=postgres --health-enabled=true --metrics-enabled=false --cache=local --http-management-health-enabled=false
    ;;
  start)
    need; load_env
    if [ -n "$(pid)" ]; then echo "Already running (pid $(pid))"; exit 0; fi
    mkdir -p "$KC/data/import"
    cp "$HERE/realm-brandstore.json" "$KC/data/import/realm-brandstore.json"
    # Heap cap for Render's 512 MB: a fixed max heap + small metaspace / thread stacks (kc.sh picks the GC).
    export JAVA_OPTS_KC_HEAP="-Xms64m -Xmx${HEAP_MB}m -XX:MaxMetaspaceSize=${META_MB}m -XX:ReservedCodeCacheSize=48m -Xss512k"
    if [ "$GC" = serial ]; then
      # kc.sh's own default JAVA_OPTS with G1 swapped for Serial (setting JAVA_OPTS replaces kc.sh's defaults)
      export JAVA_OPTS="-Dfile.encoding=UTF-8 -Dsun.stdout.encoding=UTF-8 -Dsun.err.encoding=UTF-8 -Dstdout.encoding=UTF-8 -Dstderr.encoding=UTF-8 -XX:+ExitOnOutOfMemoryError -Djava.security.egd=file:/dev/urandom -XX:+UseSerialGC -Djdk.tls.rejectClientInitiatedRenegotiation=true $JAVA_OPTS_KC_HEAP"
    fi
    KC_DB_URL="jdbc:postgresql://localhost:5432/keycloak_dev" \
    nohup "$KC/bin/kc.sh" start --optimized --import-realm \
      --http-enabled=true --http-port=$PORT --http-management-port=$MGMT_PORT \
      --hostname=http://localhost:$PORT --proxy-headers=xforwarded \
      > "$LOG" 2>&1 &
    echo $! > "$PID_FILE"
    printf 'Starting Keycloak (pid %s, heap ≤ %s MB, metaspace ≤ %s MB, %s GC)' "$(cat "$PID_FILE")" "$HEAP_MB" "$META_MB" "$GC"
    START=$(date +%s)
    until curl -sf -o /dev/null --max-time 2 "http://localhost:$PORT/health/ready"; do  # -f: only a 200 (UP) counts
      sleep 1; printf '.'
      [ -n "$(pid)" ] || { echo; echo "Keycloak stopped while starting: see $LOG"; tail -20 "$LOG"; exit 1; }
      [ $(( $(date +%s) - START )) -lt 240 ] || { echo; echo "Not ready after 240 s: see $LOG"; exit 1; }
    done
    echo " ready in $(( $(date +%s) - START )) s"
    ;;
  stop)
    p="$(pid)" || true
    if [ -z "$p" ]; then echo "Not running"; rm -f "$PID_FILE"; exit 0; fi
    # kc.sh runs java as a child: stop the java process(es) under it, then kc.sh
    pkill -TERM -P "$p" 2>/dev/null || true; kill -TERM "$p" 2>/dev/null || true
    for i in $(seq 1 30); do kill -0 "$p" 2>/dev/null || break; sleep 1; done
    rm -f "$PID_FILE"; echo "Stopped"
    ;;
  reset)
    bash "$0" stop
    load_env
    psql -d postgres -qc "DROP DATABASE IF EXISTS keycloak_dev"
    bash "$0" db
    bash "$0" start
    ;;
  status)
    p="$(pid)" || true
    if [ -z "$p" ]; then echo "Not running"; exit 1; fi
    javapid=$(pgrep -P "$p" java || echo "$p")
    rss_kb=$(ps -o rss= -p "$javapid" | tr -d ' ')
    echo "Running: pid $p (java $javapid) · memory (RSS) $((rss_kb / 1024)) MB · $(curl -s --max-time 2 http://localhost:$PORT/health/ready | tr -d '\n')"
    ;;
  *)
    sed -n '2,15p' "$0"; exit 2 ;;
esac
