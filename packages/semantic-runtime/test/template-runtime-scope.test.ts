import path from 'node:path';
import { expect, test } from 'vitest';
import type { SemanticAppDiagnosticsResult } from '../src/api/contracts.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { observeSemanticRuntimePhases } from '../src/telemetry/phase.js';
import { routerReviewApp } from './support/router-review-app.js';

const editor = {
  analysisDepth: 'binding-observation', templateAnalysisBreadth: 'resource-local',
  includeAuthoringTemplates: true, diagnosticProjection: 'type-projection', appRetention: 'retain-app',
} as const;
const diagnostics = (filePath: string) => ({
  ...editor, kind: 'app-diagnostics', inquiryProfile: 'lsp-diagnostics', sourceFilePath: filePath,
  sourceFile: { filePath }, page: { size: 200 },
} as const);
const compact = {
  kind: 'template-document-ownership', analysisDepth: 'runtime-topology', templateAnalysisBreadth: 'resource-local',
  includeAuthoringTemplates: false, inquiryProfile: 'lsp-cursor', appRetention: 'retain-app',
} as const;

function gallery(cyclic: boolean) {
  const app = routerReviewApp();
  const names = ['Host', 'Detail', 'Relay', 'Other', 'Unseen'];
  for (const name of names) {
    const stem = name.toLowerCase();
    app.save(stem + '.ts', `import {customElement,bindable} from '@aurelia/runtime-html';
      import template from './${stem}.html';
      @customElement({ name: 'tile-${stem}', template }) export class ${name} {
        @bindable label!: any;
        message = {title:'message'};
      }`);
    app.save(stem + '.html', '<span>${message.title}</span>');
  }
  app.save('host.html', '<tile-relay label.bind="message"></tile-relay>');
  app.save('relay.html', '<tile-detail label.bind="label"></tile-detail>');
  app.save('detail.html', '<p>${label.title} ${label.missing}</p>'
    + (cyclic ? '<tile-host label.bind="message"></tile-host>' : ''));
  app.save('other.html', '<b>${message.title} ${missingPeer}</b>');
  app.save('app.html', '<tile-host></tile-host><tile-other></tile-other><tile-unseen></tile-unseen>');
  app.save('app.ts', [
    "import {Aurelia, StandardConfiguration, customElement} from '@aurelia/runtime-html';",
    "import template from './app.html';",
    ...names.map(name => `import { ${name} } from './${name.toLowerCase()}';`),
    "@customElement({name:'gallery-app', template}) export class App {}",
    `new Aurelia().register(StandardConfiguration, ${names.join(', ')}).app({host:document.body, component:App}).start();`,
  ].join('\n'));
  return app;
}

test.each([false, true])('the scheduled closure includes indirect writers and complete cycles (cycle: %s)', async cyclic => {
  const fixture = gallery(cyclic);
  const root = fixture.root;
  const file = path.join(root, 'detail.html');
  const sibling = path.join(root, 'other.html');
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  const authority = runtime.appAnalysisComputations.authorityFor(runtime.workspace.projects[0]!.projectKey);
  const observed: string[] = [];
  const stop = observeSemanticRuntimePhases((phase, status) => { if (status === 'started') observed.push(phase); });
  try {
    const initial = await runtime.answerAppQuery(diagnostics(file));
    const first = authority.current()!;
    const { templates } = first.emission;
    const scope = templates.runtimeScope!;
    expect(scope.files).toEqual([file]);
    expect(templates.frontDoor.appCompilations).toHaveLength(6);
    expect(templates.resources.map(row => row.compilation.definition.name).sort()).toEqual([
      'gallery-app', 'tile-detail', 'tile-host', 'tile-relay',
    ]);
    expect(scope.compilations).toEqual(templates.resources.map(row => row.compilation.localKey));
    expect(new Set(scope.families)).toEqual(new Set(templates.resources.map(row => row.compilation.familyOwnerHandle)));
    expect(scope.contexts).toHaveLength(1);
    expect(scope.ownershipDefinitions).toHaveLength(6);
    const lookup = await runtime.answerAppQuery(compact);
    expect(lookup.value).toMatchObject({ components: expect.arrayContaining([expect.objectContaining({
      elementName: 'tile-unseen', templateSource: expect.objectContaining({ path: 'unseen.html' }),
    })]) });
    expect(authority.current()).toBe(first);
    const identity = first.emission.resourceIndex;
    const peer = await runtime.answerAppQuery(diagnostics(sibling));
    expect(peer.value).toMatchObject({ rows: expect.arrayContaining([
      expect.objectContaining({ diagnosticKind: 'missing-expression-member',
        source: expect.objectContaining({ path: 'other.html', start: 22, end: 33 }) }),
    ]) });
    const combined = authority.current()!;
    expect(combined.emission.resourceIndex).toBe(identity);
    expect(combined.emission.templates.runtimeScope?.files).toEqual([file, sibling].sort());
    expect(first.isAdmitted()).toBe(false);
    expect((await runtime.answerAppQuery(diagnostics(file))).value).toEqual(initial.value);
    expect(authority.current()).toBe(combined);
    expect(observed.filter(x => x === 'resource-recognition')).toHaveLength(1);

    // Independent ordinary complete selection on the same input. The public
    // app must not be the narrower generation, even for an exact shape hit.
    const all = await runtime.openApp({
      analysisDepth: 'binding-observation', templateAnalysisBreadth: 'resource-local', includeAuthoringTemplates: true,
    });
    expect(all.emission.templates.runtimeScope).toBeNull();
    expect(all.emission.templates.resources).toHaveLength(6);
    expect(combined.isAdmitted()).toBe(false);
    expect((await runtime.answerAppQuery(diagnostics(file))).value).toEqual(initial.value);
    expect((await runtime.answerAppQuery(diagnostics(sibling))).value).toEqual(peer.value);
  } finally { stop(); runtime.retireWorkspaceIncarnation(); fixture.dispose(); }
}, 90_000);

test('the first missing capability in another application cannot renumber distinct sites in this one', async () => {
  const fixture = routerReviewApp();
  const { root, save } = fixture;
  save('app.ts', [
    "import {Aurelia, StandardConfiguration, customElement} from '@aurelia/runtime-html';",
    ...[1, 2].map(n => `import template${n} from './panel${n}.html';
      @customElement({name:'panel-${n}',template:template${n}}) export class Panel${n} {}
      new Aurelia().register(StandardConfiguration).app({host:document.body,component:Panel${n}}).start();`),
  ].join('\n'));
  save('panel1.html', '<p t="unrelated"></p>');
  save('panel2.html', '<h2 t="key.title"></h2>\n<footer t="key.footer"></footer>');
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  const file = path.join(root, 'panel2.html');
  const read = async () => {
    const answer = await runtime.answerAppQuery(diagnostics(file));
    const rows = (answer.value as SemanticAppDiagnosticsResult).rows;
    return rows.filter(row => row.diagnosticKind === 'framework-capability-not-registered')
      .map(row => [row.source?.start, row.diagnosticIdentityHandle] as const)
      .sort((a, b) => a[0]! - b[0]!);
  };
  try {
    const narrow = await read();
    const authority = runtime.appAnalysisComputations.authorityFor(runtime.workspace.projects[0]!.projectKey);
    expect(authority.current()!.emission.templates.runtimeScope?.files).toEqual([file]);
    expect(narrow.map(row => row[0])).toEqual([4, 32]);
    expect(narrow.every(row => row[1] != null)).toBe(true);
    expect(narrow[0]![1]).not.toBe(narrow[1]![1]);
    await runtime.openApp({
      analysisDepth: 'binding-observation', templateAnalysisBreadth: 'resource-local', includeAuthoringTemplates: true,
    });
    expect(authority.current()!.emission.templates.runtimeScope).toBeNull();
    expect(await read()).toEqual(narrow);
  } finally { runtime.retireWorkspaceIncarnation(); fixture.dispose(); }
}, 60_000);
