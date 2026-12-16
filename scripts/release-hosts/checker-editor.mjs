// Read-only consumer of a local checker.mjs TypeScript 7 experiment. No
// native VS Code provider or TypeScript 7 support is implied by a green run.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkerInputs, read, sha } from './install.mjs';
import { connectEditor, inspectEditor, text } from './lsp.mjs';
import { offset } from './review.mjs';

const [installation, receipt] = process.argv.slice(2);
const { app, layout, checks, verified, version, host, inputs } = read(receipt);
assert.ok(verified && ['7.0.2', '7.1.1-rc'].includes(version) && ['dual', 'sidecar'].includes(layout));
assert.equal(host.platform, process.platform);
assert.deepEqual(checks.unicode, { native: 0, analyzer: [2322] });
const verifyInputs = () => assert.deepEqual(checkerInputs(app, layout), inputs,
  'Missing or changed checker inputs: rerun checker.mjs and use its intact fixture');
verifyInputs();
const ts = path.join(app, 'src/app.ts');
const view = path.join(app, 'src/app.html');
const source = text(ts);
const html = text(view);
const editor = await inspectEditor(installation);
const lsp = await connectEditor(editor, app);
const result = { editor, layout, receipt: sha(receipt), ts: sha(ts), html: sha(view) };
try {
  await lsp.open(ts);
  await lsp.open(view);
  for (const [phase, image] of [['unicode', source], ['ascii', source.replaceAll('😀', 'A')], ['reverted', source]]) {
    if (phase !== 'unicode') await lsp.change(ts, image);
    const report = await lsp.diagnostics(view);
    const actual = result[phase] = report.items.map(item => ({
      kind: item.code, start: offset(html, item.range.start), end: offset(html, item.range.end),
    }));
    // Problems show the authored cause; raw MCP facts may additionally
    // include TypeScript projection evidence for the same range.
    const expected = checks[phase + '-view'].filter(row => row.kind === 'missing-expression-member')
      .map(({ kind, start, end }) => ({ kind, start, end }));
    assert.deepEqual(actual, expected);
    if (phase !== 'ascii') assert.equal(html.slice(actual[0].start, actual[0].end), 'nativeOnly');
  }
  const rename = await lsp.ask('aurelia/renameFromTs', {
    ...lsp.params(ts), position: { line: 5, character: 4 }, newName: 'welcome',
  });
  assert.equal(rename.status, 'success');
  const edits = result.edits = rename.workspaceEdit.documentChanges.flatMap(change => {
    const file = fileURLToPath(change.textDocument.uri);
    assert.equal(change.textDocument.version, lsp.params(file).documentVersion);
    return change.edits.map(edit => {
      const start = offset(text(file), edit.range.start);
      const end = offset(text(file), edit.range.end);
      return [path.relative(app, file).split(path.sep).join('/'), start, end, text(file).slice(start, end), edit.newText];
    });
  });
  assert.deepEqual(edits.sort(), checks.rename.sort());
  const snapshot = await lsp.ask('aurelia/supportSnapshot', { identitySalt: randomBytes(32).toString('base64url') });
  const [tsInfo] = snapshot.analysisCache.cachedApps.map(row => row.typeScript);
  assert.equal(tsInfo.analyzerVersion, editor.analyzer);
  assert.equal(tsInfo.workspaceVersion, checks.identity.typeScript.workspace.version);
  assert.equal(tsInfo.versionRelation, 'different-version');
  result.checker = tsInfo;
} finally { await lsp.close(); }
verifyInputs();
result.verified = true;
console.log(JSON.stringify(result, null, 2));
