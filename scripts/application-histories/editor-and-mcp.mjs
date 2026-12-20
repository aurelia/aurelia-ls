import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { digest, fixtureInputs, taskResult } from '../release-hosts/install.mjs';
import { connectEditor, text, uri } from '../release-hosts/lsp.mjs';
import { assignmentHistory } from './assignments.mjs';
import { stageAssignments } from './stage-assignments.mjs';

const server = fileURLToPath(new URL('../../packages/language-server/out/main.js', import.meta.url));
const mcp = fileURLToPath(new URL('../../packages/mcp/out/server.js', import.meta.url));
const local = createRequire(mcp);
const { Client } = local('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = local('@modelcontextprotocol/sdk/client/stdio.js');

const form = 'src/routes/task-item-list-route.html';
const owner = 'src/routes/task-item-list-route.ts';
const detail = 'src/routes/task-item-detail-route.html';
const peer = 'src/routes/review-item-list-route.html';
const peerOwner = 'src/routes/review-item-list-route.ts';

// Each inner list names the missing reads, not how many diagnostics a host
// chooses to present for a read. The draft is never visible to the agent.
const titleBinding = 'value.bind="title"';
const title = [form, 'title', titleBinding];
const preview = [form, 'previewMissing'];
const label = [form, 'projectLabelForTaskItem'];
const nested = [detail, 'projectLabelForTaskItem'];
const expected = {
  //          editor               saved files
  initial:    [[],                 []],
  draft:      [[preview],          []],
  owner:      [[title, preview],   [title]],
  repair:     [[preview],          [title]],
  saved:      [[],                 []],
  dependency: [[label, nested],    [label, nested]],
  list:       [[nested],           [nested]],
  complete:   [[],                 []],
  restore:    [[],                 []],
};

function span(source, name, marker = name) {
  assert.equal(source.split(marker).length, 2, `Expected one ${marker}`);
  assert.ok(marker.includes(name));
  const start = source.indexOf(marker) + marker.indexOf(name);
  return { start, end: start + name.length };
}

function range(source, { start, end }) {
  const lines = source.slice(0, start).split('\n');
  const at = { line: lines.length - 1, character: lines.at(-1).length };
  return { start: at, end: { ...at, character: at.character + end - start } };
}

// Never rename taskItem.title in the repeat row or title on the review form.
function titleSites(files, name) {
  return [
    [form, span(files[form], name, `value.bind="${name}"`)],
    [owner, span(files[owner], name, name + ': string')],
    [owner, span(files[owner], name, 'this.' + name)],
  ];
}

async function checkEditor(lsp, file, buffer, missing) {
  for (const view of [form, detail, peer]) {
    const report = await lsp.diagnostics(file(view));
    assert.equal(report.kind, 'full');
    const tokens = missing.filter(([target]) => target === view);
    const ranges = tokens.map(([, name, marker]) => range(buffer[view], span(buffer[view], name, marker)));
    assert.deepEqual(report.items.map(item => item.range).sort((a, b) => a.start.character - b.start.character),
      ranges, `Wrong open-buffer diagnostics on ${view}`);
    for (const item of report.items) assert.equal(item.code, 'missing-expression-member');
  }
  // An empty report on the review form is not sufficient. Its identically
  // named field must still resolve to a different class, even in a broken app.
  const peerText = text(file(peer)), script = text(file(peerOwner));
  const links = await lsp.ask('textDocument/definition', {
    textDocument: { uri: uri(file(peer)) }, position: range(peerText, span(peerText, 'title', titleBinding)).start,
  });
  assert.deepEqual(links.map(link => [link.targetUri, link.targetSelectionRange]),
    [[uri(file(peerOwner)), range(script, span(script, 'title', 'title: string'))]]);

  const name = buffer[form].includes(titleBinding) ? 'title' : 'topic';
  const binding = range(buffer[form], span(buffer[form], name, `value.bind="${name}"`));
  const query = lsp.ask('textDocument/rename', {
    textDocument: { uri: uri(file(form)) }, position: binding.start, newName: 'summary',
  });
  if (missing.some(([, token]) => token === 'title')) {
    await assert.rejects(query, { code: -32803 }); // LSP RequestFailed
    return;
  }
  const { documentChanges } = await query;
  const edits = documentChanges.flatMap(({ textDocument, edits }) =>
    edits.map(edit => [textDocument.uri, textDocument.version, edit.range, edit.newText]));
  const wanted = titleSites(buffer, name).map(([target, token]) => [
    uri(file(target)), lsp.params(file(target)).documentVersion ?? null, range(buffer[target], token), 'summary',
  ]);
  const order = (a, b) => a[0].localeCompare(b[0]) || a[2].start.line - b[2].start.line;
  assert.deepEqual(edits.sort(order), wanted.sort(order));
}

async function checkAgent(call, comparison, held, step, missing) {
  const { saved, id } = step;
  const reply = await call(comparison);
  const { answer, value } = taskResult(comparison.name, comparison.arguments, reply);
  assert.equal(answer.coverage, 'complete');
  assert.equal(value.templateScope.representation, 'represented');
  assert.equal(value.comparison, 'reported');
  assert.equal(value.since, comparison.arguments.since);
  assert.equal(value.nextCall, null);
  const rows = value.rows.map(({ kind, finding }) => {
    assert.equal(kind, 'added');
    return [finding.source.path, finding.source.start, finding.source.end, finding.diagnosticKind];
  });
  assert.deepEqual(rows.sort(), missing.flatMap(([file, name, marker]) => {
    const { start, end } = span(saved[file], name, marker);
    const companion = name === 'title' ? 'binding-source-assignment-strictness' : 'template-expression-typescript-diagnostic';
    return ['missing-expression-member', companion].map(code => [file, start, end, code]);
  }).sort(), 'Wrong saved-file findings');

  // Refresh the *original* plan, not a new plan selected at the old offset.
  const result = await call(held.recheckCall);
  assert.ok(!result.isError);
  assert.equal(result.structuredContent.tool, 'aurelia_rename');
  assert.equal(result.structuredContent.workspaceRoot, comparison.arguments.workspaceRoot);
  const recheck = result.structuredContent.value;
  if (id === 'initial' || id === 'draft' || id === 'restore') {
    assert.equal(recheck.result, 'answered');
    assert.equal(recheck.value.status, 'available');
    assert.deepEqual(recheck.value.edits, held.edits);
  } else {
    assert.equal(recheck.result, 'invalid');
    assert.ok(!recheck.value?.edits?.length && !recheck.value?.recheckCall);
  }
}

async function exercise(root, lsp, client, t) {
  const file = name => path.join(root, name);
  const initial = fixtureInputs(root);
  const history = assignmentHistory(name => text(file(name)));
  assert.deepEqual(history.map(step => step.id), Object.keys(expected));
  const call = request => client.callTool(request, undefined, { timeout: 120_000 });
  const task = async (name, args) => taskResult(name, args, await call({ name, arguments: args })).value;
  let savedBefore = history[0].saved;
  const buffer = { ...savedBefore };
  for (const name of [form, detail, peer]) await lsp.open(file(name));
  const baseline = await task('aurelia_check', { workspaceRoot: root, view: 'baseline' });
  assert.equal(baseline.count, 0);
  const sites = titleSites(buffer, 'title');
  const held = await task('aurelia_rename', {
    workspaceRoot: root, filePath: form, offset: span(buffer[form], 'title', titleBinding).start,
    expectedText: 'title', newName: 'topic',
  });
  assert.equal(held.status, 'available');
  assert.deepEqual(held.edits.map(({ source, oldText, newText }) =>
    [source.path, source.start, source.end, oldText, newText]).sort(),
    sites.map(([target, token]) => [target, token.start, token.end, 'title', 'topic']).sort());

  for (const step of history) {
    const { id, saved, drafts } = step;
    const disk = { ...initial };
    for (const [name, content] of Object.entries(saved)) {
      const changed = savedBefore[name] !== content;
      if (changed) writeFileSync(file(name), content);
      disk[name] = digest(content);
      if (name !== form && name !== detail) continue;
      const next = drafts[name] ?? content;
      if (next !== buffer[name]) await lsp.change(file(name), next);
      if (changed) await lsp.save(file(name));
    }
    savedBefore = saved;
    Object.assign(buffer, saved, drafts);
    assert.deepEqual(fixtureInputs(root), disk);
    const [open, closed] = expected[id];
    const names = rows => rows.map(([file, token]) => path.basename(file) + ':' + token).join(', ') || 'none';
    t.diagnostic(`${id}: missing reads — editor: ${names(open)}; saved: ${names(closed)}`);
    const readings = await Promise.allSettled([
      checkEditor(lsp, file, buffer, open),
      checkAgent(call, baseline.compareCall, held, step, closed),
    ]);
    assert.deepEqual(fixtureInputs(root), disk, `Unexpected workspace writes at ${id}`);
    for (const reading of readings) if (reading.status === 'rejected') throw reading.reason;
  }
  assert.deepEqual(fixtureInputs(root), initial);
}

test('the open editor and the agent see different repairs until save, then converge', async t => {
  const root = mkdtempSync(path.join(realpathSync.native(tmpdir()), 'assignment history-'));
  const client = new Client({ name: 'assignment-history', version: '1' });
  let lsp;
  try {
    stageAssignments(root);
    lsp = await connectEditor({ server }, root);
    const transport = new StdioClientTransport({ command: process.execPath, args: [mcp], cwd: root, stderr: 'pipe' });
    transport.stderr?.resume();
    await client.connect(transport);
    assert.ok(transport.pid && transport.pid !== lsp.pid);
    await exercise(root, lsp, client, t);
  } finally {
    try {
      await Promise.all([client.close(), lsp?.close()]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});
