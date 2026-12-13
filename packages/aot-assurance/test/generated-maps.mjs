import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { SourceMap } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, resolve } from 'node:path';
import test from 'node:test';

import { SemanticAotArtifactProvider } from '@aurelia-ls/aot';
import { aureliaAot } from '@aurelia-ls/aot-vite';
import { build } from 'vite';

const fixture = resolve(import.meta.dirname, '../fixtures/local-templates');
const framework = resolve(import.meta.dirname, '../../../aurelia/packages');
const patch = 'local-aot-app.html';
const complete = 'convention-local-app.html';
const inline = 'owned-dependency.ts';

async function stage(root) {
  for (const name of ['src', 'index.html', 'package.json']) {
    await cp(resolve(fixture, name), resolve(root, name), { recursive: true });
  }
  const config = JSON.parse(await readFile(resolve(fixture, 'tsconfig.json'), 'utf8'));
  config.compilerOptions.paths = {
    aurelia: [resolve(framework, 'aurelia/dist/types/index.d.ts')],
    '@aurelia/*': [resolve(framework, '*/dist/types/index.d.ts')],
  };
  await writeFile(resolve(root, 'tsconfig.json'), JSON.stringify(config));

  // Perturb import order and source offsets in a private copy, never the canonical browser fixture.
  await writeFile(resolve(root, 'src/badge.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  const sources = new Map();
  for (const file of [patch, complete, inline]) {
    const path = resolve(root, 'src', file);
    const before = await readFile(path, 'utf8');
    const after = file === inline
      ? before.replace('>owned</small>', '>\\u03a9\\n&amp; ${ownedLabel}</small>')
        .replace('class OwnedDependency {', "class OwnedDependency { ownedLabel = 'owned';")
        .replace("host.removeAttribute('data-remove')", "host.setAttribute('data-remove', 'overwritten')")
      : before.replace('<owned-dependency ', '<img src="./badge.svg?v=2#logo"><span>R&amp;D</span>\n  <owned-dependency ');
    assert.notEqual(after, before);
    sources.set(file, after.replace(/\r?\n/g, '\r\n'));
    await writeFile(path, sources.get(file));
  }
  return sources;
}

function position(text, index) {
  const lines = text.slice(0, index).split('\n');
  return [lines.length - 1, lines.at(-1).length];
}

test('minified Vite maps keep authored operations across patches, locals, moves and generated gaps', async t => {
  const root = await mkdtemp(resolve(tmpdir(), 'aot-operation-maps-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sources = await stage(root);
  const provider = new SemanticAotArtifactProvider();
  const { output } = await build({
    root, configFile: false, mode: 'production', logLevel: 'silent',
    plugins: aureliaAot({
      provider,
      conventions: {
        include: root.replaceAll('\\', '/') + '/src/**/*.{ts,js,html}',
        transformStandardDecorators: true,
        templateAssets: { onMissing: 'error' },
      },
    }),
    resolve: {
      alias: Object.fromEntries(['aurelia', 'kernel', 'runtime-html', 'expression-parser', 'runtime'].map(name =>
        [name === 'aurelia' ? name : '@aurelia/' + name, resolve(framework, name, 'dist/esm/index.mjs')])),
    },
    define: { __AOT_ASSURANCE_LANE__: JSON.stringify('aot') },
    build: { write: false, minify: true, sourcemap: true, assetsInlineLimit: 0 },
  });
  assert.equal(provider.evidence().artifacts.length, 3);
  assert.ok(output.some(asset => asset.fileName.endsWith('.svg')));
  const chunk = output.find(asset => asset.type === 'chunk' && asset.isEntry);
  const payload = JSON.parse(output.find(asset => asset.fileName === chunk.fileName + '.map').source);
  const map = new SourceMap(payload);
  for (const [file, text] of sources) {
    const indexes = payload.sources.flatMap((source, i) => basename(source) === file ? [i] : []);
    assert.ok(indexes.length, file);
    for (const i of indexes) assert.equal(payload.sourcesContent[i], text, file);
  }

  function origins(pattern) {
    return Array.from(chunk.code.matchAll(pattern), match => {
      const entry = map.findEntry(...position(chunk.code, match.index));
      return entry.originalSource == null ? null
        : [basename(entry.originalSource), entry.originalLine, entry.originalColumn];
    });
  }
  function authored(file, needle, skip = 0) {
    const source = sources.get(file);
    const at = source.indexOf(needle);
    assert.notEqual(at, -1, needle);
    return [file, ...position(source, at + skip)];
  }

  // Test actual generated tokens, not merely a set of input file names in the map.
  assert.deepEqual(origins(/name:\s*["'`]ownedLabel["'`]/g), [authored(inline, '${ownedLabel}', 2)]);
  assert.deepEqual(origins(/name:\s*["'`]toggleOuter["'`]/g), [authored(patch, 'click.trigger="toggleOuter()')]);
  const bindings = origins(/name:\s*["'`]value["'`]/g);
  const writes = origins(/\.setAttribute\(["'`]src["'`]/g);
  const moved = origins(/\.createElement\(["'`]b["'`]\)/g);
  const literals = origins(/\.append\(["'`]R&D["'`]\)/g);
  for (const file of [patch, complete]) {
    assert.deepEqual(literals.filter(row => row?.[0] === file), [authored(file, 'R&amp;D')]);
    assert.deepEqual(writes.filter(row => row?.[0] === file), [authored(file, 'src="./badge.svg')]);
    assert.deepEqual(moved.filter(row => row?.[0] === file), [authored(file, '<b>bold:')]);
    // Both expressions are identical, but the hook moves the second node in front of the first.
    const bold = authored(file, 'bold:${value}', 'bold:${'.length);
    const span = authored(file, 'span:${value}', 'span:${'.length);
    assert.deepEqual(bindings.filter(row => row?.[0] === file && row[1] === bold[1]), [bold, span]);
  }
  const nested = authored(patch, 'class="nested-local">${value}', 'class="nested-local">${'.length);
  assert.deepEqual(bindings.filter(row => row?.[0] === patch && row[1] === nested[1]), [nested]);

  // Both newly created and overwritten attributes lose exact markup lineage. The hook's
  // own authored JS may also contain these tokens, but only in the inline TS source.
  for (const writes of [
    origins(/\.setAttribute\(["'`]data-hook-platform-document["'`]/g),
    origins(/\.setAttribute\(["'`]data-remove["'`]/g),
  ]) {
    assert.equal(writes.filter(row => row === null).length, 2);
    assert.ok(writes.every(row => row == null || row[0] === inline));
  }
});
