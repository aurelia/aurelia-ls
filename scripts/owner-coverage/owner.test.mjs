import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';
import { inspectOwner, inspectTest } from './owner.mjs';

const source = 'packages/example/src/model/item.ts';
const emitted = 'packages/example/out/model/item.js';
const map = emitted + '.map';
const suite = 'packages/example/test/unit/item.test.ts';
const config = 'packages/example/tsconfig.json';
const sha = value => createHash('sha256').update(value).digest('hex');

function workspace(t, extra = {}) {
  const root = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'coverage input ')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = name => path.join(root, name);
  const write = (name, value) => {
    mkdirSync(path.dirname(file(name)), { recursive: true });
    writeFileSync(file(name), value);
  };
  write('tsconfig.base.json', JSON.stringify({ compilerOptions: {
    sourceMap: true, module: 'NodeNext', target: 'ES2023', verbatimModuleSyntax: true,
  } }));
  const project = {
    extends: '../../tsconfig.base.json', include: ['src'], compilerOptions: { rootDir: 'src', outDir: 'out', ...extra },
  };
  write(config, JSON.stringify(project));
  write('packages/example/package.json', '{"type":"module"}');
  const text = 'export function read() { return 7; }\n';
  write(source, text);
  write(suite, '// selected\n');
  // Independent ESM fixture emit. The preflight must infer the format from the
  // package and use the owning tsconfig's inherited sourceMap and directory layout.
  const { outputText: js, sourceMapText: mapping } = ts.transpileModule(text, {
    fileName: file(source),
    compilerOptions: {
      module: ts.ModuleKind.ESNext, sourceMap: true,
      rootDir: file('packages/example/src'), outDir: file('packages/example/out'), ...extra,
    },
  });
  write(emitted, js);
  write(map, mapping);
  return { root, file, write, text, js, mapping, project };
}

test('binds one physical package source, emitted JS and map to the exact test file', t => {
  const { root, text, js, mapping } = workspace(t);
  assert.deepEqual(inspectOwner(root, source), {
    source, emitted, map, sha256: { source: sha(text), emitted: sha(js), map: sha(mapping) },
  });
  assert.equal(inspectTest(root, suite), sha('// selected\n'));
});

test('rejects substitutions of equal length and ambiguous or missing maps', t => {
  const { root, file, write, text, js, mapping } = workspace(t);
  const check = () => inspectOwner(root, source);
  write(source, text.replace('7', '8'));
  assert.throws(check, /mismatched coverage JS/);
  write(source, text);
  write(emitted, js.replace('7', '9'));
  assert.throws(check, /mismatched coverage JS/);
  write(emitted, js);
  const wrong = JSON.parse(mapping);
  wrong.sources.push('../../src/other/item.ts');
  write(map, JSON.stringify(wrong));
  assert.throws(check, /mismatched coverage map/);
  write(map, mapping.replace('AAAA', 'AACA'));
  assert.throws(check, /mismatched coverage map/);
  rmSync(file(map));
  assert.throws(check, /Missing coverage input: .*item\.js\.map/);
  write(map, mapping);
  assert.equal(check().sha256.source, sha(text));
});

test('rejects nonmembers and a moved output even if orphaned JS still matches', t => {
  const { root, write, project } = workspace(t);
  write('packages/example/src/other.ts', 'export {};');
  write(config, JSON.stringify({ ...project, exclude: ['src/model'] }));
  assert.throws(() => inspectOwner(root, source), /not selected/);
  project.compilerOptions.outDir = 'dist';
  write(config, JSON.stringify(project));
  assert.throws(() => inspectOwner(root, source), /Expected one JS and source map pair/);
});

test('requires a local adjacent map, even when a remote map URL agrees with the compiler', t => {
  const { root } = workspace(t, { mapRoot: 'https://example.invalid/maps' });
  assert.throws(() => inspectOwner(root, source), /single adjacent mapping/);
});

test('does not normalize selector aliases, declarations or glob patterns into a selection', t => {
  const { root } = workspace(t);
  for (const bad of [suite, './' + source, source.replace('item.ts', 'item.d.ts'), source.replace('model/', 'model/../model/'),
    source.replace('model/', '*/'), source.replaceAll('/', '\\')]) {
    assert.throws(() => inspectOwner(root, bad), /exact packages/);
  }
  for (const bad of [source, './' + suite, suite.replace('unit/', '**/'), suite.replace('unit/', '../test/unit/')]) {
    assert.throws(() => inspectTest(root, bad), /exact packages/);
  }
  assert.throws(() => inspectTest(root, suite.replace('item', 'missing')), /Missing coverage input/);
});

test('refuses linked directories and multiply-linked artifacts', t => {
  const { root, file } = workspace(t);
  symlinkSync(file('packages/example/test/unit'), file('packages/example/test/link'),
    process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => inspectTest(root, suite.replace('unit/', 'link/')), /unaliased/);
  linkSync(file(emitted), file(emitted + '.copy'));
  assert.throws(() => inspectOwner(root, source), /unaliased/);
});
