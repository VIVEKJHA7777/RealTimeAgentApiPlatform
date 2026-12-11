#!/bin/bash
# Task 9.0: the read-only discovery script (phase-09-task-9.0-discovery.mjs) against OUR FAKE Jivox MCP server
# (phase-05-fake-jivox-mcp.mjs, which answers with the October snapshot). Nothing here talks to Jivox.
#   1 a snapshot like October's is saved, "no change" reported · 2 the key is nowhere (files, output) ·
#   3 only read tools reached the server; a write tool is refused before sending · 4 wrong key / no key /
#   bad URL stop cleanly, nothing saved, no hang · 5 the offline compare finds each kind of change.
# Usage, from the project folder (no backend needed):  bash docs/test-scripts/phase-09-task-9.0-discovery.test.sh
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
D="$SCRIPT_DIR/phase-09-task-9.0-discovery.mjs"
OCT="$SCRIPT_DIR/../jivox/mcp-snapshot-2026-10-12"
FAKE_PORT="${FAKE_PORT:-4850}"
lsof -nP -iTCP:$FAKE_PORT -sTCP:LISTEN >/dev/null && { echo "Port $FAKE_PORT is busy: set FAKE_PORT"; exit 1; }
T=$(mktemp -d); PASS=0; FAIL=0
check() { if [ "$2" == "$3" ]; then PASS=$((PASS+1)); echo "  ✔ $1"; else FAIL=$((FAIL+1)); echo "  ✘ $1  (expected: $2, got: $3)"; fi; }
KEY="mcp-key-$(openssl rand -hex 16)"
node "$SCRIPT_DIR/phase-05-fake-jivox-mcp.mjs" $FAKE_PORT $T/fake.log "$KEY" > $T/fake.out 2>&1 & FAKE=$!
trap 'kill $FAKE 2>/dev/null; rm -rf $T' EXIT
for i in $(seq 1 50); do grep -q "fake MCP" $T/fake.out && break; sleep 0.1; done
URL="http://127.0.0.1:$FAKE_PORT/ok"
same() { node -e "const a=require(process.argv[1]),b=require(process.argv[2]);console.log(JSON.stringify(a)===JSON.stringify(b)?'same':'different')" "$1" "$2"; }

echo "1. A snapshot like October's"
JIVOX_MCP_KEY="$KEY" node "$D" "$URL" --out $T/snap < /dev/null > $T/run.out 2>&1; CODE=$?
check "runs (exit 0) and saves 4 JSON files + FINDINGS.md" "0 5" "$CODE $(/bin/ls $T/snap | wc -l | tr -d ' ')"
check "the four answers equal October's files exactly (same shapes, parsed right)" "same same same same" "$(for f in tools-list get_contract_spec get_canonical_schema list_contracts; do printf '%s ' $(same $T/snap/$f.json $OCT/$f.json); done | sed 's/ $//')"
check "FINDINGS: tools, spec, schema all \"no change\"" "3" "$(grep -c '^- no change$' $T/snap/FINDINGS.md)"
check "  the Phase 9 questions are answered from the spec's words (credential, test token)" "yes yes" "$(grep -q 'signed-in person' $T/snap/FINDINGS.md && echo yes || echo no) $(grep -q 'activate_contract args: version, test_user_token' $T/snap/FINDINGS.md && echo yes || echo no)"

echo "2. The key is nowhere"
check "not in any saved file, not in the output" "0 0" "$(grep -rlF -e "$KEY" $T/snap | wc -l | tr -d ' ') $(grep -cF -e "$KEY" $T/run.out)"

echo "3. Read-only"
check "the server saw only: initialize, notifications/initialized, tools/list + the 3 read tools" "initialize,notifications/initialized,tools/list,tools/call:get_contract_spec,tools/call:get_canonical_schema,tools/call:list_contracts" "$(node -e "console.log(require('fs').readFileSync(process.argv[1],'utf8').trim().split('\n').map(l=>JSON.parse(l)).map(e=>e.tool?e.method+':'+e.tool:e.method).join())" $T/fake.log)"
BEFORE=$(wc -l < $T/fake.log | tr -d ' ')
REFUSED=$(cd "$SCRIPT_DIR" && node -e "import('./phase-09-task-9.0-discovery.mjs').then(async m=>{const c=m.client(process.argv[1],process.argv[2]);for(const t of ['submit_contract','activate_contract','anything_else']){try{await c.rpc('tools/call',{name:t,arguments:{}});console.log('SENT '+t)}catch(e){console.log(e.message.startsWith('refused')?'refused':'other: '+e.message)}}})" "$URL" "$KEY" | tr '\n' ' ' | sed 's/ $//')
check "submit_contract / activate_contract / any other tool → refused before sending" "refused refused refused" "$REFUSED"
check "  and nothing new reached the server" "$BEFORE" "$(wc -l < $T/fake.log | tr -d ' ')"

echo "4. Stops cleanly"
JIVOX_MCP_KEY="wrong-$KEY" node "$D" "http://127.0.0.1:$FAKE_PORT/auth" --out $T/bad < /dev/null > $T/bad.out 2>&1; CODE=$?
check "wrong key → exit 1, says so, nothing saved, the key not echoed" "1 yes no 0" "$CODE $(grep -q 'wrong or missing key' $T/bad.out && echo yes || echo no) $( [ -d $T/bad ] && echo yes || echo no) $(grep -cF -e "$KEY" $T/bad.out)"
S=$(date +%s); env -u JIVOX_MCP_KEY node "$D" "$URL" --out $T/nokey < /dev/null > $T/nokey.out 2>&1; CODE=$?
check "no key and no terminal → exit 1 at once (no hang), explains how" "1 yes no" "$CODE $(grep -q 'it asks, hidden' $T/nokey.out && echo yes || echo no) $( [ $(( $(date +%s) - S )) -gt 5 ] && echo yes || echo no)"
node "$D" "not-a-url" < /dev/null > $T/url.out 2>&1; CODE=$?
check "a bad address → exit 1 with the usage" "1 yes" "$CODE $(grep -q 'Usage' $T/url.out && echo yes || echo no)"

echo "5. The offline compare finds each kind of change"
cp -R "$OCT" $T/new
node -e "
const fs=require('fs'),d=process.argv[1],r=f=>JSON.parse(fs.readFileSync(d+'/'+f)),w=(f,v)=>fs.writeFileSync(d+'/'+f,JSON.stringify(v));
const t=r('tools-list.json'); const a=t.tools.find(x=>x.name==='activate_contract'); delete a.inputSchema.properties.test_user_token;
const s=t.tools.find(x=>x.name==='submit_contract'); s.inputSchema.properties.use_test_login={type:'boolean'}; t.tools.push({name:'get_login_status',description:'Says whether a Test login token is stored.',inputSchema:{type:'object',properties:{}}}); w('tools-list.json',t);
const spec=r('get_contract_spec.json'); spec.rules.push('The broker refreshes an expired access token with its refresh token before calling.'); spec.spec_version='2'; w('get_contract_spec.json',spec);
const sc=r('get_canonical_schema.json'); sc.fields.find(f=>f.field_name==='current_price').login_powered=true; sc.fields.push({field_name:'member_price',type:'float',tier:'optional',description:'Login-based: the signed-in user\'s price'}); w('get_canonical_schema.json',sc);
" $T/new
node "$D" --compare-only "$OCT" $T/new > $T/cmp.out 2>&1
has() { grep -qF -e "$1" $T/cmp.out && echo yes || echo no; }
check "tools: a new tool, an arg added, an arg removed" "yes yes yes" "$(has 'NEW tool `get_login_status`') $(has '`submit_contract`: new args use_test_login') $(has '`activate_contract`: args removed test_user_token')"
check "spec: the added rule (rules is a list: rules[9]) + the changed version" "yes yes" "$(has '`rules[9]`') $(has '`spec_version`')"
check "schema: the new field + the changed field (login flag)" "yes yes" "$(has 'fields added: member_price') $(has '`current_price` changed')"
check "Phase 9 questions pick up the refresh rule + the login-based field" "yes yes" "$(has 'refreshes an expired access token') $(has 'member_price')"
check "compare of a snapshot with itself → no change in all three parts" "3" "$(node "$D" --compare-only "$OCT" "$OCT" | grep -c '^- no change$')"

kill $FAKE 2>/dev/null; wait $FAKE 2>/dev/null; trap - EXIT; rm -rf $T
echo
echo "RESULT: $PASS passed, $FAIL failed"
