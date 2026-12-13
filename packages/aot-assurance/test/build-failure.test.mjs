import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import test from 'node:test';
import { SemanticAotArtifactProvider } from '@aurelia-ls/aot';
import { aureliaAot } from '@aurelia-ls/aot-vite';
import { build } from 'vite';

const framework = resolve(import.meta.dirname, '../../../aurelia/packages');
const fixture = resolve(import.meta.dirname, '../fixtures/hybrid-runtime');
const panel = 'src/runtime-panel.html';

test('a late runtime-source refusal or a failing receipt callback retires build evidence before retry', async t => {
  const root = await mkdtemp(resolve(tmpdir(), 'aot-output-failure-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const name of ['src', 'index.html']) {
    await cp(resolve(fixture, name), resolve(root, name), { recursive: true });
  }
  const config = JSON.parse(await readFile(resolve(fixture, 'tsconfig.json'), 'utf8'));
  config.compilerOptions.paths = {
    aurelia: [resolve(framework, 'aurelia/dist/types/index.d.ts')],
    '@aurelia/*': [resolve(framework, '*/dist/types/index.d.ts')],
  };
  await writeFile(resolve(root, 'tsconfig.json'), JSON.stringify(config));
  const original = await readFile(resolve(root, panel), 'utf8');
  const provider = new SemanticAotArtifactProvider();
  let fault;
  let notifications = 0;
  let loaded = false;
  const preset = aureliaAot({
    provider, compilationMode: 'hybrid', runtimeTemplates: [panel],
    conventions: { include: '**/src/**/*.{ts,js,html}', transformStandardDecorators: true },
    receipt: { onReceipt() {
      notifications++;
      if (fault === 'receipt') throw new Error('test receipt rejected the bundle');
    } },
  });
  const control = {
    name: 'aot-output-failure-control', enforce: 'post',
    transform(code, id) {
      if (id.endsWith('runtime-panel.$au.ts') && code.includes('Quote for')) loaded = true;
    },
    async renderStart() {
      if (fault === 'late edit') {
        assert.ok(loaded, 'edit only after Vite loaded the original runtime template');
        await writeFile(resolve(root, panel), original.replace('Quote for', 'Estimate for'));
      }
    },
  };
  const compile = () => build({
    root, configFile: false, mode: 'production', logLevel: 'silent',
    plugins: [...preset, control],
    resolve: {
      alias: Object.fromEntries([
        'aurelia', 'kernel', 'runtime-html', 'expression-parser', 'runtime', 'template-compiler', 'platform', 'platform-browser',
      ].map(name => [name === 'aurelia' ? name : '@aurelia/' + name, resolve(framework, name, 'dist/esm/index.mjs')])),
    },
    build: { write: false, sourcemap: true },
  });

  const failures = [];
  for (const [phase, reason] of [
    ['late edit', /runtime-panel\.html.*differs from the admitted AOT build input/],
    ['receipt', /test receipt rejected the bundle/],
  ]) {
    fault = phase;
    loaded = false;
    await assert.rejects(compile(), reason);
    assert.ok(loaded);
    failures.push({ phase, notifications, published: provider.evidence()?.generation ?? null });
    await writeFile(resolve(root, panel), original);
  }
  fault = undefined;
  const { output } = await compile();
  assert.ok(output.some(asset => asset.type === 'chunk' && asset.isEntry));
  assert.deepEqual(provider.evidence().artifacts.map(row => row.definitionName).sort(), ['delivery-app', 'delivery-summary']);
  assert.equal(notifications, 2);
  assert.deepEqual(failures, [
    { phase: 'late edit', notifications: 0, published: null },
    { phase: 'receipt', notifications: 1, published: null },
  ]);
});
