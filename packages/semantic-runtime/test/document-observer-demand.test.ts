import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { TemplateCompilationProjectPass } from '../src/template/template-compilation-project-pass.js';

import type { SemanticAppDiagnosticsResult } from '../src/api/contracts.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { ComputedObserverSourceMaterializer } from '../src/observation/computed-observer-source-materializer.js';
import { ResourceRecognitionProjectPass } from '../src/resources/resource-recognition-project-pass.js';
import { routerReviewApp } from './support/router-review-app.js';

async function board(accessor = false, standalone = false) {
  const { root, save, dispose } = routerReviewApp();
  const view = '<span>${amount} ${total}</span>';
  const names = ['North', 'South', 'West'];
  for (const name of standalone ? [...names, 'Side'] : names) {
    const stem = name.toLowerCase();
    save(stem + '.html', view);
    save(stem + '.ts', `import { bindable, customElement } from '@aurelia/runtime-html';
import { observable } from '@aurelia/runtime';
import template from './${stem}.html';
@customElement({ name: '${stem}-panel', template })
export class ${name} {
  fee = 2;
  @bindable ${accessor && (!standalone || name === 'Side') ? 'get amount() { return this.fee; } set amount(v: number) { this.fee = v; }' : 'amount = 1;'}
  get total() { return this.amount + this.fee; }
}
${name === 'North' ? 'class Unused { @observable() badMethod() {} }' : ''}`);
  }
  save('app.ts', [
    "import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';",
    "import template from './app.html';",
    ...names.map(name => `import { ${name} } from './${name.toLowerCase()}';`),
    `@customElement({ name:'desk-app', dependencies: [${names.join(',')}], template }) class Desk { budget = 1; }`,
    'new Aurelia().register(StandardConfiguration).app({ host:document.body, component:Desk }).start();',
  ].join('\n'));
  save('app.html', names.map(name => {
    const tag = name.toLowerCase() + '-panel';
    return `<${tag} amount.two-way="budget"></${tag}>`;
  }).join(''));
  const runtime = await createSemanticRuntime({ workspaceRoot: root, projectDiscovery: 'single-root' });
  const authority = runtime.appAnalysisComputations.authorityFor(runtime.workspace.projects[0]!.projectKey);
  const materials = vi.spyOn(ComputedObserverSourceMaterializer.prototype, 'materialize');
  const recognition = vi.spyOn(ResourceRecognitionProjectPass.prototype, 'recognizeAndEmit');
  const read = (file: string) => {
    const filePath = path.join(root, file);
    const offset = view.indexOf('total') + 1;
    return runtime.templateCursorInfo({
      cursor: { filePath, line: 0, character: offset, offset }, diagnosticProjection: 'type-projection',
    });
  };
  const diagnostics = (file: string) => runtime.answerAppQuery({
    kind: 'app-diagnostics', appRetention: 'retain-app', inquiryProfile: 'lsp-diagnostics',
    sourceFile: { filePath: path.join(root, file) }, diagnosticProjection: 'type-projection',
    includeAuthoringTemplates: true, analysisDepth: 'binding-observation', page: { size: 100 },
  });
  const full = () => runtime.openApp({
    analysisDepth: 'binding-observation', includeAuthoringTemplates: true, templateAnalysisBreadth: 'resource-local',
  });
  function close() {
    recognition.mockRestore();
    materials.mockRestore();
    runtime.retireWorkspaceIncarnation();
    dispose();
  }
  return { runtime, read, diagnostics, materials, recognition, full, close, authority, save, view };
}

test('type a source getter without computing a project inventory and expand without repeating recognition', async () => {
  const { read, diagnostics, materials, recognition, full, close, authority, save, view } = await board();
  try {
    expect(await diagnostics('north.html')).toMatchObject({ result: 'answered', coverage: 'complete' });
    const first = await read('north.html');
    expect(first).toMatchObject({ value: { selectedMember: { name: 'total', typeDisplay: 'number' } } });
    expect((await read('south.html')).value).toMatchObject({ selectedMember: { name: 'total' } });
    expect(materials).not.toHaveBeenCalled();
    const before = authority.current()!;
    expect(before.emission.documentProjection).toBe(true);
    expect(() => before.emission.computedObserverSources).toThrow();
    const app = await full();
    expect(before.isAdmitted()).toBe(false);
    expect(app.emission.computedObserverSources.readComputedObservers().map(c => c.className).sort())
      .toEqual(['North', 'South', 'West']);
    expect(app.emission.computedObserverSources.readObservedDependencies().length).toBeGreaterThan(0);
    expect(recognition).toHaveBeenCalledTimes(1);
    expect(materials).toHaveBeenCalledTimes(1);
    expect(await full() === app).toBe(true);
    expect((await read('north.html')).value).toEqual(first.value);
    save('north.html', view + '<p>${missing}</p>');
    expect(app.isCurrent()).toBe(false);
    expect(await diagnostics('north.html')).toMatchObject({ value: { rows: [expect.objectContaining({
      diagnosticKind: 'missing-expression-member',
    })] } });
    expect(materials).toHaveBeenCalledTimes(1);
  } finally { close(); }
}, 90_000);

test('a script diagnostic without an exact companion request still needs the application contract', async () => {
  const { read, diagnostics, materials, close, authority } = await board();
  try {
    await read('north.html');
    expect(materials).not.toHaveBeenCalled();
    const rows = (await diagnostics('north.ts')).value as SemanticAppDiagnosticsResult;
    expect(rows.rows.some(row => row.frameworkErrorCode === 'AUR0224')).toBe(true);
    expect(authority.current()!.emission.documentProjection).toBe(false);
    expect(materials).toHaveBeenCalledTimes(1);
    expect(authority.current()!.emission.computedObserverSources.readComputedObservers()).toHaveLength(3);
  } finally { close(); }
}, 90_000);

test.each([false, true])('a standalone accessor target can ask for its observer before rendering (accessor: %s)', async accessor => {
  const { read, close, recognition, authority, materials } = await board(accessor, true);
  const renders = vi.spyOn(TemplateCompilationProjectPass.prototype, 'analyzeFrontDoors');
  try {
    await read('north.html');
    expect(authority.current()!.emission.documentProjection).toBe(true);
    renders.mockClear();
    expect(await read('side.html')).toMatchObject({ value: { selectedMember: { name: 'total' } } });
    expect(authority.current()!.emission.templates.frontDoor.authoringCompilations).toHaveLength(1);
    expect(materials).toHaveBeenCalledTimes(accessor ? 1 : 0);
    expect(renders).toHaveBeenCalledTimes(1);
    expect(recognition).toHaveBeenCalledTimes(1);
  } finally { renders.mockRestore(); close(); }
}, 90_000);

test('a two-way accessor target, unlike a source getter, requires real observer products before commit', async () => {
  const { read, materials, close, authority } = await board(true);
  try {
    expect(await read('north.html')).toMatchObject({ result: 'answered', value: { selectedMember: { name: 'total' } } });
    const current = authority.current()!.emission;
    expect(current.documentProjection).toBe(false);
    expect(current.computedObserverSources.readComputedObservers().filter(c => c.memberName === 'amount')).toHaveLength(3);
    expect(materials).toHaveBeenCalledTimes(1);
  } finally { close(); }
}, 90_000);

test('a cold mounted compiler catalog does not force the inventory before an editor request', async () => {
  const { runtime, read, materials, recognition, close, authority, full } = await board();
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const catalog = await runtime.answerAppQuery({
      kind: 'resource-inventory', projectKey, inquiryProfile: 'lsp-cursor', appRetention: 'retain-app',
      templateAnalysisBreadth: 'resource-local', includeTypeSurfaces: false, page: { size: 100 },
    });
    expect(catalog.result).toBe('answered');
    expect(authority.ownership()!.emission.mountedCatalog).not.toBeNull();
    expect((await read('north.html')).value).toMatchObject({ selectedMember: { name: 'total' } });
    expect(materials).not.toHaveBeenCalled();
    const app = await full();
    expect(app.emission.computedObserverSources.readComputedObservers()).toHaveLength(3);
    expect(recognition).toHaveBeenCalledTimes(1);
    expect(materials).toHaveBeenCalledTimes(1);
  } finally { close(); }
}, 90_000);
