#!/bin/bash
# Task 9.0: the safety net. Runs EVERY test suite in this folder, one after the other, plus the type-checks
# and the frontend production build, and prints one table (suite · passed · failed · seconds · status).
# Phase 9 rule: a task is done only when this matches the baseline (docs/test-results/baseline-9.0.tsv).
#
# Usage (backend running with `npm run dev`), from the project folder:
#   bash docs/test-scripts/run-all.sh                      # everything safe, the big 5-lakh-row suites skipped
#   bash docs/test-scripts/run-all.sh --big                # + the 5-lakh-row suites (creates the /tmp CSVs first)
#   bash docs/test-scripts/run-all.sh --slow               # + the slow waits (7.4's 30 s sweeper, 6.4's 60 s timeout)
#   bash docs/test-scripts/run-all.sh --only 'phase-07'    # only suites whose file name contains this text
#   bash docs/test-scripts/run-all.sh --compare docs/test-results/baseline-9.0.tsv   # show what changed
#   bash docs/test-scripts/run-all.sh --save docs/test-results/baseline-9.0.tsv      # also keep the results there
# Settings (env): API (default localhost:4000/api) · DB_URL (default the dev database) · LOG_FILE (default the
# backend log in /private/tmp if it exists: suites then also check that no secret reaches the logs).
# For the user's copy: DB_URL="$(grep -o 'postgresql://[^"]*' backend/.env)" API=localhost:4001/api LOG_FILE=…
#
# Never run here (say why in the table):
#   1.4  stops and restarts PostgreSQL and deletes ALL users        → run it by hand only
#   1.5  deletes ALL users of its database                           → only with ALLOW_DELETE_ALL_USERS=1
#   6.0  needs a PRODUCTION server (BASE=…)                          → only when BASE is set
#   9.1  need the local Keycloak running (bash keycloak/local.sh start); the memory one also --big
# Not suites (helpers): the fake Jivox servers, phase-06-mcp-call.mjs, the read-only discovery scripts.
# Each suite runs in its own process group with a time limit; on timeout only THAT group is stopped.

PROJECT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPTS="$PROJECT/docs/test-scripts"
export API="${API:-localhost:4000/api}"
export DB_URL="${DB_URL:-postgresql://api_platform:api_platform_dev_pw@localhost:5432/api_platform_dev}"
DEFAULT_LOG=/private/tmp/api-platform-backend.log
if [ -z "${LOG_FILE+x}" ] && [ -f "$DEFAULT_LOG" ]; then export LOG_FILE="$DEFAULT_LOG"; fi

BIG=""; SLOW=""; ONLY=""; COMPARE=""; SAVE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --big) BIG=1 ;;
    --slow) SLOW=1 ;;
    --only) ONLY="$2"; shift ;;
    --compare) COMPARE="$2"; shift ;;
    --save) SAVE="$2"; shift ;;
    *) echo "Unknown option: $1"; exit 2 ;;
  esac
  shift
done

curl -s -o /dev/null --max-time 3 "http://${API%/api}/api/health" 2>/dev/null || curl -s -o /dev/null --max-time 3 "${API%/api}/api/health" \
  || { echo "Backend not reachable at $API (start it with: cd backend && npm run dev)"; exit 1; }

# Node scripts use the address with its scheme (fetch refuses "localhost:4000/api"); bash suites take both.
API_URL="$API"; [[ "$API_URL" == http* ]] || API_URL="http://$API_URL"
T=$(mktemp -d)
RESULTS="$T/results.tsv"
printf 'suite\tpassed\tfailed\tseconds\tstatus\n' > "$RESULTS"
START_ALL=$(date +%s)

# ── The big CSVs (only with --big; /tmp is wiped on restart) ──
if [ -n "$BIG" ]; then
  GEN="$PROJECT/docs/test-data/generate-big-csv.py"
  make() { [ -s "$2" ] || { echo "· creating $2"; python3 "$GEN" "$1" "$2" "${@:3}" > /dev/null; }; }
  make 500000 /tmp/products-500k.csv
  make 1100000 /tmp/products-1.1m.csv
  make 500000 /tmp/products-500k-bad-row-400k.csv --bad-row 400001
  make 500000 /tmp/products-500k-duplicate.csv --duplicate-at 300001
  [ -s /tmp/products-500k-eur.csv ] || sed 's/,USD,/,EUR,/' /tmp/products-500k.csv > /tmp/products-500k-eur.csv
  [ -s /tmp/too-big.csv ] || python3 -c "f=open('/tmp/too-big.csv','w');f.write('sku,blob\n');[f.write('X,'+'a'*1000+'\n') for _ in range(215000)]"
fi

record() { printf '%s\t%s\t%s\t%s\t%s\n' "$1" "$2" "$3" "$4" "$5" >> "$RESULTS"; }

# run NAME SECONDS DIR COMMAND… → runs it with a time limit, reads "N passed, M failed" from its output
run() {
  local name="$1" limit="$2" dir="$3"; shift 3
  local out="$T/$name.out" start=$(date +%s)
  printf '%-58s' "$name"
  # its own process group (perl setpgrp, no job control → no bash warnings), so a timeout stops only it
  ( cd "$dir" && exec perl -e 'setpgrp(0, 0); exec @ARGV or die "cannot run: $!"' -- "$@" ) > "$out" 2>&1 &
  local pid=$! waited=0 status
  while kill -0 "$pid" 2>/dev/null; do
    sleep 1; waited=$((waited + 1))
    if [ "$waited" -ge "$limit" ]; then
      kill -TERM -- "-$pid" 2>/dev/null; sleep 2; kill -KILL -- "-$pid" 2>/dev/null
      break
    fi
  done
  wait "$pid" 2>/dev/null; local code=$?
  local secs=$(( $(date +%s) - start ))
  local line=$(grep -Eo '[0-9]+ passed, [0-9]+ failed' "$out" | tail -1)
  local passed=$(echo "$line" | awk '{print $1}') failed=$(echo "$line" | awk '{print $3}')
  if [ "$waited" -ge "$limit" ]; then status="TIMEOUT after ${limit}s"
  elif [ -z "$line" ]; then status="NO RESULT (exit $code)"
  elif [ "$failed" != "0" ]; then status="FAILED"
  else status="ok"; fi
  record "$name" "${passed:--}" "${failed:--}" "$secs" "$status"
  printf '%6s %4s %5ss  %s\n' "${passed:--}" "${failed:--}" "$secs" "$status"
  [ "$status" = "ok" ] || cp "$out" "$T/FAILED-$name.out"
}

skip() { printf '%-58s %s\n' "$1" "skipped: $2"; record "$1" - - - "skipped: $2"; }

# ── Type-checks + the production build (a type error anywhere can break something unrelated) ──
check_cmd() { # NAME DIR COMMAND… → ok when the command exits 0
  local name="$1" dir="$2"; shift 2
  [ -n "$ONLY" ] && [[ "$name" != *"$ONLY"* ]] && return
  local start=$(date +%s) out="$T/$1.out"
  printf '%-58s' "$name"
  if ( cd "$dir" && "$@" ) > "$out" 2>&1; then
    record "$name" 1 0 $(( $(date +%s) - start )) ok; printf '%6s %4s %5ss  ok\n' 1 0 $(( $(date +%s) - start ))
  else
    record "$name" 0 1 $(( $(date +%s) - start )) FAILED; printf '%6s %4s %5ss  FAILED\n' 0 1 $(( $(date +%s) - start )); cp "$out" "$T/FAILED-$name.out"
  fi
}
echo "Build checks"
check_cmd "backend: type-check" "$PROJECT/backend" npx tsc --noEmit -p .
check_cmd "frontend: type-check" "$PROJECT/frontend" npx tsc -b
check_cmd "frontend: production build" "$PROJECT/frontend" npx vite build --outDir "$T/dist" --emptyOutDir

# ── The suites, in file order ──
echo "Suites (passed · failed · time · status)"
for path in "$SCRIPTS"/*; do
  f=$(basename "$path")
  # helpers, not suites (exact names: "fake" alone would also skip 6.2-fake-writes.sh, a real suite)
  case "$f" in run-all.sh|phase-05-fake-jivox-mcp.mjs|phase-06-fake-jivox-writes.mjs|phase-06-mcp-call.mjs|*-discovery.mjs) continue ;; esac
  [ -n "$ONLY" ] && [[ "$f" != *"$ONLY"* ]] && continue
  case "$f" in
    phase-01-task-1.4-*) skip "$f" "stops PostgreSQL and deletes ALL users: run it by hand"; continue ;;
    phase-01-task-1.5-*) [ -n "$ALLOW_DELETE_ALL_USERS" ] || { skip "$f" "deletes ALL users (ALLOW_DELETE_ALL_USERS=1)"; continue; } ;;
    phase-06-task-6.0-deploy.sh) [ -n "$BASE" ] || { skip "$f" "needs a production server (BASE=…)"; continue; } ;;
    phase-09-task-9.1-keycloak.sh|phase-09-task-9.1-memory.sh)
      curl -sf -o /dev/null --max-time 3 "${KC_URL:-http://localhost:8180}/realms/brandstore" || { skip "$f" "needs Keycloak (bash keycloak/local.sh start)"; continue; }
      [[ "$f" == *memory.sh ]] && [ -z "$BIG" ] && { skip "$f" "login load test (--big)"; continue; } ;;
    phase-02-task-2.2-*|phase-02-task-2.3-*|phase-02-task-2.4-*|phase-04-task-4.3-v1-big.sh|phase-04-task-4.8-load-and-races.mts)
      [ -n "$BIG" ] || { skip "$f" "5-lakh-row suite (--big)"; continue; } ;;
  esac
  case "$f" in
    *.sh)
      limit=600; [ -n "$BIG" ] && limit=1800
      envs=()
      [[ "$f" == phase-05-task-5.6-* ]] && [ -z "$BIG" ] && envs+=(SKIP_BIG=1)
      [[ "$f" == phase-07-task-7.4-* ]] && [ -z "$SLOW" ] && envs+=(SKIP_SWEEP=1)
      [[ "$f" == phase-06-task-6.4-endpoints.sh ]] && [ -n "$SLOW" ] && envs+=(SLOW=1)
      [[ "$f" == phase-09-task-9.1-keycloak.sh ]] && [ -n "$SLOW" ] && envs+=(SLOW=1)
      run "$f" "$limit" "$PROJECT" env "${envs[@]}" bash "$path" ;;
    *.mts|*.ts)
      # where it runs from: the header says "cd frontend" or "cd backend" (backend when unsure)
      dir="$PROJECT/backend"; head -8 "$path" | grep -q 'cd frontend' && dir="$PROJECT/frontend"
      run "$f" 900 "$dir" env API="$API_URL" npx tsx "$path" ;;
  esac
done

TOTAL=$(( $(date +%s) - START_ALL ))
PASSED=$(awk -F'\t' 'NR>1 && $2 ~ /^[0-9]+$/ {s+=$2} END {print s+0}' "$RESULTS")
FAILED=$(awk -F'\t' 'NR>1 && $3 ~ /^[0-9]+$/ {s+=$3} END {print s+0}' "$RESULTS")
BAD=$(awk -F'\t' 'NR>1 && $5 != "ok" && $5 !~ /^skipped/' "$RESULTS" | wc -l | tr -d ' ')
echo
echo "TOTAL: $PASSED checks passed, $FAILED failed · $BAD suite(s) not ok · $((TOTAL / 60)) min $((TOTAL % 60)) s"
if [ "$BAD" != "0" ]; then echo "Output of the suites that weren't ok: $T/FAILED-*.out"; fi

if [ -n "$SAVE" ]; then mkdir -p "$(dirname "$SAVE")"; cp "$RESULTS" "$SAVE"; echo "Saved: $SAVE"; fi

# ── Compare with a baseline: any suite whose passed / failed / status differs (time is ignored) ──
if [ -n "$COMPARE" ]; then
  echo
  echo "Compared with $COMPARE:"
  awk -F'\t' -v only="$ONLY" 'NR==FNR { if (FNR>1) base[$1]=$2"\t"$3"\t"$5; next }
              FNR>1 { now=$2"\t"$3"\t"$5; seen[$1]=1
                      if (!($1 in base)) print "  NEW      " $1 ": " $2 " passed, " $3 " failed (" $5 ")";
                      else if (base[$1] != now) { split(base[$1], b, "\t"); print "  CHANGED  " $1 ": was " b[1] "/" b[2] " (" b[3] "), now " $2 "/" $3 " (" $5 ")" } }
              END { if (only == "") for (s in base) if (!(s in seen)) print "  MISSING  " s " (in the baseline, not run now)" }' "$COMPARE" "$RESULTS" > "$T/diff.txt"
  # suites added after the baseline (NEW) don't count as a change: every OLD suite must be the same
  if grep -qvE '^  NEW ' "$T/diff.txt"; then cat "$T/diff.txt"
  else echo "  same as the baseline"; grep -E '^  NEW ' "$T/diff.txt" | sed 's/^  NEW /  + new  /'; fi
fi
[ "$BAD" = "0" ]
