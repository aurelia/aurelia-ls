/* global window, document */
// The repository is the *observer*. Only the npm installation builds/typechecks either application.
import assert from 'node:assert/strict';
import { execFileSync, execSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { createRequire, SourceMap } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { gzipSync } from 'node:zlib';
import {
  assertScenarioBrowserEvidence, assertWrittenBuild, fixtureSourceTree, runBrowserBatch, StaticBuildServer,
} from '../out/index.js';

const assurance = resolve(import.meta.dirname, '..');
const workspace = resolve(assurance, '../..');
const artifacts = resolve(process.argv.slice(2).find(arg => arg !== '--keep') ?? join(assurance, '../aot-vite/.release'));
const manifest = readJSON(join(artifacts, 'manifest.json'));
const root = realpathSync(mkdtempSync(join(tmpdir(), 'aurelia-aot-consumer-')));
const env = { ...process.env };
delete env.NODE_OPTIONS;
delete env.NODE_PATH;
const options = { cwd: root, env, encoding: 'utf8' };
const summary = { root, node: process.version, npm: execSync('npm --version', options).trim(), ...manifest };
console.error('External consumer:', root);

try {
  assert.ok(!inside(workspace, root), 'Use a temporary directory outside the workspace');
  assert.equal(manifest.framework, '2.0.0-rc.2');
  const dependencies = {
    aurelia: manifest.framework, '@aurelia/vite-plugin': manifest.framework,
    '@aurelia/runtime-html': manifest.framework, vite: '8.2.2', typescript: '6.0.3', '@types/node': '22.19.11',
  };
  assert.deepEqual(manifest.packages.map(pkg => pkg.name), ['@aurelia-ls/aot', '@aurelia-ls/aot-vite']);
  for (const { name, filename, sha256 } of manifest.packages) {
    assert.equal(basename(filename), filename);
    const target = join(root, filename);
    copyFileSync(join(artifacts, filename), target);
    assert.equal(hash(readFileSync(target)), sha256);
    dependencies[name] = 'file:' + filename;
  }
  const consumer = { name: 'aurelia-aot-consumer', private: true, type: 'module', dependencies };
  writeFileSync(join(root, 'package.json'), JSON.stringify(consumer, null, 2));
  copyFileSync(join(import.meta.dirname, 'private-consumer.mts'), join(root, 'private-consumer.mts'));
  execSync('npm install --ignore-scripts --no-audit --no-fund --prefer-offline', options);
  execSync('npm ls --all --json', options); // catches missing transitive dependencies of bundled packages
  summary.install = checkInstall();
  summary.types = checkTypes();
  summary.recipe = checkDocumentedBuild();
  summary.strict = await exercise('local-templates', 'strict');
  summary.compatible = await exercise('compatible-hooks', 'compatible');
  summary.patchworks = await exercise('patchworks', 'strict');
  console.log(JSON.stringify(summary, null, 2));
  if (!process.argv.includes('--keep')) rmSync(root, { recursive: true, force: true });
} catch (error) {
  console.error('Kept failed installation:', root);
  throw error;
}

function readJSON(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function hash(data) {
  return createHash('sha256').update(data).digest('hex');
}

function scriptStats(script) {
  return { sha256: hash(script), bytes: script.length, gzip: gzipSync(script, { level: 9 }).length };
}

function checkDocumentedBuild() {
  const instructions = readFileSync(join(assurance, '../aot-vite/PRIVATE-INSTALL.md'), 'utf8');
  const example = instructions.match(/```js\r?\n(\/\/ vite\.config\.mjs[\s\S]*?)```/u)?.[1];
  assert.ok(example, 'Expected the copyable Vite configuration in the installation instructions.');
  const app = join(root, 'readme');
  mkdirSync(join(app, 'src'), { recursive: true });
  const put = (name, value) => writeFileSync(join(app, name), value);
  put('vite.config.mjs', example);
  put('index.html', '<!doctype html><my-app></my-app><script type="module" src="/src/main.ts"></script>');
  put('src/main.ts', "import Aurelia from 'aurelia'; import { MyApp } from './my-app'; await Aurelia.app(MyApp).start();");
  put('src/my-app.ts', "export class MyApp { message = 'hello' }");
  put('src/my-app.html', '<p>${message}</p>');
  put('tsconfig.json', JSON.stringify({
    compilerOptions: { target: 'ESNext', module: 'ESNext', moduleResolution: 'Bundler', strict: true, skipLibCheck: true },
    include: ['src'],
  }));
  const results = [];
  for (let run = 0; run < 2; run++) {
    execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build'], { ...options, cwd: app });
    const assets = join(app, 'dist/assets');
    const entries = readdirSync(assets).filter(name => name.endsWith('.js'));
    assert.equal(entries.length, 1);
    const entry = join(assets, entries[0]);
    assert.ok(readJSON(entry + '.map').sources.some(source => source.endsWith('/my-app.html')));
    const script = readFileSync(entry);
    assert.ok(script.includes('AOT expression parser has no precompiled'));
    results.push(scriptStats(script));
  }
  assert.deepEqual(results[0], results[1]);
  return { configSHA256: hash(example), builds: results };
}

function inside(base, path) {
  const part = relative(base, path);
  return !isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep);
}

function checkInstall() {
  const versions = {};
  const { packages } = readJSON(join(root, 'node_modules/.package-lock.json'));
  for (const [path, entry] of Object.entries(packages)) {
    assert.ok(!entry.link && inside(root, realpathSync(join(root, path))), path);
    const name = path.split('node_modules/').at(-1);
    if (!/^(aurelia$|@aurelia(-ls)?\/|vite$|typescript$|rolldown$)/.test(name)) continue;
    assert.ok(!Object.hasOwn(versions, name), 'Duplicate installed ' + name);
    if (name.startsWith('@aurelia/') || name === 'aurelia') assert.equal(entry.version, manifest.framework);
    versions[name] = entry.version;
  }
  assert.ok(packages['node_modules/@aurelia-ls/aot/node_modules/@aurelia-ls/semantic-runtime']?.inBundle);
  return { lockSHA256: hash(readFileSync(join(root, 'package-lock.json'))), versions };
}

function checkTypes() {
  const installed = createRequire(join(root, 'package.json'));
  const ts = installed('typescript');
  const compiler = {
    strict: true, noEmit: true, target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler, typeRoots: [join(root, 'node_modules/@types')], types: ['node'],
  };
  const program = ts.createProgram([join(root, 'private-consumer.mts')], compiler);
  const files = program.getSourceFiles();
  for (const file of files) assert.ok(inside(root, realpathSync(file.fileName)), file.fileName);
  const own = files.filter(f => f.fileName.includes('/@aurelia-ls/'));
  assert.ok(own.some(f => f.fileName.endsWith('/semantic-runtime/out/index.d.ts')));
  // RC.2 ships declaration errors. Require the exact same diagnostics without either private import,
  // rather than waiving errors in the dependency closure or skipping the private declarations.
  const control = join(root, 'official-control.mts');
  writeFileSync(control, 'import au from "@aurelia/vite-plugin"; import { build } from "vite"; void build({ plugins: au() });');
  const diagnostics = input => ts.getPreEmitDiagnostics(input).map(d => ({
    path: d.file && relative(root, d.file.fileName), start: d.start, code: d.code,
    message: ts.flattenDiagnosticMessageText(d.messageText, '\n'),
  }));
  const upstream = diagnostics(ts.createProgram([control], compiler));
  assert.ok(upstream.every(d => d.path?.startsWith(join('node_modules', '@aurelia') + sep)), JSON.stringify(upstream));
  assert.deepEqual(diagnostics(program), upstream, 'Private installation changed consumer type diagnostics');
  return { privateDeclarations: own.length, upstream };
}

async function exercise(scenario, mode) {
  const app = join(root, scenario);
  const fixture = join(assurance, 'fixtures', scenario);
  const sourceTree = await fixtureSourceTree(fixture);
  const inputs = ['index.html', 'tsconfig.json', 'src'];
  if (existsSync(join(fixture, 'public'))) inputs.push('public');
  for (const file of inputs) cpSync(join(fixture, file), join(app, file), { recursive: true });
  execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '--noEmit', '-p', scenario], options);
  const report = name => join(root, scenario + '-' + name + '.json');
  const observer = join(import.meta.dirname, 'observe-private-build.mjs');
  const lane = name => spawnSync(process.execPath, ['--experimental-strip-types', observer, name], {
    ...options, cwd: app,
  });
  const out = join(app, 'dist', mode);
  const jit = join(app, 'dist', 'jit');
  let refusal;
  if (mode === 'compatible') {
    const negative = lane('strict');
    assert.equal(negative.status, 1, negative.stderr);
    assert.ok(!existsSync(join(app, 'dist', 'strict')));
    assert.ok(!existsSync(report('strict')));
    refusal = negative.stderr.split(/\r?\n/).find(line => line.includes('getBoundingClientRect'));
    assert.ok(refusal, negative.stderr);
    assert.match(refusal, /dynamic-gate\.ts:8:\d+/);
  }
  for (const name of ['jit', mode]) {
    assert.equal(await fixtureSourceTree(app), sourceTree, 'Installed application differs from the fixture');
    const result = lane(name);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(await fixtureSourceTree(app), sourceTree, `Application changed during the ${name} build`);
    if (name === 'compatible') assert.match(result.stderr, /getBoundingClientRect/);
  }
  const { evidence: semantic, graph: receipt, written: aotOutput, decision } = readJSON(report(mode));
  assert.ok(!existsSync(join(out, 'aurelia-aot-receipt.json')), 'Private graph published in output');
  const written = { jit: readJSON(report('jit')).written, aot: aotOutput };
  for (const { id } of receipt.graph) {
    if (isAbsolute(id)) assert.ok(inside(root, id), id);
    assert.doesNotMatch(id, /\/development\/|\/index\.dev\./);
  }
  const entry = receipt.chunks.find(chunk => chunk.isEntry);
  const script = readFileSync(join(out, entry.fileName));
  const jitFiles = readdirSync(join(jit, 'assets')).filter(file => file.endsWith('.js'));
  assert.equal(jitFiles.length, 1);
  assert.equal(receipt.chunks.length, 1);
  const jitScript = readFileSync(join(jit, 'assets', jitFiles[0]));
  const compiled = semantic.artifacts.map(({ compilerVariantKey, definitionName, digest, needsCompile }) => {
    const { virtualId } = receipt.artifacts.find(a => a.compilerVariantKey === compilerVariantKey && a.digest === digest);
    assert.equal(needsCompile, false);
    const { renderedLength } = entry.modules.find(m => m.id === virtualId);
    assert.ok(renderedLength > 0);
    return { definitionName, digest, renderedLength };
  });
  const preserved = semantic.compilation.preserved.map(({ resourceName, disposition }) => ({ resourceName, disposition }));
  assert.equal(semantic.compilation.mode, mode);
  assert.equal(decision.compilation.fallbackScope, semantic.compilation.fallbackScope);
  assert.equal(decision.compilation.runtimeConfiguration, semantic.runtimeConfiguration.mode);
  if (mode === 'strict') {
    if (scenario === 'patchworks') {
      // The mixed app must retain every template, including the watched queue.
      const views = readdirSync(join(app, 'src'), { recursive: true })
        .filter(file => file.endsWith('.html')).map(file => resolve(app, 'src', file)).sort();
      const retained = decision.compilation.resources.filter(row =>
        row.disposition === 'compile' && row.output === 'retained' && row.chunks.includes(entry.fileName));
      assert.equal(views.length, 5);
      assert.deepEqual(retained.map(row => resolve(row.sourcePath)).sort(), views);
    } else {
      assert.deepEqual(compiled.map(a => a.definitionName).sort(), ['convention-local-app', 'local-aot-app', 'owned-dependency']);
    }
    assert.equal(semantic.compilation.fallbackScope, 'none');
    assert.equal(semantic.runtimeConfiguration.mode, 'require-replaceable');
  } else {
    assert.equal(semantic.compilation.fallbackScope, 'application');
    assert.equal(semantic.runtimeConfiguration.mode, 'preserve');
    assert.deepEqual(preserved.filter(r => r.disposition === 'unsupported-hook').map(r => r.resourceName), ['runtime-page']);
    assert.deepEqual(compiled, []);
    assert.deepEqual(receipt.artifacts, []);
    assert.equal(hash(script), hash(jitScript), 'Compatible lane changed JIT bytes');
  }
  const jitServer = new StaticBuildServer(jit);
  const aotServer = new StaticBuildServer(out);
  let batch;
  try {
    batch = await runBrowserBatch(await jitServer.start(), await aotServer.start(), scenario, { written });
    assertScenarioBrowserEvidence(scenario, batch);
    const delivery = { jit: batch.jit.delivery, aot: batch.aot.delivery };
    for (const name of ['jit', 'aot']) {
      assert.equal(delivery[name].build, written[name].sha256);
      assert.ok(delivery[name].executed.includes(written[name].files.find(file => file.kind === 'entry').fileName));
    }
    assert.ok(delivery.aot.executed.includes(entry.fileName));
    const mutation = scenario === 'local-templates' ? await mutate(batch.browser, aotServer.url, out, entry.fileName, script) : undefined;
    await Promise.all([assertWrittenBuild(jit, written.jit), assertWrittenBuild(out, written.aot)]);
    return {
      scenario, sourceTree, browser: batch.browser.version(), jit: scriptStats(jitScript), delivered: scriptStats(script),
      compiled, preserved, refusal, decision, written, delivery, mutation, checkpoints: batch.aot.semantic.checkpoints.map(c => c.label),
    };
  } finally {
    await batch?.browser.close();
    await Promise.all([jitServer.close(), aotServer.close()]);
  }
}

// Mutate one byte in the *delivered*, minified AccessScope wire, not provider evidence or source.
async function mutate(browser, origin, out, file, script) {
  const js = script.toString('utf8');
  const hits = [...js.matchAll(/name:(["'\x60])showOuter\1/g)];
  assert.equal(hits.length, 1);
  const start = hits[0].index + 'name:"'.length;
  const offset = Buffer.byteLength(js.slice(0, start + 'showOute'.length));
  const modified = Buffer.from(script);
  assert.equal(modified[offset], 'r'.charCodeAt(0));
  modified[offset] = 'X'.charCodeAt(0);
  const url = new URL(file, origin).href;
  const page = await browser.newPage();
  const errors = [];
  const observed = [];
  page.on('pageerror', error => errors.push(error.message));
  // Original behavior is independently checked by the full journey. Verify both response bodies here, too.
  for (const body of [script, modified]) {
    if (body === modified) await page.route(url, route => route.fulfill({ contentType: 'text/javascript', body }));
    const response = page.waitForResponse(url);
    await page.goto(origin);
    const fetchedSHA256 = hash(await (await response).body());
    assert.equal(fetchedSHA256, hash(body));
    await page.waitForFunction(() => window.__localTemplatesAssurance?.ready === true);
    await page.locator('#message').fill('bravo');
    await page.waitForFunction(() => document.querySelector('.convention-local')?.textContent === 'bravo');
    const cards = await page.locator('#cards > local-card .local-card').allTextContents();
    const nested = await page.locator('.nested-local').allTextContents();
    assert.deepEqual(cards, ['bravo', 'bravo']);
    assert.deepEqual(nested, body === modified ? [] : ['bravo']);
    observed.push({ fetchedSHA256, cards, nested });
  }
  assert.deepEqual(errors, []);
  await page.close();
  const payload = readJSON(join(out, file + '.map'));
  const map = new SourceMap(payload);
  const generated = js.slice(0, start).split('\n');
  const mapped = map.findEntry(generated.length - 1, generated.at(-1).length);
  assert.ok(mapped.originalSource, 'No source mapping for the minified showOuter access');
  const source = resolve(dirname(join(out, file)), mapped.originalSource);
  assert.equal(source, resolve(out, '../../src/local-aot-app.html'));
  const text = readFileSync(source, 'utf8');
  assert.equal(payload.sourcesContent[payload.sources.indexOf(mapped.originalSource)], text);
  const line = text.split('\n')[mapped.originalLine];
  assert.ok(line.slice(mapped.originalColumn).startsWith('if.bind="showOuter"'), JSON.stringify(mapped));
  return { offset, mapped, observed };
}
