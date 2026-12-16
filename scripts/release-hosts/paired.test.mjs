import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { versionPackages } from '../release-workspace.mjs';
import { verifyPairs } from './pairing.mjs';
import { offset } from './review.mjs';
import { stage } from './stage.mjs';

test('one-host upgrades follow that host even with the same version and identical edit counts', () => {
  const legacy = ['query'];
  const hit = ['vendor/card-kit/src/index.js'];
  const pair = (editor, mcp) => ({
    editor: { archive: editor, version: '0.5.5' }, tool: { archive: mcp, version: '0.3.4' }, artifact: { sha256: mcp },
    menus: mcp === 'old' ? { published: legacy } : { default: ['tasks'], expert: legacy },
    linkedCard: { definition: editor === 'old' ? [] : hit, hover: editor === 'old' ? null : 'ReleaseCard',
      alpha: mcp === 'old' ? [] : hit, beta: [] },
    reconnected: true, cycle: { dirty: { editor: [['typo', 5, 6]], agent: [] } }, ownership: 'beta', rename: [[11, 12]],
  });
  const receipt = { roots: { templateImport: true }, release: pair('old', 'old'), candidate: pair('new', 'new'),
    editorOnly: pair('new', 'old'), mcpOnly: pair('old', 'new') };
  verifyPairs(receipt, true);
  for (const change of [
    run => { run.mcpOnly = run.candidate; },
    run => { run.editorOnly.linkedCard.alpha = hit; },
    run => { run.mcpOnly.rename = [[13, 14]]; },
    run => { run.mcpOnly.cycle.dirty.agent = run.mcpOnly.cycle.dirty.editor; },
    run => { run.candidate.menus.expert = ['another-tool']; },
    run => { run.editorOnly.artifact.sha256 = 'new'; },
    run => { run.release.linkedCard.definition = hit; },
  ]) {
    const changed = structuredClone(receipt);
    change(changed);
    assert.throws(() => verifyPairs(changed, true));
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
