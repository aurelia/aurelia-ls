import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { materializeSemanticAppTemplateCompilerHandoffs } from '../src/template/browser-template.js';
import { routerReviewApp } from './support/router-review-app.js';

function badge(before = '', after = '', names = 'keys', fields = '') {
  return `import { keys } from './names';
    ${before}
    export class Badge {
      static $au = { type: 'custom-element', name: 'demo-badge', template: '<p>\${caption}</p>', bindables: ${names} };
      ${fields}
      caption = 'Default';
    }
    ${after}`;
}

async function handoff(component: string, appSetup = '', producer = "export const keys = ['caption'];", barrel?: string) {
  const { root, save, dispose } = routerReviewApp();
  try {
    save('names.ts', producer);
    if (barrel) save('barrel.ts', barrel);
    save('badge.ts', component);
    save('app.ts', `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
      import { Badge } from './badge';
      ${appSetup}
      @customElement({ name: 'app-root', dependencies: [Badge], template: '<demo-badge caption.bind="text"></demo-badge>' })
      class App { text = 'App'; }
      new Aurelia().register(StandardConfiguration).app({ host: document.body, component: App }).start();`);
    const runtime = await createSemanticRuntime({ workspaceRoot: root, projectDiscovery: 'single-root' });
    runtime.frameworkSupport.selectBuildCompilerTarget('rc2');
    try {
      const app = await runtime.openApp({
        analysisDepth: 'runtime-topology', includeAuthoringTemplates: false,
        includeCompilerOccurrencePrecedents: true, telemetry: { inquiryProfile: 'aot' },
      });
      const batch = materializeSemanticAppTemplateCompilerHandoffs({ app });
      expect(batch.resources.map(r => r.resourceName).sort()).toEqual(['app-root', 'demo-badge']);
      return batch;
    } finally {
      runtime.sessionAnalysisCacheClear();
      runtime.retireWorkspaceIncarnation();
    }
  } finally { dispose(); }
}

function expectLateWrite(batch: Awaited<ReturnType<typeof handoff>>, file: string) {
  for (const resource of batch.resources) {
    expect(resource.state).toBe('open');
    expect(resource.value).toBeNull();
    expect(resource.reasons).toContainEqual(expect.objectContaining({
      reasonKind: 'resource-input-open',
      summary: expect.stringMatching(new RegExp(`${file}\\.ts:\\d+:\\d+.*Badge\\.\\$au`)),
    }));
  }
}

test.each(["'bindables'", "['bindables']", '[field]'])(
  'tracks the operand supplying a static class field named %s at class creation', async field => {
    const source = badge("let field = 'bindables';", "field = 'unrelated';", '[]', 'static ' + field + ' = keys;');
    const batch = await handoff(source);
    expect(batch.resources.map(r => r.state)).toEqual(['exact', 'exact']);
    const compiled = batch.resources.find(resource => resource.resourceName === 'demo-badge')?.value;
    expect(compiled?.definitions[0]?.header.bindables.map(field => field.name)).toEqual(['caption']);
    expect(batch.compilerResourceImports).toContainEqual(expect.objectContaining({ specifier: './names', localName: 'keys' }));
  }, 60_000);

test('a bracketed $au declaration must not quietly disappear from the compiled application', async () => {
  const batch = await handoff(badge().replace('static $au', "static ['$au']"));
  expect(batch.resources.map(r => r.state)).toEqual(['exact', 'exact']);
  expect(batch.compilerResourceImports).toContainEqual(expect.objectContaining({ specifier: './names', localName: 'keys' }));
}, 60_000);

test('immutable forwarding cannot outlive the selected producer; direct and staged imports retain the right edges', async () => {
  const namespaced = badge('', '', 'ids.keys').replace('{ keys }', '* as ids');
  const forwarded = namespaced.replace('./names', './barrel');
  const barrel = "export { keys } from './names';";
  const direct = await handoff(namespaced);
  expect(direct.resources.map(r => r.state)).toEqual(['exact', 'exact']);
  expect(direct.compilerResourceImports).toContainEqual(expect.objectContaining({ specifier: './names', localName: 'ids' }));

  const staged = await handoff(forwarded, '', undefined, "import { keys as list } from './names'; export const keys = list;");
  expect(staged.resources.map(r => r.state)).toEqual(['exact', 'exact']);
  expect(staged.compilerResourceImports).toContainEqual(expect.objectContaining({ specifier: './names', localName: 'list' }));

  for (const component of [
    badge().replace('./names', './barrel'),
    forwarded,
    forwarded.replace('ids.keys', "ids['keys']"),
    forwarded.replace('ids.keys', 'keys').replace('export class Badge', 'const { keys } = ids; export class Badge'),
  ]) {
    const batch = await handoff(component, '', undefined, barrel);
    for (const resource of batch.resources) {
      expect(resource.state).toBe('open');
      expect(resource.reasons).toContainEqual(expect.objectContaining({
        reasonKind: 'resource-input-open',
        summary: expect.stringMatching(/forwarded resource binding.*barrel\.ts.*names\.ts/),
      }));
    }
  }
}, 60_000);

test('a scalar inside a local bindable list still depends on its original producer', async () => {
  const producer = "export const keys = 'caption';";
  const direct = badge('', '', '[keys]');
  const namespaced = badge('', '', '[ids.keys]').replace('{ keys }', '* as ids');
  const batch = await handoff(direct, '', producer);
  expect(batch.resources.map(r => r.state)).toEqual(['exact', 'exact']);
  expect(batch.compilerResourceImports).toContainEqual(expect.objectContaining({ specifier: './names', localName: 'keys' }));
  const staged = await handoff(namespaced.replace('./names', './barrel'), '', producer,
    "import { keys as key } from './names'; export const keys = key;");
  expect(staged.resources.map(r => r.state)).toEqual(['exact', 'exact']);
  expect(staged.compilerResourceImports).toContainEqual(expect.objectContaining({ specifier: './names', localName: 'key' }));
  for (const component of [direct, namespaced]) {
    const blocked = await handoff(component.replace('./names', './barrel'), '', producer, "export * from './names';");
    for (const resource of blocked.resources) {
      expect(resource.state).toBe('open');
      expect(resource.reasons).toContainEqual(expect.objectContaining({
        reasonKind: 'resource-input-open',
        summary: expect.stringMatching(/forwarded resource binding.*barrel\.ts.*names\.ts/),
      }));
    }
  }
}, 60_000);

test('only the nearest inherited bindables participate in the static element definition', async () => {
  const component = (after = '', fields = '') => badge(
    "class Base { static bindables = keys; } class Middle extends Base {}", after, '[]', fields,
  ).replace('class Badge {', 'class Badge extends Middle {');
  const batch = await handoff(component());
  const compiled = batch.resources.find(resource => resource.resourceName === 'demo-badge')?.value;
  expect(compiled?.definitions[0]?.header.bindables.map(field => field.name)).toEqual(['caption']);
  expect(batch.compilerResourceImports).toContainEqual(expect.objectContaining({ specifier: './names', localName: 'keys' }));

  for (const edit of ["Base.bindables = ['other'];", "Base.bindables[0] = 'other';"]) {
    expectLateWrite(await handoff(component(edit)), 'badge');
    const shadowed = await handoff(component(edit, "static bindables = ['caption'];"));
    expect(shadowed.resources.map(r => r.state)).toEqual(['exact', 'exact']);
  }
  const ownDefault = await handoff(component("Base.shadowOptions = { mode: 'open' };"));
  expect(ownDefault.resources.map(r => r.state)).toEqual(['exact', 'exact']);
}, 60_000);

test('the first definition consumes the static class inputs alongside $au', async () => {
  const clean = await handoff(badge('', 'Badge.unrelated = [1]; Badge.unrelated.push(2);', '[]',
    "static bindables = keys; static shadowOptions = { mode: 'open' };"));
  expect(clean.resources.map(r => r.state)).toEqual(['exact', 'exact']);
  expect(clean.compilerResourceImports).toContainEqual(expect.objectContaining({ specifier: './names', localName: 'keys' }));

  expectLateWrite(await handoff(badge('', "Badge.bindables = ['other'];")), 'badge');
  expectLateWrite(await handoff(badge(), "Badge.shadowOptions = { mode: 'open' };"), 'app');
  expectLateWrite(await handoff(badge('', "keys[0] = 'other';", '[]', 'static bindables = keys;')), 'badge');
}, 60_000);

test.each([
  ['computed key', "const field = 'bindables';", "Badge.$au[field][0] = 'other';"],
  ['conditional write', "const field = 'bindables';", "if (window.document) Badge.$au[field][0] = 'other';"],
  ['nested list', 'const index = 0, group = [{ keys }];', "group[index].keys[0] = 'other';"],
  ['rebound alias', 'let alias = keys;', "alias[0] = 'other'; alias = [];"],
  ['immediate function', '', "(() => { Badge.$au.shadowOptions = { mode: 'open' }; })();"],
  ['invoked helper', "function change(meta) { meta.shadowOptions = { mode: 'open' }; }", 'change(Badge.$au);'],
  ['array intrinsic', "function change(names) { names.splice(0, 1, 'other'); }", 'change(keys);'],
  ['computed intrinsic', "const method = 'assign';", "Object[method](Badge.$au, { shadowOptions: { mode: 'open' } });"],
])('a late write uses the receiver at execution, not the last binding: %s', async (_title, before, after) => {
  expectLateWrite(await handoff(badge(before, after)), 'badge');
}, 60_000);

test('attribute writes in an imported helper to its caller, not the source position of its body', async () => {
  const producer = "export function apply(meta) { meta.shadowOptions = { mode: 'open' }; } export const keys = ['caption'];";
  const setup = "import { apply } from './names';";
  expectLateWrite(await handoff(badge(), setup + 'apply(Badge.$au);', producer), 'app');
  const control = await handoff(badge(), setup + "apply({ mode: 'closed' });", producer);
  expect(control.resources.map(r => r.state)).toEqual(['exact', 'exact']);
}, 60_000);

test('initialization is not a late write and a final alias does not identify an earlier receiver', async () => {
  const batch = await handoff(badge(
    "function change(values) { values[0] = 'other'; } change(keys); let alias = [];",
    "alias[0] = 'third'; alias = keys; function never() { keys[0] = 'third'; }",
  ));
  expect(batch.resources.map(r => r.state)).toEqual(['exact', 'exact']);
}, 60_000);

test('a producer helper can run both during initialization and again after the consuming class', async () => {
  const producer = "export const keys = []; export function set(name) { keys[0] = name; } set('caption');";
  const early = await handoff(badge(), '', producer);
  expect(early.resources.map(r => r.state)).toEqual(['exact', 'exact']);
  const late = await handoff(badge(), "import { set } from './names'; set('other');", producer);
  expectLateWrite(late, 'app');
}, 60_000);

test('a selected leaf initializes its own list before import; another consumer can still change it later', async () => {
  for (const edit of ["keys[0] = 'caption';", "keys.splice(0, 1, 'caption');"]) {
    const producer = "export const keys = ['other']; " + edit;
    const batch = await handoff(badge(), '', producer);
    expect(batch.resources.map(r => r.state)).toEqual(['exact', 'exact']);
    expect(batch.compilerResourceImports).toContainEqual(expect.objectContaining({ specifier: './names', localName: 'keys' }));
    expectLateWrite(await handoff(badge(), "import * as ids from './names'; ids.keys[0] = 'other';", producer), 'app');
  }
}, 60_000);

test('an optional metadata hook can still run before first use, but a skipped call cannot', async () => {
  for (const statement of [
    'if (window.patch) window.patch(Badge.$au);',
    'if (window.patch) window.patch({ meta: Badge.$au });',
    'const options = { ...Badge.$au }; if (window.patch) window.patch(options);',
    'window.patch && window.patch(Badge.$au);',
    'window.patch ? window.patch(Badge.$au) : undefined;',
    'if (window.skip) console.log(0); else window.patch(Badge.$au);',
    'function apply(value) { value.shadowOptions = {mode:"open"}; } if (window.patch) apply(Badge.$au);',
    'let input = keys; if (window.patch) { const alias = input; window.patch(alias); } input = [];',
  ]) {
    const batch = await handoff(badge('', statement));
    for (const resource of batch.resources) {
      expect(resource.state, statement).toBe('open');
      expect(resource.value).toBeNull();
      expect(resource.reasons).toContainEqual(expect.objectContaining({
        reasonKind: 'resource-input-open', summary: expect.stringMatching(/badge\.ts:.*mutable metadata.*Badge\.\$au/),
      }));
    }
  }
  for (const statement of [
    'if (false) window.patch(Badge.$au);',
    'if (true) console.log(0); else window.patch(Badge.$au);',
    'if (window.patch) { const keys = ["other"]; window.patch(keys); }',
    'if (window.patch) window.patch(Badge.$au.name, [...keys]);',
    'if (window.verbose) console.log(Badge);',
  ]) {
    const batch = await handoff(badge('', statement));
    expect(batch.resources.map(row => row.state), statement).toEqual(['exact', 'exact']);
  }
}, 60_000);

test('unknown effects matter for the actual mutable operand, not names, copies or modeled reads', async () => {
  const clean = await handoff(badge("import { CustomElement as CE } from '@aurelia/runtime-html';",
    'Object.keys(Badge.$au); window.patch(Badge.$au.name, [...keys]); console.log(Badge); CE.getDefinition(Badge);'));
  expect(clean.resources.map(r => r.state)).toEqual(['exact', 'exact']);
  for (const call of [
    'window.patch(Badge.$au);',
    'let input = keys; window.patch(input); input = [];',
    'window.patch(Badge);',
    'window.patch({ ...Badge.$au });',
    'window.patch([{ meta: Badge.$au }]);',
    'window.getDefinition(Badge);',
  ]) {
    const batch = await handoff(badge('', call));
    for (const resource of batch.resources) {
      expect(resource.state).toBe('open');
      expect(resource.reasons).toContainEqual(expect.objectContaining({
        reasonKind: 'resource-input-open',
        summary: expect.stringMatching(/badge\.ts:\d+:\d+.*mutable metadata.*Badge\.\$au.*unknown/),
      }));
    }
  }
}, 60_000);
