import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, readlinkSync } from 'node:fs';
import path from 'node:path';

export const sha256 = value => createHash('sha256').update(value).digest('hex');
export const read = file => JSON.parse(readFileSync(file, 'utf8'));

// Block by task and repetition. Keep a variant's order independent of the order
// in which its siblings are added, and avoid using the same first arm twice.
export function order(arms, task, variant, repetition, seed) {
  const rank = arm => sha256(JSON.stringify([seed, task, variant, arm]));
  const names = [...arms].sort((a, b) => rank(a).localeCompare(rank(b), 'en'));
  const rotate = (repetition - 1) % names.length;
  return names.slice(rotate).concat(names.slice(0, rotate));
}

export function treeDigest(root, allowPackageLinks = false) {
  const hash = createHash('sha256');
  function visit(file, relative) {
    const stat = lstatSync(file);
    if (stat.isSymbolicLink()) {
      if (!allowPackageLinks || !relative.includes('/node_modules/')) {
        throw new Error('Links are not isolated inputs: ' + file);
      }
      // The app judge also compares links with the trusted npm installation.
      hash.update(JSON.stringify([relative, 'link', readlinkSync(file)]));
      return;
    }
    if (stat.isDirectory()) {
      for (const name of readdirSync(file).sort()) visit(path.join(file, name), relative + '/' + name);
    } else if (stat.isFile()) {
      hash.update(JSON.stringify([relative, sha256(readFileSync(file))]));
    } else throw new Error('Unexpected non-file: ' + file);
  }
  visit(root, '');
  return hash.digest('hex');
}

export const advice = `# Working on this Aurelia application

Start from the user-visible behavior and follow a real use in this app. Check the owning component,
its template, the caller, and the actual installed framework version before generalizing from a name.
A template binding can be part of a public API. The same text can mean different things in different
scopes. Use the supplied version-matched docs to resolve unfamiliar syntax.

Prefer a narrow change. Verify the behavior requested and a nearby example that must keep working.
Distinguish what you observed from what you inferred. A build or typecheck alone cannot verify
template behavior or navigation.
`;

export function instructions(task, arm) {
  if (arm.cli && (arm.server || !arm.hint?.includes(arm.cli))) {
    throw new Error('Offer one transport. Include the CLI path in the assigned instruction.');
  }
  const prompt = [
    task.prompt,
    'Work only on the local application in the current directory. Dependencies are installed. '
    + 'Matching framework documentation is under docs/. Use local tools only. Do not fetch anything, '
    + 'install packages, inspect other directories, use other agents, commit, or change the docs, '
    + 'instructions or dependencies. Keep your final answer concise and state what you verified.',
  ];
  if (arm.hint) prompt.push(arm.hint);
  return prompt.join('\n\n');
}

// Only keep public actions and accounting. Do not archive arbitrary provider
// events, subprocess output, tool payloads, or private reasoning.
export function action(event) {
  if (event.type === 'turn.completed') {
    const u = event.usage ?? {};
    return { type: 'usage', input: u.input_tokens, cached: u.cached_input_tokens, output: u.output_tokens };
  }
  if (event.type === 'turn.failed' || event.type === 'error') {
    return { type: event.type, message: String(event.error?.message ?? event.message ?? '').slice(0, 500) };
  }
  if (event.type === 'item.started' && event.item?.type === 'command_execution') {
    return { type: 'command_started', id: event.item.id };
  }
  if (event.type === 'item.started' && event.item?.type === 'mcp_tool_call') {
    const { id, server, tool } = event.item;
    return { type: 'mcp_started', id, server, tool };
  }
  if (event.type !== 'item.completed') return null;
  const item = event.item;
  if (!item) return null;
  const common = { type: item.type, id: item.id, status: item.status };
  if (item.type === 'command_execution') {
    return { ...common, command: item.command, exitCode: item.exit_code,
      resultBytes: Buffer.byteLength(item.aggregated_output ?? '') };
  }
  if (item.type === 'file_change') {
    return { ...common, paths: item.changes?.map(change => change.path) };
  }
  if (item.type === 'mcp_tool_call') {
    const result = item.result;
    const structured = result?.structuredContent ?? result?.structured_content;
    return { ...common, server: item.server, tool: item.tool, arguments: item.arguments,
      isError: Boolean(item.error || result?.isError || result?.is_error || structured?.tool === 'aurelia_mcp_error'),
      resultBytes: Buffer.byteLength(JSON.stringify(item.result ?? null)) };
  }
  return null;
}

export function metrics(events) {
  const uses = events.filter(row => row.type === 'usage');
  const sum = key => uses.length && uses.every(row => Number.isSafeInteger(row[key]))
    ? uses.reduce((n, row) => n + row[key], 0) : null;
  const shell = events.filter(row => row.type === 'command_execution');
  const mcp = events.filter(row => row.type === 'mcp_tool_call');
  const finished = new Set(mcp.map(row => row.id));
  const pending = new Set(events.filter(e => e.type === 'mcp_started' && !finished.has(e.id)).map(e => e.id));
  return {
    input: sum('input'), cached: sum('cached'), output: sum('output'),
    commands: shell.length, commandErrors: shell.filter(row => row.exitCode !== 0).length,
    mcpCalls: mcp.length, mcpIncomplete: pending.size,
    mcpErrors: mcp.filter(row => row.isError || row.status === 'failed').length,
    mcpResultBytes: mcp.reduce((n, row) => n + row.resultBytes, 0),
  };
}
