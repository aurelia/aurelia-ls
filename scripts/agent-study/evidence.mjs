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
  const candidate = arm.cli && /\bau-query(?:\.js)?\b|--tasks\b/u.test(command);
  if (!candidate) return { channel: 'shell', ...witnesses([output], undefined, true) };
  const parts = command.replaceAll(/["']/gu, '').split(/[;&|\n]/u);
  const discovery = part => /(?:--help\b|\s-h\b|--tasks\s+list\b)/u.test(part);
  const help = parts.some(discovery);
  const discoveryOnly = help && !parts.some(part =>
    /--tasks\s+(?:--jsonl|[a-z])/iu.test(part) && !discovery(part));
  let json;
  if (output.length <= 65536) {
    try { json = JSON.parse(output); } catch {
      try { json = output.trim().split('\n').map(line => JSON.parse(line)); } catch { /* human text */ }
    }
  }
  // A command may mention help and also run one or more operations.
  // Never count a command match, exit code or fingerprint as proof of use.
  return { channel: 'cli-candidate', help, discoveryOnly, ...witnesses(json == null ? [output] : [], json, true) };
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
  assert(['unknown', 'search', 'visible', 'not-visible'].includes(discovery));
  assert(['unknown', 'observed', 'not-observed'].includes(damage));
  const observed = (line, predicate) => {
    const row = trace[line - 1];
    assert(Number.isSafeInteger(line) && row && predicate(row), 'Invalid audit reference: ' + score.ticket);
    return row;
  };
  if (operation !== null && operation !== false) {
    observed(operation, row => ['mcp', 'cli-candidate'].includes(row.witness?.channel) && !row.witness.discoveryOnly);
  }
  // A later tool result may only reconfirm what a file read already showed.
  // Require independent witnesses rather than overwriting the first one.
  function verify(fact, tool) {
    if (fact === null || fact === false) return { line: fact, format: null };
    const event = observed(fact.event, row => row.witness?.lines.includes(fact.hash)
      && !row.witness.discoveryOnly && row.witness.channel !== 'other-server');
    const source = event.witness.channel;
    assert.equal(source !== 'shell', tool, 'Wrong evidence channel');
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
        (row.type === 'command_execution' || row.type === 'mcp_tool_call') && !row.witness?.discoveryOnly);
      // A concurrent check may have finished later but started before
      // the relevant evidence. Use event order, not elapsed time.
      const start = check.type === 'command_execution' ? 'command_started' : 'mcp_started';
      const matches = trace.flatMap((row, i) =>
        row.type === start && row.id === check.id ? [i + 1] : []);
      assert(check.id && matches.length === 1 && first < matches[0] && matches[0] < followThrough.event,
        'A follow-up check must start after the evidence and before completion');
    }
  }
  if (operation || ordinary || analyzer || discovery !== 'unknown' || damage !== 'unknown') {
    assert(typeof note === 'string' && note.trim(), 'Document audit judgments in the private notes');
  }
  return {
    discovery, operation, firstOrdinary, firstAnalyzer, ordinaryFormat, analyzerFormat,
    followThrough, damage, harmDisagreement: score.effect.harmful != null && damage !== 'unknown'
      && (damage === 'observed') !== score.effect.harmful,
  };
}
