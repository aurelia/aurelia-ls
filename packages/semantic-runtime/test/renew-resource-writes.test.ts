import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { ResourceRecognitionProjectPass } from '../src/resources/resource-recognition-project-pass.js';
import { routerReviewApp } from './support/router-review-app.js';

test.each([
  ['flag ? options.aliases.sort() : []', true, false],
  ['flag && options.aliases.reverse()', true, true],
  ['options.aliases[index] = "other"', true, false],
  ['flag ? options.aliases : []', false, false],
] as const)('retain route uncertainty from resource metadata across edits: %s', async (aliases, open, activePeer) => {
  const { root, save, dispose } = routerReviewApp();
  const original = '<a load.bind="next">Link</a><au-viewport></au-viewport><p>${title}</p>';
  const changed = original.replace('title', 'missing');
  save('app.html', original);
  save('busy.ts', `import { customElement } from '@aurelia/runtime-html';
declare const flag: boolean, index: number;
export const options = { aliases: ['reports', 'archive'] };
@customElement({ name: 'busy-page', template: 'Busy', aliases: ${aliases} })
export class Busy {}`);
  // A replayable call on another driver must not override the veto.
  const archive = activePeer ? "(() => 'archive-page')()" : "'archive-page'";
  save('pages.ts', `import { customElement } from '@aurelia/runtime-html';
@customElement({ name: 'reports-page', template: 'Reports' }) export class Reports {}
@customElement({ name: ${archive}, template: 'Archive' }) export class Archive {}`);
  save('app.ts', `import template from './app.html';
import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import { route, RouterConfiguration } from '@aurelia/router';
import { Busy, options } from './busy';
import { Reports, Archive } from './pages';
@route({ routes: [{ id:'reports', path:'reports', component:Reports }, { id:'archive', path:'archive', component:Archive }] })
@customElement({ name:'north-panel', template, dependencies:[Busy] })
export class App { title = 'North'; get next() { return options.aliases[0]; } }
new Aurelia().register(StandardConfiguration,RouterConfiguration).app({ host:document.body, component:App }).start();`);
  const runtime = await createSemanticRuntime({ workspaceRoot: root, projectDiscovery: 'single-root' });
  const app = runtime.appAnalysisComputations.authorityFor(runtime.workspace.projects[0]!.projectKey);
  const recognition = vi.spyOn(ResourceRecognitionProjectPass.prototype, 'recognizeAndEmit');
  const filePath = path.join(root, 'app.html');
  try {
    for (const body of [original, changed, original]) {
      save('app.html', body);
      const result = await runtime.answerAppQuery({
        kind: 'app-diagnostics', appRetention: 'retain-app', inquiryProfile: 'lsp-diagnostics',
        sourceFile: { filePath }, sourceFilePath: filePath, diagnosticProjection: 'type-projection',
        includeAuthoringTemplates: true, analysisDepth: 'binding-observation', page: { size: 100 },
      });
      expect(result.result).toBe('answered');
      expect(result.value).toMatchObject({ rows: body === changed ? [{ diagnosticKind: 'missing-expression-member' }] : [] });
      const routes = app.current()!.emission.routeInstructions;
      expect(routes.occurrences.map(row => row.value)).toEqual([open ? null : 'reports']);
      expect(routes.openSeams).toHaveLength(open ? 1 : 0);
    }
    expect(recognition).toHaveBeenCalledTimes(open ? 3 : 1);
  } finally { recognition.mockRestore(); runtime.retireWorkspaceIncarnation(); dispose(); }
}, 90_000);

test.each(['exports', 'module', 'bound'] as const)('retain module binding effects when metadata reads %s', async kind => {
  const { root, save, dispose } = routerReviewApp();
  const original = '<a load.bind="next">Link</a><au-viewport></au-viewport><p>${title}</p>';
  const changed = original.replace('title', 'missing');
  save('app.html', original);
  save('pages.ts', `import { customElement } from '@aurelia/runtime-html';
@customElement({ name: 'reports-page', template: 'Reports' }) export class Reports {}
@customElement({ name: 'archive-page', template: 'Archive' }) export class Archive {}`);
  save('app.ts', `import template from './app.html';
import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import { route, RouterConfiguration } from '@aurelia/router';
import { Reports, Archive } from './pages';
${kind === 'module' ? '' : "const module = { exports: 'archive' };"}
${kind === 'bound' ? 'const exports = 1;' : ''}
@route({routes:[{id:'reports',path:'reports',component:Reports},{id:'archive',path:'archive',component:Archive}]})
@customElement({ name: 'north-panel', template, extra: ${kind === 'module' ? 'module' : 'exports'} })
export class App { title = 'North'; get next() { return typeof module.exports === 'string' ? 'archive' : 'reports'; } }
new Aurelia().register(StandardConfiguration,RouterConfiguration).app({host:document.body, component:App}).start();`);
  const runtime = await createSemanticRuntime({ workspaceRoot: root, projectDiscovery: 'single-root' });
  const authority = runtime.appAnalysisComputations.authorityFor(runtime.workspace.projects[0]!.projectKey);
  const recognition = vi.spyOn(ResourceRecognitionProjectPass.prototype, 'recognizeAndEmit');
  const filePath = path.join(root, 'app.html');
  try {
    for (const body of [original, changed, original]) {
      save('app.html', body);
      const result = await runtime.answerAppQuery({
        kind: 'app-diagnostics', appRetention: 'retain-app', inquiryProfile: 'lsp-diagnostics',
        sourceFile: { filePath }, sourceFilePath: filePath, diagnosticProjection: 'type-projection',
        includeAuthoringTemplates: true, analysisDepth: 'binding-observation',
      });
      expect(result.result).toBe('answered');
      const { evaluation, routeInstructions } = authority.current()!.emission;
      const source = evaluation.readEvaluatedSources().find(s => s.admission.path === 'app.ts')!;
      expect(source.evaluation.environment.readOwnBinding('exports')).not.toBeNull();
      expect(routeInstructions.occurrences.map(row => row.value)).toEqual([kind === 'bound' ? 'archive' : 'reports']);
    }
    expect(recognition).toHaveBeenCalledTimes(kind === 'bound' ? 1 : 3);
  } finally { recognition.mockRestore(); runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);
