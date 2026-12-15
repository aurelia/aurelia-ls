import { expect, test } from 'vitest';
import { readSemanticApplicationTopology, readSemanticTemplateDocumentOwnership } from '../src/api/app-topology.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { CustomElementDefinition } from '../src/resources/custom-element-definition.js';
import { routerReviewApp } from './support/router-review-app.js';

function withFields<T extends object>(original: T, changes: Partial<T>): T {
  return Object.create(original, Object.getOwnPropertyDescriptors(changes));
}

async function setup(cards: number, roots: number) {
  const { root, save, dispose } = routerReviewApp();
  const names = Array.from({ length: cards }, (_, i) => 'Card' + i);
  save('cards.ts', `import { customElement } from '@aurelia/runtime-html';
    import card from './card.html';
    ${names.map((name, i) => `@customElement({ name: 'sample-card-${i}', template: card }) export class ${name} {}`).join('\n')}`);
  save('app.ts', `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
    import template from './app.html';
    import { ${names.join(',')} } from './cards';
    import dormant from './dormant.html';
    @customElement({ name: 'dormant-view', template: dormant }) export class Dormant {}
    @customElement({ name: 'sample-root', template }) export class App { ready = true; }
    ${Array.from({ length: roots }, (_, i) => `new Aurelia().register(StandardConfiguration, ${names.join(',')})
        .app({ component: App, host: document.querySelector('#root-${i}')! }).start();`).join('\n')}`);
  save('app.html', '<main><div if.bind="ready"><sample-card-0></sample-card-0></div></main>');
  save('card.html', '<p>Card</p>');
  save('dormant.html', '<p>Standalone</p>');
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  try {
    const app = await runtime.openApp({
      applicationEntrypointPolicy: 'aggregate-independent-graphs',
      analysisDepth: 'binding-observation',
      includeAuthoringTemplates: true,
    });
    return { emission: app.emission, store: runtime.workspace.store, dispose() { runtime.retireWorkspaceIncarnation(); dispose(); } };
  } catch (error) {
    runtime.retireWorkspaceIncarnation();
    dispose();
    throw error;
  }
}

test('ownership and topology preserve sparse owners without repeated resource, world or root scans', async () => {
  const { store, emission, dispose } = await setup(12, 3);
  try {
    const { templates, appWorld, configuration } = emission;
    const input = configuration.readConfiguration();
    expect(input.appRoots).toHaveLength(3);
    expect(templates.resources).toHaveLength(39);
    expect(templates.authoringResources.map(row => row.compilation.definition.name)).toEqual(['dormant-view']);
    const reads = { resources: 0, visible: 0, worlds: 0, roots: 0, steps: 0, sequences: 0 };
    let assetReads = 0;
    const counted = <T>(rows: readonly T[], key: keyof typeof reads) => new Proxy(rows, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) reads[key]++;
        return Reflect.get(target, prop, receiver);
      },
    });
    const worlds = appWorld.compilerWorlds.map(world => withFields(world, {
      resourceScope: withFields(world.resourceScope, { resources: counted(world.resourceScope.resources, 'visible') }),
    }));
    const config = withFields(input, {
      sequences: counted(input.sequences, 'sequences'),
      steps: counted(input.steps, 'steps'),
      appRoots: counted(input.appRoots, 'roots'),
    });
    const resources = templates.resources.map(resource => withFields(resource, {
      runtimeAnalysis: withFields(resource.runtimeAnalysis, {
        readOpenSeams() {
          assetReads++;
          return resource.runtimeAnalysis.readOpenSeams();
        },
      }),
    }));
    const observed = withFields(emission, {
      templates: withFields(templates, { resources: counted(resources, 'resources') }),
      appWorld: withFields(appWorld, { compilerWorlds: counted(worlds, 'worlds') }),
      configuration: withFields(configuration, { readConfiguration: () => config }),
    });
    const ownership = readSemanticTemplateDocumentOwnership(store, observed);
    expect(ownership.sources.map(s => s.path)).toEqual(['app.html', 'card.html', 'dormant.html']);
    expect(ownership.components).toHaveLength(14);
    expect(assetReads).toBe(0);
    expect(reads).toMatchObject({ worlds: 0, visible: 0, roots: 0, steps: 0, sequences: 0 });
    expect.soft(reads.resources).toBeLessThanOrEqual(templates.resources.length + ownership.components.length);

    reads.resources = 0;
    const topology = readSemanticApplicationTopology(store, observed, true);
    expect(topology.components.find(c => c.elementName === 'dormant-view')).toMatchObject({
      templateCompilations: 0, visibleCompilerWorlds: 0, template: { source: { path: 'dormant.html' }, runtimeBindings: null },
    });
    expect(topology.components.find(c => c.elementName === 'sample-root')).toMatchObject({
      templateCompilations: 3, visibleCompilerWorlds: 3, appRootCount: 3,
    });
    expect(topology.appRoots.map(r => [r.compiledTemplates, r.configurationSequences, r.configurationSteps]))
      .toEqual([[2, 1, 3], [2, 1, 3], [2, 1, 3]]);
    // The three roots and the component row all use the first root compilation.
    expect.soft(assetReads).toBeLessThanOrEqual(13);
    // Other topology projections also read the resources. The budget admits a bounded
    // number of passes but not one pass per definition or per root.
    expect.soft(reads.resources).toBeLessThanOrEqual(12 * templates.resources.length);
    expect.soft(reads.visible).toBeLessThanOrEqual(worlds.reduce((sum, w) => sum + w.resourceScope.resources.length, 0));
    expect.soft(reads.worlds).toBeLessThanOrEqual(3 * worlds.length);
    expect.soft(reads.roots).toBeLessThanOrEqual(2 * input.appRoots.length);
    expect.soft(reads.sequences).toBeLessThanOrEqual(input.sequences.length);
    expect.soft(reads.steps).toBeLessThanOrEqual(input.steps.length);
  } finally { dispose(); }
}, 60_000);

test('a later exact match cannot hide an earlier identity-only or product-only compilation', async () => {
  const { store, emission, dispose } = await setup(1, 2);
  try {
    const { templates, appWorld } = emission;
    const roots = emission.configuration.readConfiguration().appRoots;
    const a = roots[0]!, b = roots[1]!;
    const resource = (name: string, root: typeof a) => templates.resources.find(({ compilation }) =>
      compilation.definition.name === name && compilation.compilerWorld.world.appRoot?.identityHandle === root.identityHandle
    )!;
    const rootA = resource('sample-root', a);
    const rootB = resource('sample-root', b);
    const cardA = resource('sample-card-0', a);
    const cardB = resource('sample-card-0', b);
    const { definition } = rootA.compilation;
    // Controlled cross-key rows over real compiled artifacts. Do not synthesize a
    // definition by object spread: the kernel binds product and identity via getters.
    const split = (row: typeof rootA, key: Partial<typeof definition>) => {
      const { productHandle, identityHandle, sourceAddressHandle } = row.compilation.definition;
      return withFields(row, {
        compilation: withFields(row.compilation, {
          definition: withFields(row.compilation.definition, { productHandle, identityHandle, sourceAddressHandle, ...key }),
        }),
      });
    };
    const identityOnly = split(cardA, { identityHandle: definition.identityHandle });
    const productOnly = split(cardB, { productHandle: definition.productHandle });
    const worlds = appWorld.compilerWorlds.map((world, i) => {
      const row = world.resourceScope.resources[0]!;
      const visible = withFields(row, {
        definitionProductHandle: i === 0 ? definition.productHandle : cardA.compilation.definition.productHandle,
        resourceProductHandle: definition.productHandle,
      });
      return withFields(world, {
        world: withFields(world.world, {
          productHandle: world.world.productHandle,
          sourceAddressHandle: world.world.sourceAddressHandle,
          appRoot: withFields(world.world.appRoot!, { productHandle: i === 0 ? b.productHandle : a.productHandle }),
        }),
        resourceScope: withFields(world.resourceScope, { resources: [visible, visible] }),
      });
    });
    for (const first of [identityOnly, productOnly, rootA]) {
      const rows = [identityOnly, productOnly, rootA, rootA, rootB];
      rows.splice(rows.indexOf(first), 1);
      const observed = withFields(emission, {
        templates: withFields(templates, { resources: [first, ...rows] }),
        appWorld: withFields(appWorld, { compilerWorlds: worlds }),
      });
      const expectedPath = first === rootA ? 'app.html' : 'card.html';
      const ownership = readSemanticTemplateDocumentOwnership(store, observed);
      expect(ownership.components.find(c => c.elementName === 'sample-root')).toMatchObject({
        templateSource: { path: expectedPath }, registrationSource: { path: 'app.ts' }, targetDeclarationSource: { path: 'app.ts' },
      });
      expect(ownership.components.find(c => c.elementName === 'sample-card-0')).toMatchObject({
        registrationSource: { path: 'cards.ts' }, targetDeclarationSource: { path: 'cards.ts' },
      });
      const topology = readSemanticApplicationTopology(store, observed, true);
      expect(topology.components.find(c => c.elementName === 'sample-root')).toMatchObject({
        templateCompilations: 5, visibleCompilerWorlds: 2, template: { source: { path: expectedPath } },
      });
      expect(topology.components.find(c => c.elementName === 'sample-card-0')).toMatchObject({
        templateCompilations: 2, visibleCompilerWorlds: 1,
      });
      expect(topology.appRoots.map(r => r.compiledTemplates)).toEqual([5, 3]);
      expect(topology.appRoots.map(r => r.component?.template?.source?.path)).toEqual([expectedPath, expectedPath]);
      expect(topology.appRoots.map(r => r.handles?.compilerWorldProductHandle))
        .toEqual([worlds[0]!.world.productHandle, worlds[0]!.world.productHandle]);
    }
  } finally { dispose(); }
}, 60_000);

test('nullable keys retain the original equality relation without promoting standalone resources', async () => {
  const { store, emission, dispose } = await setup(1, 1);
  try {
    const { templates, resourceIndex } = emission;
    const entries = resourceIndex.entries.map(entry => {
      const { definition } = entry;
      if (!(definition instanceof CustomElementDefinition) || definition.name !== 'dormant-view') return entry;
      return withFields(entry, {
        definition: withFields(definition, {
          productHandle: null, identityHandle: null, sourceAddressHandle: definition.sourceAddressHandle,
        }),
      });
    });
    const resource = templates.resources.find(r => r.compilation.definition.name === 'sample-card-0')!;
    const { compilation } = resource;
    const { productHandle, identityHandle, sourceAddressHandle } = compilation.definition;
    const rows = [
      { productHandle: null, identityHandle },
      { productHandle, identityHandle: null },
      { productHandle: null, identityHandle: null },
    ].map(keys => withFields(resource, {
      compilation: withFields(compilation, {
        definition: withFields(compilation.definition, { ...keys, sourceAddressHandle }),
      }),
    }));
    const observed = withFields(emission, {
      resourceIndex: withFields(resourceIndex, { entries }),
      templates: withFields(templates, { resources: rows }),
    });
    expect(readSemanticTemplateDocumentOwnership(store, observed).components.find(c => c.elementName === 'dormant-view'))
      .toMatchObject({ templateSource: { path: 'card.html' } });
    expect(readSemanticApplicationTopology(store, observed, false).components.find(c => c.elementName === 'dormant-view'))
      .toMatchObject({ appRootCount: 0, templateCompilations: 3, template: { source: { path: 'card.html' } } });
  } finally { dispose(); }
}, 60_000);
