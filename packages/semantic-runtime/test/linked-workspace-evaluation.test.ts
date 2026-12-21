import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';
import { ManagedSemanticWorkspaceSession } from '../src/api/managed-workspace-session.js';
import { semanticRuntimeAnalysisReceiptFor } from '../src/api/analysis-receipt.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { aureliaAppProjectEvaluationProfile } from '../src/configuration/aurelia-project-evaluation.js';
import { SourceFileRole } from '../src/kernel/address.js';
import { SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { DeclarationFrameworkHost } from './framework-package-fixture.js';

const request = { projectKey: 'counter', compareTo: '2.0.0-rc.0' } as const;
const name = '@fixture/shift';
const template = '<let shift_id.bind="id"></let><p>${shift_id}</p>';
const manifest = {
  name, private: true, type: 'module', exports: './index.js', peerDependencies: { '@aurelia/runtime': '^2.0.0-rc.0' },
};
const script = `import template from './view.html?raw';
export class Shift {
  static $au = { type: 'custom-element', name: 'shift-editor', template };
  id = 1;
}`;
const main = (specifier: string) => `import { Shift } from '${specifier}';
import { Aurelia, StandardConfiguration } from '@aurelia/runtime-html';
new Aurelia().register(StandardConfiguration).app({ host: document.body, component: Shift }).start();`;

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(preserveSymlinks = false) {
  const folder = mkdtempSync(path.join(tmpdir(), 'workspace-shift-'));
  roots.push(folder);
  const root = path.join(folder, 'app');
  const source = path.join(root, 'vendor/shift');
  const locator = path.join(root, 'node_modules', name);
  function write(file: string, value: string | object) {
    const absolute = path.resolve(root, file);
    mkdirSync(path.dirname(absolute), { recursive: true });
    writeFileSync(absolute, typeof value === 'string' ? value : JSON.stringify(value));
  }
  function add(dir: string, html = template) {
    write(path.join(dir, 'package.json'), manifest);
    write(path.join(dir, 'index.js'), script);
    write(path.join(dir, 'view.html'), html);
  }
  function link(dir: string) {
    mkdirSync(path.dirname(locator), { recursive: true });
    symlinkSync(dir, locator, process.platform === 'win32' ? 'junction' : 'dir');
  }
  write('package.json', { name: request.projectKey, type: 'module', dependencies: { [name]: 'file:vendor/shift' } });
  const dependency = fileURLToPath(new URL('../node_modules/@aurelia/', import.meta.url)).replaceAll('\\', '/');
  write('tsconfig.json', { compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler', allowJs: true, preserveSymlinks,
    types: [], paths: { '@aurelia/*': [dependency + '*/dist/types/index.d.ts'] } } });
  write('src/main.js', main(name));
  add(source);
  link(source);
  const open = (excludedWorkspaceRoots: string[] = [], singleRoot = false) => createSemanticRuntime({
    workspaceRoot: root, excludedWorkspaceRoots, projectDiscovery: singleRoot ? 'single-root' : 'project-markers',
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new DeclarationFrameworkHost()),
  });
  return { folder, root, source, locator, write, add, link, open };
}

test('a resolved linked workspace import and relative import expose the same template, not parent edit authority', async () => {
  const { root, source, write, open } = fixture();
  const runtime = await open();
  const file = path.join(source, 'view.html');
  const report = () => runtime.frameworkReport(request).value.changes.filter(x => x.rule === 'let-underscores');
  try {
    const app = runtime.workspace.projects.find(p => p.projectKey === request.projectKey)!;
    expect(app.sourceOwnership.admissionForHostPath(file)).toBeNull();
    const owner = runtime.workspace.projects.find(p => p.projectKey === name)!;
    expect(owner.sourceOwnership.admissionForHostPath(file)?.role).toBe(SourceFileRole.Template);
    const linked = report();
    expect(linked).toMatchObject([{ kind: 'changed', start: 5, end: 13 }]);
    expect(path.resolve(linked[0]!.filePath)).toBe(file);
    const evaluation = runtime.projectEvaluations.acquire(app, aureliaAppProjectEvaluationProfile).readBaseline();
    expect(evaluation.readEvaluatedSources().find(s => s.packageOrigin?.packageInstance.name === name))
      .toMatchObject({ admission: { role: SourceFileRole.ExternalSource }, packageOrigin: {
        packageInstance: { physicalRootDir: source }, sourceScope: 'external-dependency',
      } });
    write('src/main.js', main('../vendor/shift/index.js'));
    expect(report()).toEqual(linked);
    write('src/main.js', main(name));
    expect(report()).toEqual(linked);
    const held = await runtime.openApp({ projectKey: request.projectKey });
    write(file, template.replaceAll('shift_id', 'shiftId'));
    expect(held.isCurrent()).toBe(false);
    expect(report()).toEqual([]);
    write(file, template);
    expect(report()).toEqual(linked);
    // This class imports only its own template. Publishing it as JS does
    // not require any dependency on the Aurelia runtime.
    write(path.join(source, 'package.json'), { name, type: 'module', exports: './index.js' });
    expect(report()).toEqual(linked);
    expect(app.sourceOwnership.admissionForHostPath(path.join(root, 'vendor/shift/index.js'))).toBeNull();
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);

test('preserved JS locators retain an exact evaluated app root without admitting node_modules to the checker', async () => {
  const { source, locator, write, open } = fixture(true);
  write('src/main.js', main(name).replace('{ Shift }', '{ Shift as Screen }').replace('component: Shift', 'component: Screen'));
  const runtime = await open();
  try {
    const app = await runtime.openApp({ projectKey: request.projectKey, includeAuthoringTemplates: true });
    expect(app.emission.typeSystem.program.getSourceFile(path.join(locator, 'index.js'))).toBeUndefined();
    expect(app.emission.templates.resources.map(row => row.compilation.definition.name)).toEqual(['shift-editor']);
    const sites = runtime.frameworkReport(request).value.changes.filter(x => x.rule === 'let-underscores');
    expect(sites).toMatchObject([{ start: 5, end: 13 }]);
    expect(realpathSync(sites[0]!.filePath)).toBe(realpathSync(path.join(source, 'view.html')));
    write(path.join(source, 'index.js'), script + '\nexport function other() { class Shift {} return Shift; }');
    write('src/main.js', main(name).replace('{ Shift }', '{ other }').replace('component: Shift', 'component: other()'));
    const shadowed = await runtime.openApp({ projectKey: request.projectKey, includeAuthoringTemplates: true });
    expect(shadowed.emission.templates.resources.map(row => row.compilation.definition.name)).not.toContain('shift-editor');
    expect(runtime.frameworkReport(request).value.changes.filter(x => x.rule === 'let-underscores')).toEqual([]);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test.each([false, true])('a link and its owner must agree before the template supplies a review site (preserveSymlinks=%s)', async preserve => {
  const { root, source, locator } = fixture(preserve);
  const file = path.join(source, 'package.json');
  let version: string | undefined;
  const runtime = await createSemanticRuntime({
    workspaceRoot: root,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new DeclarationFrameworkHost({
      fileExists: () => undefined,
      readFile: name => path.resolve(name) === file && version ? JSON.stringify({ ...manifest, version }) : undefined,
    })),
  });
  const inspect = (linked: boolean) => {
    const report = runtime.frameworkReport(request);
    const sites = report.value.changes.filter(x => x.rule === 'let-underscores');
    expect(sites).toHaveLength(linked ? 1 : 0);
    if (linked) expect(realpathSync(sites[0]!.filePath)).toBe(realpathSync(path.join(source, 'view.html')));
    const project = runtime.workspace.projects.find(p => p.projectKey === request.projectKey)!;
    expect(project.sourceOwnership.admissionForHostPath(path.join(locator, 'view.html'))).toBeNull();
    return semanticRuntimeAnalysisReceiptFor(report)!;
  };
  try {
    const before = inspect(true);
    version = '2.0.0';
    expect(before.isCurrent()).toBe(false);
    const skew = inspect(false);
    version = undefined;
    expect(skew.isCurrent()).toBe(false);
    inspect(true);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('a same-name package remount changes the physical witness without transferring edit ownership', async () => {
  const { root, source, locator, add, link, open } = fixture();
  const next = path.join(root, 'spare/shift');
  add(next, template.replaceAll('shift_id', 'other_id'));
  const runtime = await open();
  const witness = () => {
    const report = runtime.frameworkReport(request).value;
    const sites = report.active.observations.filter(row => row.rule === 'let-underscores');
    expect(sites).toHaveLength(1);
    return [path.resolve(sites[0]!.filePath), sites[0]!.value];
  };
  try {
    const original = witness();
    expect(original).toEqual([path.join(source, 'view.html'), 'shift_id']);
    const first = await runtime.openApp({ projectKey: request.projectKey });
    unlinkSync(locator);
    link(next);
    expect(first.isCurrent()).toBe(false);
    expect(witness()).toEqual([path.join(next, 'view.html'), 'other_id']);
    const second = await runtime.openApp({ projectKey: request.projectKey });
    unlinkSync(locator);
    link(source);
    expect(second.isCurrent()).toBe(false);
    expect(witness()).toEqual(original);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);

test('a single-root host can supply the exact workspace membership without a nested frame', async () => {
  const { open } = fixture();
  const runtime = await open([], true);
  try {
    const report = runtime.frameworkReport({ ...request, projectKey: runtime.workspace.projects[0]!.projectKey });
    expect(report.value.changes.filter(x => x.rule === 'let-underscores')).toMatchObject([{ start: 5, end: 13 }]);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 45_000);

test('a managed review withdraws linked evidence when an already separate root is deliberately excluded', async () => {
  const { root, write } = fixture();
  const config = 'aurelia.project.json';
  write(config, { version: 1 });
  const session = new ManagedSemanticWorkspaceSession({
    workspaceRoot: root, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new DeclarationFrameworkHost()),
  });
  const review = () => session.runWithReceipt(({ runtime }) =>
    runtime.frameworkReport({ ...request, inquiryProfile: 'mcp-orientation' }).value.changes
      .filter(x => x.rule === 'let-underscores'));
  try {
    const before = await review();
    try {
      expect(before.value).toHaveLength(1);
      write(config, { version: 1, authoredSources: { excludedRoots: ['vendor/shift'] } });
      expect(await session.run(({ tryAbsorbReceipt }) => tryAbsorbReceipt(before.receipt))).toBe(false);
      const excluded = await review();
      try {
        expect(excluded.value).toEqual([]);
        write(config, { version: 1 });
        expect(await session.run(({ tryAbsorbReceipt }) => tryAbsorbReceipt(excluded.receipt))).toBe(false);
      } finally { excluded.receipt.dispose(); }
      const restored = await review();
      try { expect(restored.value).toEqual(before.value); } finally { restored.receipt.dispose(); }
    } finally { before.receipt.dispose(); }
  } finally { await session.dispose(); }
}, 90_000);

test('the importer cannot borrow an excluded package asset or turn graph presence into activation', async () => {
  const { source, write, open } = fixture();
  write(path.join(source, 'index.js'), script.replace('./view.html', './nested/view.html'));
  write(path.join(source, 'nested/view.html'), template);
  write(path.join(source, 'aurelia.project.json'), { version: 1, authoredSources: { excludedRoots: ['nested'] } });
  const excluded = await open();
  try {
    expect(excluded.frameworkReport(request).value.changes.filter(x => x.rule === 'let-underscores')).toEqual([]);
  } finally { excluded.retireWorkspaceIncarnation(); }

  write(path.join(source, 'aurelia.project.json'), { version: 1 });
  write('src/main.js', `export async function later() { return import('${name}'); }`);
  const dynamic = await open();
  try {
    expect(dynamic.frameworkReport(request).value.changes.filter(x => x.rule === 'let-underscores')).toEqual([]);
  } finally { dynamic.retireWorkspaceIncarnation(); }
}, 60_000);

test('a root JS layout alone does not open an installed, excluded or out-of-workspace package', async () => {
  const { folder, root, source, locator, add, link, open, write } = fixture();
  async function blocked(excluded: string[] = []) {
    const runtime = await open(excluded);
    try {
      const app = runtime.workspace.projects.find(p => p.projectKey === request.projectKey)!;
      const evaluation = runtime.projectEvaluations.acquire(app, aureliaAppProjectEvaluationProfile).readBaseline();
      expect(evaluation.readEvaluatedSources().some(s => s.packageOrigin?.packageInstance.name === name)).toBe(false);
    } finally { runtime.retireWorkspaceIncarnation(); }
  }
  await blocked([source]);
  write('aurelia.project.json', { version: 1, authoredSources: { excludedRoots: ['vendor'] } });
  await blocked();
  unlinkSync(path.join(root, 'aurelia.project.json'));
  write(path.join(source, 'package.json'), {
    ...manifest, exports: { types: './index.d.ts', import: './other.js' },
  });
  await blocked();
  write(path.join(source, 'package.json'), manifest);
  write(path.join(source, 'lib/index.js'), script);
  write(path.join(source, 'package.json'), { ...manifest, exports: './lib/index.js' });
  await blocked();
  write(path.join(source, 'package.json'), manifest);
  for (const dir of [path.join(folder, 'outside'), path.join(root, 'node_modules/.pnpm/copy/node_modules', name)]) {
    unlinkSync(locator);
    add(dir);
    link(dir);
    await blocked();
  }
  unlinkSync(locator);
  add(locator);
  await blocked();
  write(path.join(locator, 'package.json'), { name, type: 'module', exports: './index.js' });
  await blocked();
}, 60_000);
