import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

import { SemanticAppQueryKind, type SemanticAppDiagnosticsResult } from '../src/api/contracts.js';
import { createSemanticRuntime, type SemanticApp } from '../src/api/runtime.js';
import { BindingScopeConditionPolarity, type BindingScope } from '../src/configuration/scope.js';
import {
  NodeSemanticRuntimeProjectInputHost,
  SemanticRuntimeProjectInputAuthority,
  SemanticRuntimeProjectInputChange,
  SemanticRuntimeProjectInputChangeKind,
} from '../src/kernel/project-input.js';
import {
  materializeSemanticAppTemplateCompilerHandoffs,
  TemplateCompilerCompiledHandoffState,
  TemplateCompilerFrameworkInstructionType,
} from '../src/template/browser-template.js';
import { HydrateTemplateControllerInstruction } from '../src/template/instruction-ir.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const root = fileURLToPath(new URL('../fixtures/pressure/app-pattern-convention-minimal-app/', import.meta.url));
const html = path.join(root, 'src/my-app.html');
const component = path.join(root, 'src/my-app.ts');

async function open(markup: string, preview: boolean, source?: string) {
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(html, markup);
  if (source != null) overlay.write(component, source);
  const inputs = new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay));
  const runtime = await createSemanticRuntime({ workspaceRoot: root, projectInputAuthority: inputs });
  if (preview) runtime.frameworkSupport.selectCompilerPreview('post-rc2-preview');
  return {
    runtime,
    analyze: (changed?: string) => {
      if (changed != null) {
        overlay.write(component, changed);
        inputs.advance([new SemanticRuntimeProjectInputChange(SemanticRuntimeProjectInputChangeKind.FileValue, component)]);
      }
      return runtime.openApp({ analysisDepth: 'binding-observation', telemetry: { inquiryProfile: 'aot' } });
    },
  };
}

function inspect(app: SemanticApp) {
  const resource = app.emission.templates.resources.find(row => row.compilation.definition.name === 'my-app')!;
  const authored = resource.compilation.compiledTemplate.instructions.filter(
    (instruction): instruction is HydrateTemplateControllerInstruction => instruction instanceof HydrateTemplateControllerInstruction,
  );
  const handoff = materializeSemanticAppTemplateCompilerHandoffs({ app }).resources[0]!;
  expect(handoff.state, handoff.reasons.map(reason => reason.summary).join('\n')).toBe(TemplateCompilerCompiledHandoffState.Exact);
  const controllers = handoff.value!.definitions.flatMap(definition => definition.rows.flat().flatMap(
    ({ value, source }) => value.type === TemplateCompilerFrameworkInstructionType.HydrateTemplateController
      ? [{ value, source }]
      : [],
  ));
  // Absence is part of the wire contract. There is no negative `linked: false` provenance.
  for (const { value } of controllers) expect(Object.hasOwn(value, 'linked')).toBe(value.linked === true);
  return { authored, controllers, scopes: resource.runtimeAnalysis.scopes };
}

function elseIssues(app: SemanticApp) {
  const diagnostics = app.ask({ kind: SemanticAppQueryKind.AppDiagnostics, page: { size: 50 } }).value as SemanticAppDiagnosticsResult;
  return diagnostics.rows.filter(row => row.frameworkErrorCode === 'AUR0810')
    .map(row => row.source!.start!)
    .sort((a, b) => a - b);
}

function expectOrphan(app: SemanticApp, start: number) {
  const handoff = materializeSemanticAppTemplateCompilerHandoffs({ app }).resources[0]!;
  expect(handoff).toMatchObject({
    state: TemplateCompilerCompiledHandoffState.Abrupt,
    reasons: [{
      reasonKind: 'else-without-if',
      frontierCause: { frameworkErrorCode: 'AUR0810', source: { path: 'src/my-app.html', start, end: start + 4 } },
    }],
  });
}

const chain = [
  '<div if.bind="message === 1">a</div>',
  '<div else class="branch" if.bind="message === 2">b</div>',
  '<template else if.bind="message === 3"><b>c</b></template>',
  '<div else>d</div>',
].join('');

test.each([false, true])('conditional continuation and false scopes are target-specific (preview=%s)', async preview => {
  const session = await open(chain, preview, 'export class MyApp { message = 0; }');
  try {
    const app = await session.analyze();
    if (!preview) {
      const start = chain.indexOf('else', chain.indexOf('<template'));
      expect(elseIssues(app)).toEqual([start, chain.lastIndexOf('else')]);
      expectOrphan(app, start);
      return;
    }
    const { authored, controllers, scopes } = inspect(app);
    const expected = [true, true, undefined];
    expect(authored.filter(i => i.controllerName === 'else').map(i => i.linked)).toEqual(expected);
    expect(controllers.filter(i => i.value.res === 'else').map(i => i.value.linked)).toEqual(expected);
    expect(elseIssues(app)).toEqual([]);
    const conditions = authored.filter(i => i.controllerName === 'if').map(i => i.productHandle);
    expect(scopes.templateControllerLinks.map(link => link.targetController.instructionProductHandle)).toEqual(conditions);
    const last = authored.at(-1)!;
    let scope: BindingScope | null = scopes.derivedScopes.find(row => row.sourceAddressHandle === last.sourceAddressHandle)!;
    const falsePath: typeof conditions = [];
    while (scope != null) {
      falsePath.push(...scope.scopeCreators.filter(creator =>
        creator.conditionPolarity === BindingScopeConditionPolarity.Falsy,
      ).map(creator => creator.productHandle));
      scope = scope.predecessor;
    }
    expect(falsePath.reverse()).toEqual(conditions);
  } finally {
    session.runtime.retireWorkspaceIncarnation();
  }
}, 60_000);

test('RC.2 permits an unlinked nested If when no following branch tries to continue it', async () => {
  const session = await open(chain.slice(0, chain.indexOf('<template')), false);
  try {
    const app = await session.analyze();
    const { controllers } = inspect(app);
    expect(controllers.map(i => i.value.res)).toEqual(['if', 'else', 'if']);
    expect(elseIssues(app)).toEqual([]);
    expect(controllers.every(i => i.value.linked == null)).toBe(true);
  } finally {
    session.runtime.retireWorkspaceIncarnation();
  }
}, 60_000);

test('a terminal else and an intervening controller cannot continue a chain', async () => {
  const markup = [
    '<div if.bind="message"></div><div else><i if.bind="message"></i></div><div else></div>',
    '<div if.bind="message"></div><div else with.bind="message" if.bind="message"></div><div else></div>',
  ].join('');
  const session = await open(markup, true);
  try {
    const app = await session.analyze();
    expectOrphan(app, markup.indexOf('else></div>'));
    expect(elseIssues(app)).toEqual([markup.indexOf('else></div>'), markup.lastIndexOf('else')]);
  } finally {
    session.runtime.retireWorkspaceIncarnation();
  }
}, 60_000);

test('a possible orphan inside an unactivated view does not prove root startup failure', async () => {
  const markup = '<section if.bind="false"><i if.bind="message"></i><i else></i><i else></i></section>';
  const session = await open(markup, true);
  try {
    const app = await session.analyze();
    expect(inspect(app).controllers.map(i => i.value.res)).toEqual(['if', 'if', 'else', 'else']);
  } finally {
    session.runtime.retireWorkspaceIncarnation();
  }
}, 60_000);

function appSource(target: string) {
  return `import { customAttribute, customElement } from 'aurelia';
    import template from './my-app.html';
    @customAttribute({ name: 'link', aliases: ['link-alias'], isTemplateController: true, linkTarget: ${target} })
    class Link { static linkTarget = 'target'; }
    @customAttribute({ name: 'target', aliases: ['target-alias'], isTemplateController: true }) class Target {}
    @customAttribute({ name: 'else', isTemplateController: true }) class LocalElse {}
    @customElement({ name: 'my-app', template, dependencies: [Link, Target, LocalElse] })
    export class MyApp { message = true; }`;
}

test.each([false, true])('static link metadata: getters, inheritance and shadowing (preview=%s)', async preview => {
  const source = `import { customAttribute, customElement } from 'aurelia';
    import template from './my-app.html';
    class Base { static linkTarget = 'target'; }
    @customAttribute({ name: 'link', isTemplateController: true })
    class Link { static get linkTarget() { return 'target'; } }
    @customAttribute({ name: 'inherited', isTemplateController: true }) class Inherited extends Base {}
    @customAttribute({ name: 'shadow', isTemplateController: true })
    class Shadow extends Base { static override linkTarget = 'other'; }
    @customAttribute({ name: 'target', isTemplateController: true }) class Target {}
    @customElement({ name: 'my-app', template, dependencies: [Link, Inherited, Shadow, Target] })
    export class MyApp {}`;
  const markup = '<div link target></div><div inherited target></div><div shadow target></div>';
  const session = await open(markup, preview, source);
  try {
    const { controllers } = inspect(await session.analyze());
    expect(controllers.filter(i => i.value.linked).map(i => i.value.res)).toEqual(preview ? ['link', 'inherited'] : []);
    const dynamic = await session.analyze(source.replace("return 'target';", 'return location.hash;'));
    if (preview) {
      const handoff = materializeSemanticAppTemplateCompilerHandoffs({ app: dynamic }).resources[0]!;
      expect(handoff.state).toBe(TemplateCompilerCompiledHandoffState.Pending);
      expect(handoff.reasons.some(reason => reason.summary.includes('linkTarget'))).toBe(true);
    } else {
      expect(inspect(dynamic).controllers.every(i => i.value.linked == null)).toBe(true);
    }
  } finally {
    session.runtime.retireWorkspaceIncarnation();
  }
}, 90_000);

test('canonical resource metadata, not spelling, drives links across dependency-only edits', async () => {
  const markup = [
    '<div link-alias title="ok" target-alias></div>',
    '<div link with.bind="message" target></div>',
    '<div target link></div>',
    '<div else if.bind="message"></div>',
  ].join('');
  const original = appSource("'target'");
  const session = await open(markup, true, original);
  try {
    for (const [source, linked] of [[undefined, true], [appSource("'other'"), false], [original, true]] as const) {
      const app = await session.analyze(source);
      const { authored, controllers } = inspect(app);
      expect(authored.filter(i => i.linked).map(i => i.controllerName)).toEqual(linked ? ['link-alias'] : []);
      expect(controllers.filter(i => i.value.linked).map(i => i.value.res)).toEqual(linked ? ['link'] : []);
      expect(elseIssues(app)).toEqual([]);
    }
    const unresolved = await session.analyze(appSource('location.hash'));
    const handoff = materializeSemanticAppTemplateCompilerHandoffs({ app: unresolved }).resources[0]!;
    expect(handoff.state).toBe(TemplateCompilerCompiledHandoffState.Pending);
    expect(handoff.reasons.some(reason => reason.summary.includes('linkTarget'))).toBe(true);
  } finally {
    session.runtime.retireWorkspaceIncarnation();
  }
}, 90_000);
