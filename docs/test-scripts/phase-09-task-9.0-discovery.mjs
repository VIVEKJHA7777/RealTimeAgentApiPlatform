// Task 9.0: READ-ONLY discovery of a Jivox data MCP server for Phase 9 (user login), and what changed
// since the October snapshot (docs/jivox/mcp-snapshot-2026-10-12/). It answers, from Jivox's own words:
// how a `credential: user` contract is described, whether submit / activate still take a test token or
// rely on Studio's "Test login", which schema fields are login-powered, anything about refresh tokens.
//
// Safety:
//   - READ-ONLY: only initialize, tools/list and the tools in READ_ONLY below are ever sent. Any other tool
//     (submit_contract, activate_contract, …) is refused before a request is made.
//   - The access key: asked at a hidden prompt (or JIVOX_MCP_KEY); scrubbed from everything printed and
//     saved; never written to disk.
//
// Usage, from the project folder:
//   node docs/test-scripts/phase-09-task-9.0-discovery.mjs <mcp url>                 # asks for the key (hidden)
//   node docs/test-scripts/phase-09-task-9.0-discovery.mjs <mcp url> --out <dir>     # where to save (default below)
//   node docs/test-scripts/phase-09-task-9.0-discovery.mjs --compare-only <old dir> <new dir>   # offline diff only
// Saves: docs/jivox/mcp-snapshot-<YYYY-MM-DD>/ (tools-list, get_contract_spec, get_canonical_schema,
// list_contracts as JSON) + FINDINGS.md (what changed + the Phase 9 questions).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OCTOBER = resolve(HERE, '../jivox/mcp-snapshot-2026-10-12');
export const READ_ONLY = ['get_contract_spec', 'get_canonical_schema', 'list_contracts'];
const FILES = { 'tools-list': 'tools-list.json', get_contract_spec: 'get_contract_spec.json', get_canonical_schema: 'get_canonical_schema.json', list_contracts: 'list_contracts.json' };

// ── The key: env, else a hidden prompt (nothing echoed) ──
async function askKey() {
  if (process.env.JIVOX_MCP_KEY?.trim()) return process.env.JIVOX_MCP_KEY.trim();
  if (!process.stdin.isTTY) throw new Error('No key: run it in a terminal (it asks, hidden) or set JIVOX_MCP_KEY.');
  process.stdout.write('Access key (hidden, not saved): ');
  return new Promise((done) => {
    let key = '';
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', function onData(ch) {
      if (ch === '\r' || ch === '\n' || ch === '\u0004') {
        process.stdin.setRawMode(false);
        process.stdin.pause();
        process.stdin.off('data', onData);
        process.stdout.write('\n');
        done(key.trim());
      } else if (ch === '\u0003') {
        process.stdout.write('\n');
        process.exit(130);
      } else if (ch === '\u007f') key = key.slice(0, -1);
      else key += ch;
    });
  });
}

// ── MCP over streamable HTTP (JSON or SSE answers) ──
export function client(url, key) {
  let sessionId;
  let id = 0;
  async function rpc(method, params, notification = false) {
    if (method === 'tools/call' && !READ_ONLY.includes(params?.name)) {
      throw new Error(`refused: ${params?.name} is not a read-only tool (nothing was sent)`);
    }
    const body = notification ? { jsonrpc: '2.0', method, params } : { jsonrpc: '2.0', id: ++id, method, params };
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': '2025-06-18',
        ...(sessionId && { 'Mcp-Session-Id': sessionId }),
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
      redirect: 'manual',
    });
    const sid = res.headers.get('mcp-session-id');
    if (sid) sessionId = sid;
    const text = await res.text();
    if (notification) return null;
    if (res.status >= 300) throw new Error(`HTTP ${res.status} for ${method}${res.status === 401 ? ' (wrong or missing key)' : ''}`);
    const raw = res.headers.get('content-type')?.includes('text/event-stream')
      ? text.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('\n')
      : text;
    const parsed = JSON.parse(raw);
    if (parsed.error) throw new Error(`${method}: ${parsed.error.message ?? JSON.stringify(parsed.error)}`);
    return parsed.result;
  }
  return { rpc };
}

// A tool's answer: the structured content, else the JSON inside its text, else the text.
function toolValue(result) {
  if (result?.structuredContent) return result.structuredContent;
  const text = result?.content?.find((c) => c.type === 'text')?.text;
  if (text === undefined) return result;
  try { return JSON.parse(text); } catch { return text; }
}

export async function discover(url, outDir, key) {
  const scrub = (value) => JSON.parse(JSON.stringify(value).split(key).join('<KEY>'));
  const { rpc } = client(url, key);
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'api-platform-discovery-9.0', version: '0.1.0' } });
  await rpc('notifications/initialized', {}, true);
  const got = { 'tools-list': { tools: (await rpc('tools/list', {})).tools } }; // same shape as October's file
  for (const name of READ_ONLY) got[name] = toolValue(await rpc('tools/call', { name, arguments: {} }));
  mkdirSync(outDir, { recursive: true });
  for (const [name, value] of Object.entries(got)) writeFileSync(join(outDir, FILES[name]), JSON.stringify(scrub(value), null, 2) + '\n');
  return got;
}

// ── What changed ──
const load = (dir, name) => (existsSync(join(dir, FILES[name])) ? JSON.parse(readFileSync(join(dir, FILES[name]), 'utf8')) : null);
const toolsOf = (list) => Object.fromEntries((Array.isArray(list) ? list : list?.tools ?? []).map((t) => [t.name, t]));
const argsOf = (tool) => Object.keys(tool?.inputSchema?.properties ?? {});

// Every leaf path of a JSON value: "rules.credential", "examples[0].request.method", …
function leaves(value, path = '', out = new Map()) {
  if (value !== null && typeof value === 'object') {
    const entries = Array.isArray(value) ? value.map((v, i) => [`[${i}]`, v]) : Object.entries(value).map(([k, v]) => [path ? `.${k}` : k, v]);
    if (entries.length === 0) out.set(path, JSON.stringify(value));
    for (const [k, v] of entries) leaves(v, path + k, out);
  } else out.set(path, JSON.stringify(value));
  return out;
}
function jsonDiff(a, b) {
  const la = leaves(a ?? {}), lb = leaves(b ?? {});
  const added = [...lb.keys()].filter((k) => !la.has(k));
  const removed = [...la.keys()].filter((k) => !lb.has(k));
  const changed = [...lb.keys()].filter((k) => la.has(k) && la.get(k) !== lb.get(k));
  return { added, removed, changed };
}

// Schema fields as { name → field }, wherever the schema keeps its column list.
function schemaFields(schema) {
  const list = schema?.columns ?? schema?.fields ?? schema?.schema ?? [];
  return Object.fromEntries((Array.isArray(list) ? list : []).map((f) => [f.field_name ?? f.name ?? f.column_name, f]));
}

// Sentences (from the spec / tool descriptions) mentioning a topic.
function mentions(texts, pattern) {
  const out = new Set();
  for (const text of texts) for (const s of String(text).split(/(?<=[.!?])\s+|\n/)) if (pattern.test(s)) out.add(s.trim().slice(0, 300));
  return [...out];
}

export function compare(oldDir, newDir) {
  const lines = [];
  const add = (s = '') => lines.push(s);
  const oldTools = toolsOf(load(oldDir, 'tools-list')), newTools = toolsOf(load(newDir, 'tools-list'));
  add('## 1. Tools');
  const toolNames = [...new Set([...Object.keys(oldTools), ...Object.keys(newTools)])].sort();
  let toolChanges = 0;
  for (const name of toolNames) {
    const o = oldTools[name], n = newTools[name];
    if (!o) { add(`- NEW tool \`${name}\`: args ${argsOf(n).join(', ') || '(none)'}`); toolChanges++; continue; }
    if (!n) { add(`- REMOVED tool \`${name}\``); toolChanges++; continue; }
    const plus = argsOf(n).filter((a) => !argsOf(o).includes(a)), minus = argsOf(o).filter((a) => !argsOf(n).includes(a));
    if (plus.length) { add(`- \`${name}\`: new args ${plus.join(', ')}`); toolChanges++; }
    if (minus.length) { add(`- \`${name}\`: args removed ${minus.join(', ')}`); toolChanges++; }
    if ((o.description ?? '') !== (n.description ?? '')) { add(`- \`${name}\`: description changed`); toolChanges++; }
  }
  if (!toolChanges) add('- no change');

  add(); add('## 2. Contract spec (get_contract_spec)');
  const spec = jsonDiff(load(oldDir, 'get_contract_spec'), load(newDir, 'get_contract_spec'));
  for (const [label, list] of [['added', spec.added], ['removed', spec.removed], ['changed', spec.changed]]) {
    if (list.length) add(`- ${label} (${list.length}): ${list.slice(0, 40).map((p) => `\`${p}\``).join(', ')}${list.length > 40 ? ', …' : ''}`);
  }
  if (!spec.added.length && !spec.removed.length && !spec.changed.length) add('- no change');

  add(); add('## 3. Canonical schema (get_canonical_schema)');
  const oldSchema = load(oldDir, 'get_canonical_schema'), newSchema = load(newDir, 'get_canonical_schema');
  const of = schemaFields(oldSchema), nf = schemaFields(newSchema);
  const fieldsAdded = Object.keys(nf).filter((k) => !(k in of)), fieldsRemoved = Object.keys(of).filter((k) => !(k in nf));
  const fieldsChanged = Object.keys(nf).filter((k) => k in of && JSON.stringify(of[k]) !== JSON.stringify(nf[k]));
  if (fieldsAdded.length) add(`- fields added: ${fieldsAdded.join(', ')}`);
  if (fieldsRemoved.length) add(`- fields removed: ${fieldsRemoved.join(', ')}`);
  for (const k of fieldsChanged) add(`- \`${k}\` changed: ${JSON.stringify(of[k])} → ${JSON.stringify(nf[k])}`);
  const other = jsonDiff({ ...oldSchema, columns: undefined, fields: undefined }, { ...newSchema, columns: undefined, fields: undefined });
  if (other.added.length || other.removed.length || other.changed.length) {
    add(`- other keys: +${other.added.length} −${other.removed.length} ~${other.changed.length} (${[...other.added, ...other.removed, ...other.changed].slice(0, 15).map((p) => `\`${p}\``).join(', ')})`);
  }
  if (!fieldsAdded.length && !fieldsRemoved.length && !fieldsChanged.length && !other.added.length && !other.removed.length && !other.changed.length) add('- no change');

  // ── The Phase 9 questions, from the NEW snapshot's own words ──
  const texts = [
    ...Object.values(newTools).flatMap((t) => [t.description ?? '', JSON.stringify(t.inputSchema ?? {})]),
    ...leaves(load(newDir, 'get_contract_spec') ?? {}).values(),
  ];
  const loginFields = Object.entries(nf).filter(([, f]) => /login|user|credential|personal/i.test(JSON.stringify(f))).map(([k]) => k);
  add(); add('## 4. Phase 9 questions (what the new snapshot says)');
  const q = (title, found) => { add(`- **${title}**`); if (found.length) for (const s of found.slice(0, 6)) add(`  - "${s}"`); else add('  - (nothing found: ask / test on qa)'); };
  q('User credential (`credential: user`, user_header, user_value_format)', mentions(texts, /credential|user_header|user_value_format|signed-in|auth broker/i));
  q('Test login / test token (does submit or activate still take `test_user_token`?)',
    [...['submit_contract', 'activate_contract'].map((t) => `${t} args: ${argsOf(newTools[t]).join(', ') || '(none)'}`), ...mentions(texts, /test[_ ]?(user[_ ]?)?token|test login|test account/i)]);
  q('Refresh tokens / token expiry', mentions(texts, /refresh|expir|lifetime|access token/i));
  q('Login-powered (user-specific) fields', [...(loginFields.length ? [`fields whose description mentions login / user: ${loginFields.join(', ')}`] : []), ...mentions(texts, /login-based|login powered|user-specific|personali/i)]);
  return lines.join('\n');
}

// ── Run ──
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  try {
    if (args[0] === '--compare-only') {
      const [, oldDir, newDir] = args;
      if (!oldDir || !newDir) throw new Error('Usage: --compare-only <old dir> <new dir>');
      console.log(compare(resolve(oldDir), resolve(newDir)));
    } else {
      const url = args[0];
      if (!url || !/^https?:\/\//.test(url)) throw new Error('Usage: node phase-09-task-9.0-discovery.mjs <mcp url> [--out <dir>] | --compare-only <old> <new>');
      const outIndex = args.indexOf('--out');
      const outDir = resolve(outIndex > 0 ? args[outIndex + 1] : join(HERE, `../jivox/mcp-snapshot-${new Date().toISOString().slice(0, 10)}`));
      const key = await askKey();
      if (!key) throw new Error('No key given.');
      await discover(url, outDir, key);
      const findings = `# MCP discovery ${new Date().toISOString().slice(0, 10)} (task 9.0, read-only)\n\nServer: ${new URL(url).host}${new URL(url).pathname}\nCompared with: docs/jivox/mcp-snapshot-2026-10-12/\n\n${compare(OCTOBER, outDir)}\n`;
      writeFileSync(join(outDir, 'FINDINGS.md'), findings.split(key).join('<KEY>'));
      console.log(findings.split(key).join('<KEY>'));
      console.log(`Saved in ${outDir}`);
    }
  } catch (err) {
    console.error(`Discovery stopped: ${err instanceof Error ? err.message : err}`);
    process.exit(1);
  }
}
