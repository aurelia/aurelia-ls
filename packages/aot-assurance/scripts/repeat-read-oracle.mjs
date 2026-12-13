// node scripts/repeat-read-oracle.mjs <installed consumer> [app-repeat-view|app-repeat-realistic|app-repeat-scope ...]
// Untimed behavior only. The optional counters change the program and are never a size or speed control.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { countCallsPlugin } from './repeat-read-counts.mjs';
import { repeatJourney } from './repeat-read-journey.mjs';

export { countCallsPlugin };

const source = resolve(import.meta.dirname, '../../aot-benchmarks/fixtures/repeat/benchmarks');
const apps = new Map([
  ['app-repeat-view', ['app']],
  ['app-repeat-realistic', ['app', 'benchmark-task-row']],
  ['app-repeat-scope', ['scope-control']],
  ['app-repeat-renderer', ['renderer-control']],
]);
const utilities = ['assert-render.js', 'realistic-data.js', 'data.js', 'start-application.mjs'];
const hash = body => createHash('sha256').update(body).digest('hex');
export const openBrowser = () => chromium.launch();

function stage(project, app) {
  const manifest = {};
  const copy = (name, file) => {
    const bytes = readFileSync(file);
    manifest[name] = hash(bytes);
    writeFileSync(join(project, name), bytes);
  };
  mkdirSync(join(project, app));
  mkdirSync(join(project, 'utils'));
  const supplemental = app === 'app-repeat-scope' ? 'index.js' : app === 'app-repeat-renderer' ? 'renderer.js' : null;
  copy(app + '/index.js', supplemental
    ? resolve(import.meta.dirname, '../fixtures/repeat-scope', supplemental) : join(source, app, 'index.js'));
  for (const file of utilities) copy('utils/' + file, join(source, 'utils', file));
  return manifest;
}

function checkCompilation(app, evidence, receipt, modules) {
  assert.equal(evidence.compilation.mode, 'strict');
  assert.equal(evidence.compilation.fallbackScope, 'none');
  assert.equal(evidence.runtimeConfiguration.mode, 'require-replaceable');
  const { occurrences } = evidence.runtimeConfiguration;
  assert.ok(occurrences.length && occurrences.every(row => row.disposition === 'replaced'));
  assert.deepEqual(evidence.artifacts.map(row => row.definitionName).sort(), apps.get(app));
  return {
    compilation: evidence.compilation.mode,
    configuration: evidence.runtimeConfiguration.mode,
    payloads: evidence.artifacts.map(row => {
      assert.equal(row.needsCompile, false);
      const payload = receipt.artifacts.find(r => r.compilerVariantKey === row.compilerVariantKey);
      assert.ok(payload, 'no Vite receipt for ' + row.definitionName);
      const renderedLength = modules[payload.virtualId]?.renderedLength;
      assert.ok(renderedLength > 0, 'unrendered ' + row.definitionName);
      return { name: row.definitionName, digest: row.digest, renderedLength };
    }),
  };
}

/**
 * Compile in a disposable subdirectory of the caller's installation. An experiment
 * can inject an in-process provider via configure or supply extra Vite plugins.
 * The ordinary build and all comparisons keep the submitted application unchanged.
 */
export async function buildRepeat({ installedRoot, app, mode, plugins = [], diagnostics = false, configure }) {
  assert.ok(apps.has(app), 'unknown repeat control: ' + app);
  assert.ok(mode === 'jit' || mode === 'aot');
  const installation = resolve(installedRoot);
  const lockFile = join(installation, 'package-lock.json');
  const project = mkdtempSync(join(installation, 'repeat-read-'));
  try {
    const manifest = stage(project, app);
    const root = join(project, app);
    const entry = join(root, 'index.js');
    const tools = join(project, 'tools.mjs');
    writeFileSync(tools, `export { build } from 'vite';
export { default as official } from '@aurelia/vite-plugin';
export { SemanticAotArtifactProvider } from '@aurelia-ls/aot';
export { aureliaAot } from '@aurelia-ls/aot-vite';`);
    const { build, official, SemanticAotArtifactProvider, aureliaAot } = await import(pathToFileURL(tools));
    const provider = new SemanticAotArtifactProvider();
    const include = root.replaceAll('\\', '/') + '/**/*.{ts,js,mjs,html}';
    const conventions = { include, standardDecoratorInclude: include, transformStandardDecorators: true };
    let receipt;
    const aotOptions = {
      provider, compilationMode: 'strict', runtimeConfiguration: 'require-replaceable',
      nominatedEntry: {
        sourceFilePath: entry, callable: { kind: 'export', name: 'start' },
        arguments: [
          { kind: 'host-environment', path: "document.querySelector('#app')" },
          app === 'app-repeat-view' ? { kind: 'primitive', value: 1000 } : { kind: 'array', elements: [] },
        ],
      },
      conventions, receipt: { onReceipt(value) { receipt = value; } },
    };
    const buildOptions = {
      root, configFile: false, mode: 'production', logLevel: 'error', resolve: { preserveSymlinks: true },
      plugins: [...plugins],
      build: {
        write: false, copyPublicDir: false, sourcemap: false, minify: 'oxc', target: 'es2022',
        lib: { entry, formats: ['es'], fileName: () => 'app.js' },
        rolldownOptions: {
          preserveEntrySignatures: 'strict',
          output: { codeSplitting: false, comments: false, minify: true },
        },
      },
    };
    await configure?.({ root, entry, provider, aotOptions, buildOptions });
    buildOptions.plugins.unshift(mode === 'aot'
      ? aureliaAot(aotOptions)
      : official({ ...conventions, useDev: false, hmr: false }));
    if (diagnostics) buildOptions.plugins.push(countCallsPlugin());
    const outputs = await build(buildOptions);
    const chunks = [outputs].flat().flatMap(o => o.output).filter(item => item.type === 'chunk');
    assert.equal(chunks.length, 1, 'expected a standalone repeat entry');
    for (const [file, digest] of Object.entries(manifest)) {
      assert.equal(hash(readFileSync(join(project, file))), digest, 'changed repeat input: ' + file);
    }
    const { code, map, modules } = chunks[0];
    if (buildOptions.build.sourcemap) assert.ok(map?.mappings, 'expected a final Vite source map');
    const proof = {
      app, mode, diagnostics, manifest,
      lock: existsSync(lockFile) ? hash(readFileSync(lockFile)) : null,
      bytes: Buffer.byteLength(code), sha256: hash(code),
      ...(mode === 'aot' ? checkCompilation(app, aotOptions.provider.evidence(), receipt, modules) : {}),
    };
    return { code, map: map ?? null, proof };
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
}

/** Exercise supplied single-file ESM without reinterpreting or transforming it. */
export async function exerciseRepeat(browser, { app, code, diagnostics = false, dataOnly = false, journey = repeatJourney }) {
  assert.ok(apps.has(app), 'unknown repeat control: ' + app);
  assert.equal(typeof code, 'string');
  const modules = new Map([
    ['/app.js', code],
    ...utilities.map(file => ['/utils/' + file, readFileSync(join(source, 'utils', file))]),
  ]);
  const page = await browser.newPage({ serviceWorkers: 'block' });
  const errors = [];
  let response;
  page.on('pageerror', err => errors.push(err.stack));
  page.on('console', message => errors.push(message.type() + ':' + message.text()));
  page.on('response', r => { if (r.url().endsWith('/app.js')) response = r; });
  try {
    await page.route('**/*', route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' });
      if (!modules.has(path)) return route.abort();
      return route.fulfill({ contentType: 'text/javascript', body: modules.get(path) });
    });
    await page.goto('http://repeat.invalid/');
    const result = await page.evaluate(journey, { app, diagnostics, dataOnly });
    assert.deepEqual(errors, []);
    assert.equal(hash(await response.body()), hash(code));
    if (diagnostics) {
      assert.ok(result.calls.some(row => Object.keys(row.counts).length > 0), 'repeat counters did not run');
    }
    return { ...result, sha256: hash(code) };
  } finally {
    await page.close();
  }
}

async function main(installedRoot, selection) {
  assert.ok(installedRoot, 'Provide a consumer with the private kit and the Aurelia framework installed.');
  const browser = await openBrowser();
  try {
    for (const app of selection.length ? selection : apps.keys()) {
      const results = {};
      for (const mode of ['jit', 'aot']) {
        const { code, proof } = await buildRepeat({ installedRoot, app, mode });
        const { transcript } = await exerciseRepeat(browser, { app, code });
        results[mode] = { proof, transcript };
      }
      assert.deepEqual(results.aot.proof.manifest, results.jit.proof.manifest);
      assert.deepEqual(results.aot.transcript, results.jit.transcript, app);
      console.log(JSON.stringify({ app, browser: browser.version(), ...results }));
    }
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main(process.argv[2], process.argv.slice(3));
}
