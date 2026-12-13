// node check-compiler-target.mjs <isolated installed consumer> rc2|post-rc2-preview [case...]
// The caller chooses preview explicitly: its actual package versions may still read RC.2.
// Only the test driver and static server come from the workspace.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { StaticBuildServer } from '../out/server.js';

const [, , directory, target, ...selection] = process.argv;
const preview = target === 'post-rc2-preview';
assert.ok(directory && (preview || target === 'rc2'), 'Provide an installed consumer directory and rc2 or post-rc2-preview.');
const root = mkdtempSync(join(resolve(directory), 'compiler-target-'));
const cases = {
  native: [
    '<textarea id="area" aria-label.bind="message">A &amp; ${message}${suffix}</textarea>',
    '<title id="title">T ${message} / ${suffix}</title>',
    '<textarea id="lazy">${message & debounce:30000} / ${suffix}</textarea>',
    '<p id="plain">${message}</p>',
  ].join(''),
  linked: [
    '<section id="chain"><span if.bind="step === 0">first</span>',
    '<span else data-middle="ok" if.bind="step === 1">middle</span>',
    '<span else if.bind="step === 2">next</span><span else>last</span></section>',
  ].join(''),
  ancestor: [
    '<p id="missing">${$parent?.$parent.label ?? "none"} / ${$parent?.format(side()) ?? "none"}</p>',
    '<p id="present" repeat.for="item of items">${$parent?.message} ${$parent?.format(item)}</p>',
  ].join(''),
  named: '<p id="plain">${message}</p>',
  default: '<p id="plain">${message}</p>',
  assignment: '<p id="plain">${message}</p>',
  hidden: '<p id="plain">${message}</p>',
  privateAttribute: '<p id="plain" stamp>${message}</p>',
  conventionalAttribute: '<p id="plain" stamp>${message}</p>',
  exportedAttribute: '<p id="plain" stamp>${message}</p>',
  aliasedAttribute: '<p id="plain" stamp>${message}</p>',
  staticConflictAttribute: '<p id="alternate" different>ctrl</p><p id="plain" stamp>${message}</p>',
  aliasConflictAttribute: '<p id="alternate" different>ctrl</p><p id="plain" stamp>${message}</p>',
  resourceAliasAttribute: '<p id="plain" sealed>${message}</p>',
  customLinked: '<div link target></div><div inherited target></div><div shadow target></div><p id="plain">${message}</p>',
  combined: '<import from="./formatter"></import><p id="plain" stamp>${message | prefix | shout}</p>',
};
const imports = { named: '{ ProbeApp as Root }', default: 'Root', assignment: 'Root', hidden: '{ Root }' };
const exports = { named: 'export { ProbeApp };', default: '', assignment: 'export default ProbeApp;', hidden: 'export const Root = ProbeApp;' };

function author(name, inline) {
  const app = join(root, inline ? name + '-inline' : name);
  const template = cases[name] + '<button id="change" click.trigger="change()">change</button>';
  mkdirSync(join(app, 'src'), { recursive: true });
  const put = (file, text) => writeFileSync(join(app, file), text);
  put('tsconfig.json', JSON.stringify({
    compilerOptions: { target: 'ES2023', module: 'ESNext', moduleResolution: 'Bundler', strict: true, skipLibCheck: true },
    include: ['src'],
  }));
  put('index.html', '<!doctype html><probe-app></probe-app><script type="module" src="/src/main.ts"></script>');
  put('src/main.ts', `import Aurelia from 'aurelia';
import ${imports[name] ?? '{ ProbeApp as Root }'} from './probe-app';
const app = Aurelia.app(Root);
await app.start();
Object.assign(window, { probe: app });`);
  let peers = '';
  if (name.endsWith('Attribute') || name === 'combined') {
    const authored = name.endsWith('ConflictAttribute') ? 'different' : 'stamp';
    const decorator = name === 'aliasedAttribute' || name === 'aliasConflictAttribute'
      ? `import { customAttribute as attr } from "aurelia";\n@attr("${authored}")\n`
      : name === 'resourceAliasAttribute'
        ? 'import { customAttribute } from "aurelia";\n@customAttribute({ name: "stamp", aliases: ["sealed"] })\n' : '';
    const metadata = name === 'exportedAttribute' || name === 'staticConflictAttribute'
      ? `static $au = { type: "custom-attribute", name: "${authored}" };` : '';
    peers = decorator + (name === 'privateAttribute' ? '' : 'export ') +
      `class StampCustomAttribute { ${metadata} attached() { document.title = "attached"; } }`;
  } else if (name === 'customLinked') {
    peers = `import { customAttribute } from "aurelia";
@customAttribute({ name: 'link', isTemplateController: true })
export class Link { static get linkTarget() { return 'target'; } }
class Base { static linkTarget = 'target'; }
@customAttribute({ name: 'inherited', isTemplateController: true })
export class Inherited extends Base {}
@customAttribute({ name: 'shadow', isTemplateController: true })
export class Shadow extends Base { static override linkTarget = 'different'; }
@customAttribute({ name: 'target', isTemplateController: true })
export class Target {}`;
  }
  put('src/probe-app.ts', `${name === 'default' ? 'export default ' : name in exports ? '' : 'export '}class ProbeApp {
  ${inline ? 'static $au = ' + JSON.stringify({ type: 'custom-element', name: 'probe-app', template }) + ';' : ''}
  message = 'start';
  suffix: string | null = null;
  label = 'root';
  items = ['one'];
  step = 0;
  count = 0;
  side() { this.count++; return 'called'; }
  format(item: string) { return this.label + ':' + item; }
  change() { this.step = (this.step + 1) % 4; this.message = 'edit'; this.suffix = 'ok'; }
}
${exports[name] ?? ''}
${peers}
${name === 'combined' ? 'export class ShoutValueConverter { toView(value: string) { return value.toUpperCase(); } }' : ''}`);
  if (name === 'combined') {
    put('src/formatter.ts', 'export class PrefixValueConverter { toView(value: string) { return "p-" + value; } }');
  }
  if (!inline) put('src/probe-app.html', template);
  return app;
}

async function observe(browser, outDir, name) {
  const server = new StaticBuildServer(outDir);
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(await server.start());
    await page.waitForFunction(() => window.probe, null, { timeout: 3000 }).catch(error => {
      if (!errors.length) throw error;
    });
    if (errors.length) return { errors };
    const wire = await page.evaluate(() => {
      const ctrl = window.probe.root.controller;
      // The private compiled field is mangled in production. Read the actual controller's
      // compiled value by shape; never recompile through a second framework instance.
      const def = Object.values(ctrl).find(d => d?.name === 'probe-app' && d.needsCompile === false && Array.isArray(d.instructions));
      if (!def) throw new Error('Hydrated compiled definition not found.');
      const ops = [];
      const visit = d => {
        for (const op of d.instructions.flat()) {
          const from = op.from;
          ops.push({
            type: op.type, to: op.to,
            ...(Object.hasOwn(op, 'linked') && { linked: op.linked }),
            ...(Object.hasOwn(op, 'isTextContent') && { isTextContent: op.isTextContent }),
            ...(from && typeof from === 'object' && { from: JSON.parse(JSON.stringify(from)) }),
          });
          if (op.def) visit(op.def);
        }
      };
      visit(def);
      return { needsCompile: ctrl.definition.needsCompile, html: def.template.innerHTML, ops };
    });
    const title = await page.title();
    const steps = [];
    for (let i = 0; i <= (name === 'linked' ? 4 : 1); i++) {
      if (i) await page.click('#change');
      steps.push(await page.evaluate(() => Object.fromEntries([
        ['calls', window.probe.root.controller.viewModel.count],
        ...Array.from(document.querySelectorAll('[id]:not(button)'), el => [el.id, el.textContent]),
      ])));
    }
    await page.evaluate(async () => { await window.probe.stop(true); window.probe.dispose(); });
    return { wire, steps, errors, title };
  } finally {
    await page.close();
    await server.close();
  }
}

async function run({ build, official, aureliaAot, SemanticAotArtifactProvider }, browser, app, name, lane) {
  const provider = new SemanticAotArtifactProvider();
  const conventions = { include: '**/src/**/*.{ts,js,html}', transformStandardDecorators: true };
  const outDir = join(app, lane);
  let receipt;
  let output;
  try {
    output = await build({
      root: app, configFile: false, mode: 'production', logLevel: 'silent',
      plugins: lane === 'jit' ? official(conventions) : aureliaAot({
        conventions, provider, runtimeConfiguration: 'require-replaceable',
        ...(preview && { compilerTarget: target }),
        receipt: { onReceipt: value => { receipt = value; } },
      }),
      build: { outDir, sourcemap: true, minify: true },
    });
  } catch (error) {
    return { refusal: error.message };
  }
  const modules = output.output.filter(f => f.type === 'chunk').flatMap(f => Object.entries(f.modules));
  const closure = modules.filter(([id]) => /\/node_modules\/(?:aurelia|@aurelia\/[^/]+)\/dist\//.test(id))
    .map(([id, mod]) => ({ id: id.split('/node_modules/').at(-1), rendered: mod.renderedLength }));
  const evidence = provider.evidence();
  const browserResult = await observe(browser, outDir, name);
  return {
    ...browserResult, closure,
    digest: createHash('sha256').update(output.output.find(f => f.type === 'chunk' && f.isEntry).code).digest('hex'),
    compilation: evidence?.compilation,
    artifacts: receipt?.artifacts.map(artifact => {
      const emitted = evidence.artifacts.find(entry => entry.compilerVariantKey === artifact.compilerVariantKey);
      assert.equal(emitted?.digest, artifact.digest);
      return {
        name: artifact.definitionName, digest: artifact.digest,
        source: emitted.sourcePath.split(/[\\/]/).at(-1),
        patch: emitted.payloadSpecifier !== null,
        rendered: modules.find(([id]) => id === artifact.virtualId)?.[1].renderedLength,
      };
    }),
  };
}

function verify(name, inline, jit, aot) {
  if (preview && name === 'hidden') {
    for (const lane of [jit, aot]) assert.match(lane.refusal, /probe-app\.ts.*must be directly exported/);
    return;
  }
  if (!preview && (name === 'linked' || name === 'ancestor')) {
    assert.deepEqual(jit.errors, [name === 'linked' ? 'AUR0810:' : 'AUR0199:label']);
    assert.match(aot.refusal, name === 'linked' ? /AUR0810/ : /optional-scope-access-unsupported/);
    return;
  }
  for (const lane of [jit, aot]) {
    assert.equal(lane.refusal, undefined);
    assert.deepEqual(lane.errors, []);
    for (const pkg of ['kernel', 'runtime', 'runtime-html', 'expression-parser', 'template-compiler']) {
      const modules = lane.closure.filter(mod => mod.id.startsWith('@aurelia/' + pkg + '/'));
      assert.deepEqual(modules.map(mod => mod.id), ['@aurelia/' + pkg + '/dist/esm/index.mjs']);
    }
  }
  assert.equal(jit.wire.needsCompile, true);
  assert.equal(aot.wire.needsCompile, false);
  assert.deepEqual(aot.compilation, { mode: 'strict', fallbackScope: 'none', preserved: [] });
  assert.equal(aot.artifacts.length, 1);
  assert.equal(aot.artifacts[0].name, 'probe-app');
  assert.equal(aot.artifacts[0].source, inline ? 'probe-app.ts' : 'probe-app.html');
  assert.equal(aot.artifacts[0].patch, inline);
  assert.ok(aot.artifacts[0].rendered > 0);
  assert.deepEqual(aot.wire.ops, jit.wire.ops);
  assert.equal(aot.wire.html, jit.wire.html);
  assert.deepEqual(aot.steps, jit.steps);
  const { ops } = jit.wire;
  switch (name) {
    case 'native':
      assert.deepEqual(ops.map(op => op.type), preview ? [12, 11, 11, 11, 30, 31] : [12, 30, 30, 30, 30, 30, 30, 30, 31]);
      assert.equal(ops.filter(op => op.to === 'textContent' && op.isTextContent === true).length, preview ? 3 : 0);
      assert.deepEqual(jit.steps, [
        { calls: 0, area: 'A & start', title: 'T start / ', lazy: 'start / ', plain: 'start' },
        { calls: 0, area: 'A & editok', title: 'T edit / ok', lazy: 'start / ok', plain: 'edit' },
      ]);
      break;
    case 'linked':
      assert.deepEqual(ops.flatMap((op, index) => op.linked === true ? [index] : []), [1, 3]);
      assert.deepEqual(jit.steps.map(step => step.chain), ['first', 'middle', 'next', 'last', 'first']);
      break;
    case 'customLinked':
      assert.deepEqual(ops.filter(op => op.type === 2).map(op => op.linked), [
        preview ? true : undefined, undefined, preview ? true : undefined, undefined, undefined, undefined,
      ]);
      assert.deepEqual(jit.steps, [{ calls: 0, plain: 'start' }, { calls: 0, plain: 'edit' }]);
      break;
    case 'ancestor':
      assert.equal(ops[0].from.left.ancestor, 2);
      assert.equal(ops[0].from.left.optionalAncestor, 1);
      assert.equal(ops[1].from.left.optionalAncestor, 1);
      assert.deepEqual(jit.steps, [
        { calls: 0, missing: 'none / none', present: 'start root:one' },
        { calls: 0, missing: 'none / none', present: 'edit root:one' },
      ]);
      break;
    case 'combined':
      assert.deepEqual(jit.steps, [{ calls: 0, plain: 'P-START' }, { calls: 0, plain: 'P-EDIT' }]);
      assert.equal(jit.title, 'attached');
      assert.equal(aot.title, jit.title);
      break;
    case 'staticConflictAttribute':
    case 'aliasConflictAttribute':
      // The inserted suffix decorator wins; only 'stamp' hydrates, not 'different'.
      assert.equal(ops.filter(op => op.type === 1).length, 1);
      assert.match(jit.wire.html, /<p id="alternate" different="">ctrl<\/p><!--au--><p id="plain">/);
      assert.deepEqual(jit.steps, [
        { calls: 0, alternate: 'ctrl', plain: 'start' },
        { calls: 0, alternate: 'ctrl', plain: 'edit' },
      ]);
      assert.equal(jit.title, 'attached');
      assert.equal(aot.title, jit.title);
      break;
    default:
      assert.deepEqual(jit.steps, [{ calls: 0, plain: 'start' }, { calls: 0, plain: 'edit' }]);
      if (name.endsWith('Attribute')) {
        assert.equal(jit.title, name === 'privateAttribute' && preview ? '' : 'attached');
        assert.equal(aot.title, jit.title);
      }
  }
}

async function main() {
  const bindings = join(root, 'bindings.mjs');
  writeFileSync(bindings, `export { build, version } from 'vite';
export { default as official } from '@aurelia/vite-plugin';
export { SemanticAotArtifactProvider } from '@aurelia-ls/aot';
export { aureliaAot } from '@aurelia-ls/aot-vite';`);
  const tools = await import(pathToFileURL(bindings));
  const browser = await chromium.launch();
  try {
    const versions = Object.fromEntries(['aurelia', '@aurelia/vite-plugin', '@aurelia/runtime-html', '@aurelia/template-compiler',
      '@aurelia/runtime', '@aurelia/expression-parser'].map(pkg => [pkg, JSON.parse(readFileSync(join(directory, 'node_modules', pkg, 'package.json'))).version]));
    console.log(JSON.stringify({ target, versions, browser: browser.version(), vite: tools.version }));
    const suite = [...Object.keys(cases), 'native-inline', 'linked-inline', 'ancestor-inline'];
    const failures = [];
    for (const id of selection.length ? selection : suite) {
      assert.ok(suite.includes(id), 'Unknown case: ' + id);
      const name = id.replace(/-inline$/, '');
      const inline = name !== id;
      const app = author(name, inline);
      const jit = await run(tools, browser, app, name, 'jit');
      const aot = await run(tools, browser, app, name, 'aot');
      console.log(JSON.stringify({ name: id, jit, aot }));
      try {
        verify(name, inline, jit, aot);
      } catch (error) {
        failures.push(new Error(id + ' failed', { cause: error }));
      }
    }
    if (failures.length) throw new AggregateError(failures, target + ' failed');
  } finally {
    await browser.close();
  }
}

try {
  await main();
} finally {
  rmSync(root, { recursive: true, force: true });
}
