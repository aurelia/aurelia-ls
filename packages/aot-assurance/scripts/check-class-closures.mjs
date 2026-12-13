// node scripts/check-class-closures.mjs <installed RC.2 consumer>
// Only the existing browser oracle and the experimental packaging transform come from this workspace.
import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire, SourceMap } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { assertBuiltInControllersExpectations, runBuiltInControllersLane } from '../out/built-in-controllers-scenario.js';
import { classClosurePlugin } from './experimental-class-closures.mjs';

const directory = process.argv[2] ?? process.env.AURELIA_AOT_CLOSURE_CONSUMER;
assert.ok(directory, 'Provide the installed RC.2 consumer directory');
const base = resolve(directory);
const consumer = createRequire(resolve(base, 'package.json'));
const { build } = await import(pathToFileURL(consumer.resolve('vite')));
const { aureliaAot } = await import(pathToFileURL(resolve(base, 'node_modules/@aurelia-ls/aot-vite/out/index.js')));
const { SemanticAotArtifactProvider } = await import(pathToFileURL(resolve(base, 'node_modules/@aurelia-ls/aot/out/index.js')));
const official = consumer('@aurelia/vite-plugin');
const root = resolve(import.meta.dirname, '../../semantic-runtime/fixtures/pressure/template-controller-built-ins');
const include = root.replaceAll('\\', '/') + '/src/**/*.{ts,js,html}';
const conventions = { include, standardDecoratorInclude: include, transformStandardDecorators: true, hmr: false };

// Trace a surviving operation through the minified chunk to the *unmodified* published ESM.
function checkMap(chunk, marker, entry) {
  const at = chunk.code.indexOf(marker);
  assert.notEqual(at, -1, marker);
  const lines = chunk.code.slice(0, at).split('\n');
  const pos = new SourceMap(chunk.map).findEntry(lines.length - 1, lines.at(-1).length);
  const index = chunk.map.sources.indexOf(pos.originalSource);
  const original = readFileSync(entry, 'utf8');
  assert.equal(hash('sha256', chunk.map.sourcesContent[index]), hash('sha256', original));
  assert.ok(original.split('\n')[pos.originalLine].slice(pos.originalColumn, pos.originalColumn + 40).includes(marker));
}

async function observe(browser, lane, output) {
  const server = createServer((request, response) => {
    const file = output.find(item => request.url === '/' + item.fileName || request.url === '/' && item.fileName === 'index.html');
    if (!file) return response.writeHead(request.url === '/favicon.ico' ? 204 : 404).end();
    response.setHeader('content-type', file.type === 'chunk' ? 'text/javascript' : 'text/html');
    response.end(file.type === 'chunk' ? file.code : file.source);
  });
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
  try {
    const transcript = await runBuiltInControllersLane(browser, lane, 'http://127.0.0.1:' + server.address().port);
    assertBuiltInControllersExpectations(transcript);
    return transcript.semantic;
  } finally { await new Promise(done => server.close(done)); }
}

const smoke = { base, profile: 'all', policy: 'package-jit-smoke', evidence: () => null };
const { plugin, alias } = classClosurePlugin(smoke);
const html = alias['@aurelia/runtime-html'];
const source = readFileSync(html, 'utf8');
assert.throws(() => plugin.transform(source + ' ', html), /transform digest/);
assert.throws(() => plugin.transform(source, html + '?other'), /foreign framework/);
assert.throws(() => classClosurePlugin({ ...smoke, profile: '../other' }), /unknown profile/);
assert.throws(() => classClosurePlugin({ ...smoke, profile: ['all'] }), /unknown profile/);
const identity = classClosurePlugin({ ...smoke, profile: 'identity', policy: 'strict-reduced' });
assert.equal(identity.plugin.transform(source, html.replace(/^[A-Z]:/, drive => drive.toLowerCase())), undefined);
assert.equal(identity.receipts.length, 0);
assert.throws(() => identity.plugin.generateBundle(null, {}), /mixed or open demand/);
assert.throws(() => classClosurePlugin({ ...smoke, policy: 'strict-reduced',
  evidence: () => ({ compilation: { mode: 'hybrid' } }) }).plugin.transform(source, html), /mixed or open demand/);

const browser = await chromium.launch();
try {
  let reference;
  for (const mode of ['jit', 'jit-package', 'aot-package']) {
    const strict = mode === 'aot-package';
    const provider = new SemanticAotArtifactProvider();
    let session;
    const experiment = classClosurePlugin(strict
      ? { base, profile: 'all', policy: 'strict-reduced', evidence: () => session?.evidence() }
      : smoke);
    const compiler = strict ? aureliaAot({
      provider: { async openBuild(input) { session = await provider.openBuild(input); return session; } },
      compilationMode: 'strict', runtimeConfiguration: 'require-replaceable', conventions, receipt: {},
    }) : (official.default ?? official)(conventions);
    const { output } = await build({
      root, configFile: false, publicDir: false, mode: 'production', logLevel: 'error', resolve: { alias },
      plugins: [compiler, mode === 'jit' ? [] : experiment.plugin],
      build: { write: false, sourcemap: 'hidden', target: 'es2022', minify: 'oxc' },
    });
    const js = output.filter(file => file.type === 'chunk');
    assert.equal(js.length, 1);
    assert.equal(experiment.receipts.length, mode === 'jit' ? 0 : 2);
    checkMap(js[0], 'Case-#', html);
    if (!strict) checkMap(js[0], 'PART.PART.PART', alias['@aurelia/template-compiler']);
    const result = await observe(browser, strict ? 'aot' : 'jit', output);
    reference ??= result;
    assert.deepEqual(result, reference);
    console.log(mode, result.checkpoints.length, 'checkpoints', hash('sha256', js[0].code));
  }
} finally { await browser.close(); }
