import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { versionPackages } from '../release-workspace.mjs';
import { checkBinding, stageBinding } from './binding.mjs';
import { baselines, verifyPairs, writeTransition } from './pairing.mjs';
import { historicalProfile, offset, reviewTarget } from './review.mjs';
import { stage } from './stage.mjs';

const hit = ['vendor/card-kit/src/index.js'];

function sample(baseline) {
  const historical = baseline === 'historical';
  const pin = baselines[baseline];
  const queries = ['query'];
  function pair(newEditor, newTool) {
    const hasEditor = !historical || newEditor;
    const hasTool = !historical || newTool;
    const archive = newTool ? 'candidate-mcp' : pin.tarball;
    const report = {
      editor: { archive: newEditor ? 'candidate-vsix' : pin.archive, version: historical ? '0.5.5' : '0.6.0',
        sha256: newEditor ? 'server2' : 'server1' },
      tool: { archive, version: historical ? '0.3.4' : '0.4.0', runtime: { core: newTool ? 'core2' : 'core1' } },
      artifact: { sha256: archive },
      menus: hasTool ? { default: ['tasks'], expert: queries } : { published: queries },
      linkedCard: { definition: hasEditor ? hit : [], hover: hasEditor ? 'ReleaseCard' : null,
        alpha: hasTool ? hit : [], beta: [] },
      reconnected: true, cycle: { dirty: { editor: [['typo', 5, 6]], agent: [] } }, ownership: 'beta', rename: [[11, 12]],
    };
    if (!historical) {
      const implicit = blocked => blocked ? { reason: 'source-not-editable', edits: [] } : { edits: [10, 20, 30] };
      const atTarget = () => ({ editor: implicit(newEditor), mcp: implicit(newTool) });
      report.binding = { implicit: atTarget(), restored: atTarget(), reconnected: atTarget(), held: 'stale',
        explicit: { editor: { edits: [11, 21, 31] }, mcp: { edits: [11, 21, 31] } } };
    }
    return report;
  }
  const comparison = reviewTarget(historicalProfile);
  const { profile: target, revision } = comparison;
  const review = () => ({ selection: { target }, resume: { compareTo: target }, targetRevision: revision });
  const candidate = {
    ...pair(true, true), alpha: review(), beta: review(),
    proposal: { replay: { target }, taskSite: { arguments: { compareTo: target } } },
  };
  return { baseline, comparison, roots: { templateImport: true }, release: pair(false, false), candidate,
    editorOnly: pair(true, false), mcpOnly: pair(false, true), rollback: pair(false, false) };
}

function mutations(baseline, changes) {
  const receipt = sample(baseline);
  verifyPairs(receipt, true);
  for (const change of changes) {
    const changed = structuredClone(receipt);
    change(changed);
    assert.throws(() => verifyPairs(changed, true), String(change));
  }
}

test('replay the historical HTML-only contrast only with the pre-task pins', () => {
  mutations('historical', [
    run => { run.baseline = 'published'; },
    run => { run.editorOnly.linkedCard.alpha = hit; },
    run => { run.release.linkedCard.definition = hit; },
    run => { run.candidate.menus.expert = ['another-tool']; },
  ]);
});

test('one-host upgrades follow that host even with the same version, menus and linked imports', () => {
  mutations('published', [
    run => { run.baseline = 'historical'; },
    run => { run.release.editor.archive = baselines.historical.archive; },
    run => { run.candidate.editor.sha256 = run.release.editor.sha256; },
    run => { run.candidate.tool.runtime = run.release.tool.runtime; },
    run => { run.mcpOnly = run.candidate; },
    run => { run.mcpOnly.rename = [[13, 14]]; },
    run => { run.mcpOnly.cycle.dirty.agent = run.mcpOnly.cycle.dirty.editor; },
    run => { run.editorOnly.artifact.sha256 = 'candidate-mcp'; },
    run => { run.editorOnly.binding.implicit.editor = run.release.binding.implicit.editor; },
    run => { run.mcpOnly.binding.restored.mcp = run.release.binding.restored.mcp; },
    run => { run.candidate.binding.implicit = run.release.binding.implicit; },
    run => { run.release.binding.implicit = run.candidate.binding.implicit; },
    run => { run.editorOnly.binding.explicit.mcp.edits[1]++; },
    run => { run.mcpOnly.binding.held = 'available'; },
    run => { run.rollback.binding.reconnected = run.candidate.binding.reconnected; },
    run => { run.rollback.reconnected = false; },
    run => { delete run.rollback; },
  ]);
});

test('do not transfer router evidence between profiles sharing the same route outcomes', () => {
  const candidate = reviewTarget('candidate-5e3888dfe6');
  const freeze = reviewTarget('freeze-5ca34bb1f0');
  assert.equal(candidate.revision, '5e3888dfe60c4d38ccb96f9056b0c16a4ee59d48');
  assert.equal(freeze.revision, '5ca34bb1f0698bcbba3da94c1ee6a2b68a9d453d');
  assert.equal(reviewTarget(historicalProfile).profile, 'redesign-2595-a46dfd2565');
  for (const profile of [undefined, 'master', '2.0.0-rc.2', 'candidate-5ca34bb1f0', '']) {
    assert.throws(() => reviewTarget(profile), /Unknown review profile/);
  }
  mutations('published', [
    run => { run.comparison = candidate; },
    run => { run.candidate.alpha.targetRevision = candidate.revision; },
    run => { run.candidate.beta.selection.target = freeze.profile; },
    run => { run.candidate.alpha.resume.compareTo = freeze.profile; },
    run => { run.candidate.proposal.replay.target = candidate.profile; },
    run => { run.candidate.proposal.taskSite.arguments.compareTo = candidate.profile; },
  ]);
});

test('a later fixture transition cannot erase a write to the file under test', t => {
  const roots = stage('5.9.3');
  t.after(() => rmSync(roots.root, { force: true, recursive: true }));
  const { html, implicit, explicit } = stageBinding(roots);
  writeTransition(html, implicit, explicit);
  assert.throws(() => writeTransition(html, implicit, 'not reached'), /Unexpected modification/);
  assert.equal(readFileSync(html, 'utf8'), explicit);
  writeTransition(html, explicit, implicit);
  assert.equal(readFileSync(html, 'utf8'), implicit);
});

test('check both the exact property target and how to keep it intact', t => {
  const roots = stage('5.9.3');
  t.after(() => rmSync(roots.root, { force: true, recursive: true }));
  const { plans, implicit, explicit } = stageBinding(roots);
  const target = plans.implicit[0];
  const [file, start, end] = target;
  assert.equal(implicit.slice(start, end + 5), 'disabled.bind');
  assert.equal(explicit.slice(start, end + 16), 'disabled.bind="disabled"');
  assert.equal(plans.explicit[0][1], start + 'disabled.bind="'.length);
  checkBinding({ edits: plans.explicit }, false, plans.explicit, target);
  for (const change of [
    edits => { edits[0] = target; },
    edits => { edits[1][0] = file.replace('beta', 'alpha'); },
    edits => { edits.pop(); },
    edits => { edits.push(target); },
    edits => { edits[2][3] = 'wrong'; },
  ]) {
    const edits = structuredClone(plans.explicit);
    change(edits);
    assert.throws(() => checkBinding({ edits }, false, plans.explicit, target));
  }
  const refusal = { reason: 'source-not-editable', edits: [],
    message: 'Implicit binding ' + file + '@' + start + '..' + end + ': give it an explicit value.' };
  checkBinding(refusal, true, plans.implicit, target);
  for (const mutation of [{ reason: 'name-conflict' }, { edits: [target] },
    { message: refusal.message.replace('beta', 'alpha') }, { message: refusal.message.replace('explicit', 'implicit') }]) {
    assert.throws(() => checkBinding({ ...refusal, ...mutation }, true, plans.implicit, target));
  }
});

test('editor ranges are UTF-16 offsets including CRLF and astral text', () => {
  const contents = '🌊\r\n<!-- 🌊 -->hello\r\n';
  assert.equal(offset(contents, { line: 1, character: 11 }), contents.indexOf('hello'));
  assert.equal(offset(contents, { line: 2, character: 0 }), contents.length);
  assert.throws(() => offset(contents, { line: 0, character: 3 }));
  assert.throws(() => offset(contents, { line: 3, character: 0 }));
});

test('stage two otherwise separate routed apps, one linked card and a plain neighbor', t => {
  const { root, alphaRoot, betaRoot, neighbor } = stage('5.9.3');
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const read = (file, name) => readFileSync(path.join(file, name), 'utf8');
  for (const [app, rc] of [[alphaRoot, 1], [betaRoot, 2]]) {
    const pkg = JSON.parse(read(app, 'package.json'));
    for (const dep of versionPackages) assert.equal(pkg.dependencies[dep], '2.0.0-rc.' + rc);
    assert.equal(pkg.devDependencies.typescript, '5.9.3');
    assert.equal(!!pkg.dependencies['@release/card-kit'], rc === 1);
    assert.equal(read(app, 'src/app.html').includes('<release-card>'), rc === 1);
    assert.equal(read(app, 'src/main.ts').includes('register(ReleaseCard,'), rc === 1);
    assert.equal(read(app, 'src/app.ts').includes("id: 'reports', path: 'archive'"), rc === 2);
    assert.ok(read(app, 'src/app.ts').includes("id: 'reports', path: 'summary'"));
    assert.ok(read(app, 'src/app.html').includes('load="reports"'));
  }
  assert.match(readFileSync(neighbor, 'utf8'), /\r\n<!-- 🌊 -->\r\n/);
});

test('switch only alpha to an HTML-only bare package import without a registration fallback', t => {
  const { root, alphaRoot, betaRoot } = stage('6.0.3', true);
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const read = (file, name) => readFileSync(path.join(file, name), 'utf8');
  assert.equal(read(alphaRoot, 'src/main.ts'), read(betaRoot, 'src/main.ts'));
  assert.doesNotMatch(read(alphaRoot, 'src/main.ts'), /ReleaseCard|card-kit/);
  assert.equal(read(alphaRoot, 'src/app.html'),
    '<import from="@release/card-kit"></import>\n<release-card></release-card>\n' + read(betaRoot, 'src/app.html'));
});
