// Untimed falsifiers for "no expression demand" on an otherwise unchanged static composition.
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { ProductionBuildBatch } from '../out/build.js';
import { assertAotBuildEvidence } from '../out/evidence.js';
import { StaticBuildServer } from '../out/server.js';

const fixture = resolve(import.meta.dirname, '../fixtures/ce-composition');
const framework = resolve(import.meta.dirname, '../../../aurelia/packages');
const oneTime = 'OneTimeBindingBehavior';
const sanitize = 'SanitizeValueConverter';
const cases = [
  { id: 'unrelated names', lookup: `({ get: (...args: string[]) => args.length }).get('binding-behavior', 'oneTime') === 2
    && ({ find: (...args: string[]) => args[1] }).find('value-converter', 'sanitize') === 'sanitize'` },
  { id: 'behavior instance', resource: oneTime, api: 'BindingBehavior', lookup: "BindingBehavior.get(aurelia.container, 'oneTime') != null" },
  { id: 'converter instance', resource: sanitize, api: 'ValueConverter', lookup: "ValueConverter.get(aurelia.container, 'sanitize') != null" },
  { id: 'container kind and name', resource: oneTime, lookup: "aurelia.container.find('binding-behavior', 'oneTime') != null" },
  { id: 'container resource key', resource: sanitize, lookup: "aurelia.container.find('au:resource:value-converter:sanitize') != null" },
  {
    id: 'forwarded behavior', resource: oneTime, expression: 'message & once',
    declarations: `import { bindingBehavior } from '@aurelia/runtime-html';
@bindingBehavior('once')
class Extension {
  bind(scope: any, binding: any) { binding.bindBehavior('oneTime', scope, []); }
  unbind(scope: any, binding: any) {
    binding.unbindBehavior('oneTime', scope);
    document.body.dataset.unbound = 'yes';
  }
}`,
    initial: 'alpha', changed: 'alpha',
  },
  {
    id: 'forwarded unbind versus declaring namesake', resource: oneTime, expression: 'message & once', shadow: true,
    declarations: `import { bindingBehavior } from '@aurelia/runtime-html';
@bindingBehavior('once')
class Extension {
  bind() { document.body.dataset.bound = 'root'; }
  unbind(scope: any, binding: any) {
    binding.unbindBehavior('oneTime', scope);
    document.body.dataset.unbound = 'yes';
  }
}`,
    initial: 'alpha', changed: 'bravo',
  },
  {
    id: 'forwarded context converter', resource: sanitize, expression: 'message | indirect',
    declarations: `import { valueConverter } from '@aurelia/runtime-html';
@valueConverter('indirect')
class Extension {
  withContext = true;
  toView(value: string, context: any) { return context.binding.useConverter('sanitize', 'toView', value, []); }
}`,
    initial: 'root:alpha', changed: 'root:bravo',
  },
  {
    id: 'pure forwarded converter', expression: 'message | format',
    declarations: `import { valueConverter } from '@aurelia/runtime-html';
@valueConverter('format')
class Extension { toView(value: string) { return 'local:' + value; } }`,
    initial: 'local:alpha', changed: 'local:bravo',
  },
];

async function stage(root, scenario) {
  for (const name of ['src', 'index.html', 'tsconfig.json']) {
    await cp(resolve(fixture, name), resolve(root, name), { recursive: true });
  }
  const edit = async (name, change) => {
    const file = resolve(root, name);
    const before = await readFile(file, 'utf8');
    const after = change(before);
    assert.notEqual(after, before, name);
    await writeFile(file, after);
  };
  await edit('tsconfig.json', source => {
    const config = JSON.parse(source);
    config.compilerOptions.paths = {
      aurelia: [resolve(framework, 'aurelia/dist/types/index.d.ts')],
      '@aurelia/*': [resolve(framework, '*/dist/types/index.d.ts')],
    };
    return JSON.stringify(config);
  });
  const api = scenario.api ? `import { ${scenario.api} } from '@aurelia/runtime-html';\n` : '';
  if (scenario.lookup) {
    await edit('src/main.ts', source => api + source.replace('await aurelia.start();',
      `await aurelia.start();\ndocument.body.dataset.lookup = String(${scenario.lookup});`));
    return;
  }
  // The receiving controller resolves ordinary forwarded resources. A dependency on the parent
  // alone is invisible there even in JIT, so register the test extension at the root.
  await edit('src/main.ts', source => scenario.declarations + '\n' + (scenario.resource === sanitize
    ? `import { Registration } from 'aurelia';
import { ISanitizer } from '@aurelia/runtime-html';
` + source.replace('.register(StandardConfiguration)', `.register(StandardConfiguration, Extension,
  Registration.instance(ISanitizer, { sanitize(value: string) { return 'root:' + value; } }))`)
    : source.replace('.register(StandardConfiguration)', '.register(StandardConfiguration, Extension)')));
  await edit('src/ce-composition-app.ts', source => source
    .replace('@customElement({', `@customElement({ name: 'forward-card', capture: true, template: '<span id="forwarded" ...$attrs></span>' })
class ForwardCard {}
@customElement({`)
    .replace('dependencies: [ChartWidget', 'dependencies: [ForwardCard, ChartWidget'));
  if (scenario.shadow) {
    await edit('src/ce-composition-app.ts', source => source
      .replace('import { customElement }', 'import { bindingBehavior, customElement }')
      .replace('@customElement({', "@bindingBehavior('once') class LocalOnce { bind() {} }\n@customElement({")
      .replace('dependencies: [ForwardCard', 'dependencies: [LocalOnce, ForwardCard'));
  }
  await edit('src/ce-composition-app.html', source => source.replace('<main>',
    `<main><forward-card title.bind="${scenario.expression}"></forward-card>`));
}

async function observe(browser, directory, scenario) {
  const page = await browser.newPage();
  const server = new StaticBuildServer(directory);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(await server.start());
    assert.deepEqual(errors, []);
    assert.equal(await page.evaluate(() => window.__ceCompositionAssurance?.ready), true);
    if (scenario.shadow) assert.equal(await page.locator('body').getAttribute('data-bound'), 'root');
    if (scenario.lookup) {
      assert.equal(await page.locator('body').getAttribute('data-lookup'), 'true');
    } else {
      const title = () => page.locator('#forwarded').getAttribute('title');
      assert.equal(await title(), scenario.initial);
      await page.locator('#parent-message').fill('bravo');
      await page.waitForFunction(() => document.querySelector('.projected-message')?.textContent === 'bravo');
      assert.equal(await title(), scenario.changed);
    }
    await page.evaluate(() => window.__ceCompositionAssurance.stop());
    if (scenario.expression === 'message & once') assert.equal(await page.locator('body').getAttribute('data-unbound'), 'yes');
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
    await server.close();
  }
}

for (const scenario of cases) {
  test('composition resource demand: ' + scenario.id, async t => {
    const root = await mkdtemp(resolve(tmpdir(), 'aot-resource-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    await stage(root, scenario);
    const builds = await ProductionBuildBatch.create({
      fixtureRoot: root, adapterSpecifier: resolve(import.meta.dirname, '../out/aot-adapter.js'),
      compilationMode: 'strict', keepOutput: false,
    });
    t.after(() => builds.close());
    assertAotBuildEvidence(builds.aotEvidence);
    assert.equal(builds.aotEvidence.compilation.fallbackScope, 'none');
    const browser = await chromium.launch();
    t.after(() => browser.close());
    await observe(browser, builds.jitOutDir, scenario);
    await observe(browser, builds.aotOutDir, scenario);
    for (const { registrations } of builds.aotEvidence.runtimeConfiguration.modules) {
      const selection = registrations.resources;
      if (scenario.resource == null) {
        assert.equal(selection.kind, 'exact-leaves');
        assert.deepEqual(selection.leaves.map(leaf => leaf.exportName).sort(), ['AuCompose', 'AuSlot']);
      } else if (selection.kind === 'exact-leaves') {
        assert.ok(selection.leaves.some(leaf => leaf.exportName === scenario.resource));
      } else {
        assert.equal(selection.group.exportName, 'DefaultResources');
      }
    }
  });
}
