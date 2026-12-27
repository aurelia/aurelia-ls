import { utimesSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { ManagedSemanticWorkspaceSession } from '../src/api/managed-workspace-session.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { routerReviewApp } from './support/router-review-app.js';

const view = '<p>🚆</p><fare-card display-cost.bind="order.total"></fare-card>';
const component = `import { bindable, customElement } from '@aurelia/runtime-html';
@customElement({ name: 'rail-rate', aliases: ['fare-card'], template: '' })
export class Rail { @bindable({ attribute: 'display-cost' }) fare = 0; }`;

function fixture(markup = view) {
  const app = routerReviewApp();
  const filePath = path.join(app.root, 'app.html');
  const script = path.join(app.root, 'rail.ts');
  const save = (text: string) => {
    app.save('rail.ts', text);
    utimesSync(script, 1700000000, 1700000000);
  };
  save(component);
  app.save('app.html', markup);
  app.save('app.ts', `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
    import template from './app.html';
    import { Rail } from './rail';
    @customElement({ name: 'booking-app', template, dependencies: [Rail] })
    export class App { order = { total: 25 }; }
    new Aurelia().register(StandardConfiguration).app({ host: document.body, component: App }).start();`);
  let scriptReads = 0;
  const authority = new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost({
    readFile(file) {
      if (path.resolve(file) === script) scriptReads++;
      return undefined;
    },
    fileExists: () => undefined,
  }));
  const session = new ManagedSemanticWorkspaceSession({ workspaceRoot: app.root, projectInputAuthority: authority });
  const enter = { inquiryProfile: 'lsp-cursor', appRetention: 'retain-app' } as const;
  const at = (name: string) => {
    const offset = markup.indexOf(name) + name.length - 2;
    return {
      ...enter, kind: 'template-cursor-info', sourceFilePath: filePath, includeAuthoringTemplates: true,
      cursor: { filePath, line: 0, character: offset, offset },
      analysisDepth: 'binding-observation', diagnosticProjection: 'type-projection',
    } as const;
  };
  const inventory = async () => {
    const projectKey = await session.run(({ runtime }) => runtime.projectCandidates('default-app', 'lsp-cursor').value[0]!.projectKey);
    await session.run(({ runtime }) => runtime.answerAppQuery({
      ...enter, kind: 'resource-inventory', projectKey, includeTypeSurfaces: false, templateAnalysisBreadth: 'resource-local',
    }));
    scriptReads = 0;
  };
  const occupancy = () => session.tryAnalysisCacheOverview({}, ({ value }) => [value.compactOwnershipCount, value.cachedAppCount]);
  return {
    session, at, save, inventory, occupancy, reads: () => scriptReads,
    async close() { await session.dispose(); app.dispose(); },
  };
}

test('a mounted alias needs neither a second compiler nor an app; the next bindable gets the ordinary cursor', async () => {
  const { session, at, inventory, occupancy, reads, close } = fixture();
  try {
    await inventory();
    expect(occupancy()).toEqual([1, 0]);
    const tags = [];
    for (const token of ['fare-card', '/fare-card']) {
      const request = at(token);
      const before = reads();
      const hover = await session.run(async ({ runtime }) => {
        runtime.authoredSourceOwnership({ sourceFilePath: request.sourceFilePath, inquiryProfile: 'lsp-cursor' });
        const answer = await runtime.templateHover(request);
        expect(reads() - before).toBe(1); // The claim checks the real dependency before mapping.
        return answer;
      });
      expect(reads() - before).toBe(2); // The managed boundary checks it independently.
      const start = view.indexOf(token) + (token.startsWith('/') ? 1 : 0);
      expect(hover).toMatchObject({
        result: 'answered', coverage: 'complete', selection: 'exact',
        value: {
          kind: 'mounted-resource', activeSource: { path: 'app.html', start, end: start + 'fare-card'.length },
          selectedDefinition: {
            name: 'rail-rate', authoredMatchedName: 'fare-card', runtimeMatchedName: 'fare-card', targetName: 'Rail',
            targetSource: { path: 'rail.ts', start: component.indexOf('Rail') },
          },
        },
      });
      tags.push({ request, hover });
    }
    expect(occupancy()).toEqual([1, 0]);
    const binding = await session.run(({ runtime }) => runtime.templateHover(at('display-cost')));
    expect(binding.value).toMatchObject({ selectedBindable: { valueType: 'number' } });
    expect(occupancy()).toEqual([0, 1]);
    for (const { request, hover } of tags) {
      const full = await session.run(({ runtime }) => runtime.answerAppQuery(request));
      expect(full.value).not.toHaveProperty('kind');
      expect({ ...(full.value as object), kind: 'mounted-resource' }).toMatchObject(hover.value as object);
    }
  } finally { await close(); }
}, 60_000);

test('an inventory-backed alias cannot serve a previous declaration after an unannounced replacement', async () => {
  const { session, at, save, inventory, close } = fixture();
  try {
    await inventory();
    const shown = await session.runWithReceipt(({ runtime }) => runtime.templateHover(at('fare-card')));
    try {
      expect(shown.value.value).toMatchObject({ kind: 'mounted-resource', selectedDefinition: { name: 'rail-rate' } });
      save(component.replace('rail-rate', 'city-rate'));
      expect(session.isCurrentForDelivery(shown.receipt)).toBe(false);
      const next = await session.run(({ runtime }) => runtime.templateHover(at('fare-card')));
      expect(next.value).toMatchObject({ selectedDefinition: { name: 'city-rate' } });
      expect(next.value).not.toHaveProperty('kind');
    } finally { shown.receipt.dispose(); }
  } finally { await close(); }
}, 60_000);

test('a compiler override cannot be explained by spelling alone', async () => {
  const { session, at, inventory, occupancy, close } = fixture('<aside as-element="fare-card"></aside>');
  try {
    await inventory();
    expect(occupancy()).toEqual([1, 0]);
    const hover = await session.run(({ runtime }) => runtime.templateHover(at('aside')));
    expect(hover.value).not.toHaveProperty('kind');
    expect(occupancy()).toEqual([0, 1]);
    expect(hover.value).toEqual((await session.run(({ runtime }) => runtime.answerAppQuery(at('aside')))).value);
  } finally { await close(); }
}, 60_000);

test.each([
  ['au-viewport', 'fare-card', 'router.default-resources'],
  ['div as-element="au-viewport"', '/fare-card', 'router.default-resources'],
  ['validation-container', '/fare-card', 'validation-html.default-resources'],
])('hovering a nested alias also explains its unregistered enclosing %s', async (host, token, missing) => {
  const markup = `<${host}><section><fare-card></fare-card></section></${host.split(' ')[0]!}>`;
  const { session, at, inventory, occupancy, close } = fixture(markup);
  try {
    await inventory();
    expect(occupancy()).toEqual([1, 0]);
    const hover = await session.run(({ runtime }) => runtime.templateHover(at(token)));
    expect(hover).toMatchObject({
      coverage: 'open',
      value: {
        activeSource: { path: 'app.html', start: markup.indexOf(token) + (token.startsWith('/') ? 1 : 0) },
        selectedDefinition: { name: 'rail-rate', authoredMatchedName: 'fare-card' },
        uncertainty: { category: 'resource-availability-incomplete' },
        diagnosticPresentation: { kind: 'presented' },
        diagnostics: [{
          diagnosticKind: 'framework-capability-not-registered', missingInput: missing,
          source: { path: 'app.html', start: 0, end: markup.length },
        }],
      },
    });
    expect(hover.value).toEqual((await session.run(({ runtime }) => runtime.answerAppQuery(at(token)))).value);
  } finally { await close(); }
}, 60_000);

test('a missing capability on a sibling leaves an ordinary nested alias on the mounted path', async () => {
  const { session, at, inventory, occupancy, close } = fixture(
    '<au-viewport></au-viewport><main><section><fare-card></fare-card></section></main>',
  );
  try {
    await inventory();
    const hover = await session.run(({ runtime }) => runtime.templateHover(at('fare-card')));
    expect(hover).toMatchObject({
      coverage: 'complete',
      value: { kind: 'mounted-resource', selectedDefinition: { name: 'rail-rate' }, uncertainty: null },
    });
    expect(occupancy()).toEqual([1, 0]);
    const full = await session.run(({ runtime }) => runtime.answerAppQuery(at('fare-card')));
    expect(full.value).toMatchObject({ diagnostics: [], uncertainty: null });
  } finally { await close(); }
}, 60_000);
