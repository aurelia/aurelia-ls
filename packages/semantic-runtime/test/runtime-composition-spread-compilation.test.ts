import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, vi } from 'vitest';

import { createSemanticRuntime, type SemanticApp } from '../src/api/runtime.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { KernelVocabulary } from '../src/kernel/vocabulary.js';
import { ResourceProductDetails } from '../src/resources/product-details.js';
import { ResourceDefinitionKind } from '../src/resources/resource-kind.js';
import * as resourceLookup from '../src/template/compiler-resource-lookup.js';
import { TemplateProductDetails } from '../src/template/product-details.js';
import { HydrateElementInstruction } from '../src/template/instruction-ir.js';
import {
  materializeSemanticAppTemplateCompilerHandoffs,
  RuntimeRegistrationRequirementReasonKind,
  RuntimeRegistrationRequirementSelectionKind,
} from '../src/template/browser-template.js';
import { TemplateCompilerFrameworkInstructionType } from '../src/template/template-instruction-runtime-value.js';
import { TemplateCompilerIssueKind } from '../src/template/compiler-issue.js';
import { TemplateCompilerFrameworkErrorCode } from '../src/template/framework-error-code.js';
import { RuntimeRendererSpreadCompileState } from '../src/template/runtime-renderer.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const fixture = path.resolve(fileURLToPath(new URL('../../aot-assurance/fixtures/ce-composition', import.meta.url)));
const appTemplate = path.join(fixture, 'src/ce-composition-app.html');
const inventorySource = path.join(fixture, 'src/inventory-widget.ts');
const chartSource = path.join(fixture, 'src/chart-widget.ts');
const options = { analysisDepth: 'binding-observation' as const, includeAuthoringTemplates: false,
  includeCompilerOccurrencePrecedents: true, telemetry: { inquiryProfile: 'aot' as const } };

test('compiles addressless composition hosts with exact capture partitions and scoped definition identities', async () => {
  const overlay = new MutableProjectSourceOverlay();
  // Capture retains class, while the two actual bindable property names transfer in their original order.
  overlay.write(inventorySource, readFileSync(inventorySource, 'utf8').replace("name: 'inventory-widget', template", "name: 'inventory-widget', template, capture: true"));
  overlay.write(appTemplate, readFileSync(appTemplate, 'utf8').replaceAll(
    'message.bind="message" id.bind="hostId" class="composed-card"',
    'message.bind="message" class="composed-card" id.bind="hostId"',
  ));
  const runtime = await openRuntime('closed', overlay);
  try {
    const app = await runtime.openApp(options);
    const store = runtime.workspace.store;
    const appResource = rootResource(app);
    const rendering = appResource.runtimeAnalysis.runtimeRendering;
    const spreads = appResource.runtimeAnalysis.runtimeComposition.spreads;
    const compilations = spreads.compilations;
    expect(new Set(spreads.hosts.map(host => host.tagName))).toEqual(new Set(['chart-widget', 'inventory-widget', 'scoped-compose-widget']));
    for (const compilation of compilations) {
      expect(compilation.state).toBe(RuntimeRendererSpreadCompileState.Compiled);
      if (compilation.origin.kind !== 'composition-host') throw new Error('Expected composition-host origin.');
      const host = compilation.origin.host;
      expect(store.readProductDetail(TemplateProductDetails.HtmlNode, host.productHandle)).toBe(host);
      expect([host.sourceAddressHandle, host.tagNameAddressHandle, host.closingTagNameAddressHandle]).toEqual([null, null, null]);
      const owner = store.readProductDetail(TemplateProductDetails.Instruction, compilation.capturedAttributeContextInstructionProductHandle!);
      if (!(owner instanceof HydrateElementInstruction)) throw new Error('Expected original capture owner.');
      expect(owner.elementName).toBe('au-compose');
      expect(compilation.spreadInstructionProductHandle).toBe(owner.productHandle);
      const requestor = store.readProductDetail(ResourceProductDetails.Definition, compilation.requestorDefinitionProductHandle!);
      expect(requestor?.name).toBe('au-compose');
      expect(compilation.requestorDefinitionProductHandle).not.toBe(compilation.targetDefinitionProductHandle);
      expect(compilation.requestorDefinitionProductHandle).not.toBe(appResource.compilation.definition.productHandle);
      expect(compilation.targetDefinitionExplicit).toBe(true);
      const created = new Set(compilation.createdInstructionProductHandles);
      expect(rendering.bindings.some(binding => created.has(binding.instructionProductHandle))).toBe(false);
      expect(rendering.records.some(record => record.kind === 'semantic-claim'
        && record.predicateKey === KernelVocabulary.Binding.InstructionUsesRuntimeRenderer.key
        && created.has(record.subjectHandle))).toBe(false);
    }
    const inventory = compilations.find(compilation => compilation.origin.kind === 'composition-host'
      && compilation.origin.host.tagName === 'inventory-widget')!;
    const captureNames = (handles: readonly string[]) => handles.map(handle =>
      store.readProductDetail(TemplateProductDetails.AttributeSyntax, handle)!.rawName);
    expect(captureNames(inventory.capturedSyntaxProductHandles)).toEqual(['message.bind', 'id.bind']);
    if (inventory.origin.kind !== 'composition-host') throw new Error('Expected composition host.');
    expect(captureNames(inventory.origin.retainedCaptureSyntaxProductHandles)).toEqual(['class']);

    const batch = materializeSemanticAppTemplateCompilerHandoffs({ app });
    const cases = batch.resources.flatMap(resource => resource.value?.definitions.flatMap(definition =>
      definition.rows.flat().flatMap(instruction => instruction.value.type === TemplateCompilerFrameworkInstructionType.HydrateElement
        ? instruction.value.spreadPlan?.cases ?? [] : [])) ?? []);
    expect(cases.find(entry => entry.target.definitionName === 'inventory-widget')?.captureOrdinals).toEqual([0, 2]);
    const scoped = cases.filter(entry => entry.target.definitionName === 'scoped-compose-widget');
    expect(new Set(scoped.map(entry => entry.target.definitionIdentity))).toEqual(new Set(
      app.emission.resources.readDefinitions().filter(definition =>
        definition.target.localName === 'DeclaringComposeWidget' || definition.target.localName === 'ReceivingComposeWidget')
        .map(definition => definition.identityHandle),
    ));
    expect(scoped.every(entry => entry.requestorName === 'au-compose' && entry.target.targetDefinitionMatch === 'explicit-definition')).toBe(true);
    expect(batch.resources.every(resource => resource.value?.spreadClosure.state === 'exact')).toBe(true);
    expect(batch.runtimeRegistrationRequirements.resources.leaves.map(leaf => leaf.exportName)).toEqual(['AuCompose', 'AuSlot']);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 45_000);

test('collects nested, interpolated and listener resource demand in the composition locator, not the declaring scope', async () => {
  const overlay = new MutableProjectSourceOverlay();
  const source = path.join(fixture, 'src/ce-composition-app.ts');
  overlay.write(source, readFileSync(source, 'utf8')
    .replace('import { customElement }', 'import { customElement, valueConverter, bindingBehavior }')
    .replace('@customElement({', [
      "@valueConverter('sanitize') class ParentSanitize { toView(value: string) { return 'local.' + value; } }",
      "@bindingBehavior('signal') class ParentSignal {}",
      '@customElement({',
    ].join('\n'))
    .replace('dependencies: [ChartWidget', 'dependencies: [ParentSanitize, ParentSignal, ChartWidget'));
  overlay.write(appTemplate, [
    '<p>${message | sanitize}</p>',
    '<au-compose component="chart-widget" message.bind="message | sanitize & oneTime & signal:\'refresh\'"',
    ' title="${message | sanitize}#${message & toView}" click.trigger="replaceModel() & self"></au-compose>',
  ].join('\n'));
  const runtime = await openRuntime('resources', overlay);
  try {
    const app = await runtime.openApp(options);
    const rendered = rootResource(app).runtimeAnalysis.expressionResourcePlan.entries;
    expect(rendered.map(entry => [entry.resource?.name, entry.builtInResource])).toEqual([['sanitize', null]]);
    const { resources } = materializeSemanticAppTemplateCompilerHandoffs({ app }).runtimeRegistrationRequirements;
    expect(resources.reasons).toEqual([]);
    expect(resources.leaves.map(leaf => [leaf.exportName, leaf.staticUseCount])).toEqual([
      ['OneTimeBindingBehavior', 1], ['ToViewBindingBehavior', 1], ['SignalBindingBehavior', 1],
      ['SanitizeValueConverter', 2], ['SelfBindingBehavior', 1], ['AuCompose', 2], ['AuSlot', 3],
    ]);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 30_000);

test('rechecks an unchanged capture when its converter alias disappears and returns; keeps opaque behavior effects open', async () => {
  const overlay = new MutableProjectSourceOverlay();
  const main = path.join(fixture, 'src/main.ts');
  const registration = readFileSync(main, 'utf8')
    .replace('import { Aurelia', 'import { valueConverter, bindingBehavior, Aurelia')
    .replace('const aurelia =', [
      "@valueConverter({name:'upper', aliases:['upperAlias']}) class Upper { toView(value: string) { return value.toUpperCase(); } }",
      "@bindingBehavior({name:'custom', aliases:['t']}) class Custom {}",
      'const aurelia =',
    ].join('\n'))
    .replace('register(StandardConfiguration)', 'register(StandardConfiguration, Upper, Custom)');
  const markup = '<au-compose component="chart-widget" message.bind="message | upperAlias & oneTime"></au-compose>';
  const authority = new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay));
  const runtime = await createSemanticRuntime({ workspaceRoot: fixture, projectDiscovery: 'single-root',
    storeKey: 'composition-spread:alias', projectInputAuthority: authority });
  try {
    for (const phase of ['initial', 'missing', 'repair', 'custom'] as const) {
      overlay.write(main, phase === 'missing' ? registration.replace('upperAlias', 'other') : registration);
      // The alias looks like the i18n behavior. This user resource must not imply a built-in `t` converter.
      overlay.write(appTemplate, phase === 'custom' ? markup.replace('message | upperAlias & oneTime', 'message & t') : markup);
      authority.advance();
      const app = await runtime.openApp(options);
      const batch = materializeSemanticAppTemplateCompilerHandoffs({ app });
      expect(batch.resources.every(resource => resource.value?.spreadClosure.state === 'exact')).toBe(true);
      const origin = rootResource(app).runtimeAnalysis.runtimeComposition.spreads.compilations[0]!.origin;
      if (origin.kind !== 'composition-host') throw new Error('Expected composition host.');
      expect(resourceLookup.findVisibleTemplateResource(origin.resourceScope, ResourceDefinitionKind.BindingBehavior, 't')?.name)
        .toBe('custom');
      expect(resourceLookup.findVisibleTemplateResource(origin.resourceScope, ResourceDefinitionKind.ValueConverter, 'upperAlias')?.name)
        .toBe(phase === 'missing' ? undefined : 'upper');
      const { resources, renderers } = batch.runtimeRegistrationRequirements;
      expect(renderers.selectionKind).toBe(RuntimeRegistrationRequirementSelectionKind.ExactLeaves);
      if (phase === 'initial' || phase === 'repair') {
        expect(resources.leaves.map(leaf => leaf.exportName)).toEqual(['OneTimeBindingBehavior', 'AuCompose', 'AuSlot']);
      } else {
        expect(resources.selectionKind).toBe(RuntimeRegistrationRequirementSelectionKind.ConservativeGroup);
        expect(resources.reasons).toEqual([expect.objectContaining({
          reasonKind: RuntimeRegistrationRequirementReasonKind.ResourceReferenceOpen,
          stableKeys: expect.arrayContaining(phase === 'missing'
            ? [ResourceDefinitionKind.ValueConverter, 'upperAlias'] : [ResourceDefinitionKind.BindingBehavior, 't']),
        })]);
      }
    }
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('funds hook-created expressions from the final parser products even alongside an unrelated composition', async () => {
  const root = path.resolve(fixture, '../content-attributes');
  const hook = path.join(root, 'src/attribute-lab.ts');
  const original = readFileSync(hook, 'utf8');
  const overlay = new MutableProjectSourceOverlay();
  const authority = new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay));
  const runtime = await createSemanticRuntime({ workspaceRoot: root, projectDiscovery: 'single-root',
    storeKey: 'composition-spread:hook-resources', projectInputAuthority: authority });
  try {
    for (const phase of ['ordinary', 'composition', 'missing', 'removed'] as const) {
      const expression = phase === 'missing' ? 'message | absent' : phase === 'removed' ? 'message' : 'message | sanitize & oneTime';
      overlay.write(hook, original.replace("child.setAttribute('title.bind', 'message');",
        `child.setAttribute('title.bind', '${expression}');`));
      overlay.write(path.join(root, 'src/content-attributes-app.html'), [
        '<output title.bind="message & toView"></output>',
        '<attribute-lab><input data-case="input" title.bind="discarded"></attribute-lab>',
        phase === 'ordinary' ? '' : '<au-compose component="attribute-card" label.bind="message"></au-compose>',
      ].join('\n'));
      authority.advance();
      const app = await runtime.openApp(options);
      const rendered = app.emission.templates.resources.flatMap(resource => resource.runtimeAnalysis.expressionResourcePlan.entries);
      expect(rendered.map(entry => entry.resource?.name)).toEqual(['toView']);
      const batch = materializeSemanticAppTemplateCompilerHandoffs({ app });
      expect(batch.resources.every(resource => resource.value != null)).toBe(true);
      const { resources } = batch.runtimeRegistrationRequirements;
      if (phase === 'missing') {
        expect(resources.selectionKind).toBe(RuntimeRegistrationRequirementSelectionKind.ConservativeGroup);
        expect(resources.reasons).toEqual([expect.objectContaining({
          reasonKind: RuntimeRegistrationRequirementReasonKind.ResourceReferenceOpen,
          stableKeys: expect.arrayContaining([ResourceDefinitionKind.ValueConverter, 'absent']),
        })]);
      } else {
        expect(resources.reasons).toEqual([]);
        expect(resources.leaves.find(leaf => leaf.exportName === 'ToViewBindingBehavior')?.staticUseCount).toBe(1);
        expect(resources.leaves.map(leaf => leaf.exportName)).toEqual([
          ...(phase === 'removed' ? [] : ['OneTimeBindingBehavior']), 'ToViewBindingBehavior',
          ...(phase === 'removed' ? [] : ['SanitizeValueConverter']),
          ...(phase === 'ordinary' ? [] : ['AuCompose']), 'AuSlot',
        ]);
      }
    }
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('retains the group when an aliased captured attribute selects an unexported built-in', async () => {
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(appTemplate, '<au-compose component="chart-widget" hide.bind="message"></au-compose>');
  const runtime = await openRuntime('internal-leaf', overlay);
  try {
    const app = await runtime.openApp(options);
    const { resources } = materializeSemanticAppTemplateCompilerHandoffs({ app }).runtimeRegistrationRequirements;
    expect(resources.selectionKind).toBe(RuntimeRegistrationRequirementSelectionKind.ConservativeGroup);
    expect(resources.reasons).toEqual([expect.objectContaining({
      reasonKind: RuntimeRegistrationRequirementReasonKind.PackageExportUnavailable,
      stableKeys: expect.arrayContaining(['Show']),
    })]);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 30_000);

test('collects interpolation resources in raw translation keys and projected behavior resources', async () => {
  const overlay = new MutableProjectSourceOverlay();
  const main = path.join(fixture, 'src/main.ts');
  overlay.write(main, "import { I18nConfiguration } from '@aurelia/i18n';\n" + readFileSync(main, 'utf8')
    .replace('register(StandardConfiguration)', 'register(StandardConfiguration, I18nConfiguration)'));
  overlay.write(appTemplate, [
    '<span t="[title]${message | sanitize}"></span>',
    '<au-compose component="chart-widget" message.bind="message & t" t="[title]${message | sanitize}"></au-compose>',
  ].join('\n'));
  const runtime = await openRuntime('behavior-projection', overlay);
  try {
    const app = await runtime.openApp(options);
    const origin = rootResource(app).runtimeAnalysis.runtimeComposition.spreads.compilations[0]!.origin;
    if (origin.kind !== 'composition-host') throw new Error('Expected composition host.');
    const read = () => materializeSemanticAppTemplateCompilerHandoffs({ app }).runtimeRegistrationRequirements.resources;
    const exact = read();
    expect(exact.reasons).toEqual([]);
    expect(exact.leaves.find(leaf => leaf.exportName === 'SanitizeValueConverter')?.staticUseCount).toBe(2);
    // Drop just the projected converter lookup, not the authored behavior, plugin or spread plan.
    const lookup = resourceLookup.findVisibleTemplateResource;
    const fault = vi.spyOn(resourceLookup, 'findVisibleTemplateResource').mockImplementation((scope, kind, name) =>
      scope === origin.resourceScope && kind === ResourceDefinitionKind.ValueConverter && name === 't'
        ? null : lookup(scope, kind, name));
    try {
      expect(read().reasons).toEqual([expect.objectContaining({
        reasonKind: RuntimeRegistrationRequirementReasonKind.ResourceReferenceOpen,
        stableKeys: expect.arrayContaining([origin.compilerWorldProductHandle, ResourceDefinitionKind.ValueConverter, 't']),
      })]);
    } finally { fault.mockRestore(); }
    expect(read().reasons).toEqual([]);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 30_000);

test('links both composition partitions by original capture order and the actual receiving locator', async () => {
  const overlay = new MutableProjectSourceOverlay();
  const authority = new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay));
  const runtime = await createSemanticRuntime({ workspaceRoot: fixture, projectDiscovery: 'single-root',
    storeKey: 'composition-spread:forward', projectInputAuthority: authority });
  const chart = readFileSync(chartSource, 'utf8');
  overlay.write(appTemplate, '<au-compose component="chart-widget" value.bind="message" message.bind="message" '
    + 'placeholder="Name" class="hosted" title.bind="message | sanitize &amp; oneTime" change.trigger="replaceModel()"></au-compose>');
  overlay.write(path.join(fixture, 'src/chart-widget.html'), '<input ...$attrs>');
  try {
    for (const phase of ['original', 'alias', 'repaired'] as const) {
      // The named bindable bypasses the predicate; evaluating it would incorrectly reach mutable.
      const source = 'let mutable = true;\n' + chart.replace("name: 'chart-widget', template",
        "name: 'chart-widget', template, capture: (name: string) => name === 'message' ? mutable : !name.startsWith('cla')");
      overlay.write(chartSource, phase === 'alias' ? source
        .replace('bindable, customElement', 'bindable, customElement, valueConverter')
        .replace('@customElement({', "@valueConverter({name:'local', aliases:['sanitize']}) class Local { toView(value: string) { return value; } }\n@customElement({ dependencies: [Local],")
        : source);
      authority.advance();
      const app = await runtime.openApp(options);
      const analysis = rootResource(app).runtimeAnalysis;
      const { spreads, composedControllers } = analysis.runtimeComposition;
      const [host, onward] = spreads.compilations;
      if (host?.origin.kind !== 'composition-host' || onward?.origin.kind !== 'composition-template') {
        throw new Error('Expected the composed host and its receiving template.');
      }
      expect(onward.origin.contextProductHandle).toBe(host.origin.contextProductHandle);
      expect(onward.capturedSyntaxProductHandles).toEqual(host.origin.retainedCaptureSyntaxProductHandles);
      expect(onward.requestorDefinitionProductHandle).toBe(host.targetDefinitionProductHandle);
      expect(onward.capturedAttributeContextInstructionProductHandle).toBe(host.spreadInstructionProductHandle);
      const child = composedControllers.find(frame => frame.productHandle === onward.capturedAttributeContextControllerProductHandle);
      expect(child?.container.identityHandle).toBe(onward.origin.resourceScope.container.identityHandle);
      expect(child?.container.identityHandle).not.toBe(host.origin.resourceScope.container.identityHandle);
      const read = () => materializeSemanticAppTemplateCompilerHandoffs({ app });
      const batch = read();
      const root = batch.resources.find(resource => resource.resourceName === 'ce-composition-app')!;
      expect(root.value?.spreadClosure.state).toBe('exact');
      const cases = root.value!.definitions.flatMap(definition => definition.rows.flat().flatMap(({ value }) =>
        value.type === TemplateCompilerFrameworkInstructionType.HydrateElement ? value.spreadPlan?.cases ?? [] : []));
      expect(cases).toMatchObject([
        { requestorName: 'au-compose', captureOrdinals: [1, 3], target: { localName: 'chart-widget', targetDefinitionMatch: 'explicit-definition' } },
        { requestorName: 'chart-widget', requestorDefinitionIdentity: host.targetDefinitionIdentityHandle,
          captureOrdinals: [0, 2, 4, 5], target: { localName: 'input', targetDefinitionMatch: 'structural' },
          instructions: [
            { type: TemplateCompilerFrameworkInstructionType.PropertyBinding, to: 'value', mode: 6 },
            { type: TemplateCompilerFrameworkInstructionType.SetAttribute, to: 'placeholder', value: 'Name' },
            { type: TemplateCompilerFrameworkInstructionType.PropertyBinding, to: 'title',
              from: { $kind: 'BindingBehavior', name: 'oneTime', expression: { $kind: 'ValueConverter', name: 'sanitize' } } },
            { type: TemplateCompilerFrameworkInstructionType.ListenerBinding, to: 'change' },
          ] },
      ]);
      expect(batch.runtimeRegistrationRequirements.resources.leaves.map(leaf => leaf.exportName)).toEqual([
        'OneTimeBindingBehavior', ...(phase === 'alias' ? [] : ['SanitizeValueConverter']), 'AuCompose', 'AuSlot',
      ]);
      if (phase === 'original') {
        spreads.compilations.splice(1, 1);
        try {
          expect(read().resources.find(resource => resource.resourceName === root.resourceName)?.value?.spreadClosure)
            .toMatchObject({ state: 'open', reasons: [{ reasonKind: 'composition-forwarded-capture-open' }] });
        } finally { spreads.compilations.splice(1, 0, onward); }
      }
    }
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('keeps the original runtime capture identity even when no attributes transfer to the composition host', async () => {
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(appTemplate, '<au-compose component="chart-widget" title.bind="message"></au-compose>');
  overlay.write(chartSource, readFileSync(chartSource, 'utf8').replace("name: 'chart-widget', template",
    "name: 'chart-widget', template, capture: true"));
  overlay.write(path.join(fixture, 'src/chart-widget.html'), '<div ...$attrs></div>');
  const runtime = await openRuntime('all-forwarded', overlay);
  try {
    const app = await runtime.openApp(options);
    const [host, onward] = rootResource(app).runtimeAnalysis.runtimeComposition.spreads.compilations;
    expect(host?.state).toBe(RuntimeRendererSpreadCompileState.NoCapturedAttributes);
    expect(onward?.state).toBe(RuntimeRendererSpreadCompileState.Compiled);
    expect(onward?.capturedAttributeContextInstructionProductHandle).toBe(host?.spreadInstructionProductHandle);
    const batch = materializeSemanticAppTemplateCompilerHandoffs({ app });
    expect(batch.resources.every(resource => resource.value?.spreadClosure.state === 'exact')).toBe(true);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 30_000);

test('refuses unstable predicates and forwarding without one root native site', async () => {
  for (const kind of ['mutable', 'mutation', 'multiple', 'nested'] as const) {
    const overlay = new MutableProjectSourceOverlay();
    overlay.write(appTemplate, '<au-compose component="chart-widget" message.bind="message" title.bind="message" class="hosted"></au-compose>');
    const predicate = kind === 'mutable' ? "(name: string) => name !== 'class' || enabled"
      : kind === 'mutation' ? '(name: string) => { enabled = !enabled; return enabled; }' : 'true';
    overlay.write(chartSource, 'let enabled = true;\n' + readFileSync(chartSource, 'utf8')
      .replace("name: 'chart-widget', template", `name: 'chart-widget', template, capture: ${predicate}`));
    overlay.write(path.join(fixture, 'src/chart-widget.html'), kind === 'multiple' ? '<input ...$attrs><input ...$attrs>'
      : kind === 'nested' ? '<section if.bind="message"><input ...$attrs></section>' : '<div ...$attrs></div>');
    const runtime = await openRuntime(kind, overlay);
    try {
      const app = await runtime.openApp(options);
      const compilation = rootResource(app).runtimeAnalysis.runtimeComposition.spreads.compilations[0]!;
      const resource = materializeSemanticAppTemplateCompilerHandoffs({ app }).resources.find(row => row.resourceName === 'ce-composition-app')!;
      if (kind === 'mutable' || kind === 'mutation') {
        expect(compilation.state).toBe(RuntimeRendererSpreadCompileState.Open);
        expect(compilation.summary).toContain('not proven stable');
        expect(compilation.capturedSyntaxProductHandles).toEqual([]);
        expect(compilation.createdInstructionProductHandles).toEqual([]);
        expect(compilation.expressionParseProductHandles).toEqual([]);
        expect(resource.value?.spreadClosure.reasons.some(reason => reason.reasonKind === 'spread-compilation-open')).toBe(true);
      } else {
        expect(compilation.state).toBe(RuntimeRendererSpreadCompileState.Compiled);
        expect(resource.value?.spreadClosure.reasons.some(reason => reason.reasonKind === 'composition-forwarded-capture-open')).toBe(true);
      }
    } finally { runtime.retireWorkspaceIncarnation(); }
  }
}, 60_000);

test('refuses both recursive AuCompose spread paths and admits their non-recursive neighbors', async () => {
  const overlay = new MutableProjectSourceOverlay();
  const authority = new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay));
  const runtime = await createSemanticRuntime({ workspaceRoot: fixture, projectDiscovery: 'single-root',
    storeKey: 'composition-spread:ancestor', projectInputAuthority: authority });
  try {
    for (const phase of ['bound', 'literal', 'repaired'] as const) {
      const card = phase === 'literal' ? 'component="card-a"' : `component.bind="flag ? 'card-a' : 'card-b'"`;
      const field = phase === 'bound' ? `component.bind="flag ? 'field' : 'field'"` : 'component="field"';
      const inner = `<au-compose ${card} ${phase === 'repaired' ? 'title="hello"' : '...$attrs'}></au-compose>`;
      const receiver = phase === 'repaired' ? '<input ...$attrs>' : '<my-input ...$attrs></my-input>';
      const source = [
        "import { customElement } from '@aurelia/runtime-html';",
        "import template from './ce-composition-app.html';",
        "@customElement({name:'card-a',template:'<span>A</span>'}) class CardA {}",
        "@customElement({name:'card-b',template:'<span>B</span>'}) class CardB {}",
        `@customElement({name:'inner-el',dependencies:[CardA,CardB],template:${JSON.stringify(inner)}}) class InnerEl { flag=true; }`,
        "@customElement({name:'outer-el',capture:true,dependencies:[InnerEl],template:'<inner-el></inner-el>'}) class OuterEl {}",
        "@customElement({name:'my-input',capture:true,template:'<input ...$attrs>'}) class MyInput {}",
        `@customElement({name:'field',capture:true,dependencies:[MyInput],template:${JSON.stringify(receiver)}}) class Field {}`,
        "@customElement({name:'ce-composition-app',dependencies:[OuterEl, Field],template}) export class CeCompositionApp { flag=true; message='first'; }",
      ].join('\n');
      overlay.write(path.join(fixture, 'src/ce-composition-app.ts'), source);
      overlay.write(appTemplate, `<outer-el title="hello"></outer-el><au-compose ${field} value.bind="message"></au-compose>`);
      authority.advance();
      const app = await runtime.openApp(options);
      const batch = materializeSemanticAppTemplateCompilerHandoffs({ app });
      for (const [name, reasonKind] of [
        ['inner-el', 'composition-ancestor-spread-open'],
        ['ce-composition-app', 'composition-recaptured-transfer-open'],
      ] as const) {
        const closure = batch.resources.find(resource => resource.resourceName === name)?.value?.spreadClosure;
        if (phase === 'repaired') {
          expect(closure?.state).toBe('exact');
        } else {
          expect(closure).toMatchObject({ state: 'open', reasons: [{ reasonKind }] });
          const site = closure!.reasons[0]!.source!;
          expect(source.slice(site.start, site.end)).toBe('...$attrs');
        }
      }
    }
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('checks spread binding defaults against the final attribute owner without changing explicit modes', async () => {
  const overlay = new MutableProjectSourceOverlay();
  const authority = new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay));
  const runtime = await createSemanticRuntime({ workspaceRoot: fixture, projectDiscovery: 'single-root',
    storeKey: 'composition-spread:final-mapper', projectInputAuthority: authority });
  try {
    for (const [editable, command, expectedMode] of [
      ['true', 'bind', 6], ['${editable}', 'bind', null], ['${editable}', 'to-view', 2],
    ] as const) {
      overlay.write(path.join(fixture, 'src/ce-composition-app.ts'), [
        "import { customElement } from '@aurelia/runtime-html';",
        "import template from './ce-composition-app.html';",
        `@customElement({name:'field-shell',capture:true,template:'<div contenteditable="${editable}" ...$attrs></div>'})`,
        'class FieldShell { editable = true; }',
        "@customElement({name:'ce-composition-app',dependencies:[FieldShell],template}) export class CeCompositionApp { message='first'; }",
      ].join('\n'));
      overlay.write(appTemplate, `<field-shell textcontent.${command}="message"></field-shell>`);
      authority.advance();
      const app = await runtime.openApp(options);
      const batch = materializeSemanticAppTemplateCompilerHandoffs({ app });
      const root = batch.resources.find(resource => resource.resourceName === 'ce-composition-app')!.value!;
      if (expectedMode === null) {
        expect(root.spreadClosure).toMatchObject({
          state: 'open', reasons: [{ reasonKind: 'spread-target-binding-mode-unproven' }],
        });
      } else {
        expect(root.spreadClosure.state).toBe('exact');
        expect(root.definitions[0]!.rows[0]![0]!.value).toMatchObject({
          spreadPlan: { cases: [{ instructions: [{ to: 'textContent', mode: expectedMode }] }] },
        });
      }
    }
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('rejects a captured template controller atomically and retains its authored compiler diagnostic', async () => {
  const overlay = new MutableProjectSourceOverlay();
  // The declaring component sees an ordinary attribute, so AuCompose captures it. Its own empty child
  // container then resolves the framework's root `if` controller during spread compilation.
  const sourceFile = path.join(fixture, 'src/ce-composition-app.ts');
  overlay.write(sourceFile, readFileSync(sourceFile, 'utf8')
    .replace('import { customElement }', 'import { customElement, customAttribute }')
    .replace('@customElement({', "@customAttribute('if')\nclass DeclaringIf {}\n\n@customElement({")
    .replace('dependencies: [ChartWidget', 'dependencies: [DeclaringIf, ChartWidget'));
  const markup = '<au-compose component="chart-widget" message.bind="message" if.bind="true"></au-compose>';
  overlay.write(appTemplate, markup);
  const runtime = await openRuntime('invalid-tc', overlay);
  try {
    const app = await runtime.openApp(options);
    const spreads = rootResource(app).runtimeAnalysis.runtimeComposition.spreads;
    expect(spreads.compilations[0]?.state).toBe(RuntimeRendererSpreadCompileState.Invalid);
    expect(spreads.compilations[0]?.createdInstructionProductHandles).toEqual([]);
    expect([spreads.instructions, spreads.expressionParses, spreads.valueSites, spreads.bindingIssues]).toEqual([[], [], [], []]);
    expect(spreads.compilerIssues.map(issue => issue.issueKind)).toEqual([TemplateCompilerIssueKind.NoSpreadTemplateController]);
    expect(spreads.compilerIssues[0]?.frameworkErrorCode).toBe(TemplateCompilerFrameworkErrorCode.NoSpreadTemplateController);
    const diagnostics = await runtime.templateDiagnostics({ sourceFile: { filePath: appTemplate } });
    const rows = diagnostics.value?.rows.filter(row => row.frameworkErrorCode === TemplateCompilerFrameworkErrorCode.NoSpreadTemplateController) ?? [];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.source?.path?.replaceAll('\\', '/')).toBe('src/ce-composition-app.html');
    expect(rows[0]?.source?.start).toBe(markup.indexOf('if.bind'));
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 30_000);

function openRuntime(key: string, overlay: MutableProjectSourceOverlay) {
  return createSemanticRuntime({ workspaceRoot: fixture, projectDiscovery: 'single-root', storeKey: `composition-spread:${key}`,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)) });
}

function rootResource(app: SemanticApp) {
  const resource = app.emission.templates.resources.find(candidate => candidate.compilation.definition.name === 'ce-composition-app');
  if (resource == null) throw new Error('Expected CE composition fixture root.');
  return resource;
}
