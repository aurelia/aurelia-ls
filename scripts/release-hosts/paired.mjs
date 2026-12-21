// A protocol comparison, not a surrogate for the workbench/extension-host gates.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { archive, connectMcp, fixtureInputs, inspect, install, write } from './install.mjs';
import { connectEditor, inspectEditor, text, uri } from './lsp.mjs';
import { checkBinding, stageBinding, witnessBinding } from './binding.mjs';
import { baselines, verifyPairs, writeTransition } from './pairing.mjs';
import { cross, historicalProfile, offset, plan, review, reviewTarget, stale } from './review.mjs';
import { inspectApps, installApps, stage } from './stage.mjs';

const str = { type: 'string' };
const { values } = parseArgs({ options: {
  release: str, candidate: str, published: str, tarball: str, sha256: str, 'vsix-sha256': str, 'review-profile': str,
  typescript: { ...str, default: '5.9.3' }, offline: { type: 'boolean' }, native: { type: 'boolean' }, out: str,
  'template-import': { type: 'boolean' }, mixed: { type: 'boolean' }, historical: { type: 'boolean' },
} });
assert.ok(values.out && !existsSync(values.out), 'Provide a fresh output path');
const baseline = values.historical ? 'historical' : 'published';
const comparison = reviewTarget(values['review-profile'] ?? historicalProfile);
const shipped = baselines[baseline];
const editors = { release: await inspectEditor(values.release), candidate: await inspectEditor(values.candidate) };
assert.equal(editors.release.archive, shipped.archive);
assert.notEqual(editors.candidate.archive, shipped.archive);
if (values['vsix-sha256'] !== undefined) assert.equal(editors.candidate.archive, values['vsix-sha256']);
assert.equal(editors.release.editor, editors.candidate.editor);
const artifacts = {
  release: archive(values.published, shipped.tarball), candidate: archive(values.tarball, values.sha256),
};
assert.notEqual(artifacts.candidate.sha256, shipped.tarball);
const roots = stage(values.typescript, values['template-import']);
const { root, alphaRoot, betaRoot, neighbor } = roots;
const installed = installApps(roots, values.offline);
const binding = values.historical ? null : stageBinding(roots);
const result = { baseline, comparison, node: process.version, roots, installed, sources: fixtureInputs(root) };
const record = () => write(values.out, result);
const view = app => path.join(app, 'src/app.html');
const app = view(betaRoot), alpha = view(alphaRoot);
const router = path.join(betaRoot, 'src/app.ts');
const html = path.join(betaRoot, 'src/voyage-card.html');
const ts = path.join(betaRoot, 'src/voyage-card.ts');
const select = projectKey => ({ workspaceRoot: root, projectKey });
const query = (mcp, queryKind, extra = {}) => mcp.answer('aurelia_app_query', {
  ...select('review-beta'), queryKind, ...extra,
});
const relative = file => path.relative(root, file).split(path.sep).join('/');
const position = (file, token) => {
  const contents = text(file);
  const start = contents.indexOf(token);
  assert.notEqual(start, -1);
  const prefix = contents.slice(0, start + 1).split('\n');
  return { line: prefix.length - 1, character: prefix.at(-1).length };
};
const locate = (file, token) => ({ textDocument: { uri: uri(file) }, position: position(file, token) });
const span = (contents, range) => [offset(contents, range.start), offset(contents, range.end)];

async function ownership({ lsp, mcp, tasks }, report) {
  const summary = await mcp.answer('aurelia_workspace_overview', { workspaceRoot: root, projectPage: { size: 10 } });
  const projects = summary.value.appCandidates.map(row => [row.projectKey, row.rootDir]);
  assert.deepEqual(projects.sort(), [['review-alpha', alphaRoot], ['review-beta', betaRoot]]);
  if (tasks) {
    const { value } = await tasks.task('aurelia_map', { workspaceRoot: root, view: 'projects' });
    for (const [projectKey, rootDir] of projects) {
      const owner = value.choices.find(row => row.projectKey === projectKey);
      assert.equal(owner?.rootDir, rootDir);
      assert.deepEqual(owner.mapCall, { name: 'aurelia_map', arguments: select(projectKey) });
    }
    // Both apps contain this relative path. The default contract uses
    // workspace-relative paths; a mismatched project must not appear clean.
    const mismatch = await tasks.answer('aurelia_check', { ...select('review-alpha'), filePath: relative(html) });
    assert.equal(mismatch.selection, 'absent');
    assert.equal(mismatch.value.rows, undefined);
    assert.deepEqual(mismatch.value.choices.map(row => row.projectKey), ['review-beta']);
    report.wrongOwner = mismatch.selection;
  }
  const unsupported = await mcp.answer('aurelia_app_overview', { ...select('review-beta'), sourceFilePath: 'src/app.ts' });
  assert.equal(unsupported.result, 'unsupported');
  assert.deepEqual(unsupported.value.unsupportedFields, ['sourceFile']);
  const plain = await lsp.ask('aurelia/sourceOwnership', { uri: uri(neighbor) });
  assert.equal(plain.templateOwned, false);
  assert.deepEqual((await lsp.diagnostics(neighbor)).items, []);
  const request = locate(alpha, 'release-card');
  const def = await lsp.ask('textDocument/definition', request);
  const hover = await lsp.ask('textDocument/hover', request);
  const vendor = 'vendor/card-kit/src/index.js';
  const lookup = async projectKey => {
    const report = await query(mcp, 'resource-definitions', { projectKey, page: { size: 100 } });
    assert.equal(report.result, 'answered');
    assert.equal(report.page.exhausted, true);
    return report.value.rows.filter(row => row.name === 'release-card').map(row => row.source.path);
  };
  const card = report.linkedCard = {
    definition: (def ?? []).map(row => relative(fileURLToPath(row.targetUri))),
    hover: hover?.contents.value ?? null,
    alpha: await lookup('review-alpha'), beta: await lookup('review-beta'),
  };
  assert.deepEqual(card.beta, []);
  const historicMiss = values.historical && roots.templateImport;
  if (report.editorSide === 'candidate' || !historicMiss) {
    assert.deepEqual(card.definition, [vendor]);
    assert.match(card.hover, /ReleaseCard/);
  }
  if (report.mcpSide === 'candidate' || !historicMiss) assert.deepEqual(card.alpha, [vendor]);
  return { projects, unowned: relative(neighbor), unsupported: unsupported.value.unsupportedFields };
}

function editorEdits(lsp, workspaceEdit) {
  if (!workspaceEdit) return [];
  const edits = [];
  assert.ok(!workspaceEdit.changes);
  for (const change of workspaceEdit.documentChanges) {
    const file = fileURLToPath(change.textDocument.uri);
    assert.equal(change.textDocument.version, lsp.params(file).documentVersion);
    for (const edit of change.edits) edits.push([relative(file), ...span(text(file), edit.range), edit.newText]);
  }
  return edits.sort();
}
const agentEdits = agent => agent.edits.map(edit => [edit.source.path, edit.source.start, edit.source.end, edit.newText]).sort();

async function observeBinding({ lsp, mcp, tasks }, report, phase) {
  const blockEditor = phase === 'implicit' && report.editorSide === 'candidate';
  const blockAgent = phase === 'implicit' && report.mcpSide === 'candidate';
  const expected = binding.plans[phase];
  const target = binding.plans.implicit[0];
  const cursor = position(ts, 'disabled');
  const newName = 'locked';
  const before = fixtureInputs(root);
  const local = await lsp.ask('aurelia/renameFromTs', { ...lsp.params(ts), position: cursor, newName });
  assert.equal(local.status, blockEditor ? 'blocked' : 'success');
  assert.equal(Boolean(local.workspaceEdit), !blockEditor);
  const editor = checkBinding({ ...local, edits: editorEdits(lsp, local.workspaceEdit) }, blockEditor, expected, target);
  const raw = await query(mcp, 'template-rename-from-typescript', {
    cursor: { filePath: 'src/voyage-card.ts', ...cursor }, newName,
  });
  assert.equal(raw.result, 'answered');
  const { value } = await tasks.task('aurelia_rename', {
    ...select('review-beta'), filePath: relative(ts), ...cursor, newName,
  });
  assert.equal(value.status, blockAgent ? 'not-available' : 'available');
  assert.equal(value.editCount, value.edits.length);
  for (const key of ['status', 'reason', 'displayText', 'edits']) assert.deepEqual(raw.value[key], value[key]);
  const agent = checkBinding({ ...value, message: value.displayText, edits: agentEdits(value) }, blockAgent, expected, target);
  if (blockAgent) assert.equal(value.recheckCall, null);
  else assert.equal(value.recheckCall.name, 'aurelia_rename');
  assert.deepEqual(fixtureInputs(root), before);
  return { outcome: { editor, mcp: agent }, recheck: value.recheckCall };
}

async function bindingCycle(ctx, report) {
  const { lsp, tasks } = ctx;
  const receipt = report.binding = {};
  receipt.implicit = (await observeBinding(ctx, report, 'implicit')).outcome;
  let held;
  writeTransition(html, binding.implicit, binding.explicit);
  try {
    await lsp.change(html, binding.explicit);
    await lsp.save(html);
    const { outcome, recheck } = await observeBinding(ctx, report, 'explicit');
    receipt.explicit = outcome;
    held = recheck;
    const before = fixtureInputs(root);
    const { value } = await tasks.task(held.name, held.arguments);
    assert.equal(value.status, 'available');
    assert.deepEqual(agentEdits(value), outcome.mcp.edits);
    assert.deepEqual(fixtureInputs(root), before);
  } finally { writeTransition(html, binding.explicit, binding.implicit); }
  await lsp.change(html, binding.implicit);
  await lsp.save(html);
  receipt.restored = (await observeBinding(ctx, report, 'implicit')).outcome;
  const stale = await tasks.answer(held.name, held.arguments);
  assert.equal(stale.result, 'invalid');
  assert.equal(stale.page.cursorProblem.kind, 'stale');
  assert.ok(!stale.value.edits && !stale.value.recheckCall);
  receipt.held = stale.page.cursorProblem.kind;
  assert.deepEqual(fixtureInputs(root), result.sources);
}

async function rename({ lsp, mcp, tasks }) {
  const reference = locate(html, 'labelText');
  const [definition] = await lsp.ask('textDocument/definition', reference);
  assert.equal(fileURLToPath(definition.targetUri), ts);
  const declaration = span(text(ts), definition.targetSelectionRange);
  assert.equal(text(ts).slice(...declaration), 'labelText');
  const hover = await lsp.ask('textDocument/hover', reference);
  assert.match(hover.contents.value, /labelText: string/);
  const edits = [];
  for (const newName of ['destinationText', 'item']) {
    const cursor = position(ts, 'labelText');
    const editor = await lsp.ask('aurelia/renameFromTs', { ...lsp.params(ts), position: cursor, newName });
    const { value: agent } = await query(mcp, 'template-rename-from-typescript', {
      cursor: { filePath: 'src/voyage-card.ts', ...cursor }, newName,
    });
    if (tasks) {
      const { value } = await tasks.task('aurelia_rename', {
        ...select('review-beta'), filePath: relative(ts), ...cursor, newName,
      });
      assert.equal(value.status, agent.status);
      assert.equal(value.reason, agent.reason);
      assert.equal(value.editCount, agent.edits.length);
      assert.deepEqual(value.edits, agent.edits);
      assert.deepEqual(value.preservedAliases, agent.preservedAliases);
    }
    if (newName === 'item') {
      assert.deepEqual([editor.status, agent.status, editor.reason, agent.reason],
        ['refused', 'not-available', 'name-conflict', 'name-conflict']);
      assert.ok(!editor.workspaceEdit);
      assert.deepEqual(agent.edits, []);
      continue;
    }
    assert.equal(editor.status, 'success');
    assert.equal(agent.status, 'available');
    edits.push(...editorEdits(lsp, editor.workspaceEdit));
    const expected = [html, ts].flatMap(file => Array.from(text(file).matchAll(/labelText/g),
      match => [relative(file), match.index, match.index + 9, newName]));
    assert.equal(expected.length, 3);
    assert.deepEqual(edits.sort(), expected.sort());
    assert.deepEqual(agentEdits(agent), edits);
    if (tasks) assert.deepEqual(agent.preservedAliases.rows.map(row => row.name), ['display-label']);
  }
  // The public display-label binding is excluded from the exact edit set.
  return { declaration, edits, conflict: 'item' };
}

async function diagnosticCycle({ lsp, mcp, tasks }, receipt) {
  const disk = text(html);
  const dirty = '<!-- 🌊 -->\r\n' + disk.replace(/\r?\n/g, '\r\n').replace('labelText', 'labelTypo');
  const pos = dirty.indexOf('labelTypo');
  const typo = [['missing-expression-member', pos, pos + 9]];
  const phases = {};
  let follow;
  const checkSaved = async (projectKey, file, report) => {
    if (!tasks) return;
    const { answer, value } = await tasks.task('aurelia_check', { ...select(projectKey), filePath: relative(file) });
    assert.equal(answer.page.exhausted, true);
    assert.equal(answer.coverage, report.coverage);
    assert.deepEqual(value.typeScript, report.value.typeScript);
    const spans = rows => rows.map(row => [row.diagnosticKind, row.source.path, row.source.start, row.source.end]);
    assert.deepEqual(spans(value.rows), spans(report.value.rows));
  };
  const compare = async (label, current, expectedEditor, expectedAgent) => {
    const local = await lsp.diagnostics(html);
    const editor = local.items.map(row => [row.code, ...span(current, row.range)]);
    const report = await query(mcp, 'app-diagnostics', { sourceFilePath: 'src/voyage-card.html', page: { size: 50 } });
    assert.equal(report.result, 'answered');
    assert.equal(report.value.typeScript.versionRelation, 'same-version-different-package');
    assert.equal(report.value.typeScript.workspace.version, values.typescript);
    await checkSaved('review-beta', html, report);
    const agent = report.value.rows.map(row => {
      assert.equal(row.source.path, relative(html));
      return [row.diagnosticKind, row.source.start, row.source.end];
    });
    assert.deepEqual(editor, expectedEditor);
    assert.deepEqual(agent, expectedAgent);
    phases[label] = { editor, agent };
  };
  let saved = false;
  try {
    await compare('initial', disk, [], []);
    if (tasks) {
      const { value } = await tasks.task('aurelia_check', {
        ...select('review-beta'), filePath: relative(html), view: 'baseline',
      });
      assert.equal(value.count, 0);
      follow = value.compareCall;
      assert.equal(follow.name, 'aurelia_check');
      assert.equal(follow.arguments.projectKey, 'review-beta');
      assert.equal(follow.arguments.workspaceRoot, root);
      assert.equal(follow.arguments.filePath, html);
    }
    await lsp.change(html, dirty);
    await compare('dirty', dirty, typo, []);
    writeTransition(html, disk, dirty);
    saved = true;
    await lsp.save(html);
    await compare('saved', dirty, typo, typo);
    if (tasks) {
      const { value } = await tasks.task(follow.name, follow.arguments);
      assert.equal(value.comparison, 'reported');
      assert.deepEqual([value.before, value.after, value.totals.added], [0, 1, 1]);
      assert.deepEqual(value.rows.map(({ kind, finding }) => [kind, finding.source.path, finding.diagnosticKind,
        finding.source.start, finding.source.end]), [['added', relative(html), ...typo[0]]]);
      receipt.savedDelta = value.totals;
    }
    const sibling = await query(mcp, 'app-diagnostics', {
      projectKey: 'review-alpha', sourceFilePath: 'src/voyage-card.html', page: { size: 50 },
    });
    assert.deepEqual(sibling.value.rows, []);
    await checkSaved('review-alpha', path.join(alphaRoot, 'src/voyage-card.html'), sibling);
    assert.deepEqual((await lsp.diagnostics(alpha)).items, []);
  } finally { if (saved) writeTransition(html, dirty, disk); }
  await lsp.change(html, disk);
  await lsp.save(html);
  await compare('restored', disk, [], []);
  if (tasks) {
    const { value } = await tasks.task(follow.name, follow.arguments);
    assert.equal(value.comparison, 'reported');
    assert.deepEqual([value.before, value.after, value.rows], [0, 0, []]);
    receipt.restoredDelta = value.totals;
  }
  return { phases, follow };
}

async function framework({ lsp, mcp, projectKey, app }, expected) {
  const params = { ...lsp.params(view(app)), compareTo: comparison.profile };
  const editor = await lsp.ask('aurelia/frameworkReport', params);
  const answer = await mcp.answer('aurelia_project_configurations', {
    ...select(projectKey), view: 'framework', compareTo: comparison.profile, page: { size: 100 },
  });
  assert.equal(editor.active.profile, 'installed');
  assert.equal(answer.value.active.profile, 'installed');
  assert.deepEqual(editor.active.packages, answer.value.active.packages);
  const selected = editor.active.packages.find(row =>
    row.name === '@aurelia/router' && row.importer === path.join(app, 'src/app.ts'));
  // Node's own cached package.json survives a removed package directory.
  // Ask a fresh process for independent resolution on each side of the swap.
  const resolved = execFileSync(process.execPath, ['-e',
    "console.log(require('node:module').createRequire(process.argv[1]).resolve('@aurelia/router'))",
    selected.importer], { encoding: 'utf8', windowsHide: true }).trim();
  assert.equal(selected.version, expected);
  assert.equal(selected.manifest, path.resolve(path.dirname(resolved), '../../package.json'));
  return selected;
}

async function migrate(ctx, report) {
  const { lsp } = ctx;
  const beta = { ...ctx, root, app: betaRoot, projectKey: 'review-beta' };
  const sibling = { ...ctx, root, app: alphaRoot, projectKey: 'review-alpha' };
  report.graph = {
    alpha: await framework(sibling, '2.0.0-rc.1'),
    beta: await framework(beta, '2.0.0-rc.2'),
  };
  const other = report.alpha = await review(sibling, 1);
  const first = report.beta = await review(beta, 4);
  record();
  report.crossed = await cross(beta, first);
  const preview = report.proposal = await plan(beta, first);
  const saved = text(router);
  const updated = saved.replace("id: 'reports', path: 'archive'", "id: 'records', path: 'archive'");
  assert.notEqual(updated, saved);
  writeTransition(router, saved, updated);
  try {
    report.routeChange = await stale(beta, first, preview);
    const fresh = await review(beta, 1);
    assert.notEqual(fresh.selection.revision, first.selection.revision);
    assert.deepEqual((await review(sibling, 1)).rows, other.rows);
  } finally { writeTransition(router, updated, saved); }
  const restored = await review(beta, 4);
  assert.deepEqual(restored.rows, first.rows);
  const second = await plan(beta, restored);
  // Only beta's real nested router is withheld. Its nearest replacement
  // is the workspace-hoisted alpha router; no fake manifest edits.
  const nested = path.join(betaRoot, 'node_modules/@aurelia/router');
  assert.equal(path.dirname(report.graph.beta.manifest), nested);
  const held = path.join(root, 'held-router');
  assert.ok(!existsSync(held));
  record();
  renameSync(nested, held);
  try {
    report.splitChange = await stale(beta, restored, second);
    report.split = await framework(beta, '2.0.0-rc.1');
    assert.equal(report.split.manifest, report.graph.alpha.manifest);
    assert.deepEqual((await review(sibling, 1)).rows, other.rows);
  } finally { renameSync(held, nested); }
  assert.deepEqual(await framework(beta, '2.0.0-rc.2'), report.graph.beta);
  assert.deepEqual((await review(beta, 4)).rows, first.rows);
  assert.deepEqual((await lsp.diagnostics(app)).items, []);
  const cache = await lsp.ask('aurelia/supportSnapshot', { identitySalt: randomBytes(32).toString('base64url') });
  const versions = report.checkers = cache.analysisCache.cachedApps.map(row => row.typeScript);
  assert.ok(versions.length > 0);
  for (const item of versions) {
    assert.equal(item.analyzerVersion, editors.candidate.analyzer);
    assert.equal(item.workspaceVersion, values.typescript);
    assert.equal(item.versionRelation, values.typescript === item.analyzerVersion
      ? 'same-version-different-package' : 'different-version');
  }
}

function installTool(artifact) {
  const dir = mkdtempSync(path.join(tmpdir(), 'paired MCP-'));
  write(path.join(dir, 'package.json'), { private: true, type: 'module', dependencies: {
    '@aurelia-ls/mcp': artifact.specifier, typescript: values.typescript,
  } });
  install(dir, values.offline);
  const tool = inspect(dir, artifact);
  assert.equal(tool.analyzer, values.typescript);
  return tool;
}

// Reusing the earlier JS object doesn't establish that those files are still
// the ones a restarted server will load. Re-read the actual install instead.
function checkTool(tool, artifact) {
  assert.deepEqual(inspect(path.resolve(tool.pkg, '../../..'), artifact), tool);
}

async function paired(side, editorSide, mcpSide) {
  const editor = editors[editorSide], artifact = artifacts[mcpSide];
  // Reuse the same installations for crossed pairs, never a previous session.
  const tool = result[mcpSide]?.tool ?? installTool(artifact);
  if (result[mcpSide]) checkTool(tool, artifact);
  assert.deepEqual(await inspectEditor(values[editorSide]), editor);
  assert.deepEqual(inspectApps(roots), installed);
  const report = result[side] = { editorSide, mcpSide, editor, artifact, tool };
  assert.deepEqual(fixtureInputs(root), result.sources);
  record();
  const lsp = await connectEditor(editor, root);
  try {
    for (const file of [app, html, ts, alpha, neighbor]) await lsp.open(file);
    const hosts = await connectMcp(tool, root, artifact);
    report.menus = hosts.menus;
    const { expert: mcp, tasks } = hosts;
    let compareCall;
    try {
      assert.equal(Boolean(tasks), mcpSide === 'candidate' || !values.historical);
      const ctx = { lsp, mcp, tasks, profile: comparison.profile };
      report.ownership = await ownership(ctx, report);
      report.rename = await rename(ctx);
      if (binding) await bindingCycle(ctx, report);
      record();
      const { phases, follow } = await diagnosticCycle(ctx, report);
      report.cycle = phases;
      compareCall = follow;
      record();
      if (side === 'candidate') await migrate(ctx, report);
    } finally { await hosts.close(); }
    await assert.rejects(mcp.client.listTools(), /not connected/i);
    if (tasks) await assert.rejects(tasks.client.listTools(), /not connected/i);
    // Disconnect one host without restarting its peer.
    checkTool(tool, artifact);
    const replacement = await connectMcp(tool, root, artifact);
    try {
      assert.deepEqual(replacement.menus, report.menus);
      assert.notEqual(replacement.expert.pid, mcp.pid);
      if (tasks) assert.notEqual(replacement.tasks.pid, tasks.pid);
      const ctx = { lsp, mcp: replacement.expert, tasks: replacement.tasks, profile: comparison.profile };
      assert.deepEqual(await rename(ctx), report.rename);
      if (binding) report.binding.reconnected = (await observeBinding(ctx, report, 'implicit')).outcome;
      if (tasks) {
        // A successful restart must not silently compare against a new baseline.
        const { value } = await ctx.tasks.task(compareCall.name, compareCall.arguments);
        assert.equal(value.comparison, 'unavailable');
        assert.match(value.reason, /expired baseline/i);
        report.expiredBaseline = value.reason;
      }
      if (side === 'candidate') {
        const fresh = await review({ ...ctx, app: betaRoot, projectKey: 'review-beta', root }, 4);
        assert.deepEqual(fresh.rows, report.beta.rows);
      }
      report.reconnected = true;
    } finally { await replacement.close(); }
  } finally { await lsp.close(); }
  assert.deepEqual(fixtureInputs(root), result.sources);
  console.log(side + ' paired protocol checks passed');
}

try {
  if (values.native) result.native = await (await import('./board.mjs')).witness(roots);
  await paired('release', 'release', 'release');
  await paired('candidate', 'candidate', 'candidate');
  verifyPairs(result, false);
  if (values.mixed) {
    await paired('editorOnly', 'candidate', 'release');
    await paired('mcpOnly', 'release', 'candidate');
    await paired('rollback', 'release', 'release');
    verifyPairs(result, true);
  }
  if (values.native && binding) {
    result.native.binding = await witnessBinding(roots, binding);
    assert.deepEqual(fixtureInputs(root), result.sources);
  }
  for (const side of ['release', 'candidate']) {
    assert.deepEqual(await inspectEditor(values[side]), editors[side]);
    checkTool(result[side].tool, artifacts[side]);
  }
  assert.deepEqual(inspectApps(roots), installed);
  result.verified = true;
} finally { record(); }
