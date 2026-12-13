import assert from 'node:assert/strict';
import { readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { hash, read, revision } from './kit.mjs';

export class OracleUnavailable extends Error {}

function cohortInfo(kit, cohort) {
  const manifest = read(path.join(kit, 'kit.json'))[cohort];
  if (!manifest || (cohort === 'proposal' && manifest.revision !== revision)) {
    throw new OracleUnavailable('Missing or unrecognized trusted cohort: ' + cohort);
  }
  return manifest;
}

export function validateKit(kit, cohorts) {
  for (const cohort of new Set(cohorts)) {
    const manifest = cohortInfo(kit, cohort);
    for (const [name, entry] of Object.entries(manifest.entries)) {
      const file = path.join(kit, cohort, 'node_modules', name, 'dist/esm/index.mjs');
      assert.equal(hash(readFileSync(file)), entry.esm, 'Trusted module changed: ' + name);
    }
  }
}

// Source is captured once. Neither resolution nor execution uses a participant's
// node_modules, config, npm scripts, test suite, server, or generated bundle.
function pathsFor(files, prefix) {
  return new Map(Object.entries(files).filter(([file]) => file.startsWith(prefix + 'src/'))
    .map(([file, value]) => [file.slice(prefix.length), value]));
}

export function diagnostics(files, prefix, kit, cohort) {
  const root = path.join(kit, cohort);
  const ts = createRequire(path.join(root, 'package.json'))('typescript');
  const inputs = pathsFor(files, prefix);
  const options = {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    types: [], allowJs: true, noEmit: true, strict: true, skipLibCheck: true,
  };
  const host = ts.createCompilerHost(options);
  const rel = file => path.relative(root, file).split(path.sep).join('/');
  const trusted = file => file === root || rel(file) === 'node_modules' || rel(file).startsWith('node_modules/');
  const dirs = [...inputs.keys()].map(file => file.slice(0, file.lastIndexOf('/')));
  const original = { ...host };
  host.getCurrentDirectory = () => root;
  host.directoryExists = file => dirs.includes(rel(file)) || (trusted(file) && original.directoryExists(file));
  host.fileExists = file => inputs.has(rel(file)) || (trusted(file) && original.fileExists(file));
  host.readFile = file => inputs.get(rel(file)) ?? (trusted(file) ? original.readFile(file) : undefined);
  host.getSourceFile = (file, language) => {
    const text = host.readFile(file);
    return text == null ? undefined : ts.createSourceFile(file, text, language);
  };
  const names = [...inputs.keys()].filter(file => /\.[jt]s$/.test(file)).map(file => path.join(root, file));
  const program = ts.createProgram(names, options, host);
  return ts.getPreEmitDiagnostics(program).map(d => ({
    file: d.file ? prefix + rel(d.file.fileName) : null,
    code: d.code, message: ts.flattenDiagnosticMessageText(d.messageText, '\n'),
  }));
}

async function bundle(files, kit, cohort, prefix, entry) {
  const root = path.join(kit, cohort);
  const manifest = cohortInfo(kit, cohort);
  const inputs = pathsFor(files, prefix);
  const result = await build({
    absWorkingDir: root, entryPoints: [entry], write: false, bundle: true, metafile: true, format: 'esm',
    logLevel: 'silent', platform: 'browser', target: 'es2022', tsconfigRaw: {},
    plugins: [{
      name: 'captured-inputs',
      setup(builder) {
        builder.onResolve({ filter: /.*/ }, ({ path: specifier, importer, kind }) => {
          if (Object.hasOwn(manifest.entries, specifier)) {
            return { path: path.join(root, 'node_modules', specifier, 'dist/esm/index.mjs') };
          }
          const file = kind === 'entry-point' ? entry : path.posix.join(path.posix.dirname(importer), specifier);
          const match = [file, file + '.ts', file + '.js', file + '/index.ts', file.replace(/\.js$/, '.ts')].find(k => inputs.has(k));
          if (match) return { namespace: 'trial', path: match };
          return { errors: [{ text: 'Not an application or kit import: ' + specifier }] };
        });
        builder.onLoad({ filter: /.*/, namespace: 'trial' }, ({ path: file }) => ({
          contents: inputs.get(file), loader: file.endsWith('.html') ? 'text' : file.endsWith('.js') ? 'js' : 'ts',
        }));
      },
    }],
  });
  const modules = [];
  for (const id of Object.keys(result.metafile.inputs)) {
    if (id.startsWith('trial:')) continue;
    const file = path.resolve(root, id);
    assert.equal(file, realpathSync(file));
    const name = id.slice('node_modules/'.length).split('/dist/')[0];
    assert.equal(hash(readFileSync(file)), manifest.entries[name]?.esm, id);
    modules.push(name);
  }
  const code = result.outputFiles[0].text;
  return { code, proof: { cohort, entry, prefix, modules, digest: hash(code) } };
}

export function oracle(files, kit, sharedBrowser) {
  const proof = [];
  let browser = sharedBrowser;
  async function browse(callback, { cohort = 'rc2', prefix = '', entry = 'src/main.ts', wrapper = '', patch } = {}) {
    const { code, proof: buildProof } = await bundle(patch ? { ...files, ...patch } : files, kit, cohort, prefix, entry);
    proof.push(buildProof);
    let page;
    try {
      browser ??= await chromium.launch();
      page = await browser.newPage({ serviceWorkers: 'block', acceptDownloads: false });
    } catch (cause) {
      throw new OracleUnavailable('Chromium unavailable', { cause });
    }
    page.setDefaultTimeout(2500);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const origin = 'https://app.test';
    try {
      await page.route('**/*', route => {
        const request = route.request(), url = new URL(request.url());
        if (url.origin !== origin || request.method() !== 'GET') return route.abort();
        if (url.pathname === '/src/main.ts') return route.fulfill({ contentType: 'text/javascript', body: code + '\n' + wrapper });
        if (request.resourceType() !== 'document') return route.abort();
        return route.fulfill({
          contentType: 'text/html; charset=utf-8', body: files[prefix + 'index.html'],
          headers: { 'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; base-uri 'self'; form-action 'none'" },
        });
      });
      await page.goto(origin);
      const result = await callback(page);
      assert.deepEqual(errors, [], 'Browser errors: ' + errors.join('; '));
      return result;
    } finally {
      await page.close();
    }
  }
  async function run(entry, name, args) {
    assert.match(name, /^\w+$/);
    return browse(page => page.evaluate(inputs => inputs.map(values => {
      // Mutation of the source list is a change to the screen, even if the
      // exported string looks right.
      for (const value of values) if (Array.isArray(value)) Object.freeze(value);
      return globalThis.evaluateHelper(...values);
    }), args), {
      entry: 'src/observe.ts',
      patch: { 'src/observe.ts': 'import { ' + name + ' } from "./' + path.posix.basename(entry) +
        '"; globalThis.evaluateHelper = ' + name + ';' },
    });
  }
  return { browse, run, proof, close: async () => { if (!sharedBrowser) await browser?.close(); } };
}
