import assert from 'node:assert/strict';
import { sha256 } from './design.mjs';

// A reviewer can replay a response on equivalent inputs and match an exact
// line. Do not retain tool payloads, arbitrary stdout or provider events.
// Missing, truncated, reformatted or hidden material remains unproved.
function witnesses(texts, structured, shell = false) {
  const lines = new Map();
  let clipped = false;
  function collect(text, format) {
    if (typeof text !== 'string') return;
    if (text.length > 65536) clipped = true;
    const prefix = text.slice(0, 65536).split(/\r?\n/u);
    if (text.length > 65536) prefix.pop();
    for (const raw of prefix) {
      const line = raw.trim();
      if (line.length < 8) continue;
      if (lines.size === 128) { clipped = true; break; }
      const hash = sha256(line);
      const previous = lines.get(hash);
      lines.set(hash, previous && previous !== format ? 'both' : format);
    }
  }
  for (const text of texts) collect(text, shell ? 'output' : 'text');
  // CLI --json/--jsonl and SDK structuredContent may expose the same
  // sentence without putting it on a separate line of rendered text.
  function fields(value, depth) {
    if (typeof value === 'string') return collect(value, shell ? 'json' : 'structured');
    if (value == null || typeof value !== 'object') return;
    if (depth > 12 || lines.size >= 128) { clipped = true; return; }
    for (const child of Object.values(value)) fields(child, depth + 1);
  }
  if (structured != null) fields(structured, 0);
  // A leaf string cannot witness an adjacent count, severity or owner. Keep
  // a separate exact comparison only; never credit it as a decision line.
  const structuredDigest = structured == null ? undefined : sha256(JSON.stringify(structured));
  return { lines: [...lines.keys()], formats: [...lines.values()], clipped, structuredDigest };
}

// A deliberately narrow check on the disclosed invocation, not a shell
// interpreter. A candidate still requires review. Never silently turn a
// different analyzer, a script mention or mixed output into ordinary evidence.
function cliMode(command, arm, json) {
  const tokens = value => (value.match(/"[^"]*"|'[^']*'|[^\s'"]+/gu) ?? [])
    .map(word => word.replace(/^(['"])(.*)\1$/u, '$2'));
  const leaf = word => word?.split(/[\\/]/u).at(-1).toLowerCase();
  let args = tokens(command);
  if (/^(?:pwsh|powershell)(?:\.exe)?$/u.test(leaf(args[0]))) {
    const index = args.findIndex(arg => /^-(?:command|c)$/iu.test(arg));
    if (index < 0 || index !== args.length - 2) return 'unknown';
    args = tokens(args.at(-1));
  }
  if (/[;\r\n]|&&/u.test(command)) return 'unknown';
  if (command.includes('|')) {
    // The usual JSONL input pipe is a single file read. Do not assign
    // mixed output or an arbitrary downstream transformation to the CLI.
    const pipe = args.indexOf('|');
    if (!/^(?:Get-Content|cat)$/iu.test(args[0]) || pipe < 2 || args.at(-1) !== '--jsonl'
      || command.indexOf('|') !== command.lastIndexOf('|') || args.includes('&')) return 'unknown';
    args = args.slice(pipe + 1);
  }
  if (args[0] === '&') args.shift();
  if (!/^node(?:\.exe)?$/u.test(leaf(args.shift())) || args.includes('&')) return 'unknown';
  const file = args.shift();
  if (leaf(file) !== 'au-query.js') return 'unknown';
  if (!arm.cli || file.replaceAll('\\', '/') !== arm.cli.replaceAll('\\', '/')) return 'unassigned';
  // The same au-query.js basename originally defaulted to the expert
  // interface. Use the reviewed condition, not today's product behavior.
  const explicit = args[0] === '--tasks' || args[0] === '--expert' ? args.shift() : undefined;
  if (!args.length || args[0] === 'list' || args.includes('--help') || args.includes('-h')) return 'menu';
  if (explicit === '--expert' || (!explicit && arm.defaultTasks !== true)) return 'expert';
  if (args.includes('--expert') || args.includes('--tasks')) return 'unknown';
  if (args[0] === '--jsonl') {
    // Opening a session is not an operation. Require an actual line result.
    const rows = Array.isArray(json) ? json : [json];
    const result = row => row?.error || (typeof row?.tool === 'string' && row.tool.startsWith('aurelia_'));
    return rows.length && rows.every(result) ? 'task' : 'unknown';
  }
  return /^[a-z][a-z_-]*$/u.test(args[0]) ? 'task' : 'unknown';
}

function analyzerCall(row) {
  return row.type === 'mcp_tool_call' && row.witness?.channel === 'mcp'
    || row.type === 'command_execution' && row.witness?.cliMode === 'task' && Number.isInteger(row.exitCode);
}

export function evidence(item, arm) {
  if (item.type === 'mcp_tool_call') {
    const { content, structuredContent, structured_content: snake } = item.result ?? {};
    const text = Array.isArray(content) ? content.filter(row => row?.type === 'text').map(row => row.text) : [];
    const channel = arm.server && item.server === 'au-mcp' ? 'mcp' : 'other-server';
    return { channel, ...witnesses(text, structuredContent ?? snake) };
  }
  if (item.type !== 'command_execution') return undefined;
  const command = item.command ?? '';
  const output = item.aggregated_output ?? '';
  if (!/\bau-query(?:\.js)?\b|--tasks\b/iu.test(command)) {
    return { channel: 'shell', ...witnesses([output], undefined, true) };
  }
  let json;
  if (output.length <= 65536) {
    try { json = JSON.parse(output); } catch {
      try { json = output.trim().split('\n').map(line => JSON.parse(line)); } catch { /* human text */ }
    }
  }
  const mode = cliMode(command, arm, json);
  const help = mode === 'menu' || /--help\b|\s-h\b/u.test(command);
  return { channel: 'cli-candidate', cliMode: mode, help, discoveryOnly: mode === 'menu',
    ...witnesses(json == null ? [output] : [], json, true) };
}

const blank = {
  discovery: 'unknown', operation: null, ordinary: null, analyzer: null, followThrough: null,
  damage: 'unknown', note: '',
};

export function auditTemplate(cases) {
  return Object.fromEntries(cases.map(({ score }) => [score.ticket, { ...blank }]));
}

// Line numbers are one-based in the private trace. "false" means reviewed,
// none witnessed. null means no determination. Neither implies non-exposure.
export function audit({ trace, score }, audits) {
  const entry = audits?.[score.ticket] ?? blank;
  const { discovery, operation, ordinary, analyzer, followThrough, damage, note } = entry;
  // This trace records calls, not the discovery interface. Even a menu
  // response in command output cannot establish what the client showed.
  assert.equal(discovery, 'unknown', 'No tool exposure event in this trace format');
  assert(['unknown', 'observed', 'not-observed'].includes(damage));
  const observed = (line, predicate) => {
    const row = trace[line - 1];
    assert(Number.isSafeInteger(line) && row && predicate(row), 'Invalid audit reference: ' + score.ticket);
    return row;
  };
  if (operation !== null && operation !== false) {
    observed(operation, analyzerCall);
  }
  // A later tool result may only reconfirm what a file read already showed.
  // Require independent witnesses rather than overwriting the first one.
  function verify(fact, tool) {
    if (fact === null || fact === false) return { line: fact, format: null };
    const event = observed(fact.event, row => row.witness?.lines.includes(fact.hash)
      && !row.witness.discoveryOnly && row.witness.channel !== 'other-server');
    const source = event.witness.channel;
    assert(tool ? analyzerCall(event) : source === 'shell', 'Wrong evidence channel');
    if (tool) {
      assert(Number.isInteger(operation) && operation <= fact.event, 'Evidence cannot precede analyzer use');
      assert(!event.isError && event.status !== 'failed' && (source !== 'cli-candidate' || event.exitCode === 0),
        'A failed analyzer command does not prove delivery');
    }
    const { lines, formats } = event.witness;
    const format = formats?.[lines.indexOf(fact.hash)] ?? 'unknown';
    if (fact.format != null) assert.equal(fact.format, format, 'Wrong evidence format');
    return { line: fact.event, format };
  }
  const { line: firstOrdinary, format: ordinaryFormat } = verify(ordinary, false);
  const { line: firstAnalyzer, format: analyzerFormat } = verify(analyzer, true);
  if (followThrough !== null && followThrough !== false) {
    assert(['ordinary', 'analyzer'].includes(followThrough.via));
    const first = followThrough.via === 'ordinary' ? firstOrdinary : firstAnalyzer;
    assert(first && first < followThrough.event, 'Follow-through requires earlier witnessed evidence');
    assert(['edit', 'check'].includes(followThrough.kind));
    if (followThrough.kind === 'edit') {
      observed(followThrough.event, row => row.type === 'source' && row.before !== undefined && row.hash !== row.before);
    } else {
      const check = observed(followThrough.event, row =>
        analyzerCall(row) || (row.type === 'command_execution' && row.witness?.channel === 'shell'));
      // A concurrent check may have finished later but started before
      // the relevant evidence. Use event order, not elapsed time.
      const start = check.type === 'command_execution' ? 'command_started' : 'mcp_started';
      const matches = trace.flatMap((row, i) =>
        row.type === start && row.id === check.id ? [i + 1] : []);
      assert(check.id && matches.length === 1 && first < matches[0] && matches[0] < followThrough.event,
        'A follow-up check must start after the evidence and before completion');
    }
  }
  if (operation || ordinary || analyzer || damage !== 'unknown') {
    assert(typeof note === 'string' && note.trim(), 'Document audit judgments in the private notes');
  }
  return {
    discovery, operation, firstOrdinary, firstAnalyzer, ordinaryFormat, analyzerFormat,
    followThrough, damage, harmDisagreement: score.effect.harmful != null && damage !== 'unknown'
      && (damage === 'observed') !== score.effect.harmful,
  };
}
