#!/bin/bash
# Task 9.1 memory test (the go / no-go for Render's free 512 MB instance).
# Puts the local Keycloak (started by keycloak/local.sh, same production mode + heap cap as Render) under login
# load: WAVES waves of PARALLEL copies of the 9.1 flow test (each copy ≈ 12 full logins + refreshes + refusals),
# sampling the java process every second. Reports the peak memory (RSS and macOS "physical footprint"),
# the Java heap after the load, and whether every flow still passed.
# Before Render: start Keycloak with Render's caps: HEAP_MB=160 META_MB=192 bash keycloak/local.sh start
# Usage: bash docs/test-scripts/phase-09-task-9.1-memory.sh      WAVES=5 PARALLEL=8 LIMIT_MB=512 to change
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$SCRIPT_DIR/../.."
WAVES="${WAVES:-5}"; PARALLEL="${PARALLEL:-8}"; LIMIT_MB="${LIMIT_MB:-512}"
PID_FILE="$ROOT/keycloak/local/keycloak.pid"
[ -f "$PID_FILE" ] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null || { echo "Keycloak not running (bash keycloak/local.sh start)"; exit 1; }
JAVA_PID=$(pgrep -P "$(cat "$PID_FILE")" java || cat "$PID_FILE")
XMX=$(ps -o command= -p $JAVA_PID | grep -o -- '-Xmx[0-9]*[mMgG]' | tail -1)
JCMD="$ROOT/keycloak/local/jdk25/Contents/Home/bin/jcmd"
T=$(mktemp -d); trap 'kill $SAMPLER 2>/dev/null; rm -rf $T' EXIT
PASS=0; FAIL=0
check() { if [ "$2" == "$3" ]; then PASS=$((PASS+1)); echo "  ✔ $1"; else FAIL=$((FAIL+1)); echo "  ✘ $1  (expected: $2, got: $3)"; fi; }
rss() { ps -o rss= -p $JAVA_PID 2>/dev/null | tr -d ' ' | grep . || echo 0; }
footprint() { vmmap --summary $JAVA_PID 2>/dev/null | awk '/^Physical footprint:/ {v=$3; u=substr(v,length(v)); n=v+0; if(u=="G") n*=1024; if(u=="K") n/=1024; printf "%d", n}'; }

echo "Before: RSS $(( $(rss) / 1024 )) MB · footprint $(footprint) MB"
( while true; do echo "$(rss) $(footprint)" >> $T/samples; sleep 1; done ) & SAMPLER=$!
START=$(date +%s)
for w in $(seq 1 $WAVES); do
  for p in $(seq 1 $PARALLEL); do bash "$SCRIPT_DIR/phase-09-task-9.1-keycloak.sh" > $T/run-$w-$p.txt 2>&1 & done
  wait $(jobs -p | grep -v "^$SAMPLER$")
  echo "  wave $w/$WAVES done · RSS now $(( $(rss) / 1024 )) MB"
done
kill $SAMPLER 2>/dev/null
RUNS=$((WAVES * PARALLEL))
OK=$(grep -l 'RESULT: [0-9]* passed, 0 failed' $T/run-*.txt | wc -l | tr -d ' ')
PEAK_RSS=$(awk '{ if ($1>m) m=$1 } END { printf "%d", m/1024 }' $T/samples)
PEAK_FP=$(awk '{ if ($2>m) m=$2 } END { printf "%d", m }' $T/samples)
echo "Load: $RUNS flow runs (~$((RUNS * 12)) logins) in $(( $(date +%s) - START )) s"
echo "Peak: RSS $PEAK_RSS MB · physical footprint $PEAK_FP MB (limit $LIMIT_MB MB = Render free; headroom $((LIMIT_MB - PEAK_RSS)) MB)"
echo "Heap after load: $("$JCMD" $JAVA_PID GC.heap_info 2>/dev/null | grep -iE 'total|used' | head -2 | tr -s ' ' | paste -sd'|' -)"
check "every flow run passed under load" "$RUNS" "$OK"
# the 512 MB verdict only means something with Render's caps (keycloak/Dockerfile: -Xmx160m)
if [ "$XMX" = "-Xmx160m" ]; then check "peak RSS under $LIMIT_MB MB (Render's caps)" "yes" "$([ $PEAK_RSS -lt $LIMIT_MB ] && echo yes || echo no)"
else echo "  · memory verdict skipped: Keycloak runs with ${XMX:-no -Xmx}, not Render's -Xmx160m (HEAP_MB=160 META_MB=192 bash keycloak/local.sh start)"; fi
check "Keycloak still healthy after the load" "UP" "$(curl -s --max-time 3 ${KC_HEALTH_URL:-http://localhost:8180/health/ready} | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{console.log(JSON.parse(s).status)}catch{console.log('DOWN')}})")"
echo
echo "RESULT: $PASS passed, $FAIL failed"
