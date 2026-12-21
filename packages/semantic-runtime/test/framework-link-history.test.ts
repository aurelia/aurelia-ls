import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import { semanticRuntimeAnalysisReceiptFor } from '../src/api/analysis-receipt.js';
import { ManagedSemanticWorkspaceSession } from '../src/api/managed-workspace-session.js';
import type { SemanticTemplateRenameResult } from '../src/api/contracts.js';
import { createSemanticRuntime } from '../src/api/runtime.js';

const compiler = '@aurelia/template-compiler';
const model = `import { customElement } from 'aurelia';
import template from './app.html';
@customElement({ name: 'app-root', template })
export class App { gift = 'Sam'; recipientName = 'Jo'; stable = 'A4'; }`;

// The app imports the facade. Preserving its link changes the anchor for
// runtime-html's own compiler, two imports removed from this source file.
function workspace(preserveSymlinks: boolean, startup: 'simple' | 'nested' | 'require' = 'simple') {
  const root = mkdtempSync(path.join(tmpdir(), 'aurelia-link-history-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const facade = realpathSync(path.resolve(import.meta.dirname, '../node_modules/aurelia'));
  const resolve = createRequire(path.join(facade, 'package.json')).resolve;
  const installed = (name: string) => name === 'aurelia' ? facade : path.resolve(resolve(name), '../../..');
  const linked = (project: string, name: string) => path.join(root, project, 'node_modules', name);
  const own = (project: string, name: string) => {
    const target = linked(project, name);
    mkdirSync(target, { recursive: true });
    const input = installed(name);
    for (const part of ['package.json', 'dist']) {
      cpSync(path.join(input, part), path.join(target, part), {
        recursive: true, filter: file => !file.endsWith('.map'),
      });
    }
  };
  const write = (project: string, name: string, value: string) =>
    writeFileSync(path.join(root, project, name), value);
  const config = (text: string) => write('invoices', 'vite.config.ts', 'export default ' + text);
  const packages = ['aurelia', '@aurelia/runtime-html', '@aurelia/runtime', '@aurelia/kernel', compiler,
    '@aurelia/expression-parser', '@aurelia/platform', '@aurelia/platform-browser', '@aurelia/metadata'];
  for (const name of packages) own('vendor', name);
  own('patch', compiler);
  // A real, distinct package entry at the same version. Never modify a shared install.
  write('patch', 'node_modules/' + compiler + '/dist/esm/index.mjs', 'throw Error("do not execute")');
  for (const project of ['invoices', 'requests']) {
    mkdirSync(linked(project, '@aurelia'), { recursive: true });
    for (const name of packages) symlinkSync(linked('vendor', name), linked(project, name), 'junction');
    write(project, 'vite.config.ts', 'export default {resolve:{preserveSymlinks:true}}');
    // Both facades see identical runtime-html bytes. The next import
    // resolves beside the entry chosen by this command.
    if (project === 'invoices' && startup !== 'simple') {
      mkdirSync(linked('invoices/src', '@aurelia'), { recursive: true });
      for (const name of ['aurelia', '@aurelia/runtime-html', compiler]) {
        symlinkSync(linked('vendor', name), linked('invoices/src', name), 'junction');
      }
      if (startup === 'require') {
        write(project, 'package.json', JSON.stringify({ name: project, type: 'commonjs' }));
        write(project, 'tsconfig.json', JSON.stringify({
          compilerOptions: { module: 'NodeNext', moduleResolution: 'NodeNext', allowJs: true, types: [], noEmit: true },
          include: ['src'],
        }));
        write(project, 'src/main.cjs', [
          "const au = require('@aurelia/runtime-html');",
          "class App { static $au = {type:'custom-element', name:'app-root', template:'<let recipient_name.bind=\"gift\"></let>'}; }",
          'new au.Aurelia().register(au.StandardConfiguration).app({component:App,host:document.body}).start();',
        ].join('\n'));
        continue;
      }
      write(project, 'src/main.ts', "import Aurelia from 'aurelia'; import { App } from '../app'; Aurelia.app(App).start();");
      write(project, 'main.ts', "import './src/main';");
    } else {
      write(project, 'main.ts', "import Aurelia from 'aurelia'; import { App } from './app'; Aurelia.app(App).start();");
    }
    write(project, 'tsconfig.json', JSON.stringify({
      compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler', target: 'ES2022',
        types: [], strict: true, skipLibCheck: true, preserveSymlinks },
    }));
    write(project, 'package.json', JSON.stringify({ name: project, type: 'module' }));
    write(project, 'app.ts', model);
    write(project, 'app.html', '<let recipient_name.bind="gift"></let><p>${recipientName} ${stable}</p>');
    write(project, 'shim.d.ts', "declare module '*.html' { const input: string; export default input; }");
  }
  return {
    root, config,
    swap(to: 'patch' | 'vendor') {
      const file = linked('invoices', compiler);
      unlinkSync(file);
      symlinkSync(linked(to, compiler), file, 'junction');
    },
  };
}

test('adding, shadowing and removing a Vite configuration reselects the compiler before the next edit', async () => {
  const fixture = workspace(false);
  const root = path.join(fixture.root, 'invoices');
  const config = path.join(root, 'vite.config.ts');
  const earlier = path.join(root, 'vite.config.js');
  // Source membership changes need a new boot, not just another openApp.
  // A managed caller must make that decision without a host restart.
  unlinkSync(config);
  fixture.swap('patch');
  const session = new ManagedSemanticWorkspaceSession({
    workspaceRoot: fixture.root, projects: [{ rootDir: 'invoices' }, { rootDir: 'requests' }],
  });
  const offset = model.indexOf('recipientName') + 1;
  const lines = model.slice(0, offset).split('\n');
  const read = () => session.run(async ({ runtime }) => {
    const projectKey = 'invoices';
    const sourceFilePath = path.join(root, 'app.ts');
    const answer = await runtime.answerAppQuery({
      projectKey, kind: 'template-rename-from-typescript', newName: 'buyerName', sourceFilePath,
      cursor: { filePath: sourceFilePath, offset, line: lines.length - 1, character: lines.at(-1)!.length },
      analysisDepth: 'binding-observation', appRetention: 'retain-app',
    });
    const edge = runtime.frameworkReport({ projectKey }).value.active.packages.find(row =>
      row.specifier === compiler && row.role === 'compiler');
    const plan = answer.value as SemanticTemplateRenameResult;
    return [edge?.viteRemap, plan.status, plan.edits.map(edit => edit.newText)];
  });
  try {
    const healthy = [undefined, 'available', ['buyerName', 'buyerName']];
    const skew = ['both', 'not-available', []];
    expect(await read()).toEqual(healthy);
    fixture.config('{resolve:{preserveSymlinks:true}}');
    expect(await read()).toEqual(skew);
    writeFileSync(earlier, 'export default {}');
    expect(await read()).toEqual(healthy);
    unlinkSync(earlier);
    expect(await read()).toEqual(skew);
    unlinkSync(config);
    expect(await read()).toEqual(healthy);
  } finally { await session.dispose(); }
}, 90_000);

test('a deduped CommonJS entry still resolves its own require edges under the selected Vite command', async () => {
  const fixture = workspace(false, 'require');
  fixture.config("({command})=>({resolve:{preserveSymlinks:true,dedupe:command==='build'?['@aurelia/runtime-html']:[]}})");
  const runtime = await createSemanticRuntime({ workspaceRoot: fixture.root, projects: [{ rootDir: 'invoices' }] });
  const read = () => runtime.frameworkReport({ projectKey: 'invoices' }).value.active.packages
    .find(row => row.role === 'compiler' && row.name === compiler && row.kind === 'dependency');
  try {
    const original = read();
    expect(original?.mode).toBe('require');
    expect(original?.runtimeFile).toMatch(/[\\/]dist[\\/]cjs[\\/]index\.cjs$/u);
    expect(original?.viteRemap).toBeUndefined();
    // Both CJS files are byte-identical; their module IDs aren't.
    fixture.swap('patch');
    expect(read()).toMatchObject({ mode: 'require', runtimeFile: original!.runtimeFile, viteRemap: 'build' });
    fixture.config('{resolve:{preserveSymlinks:true,dedupe:window.policy}}');
    expect(read()?.viteRemap).toBe('both');
    fixture.swap('vendor');
    expect(read()?.viteRemap).toBeUndefined();
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test.each([false, true])('a link-only installer change reaches its Vite command, TS preserveSymlinks=%s',
  async preserveSymlinks => {
    const fixture = workspace(preserveSymlinks);
    const runtime = await createSemanticRuntime({
      workspaceRoot: fixture.root,
      projects: [{ rootDir: 'invoices' }, { rootDir: 'requests' }],
    });
    async function read(projectKey = 'invoices') {
      const app = await runtime.openApp({ projectKey, analysisDepth: 'binding-observation' });
      const plan = (name: string) => {
        const offset = model.indexOf(name) + 1;
        const lines = model.slice(0, offset).split('\n');
        return app.ask({
          kind: 'template-rename-from-typescript', newName: 'buyerName',
          cursor: {
            filePath: path.join(fixture.root, projectKey, 'app.ts'), offset,
            line: lines.length - 1, character: lines.at(-1)!.length,
          },
        });
      };
      const answer = plan('recipientName');
      const report = runtime.frameworkReport({ projectKey });
      const edge = report.value.active.packages.find(row => row.specifier === compiler && row.role === 'compiler');
      expect((plan('stable').value as SemanticTemplateRenameResult).edits.map(e => e.oldText)).toEqual(['stable', 'stable']);
      return {
        app, edge, answer: answer.value as SemanticTemplateRenameResult,
        edit: semanticRuntimeAnalysisReceiptFor(answer), report: semanticRuntimeAnalysisReceiptFor(report),
      };
    }
    try {
      const peer = await read('requests');
      const first = await read();
      expect(first.answer.edits.map(e => e.oldText)).toEqual(['recipientName', 'recipientName']);
      expect(first.edit?.isCurrent()).toBe(true);
      expect(first.report?.isCurrent()).toBe(true);

      fixture.swap('patch');
      expect(first.edit?.isCurrent()).toBe(false);
      expect(first.report?.isCurrent()).toBe(false);
      const during = await read();
      expect(during.answer).toMatchObject({ status: 'not-available', edits: [] });
      expect(during.edge?.version).toBe(first.edge?.version);
      expect(during.edge?.viteRemap).toBe(preserveSymlinks ? undefined : 'both');

      fixture.config('({command}) => ({ resolve: { preserveSymlinks: command === "serve" } })');
      expect((await read()).edge?.viteRemap).toBe(preserveSymlinks ? 'build' : 'serve');
      fixture.config('{}');
      const ordinary = await read();
      if (preserveSymlinks) expect(ordinary.edge?.viteRemap).toBe('both');
      else expect(ordinary.answer.edits).toEqual(first.answer.edits);

      fixture.swap('vendor');
      const restored = await read();
      expect(restored.edge?.viteRemap).toBeUndefined();
      expect(restored.answer.edits).toEqual(first.answer.edits);
      expect(peer.edit?.isCurrent()).toBe(true);
      expect(peer.report?.isCurrent()).toBe(true);
      expect((await read('requests')).app).toBe(peer.app);
    } finally { runtime.retireWorkspaceIncarnation(); }
  }, 100_000);

test('an unresolved Vite setting matters only when it can change the compiler for that command', async () => {
  const fixture = workspace(false, 'nested');
  const runtime = await createSemanticRuntime({
    workspaceRoot: fixture.root, projects: [{ rootDir: 'invoices' }, { rootDir: 'requests' }],
  });
  const selected = (projectKey = 'invoices') => {
    const report = runtime.frameworkReport({ projectKey });
    const edge = report.value.active.packages.find(row =>
      row.role === 'compiler' && row.name === compiler && row.kind === 'dependency');
    expect(edge?.runtimeFile).toBeTruthy();
    return { remap: edge?.viteRemap, proof: semanticRuntimeAnalysisReceiptFor(report)! };
  };
  try {
    const peer = selected('requests');
    const config = [
      "({command}) => ({resolve:{preserveSymlinks:true,dedupe:command==='serve'?['unrelated',process.env.PACKAGE]:[]}})",
      "({command}) => ({resolve:{preserveSymlinks:command==='build'?process.env.LINKS==='keep':false,dedupe:['@aurelia/runtime-html']}})",
    ];
    // When the two possible lookups agree there is no compiler discrepancy to report.
    for (const setting of config) {
      fixture.config(setting);
      expect(selected().remap).toBeUndefined();
    }
    const clean = selected();
    fixture.swap('patch');
    expect(clean.proof.isCurrent()).toBe(false);
    expect(selected().remap).toBe('build');
    fixture.config(config[0]!);
    expect(selected().remap).toBe('serve');
    fixture.swap('vendor');
    expect(selected().remap).toBeUndefined();
    expect(peer.proof.isCurrent()).toBe(true);
    expect(selected('requests').remap).toBeUndefined();
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('deduping an intermediate link changes the compiler behind identical runtime files', async () => {
  const fixture = workspace(false, 'nested');
  const rootOnly = "{resolve:{preserveSymlinks:true,dedupe:['@aurelia/runtime-html']}}";
  fixture.config(rootOnly);
  const open = () => createSemanticRuntime({
    workspaceRoot: fixture.root, projects: [{ rootDir: 'invoices' }, { rootDir: 'requests' }],
  });
  const runtime = await open();
  const read = async (engine = runtime, projectKey = 'invoices') => {
    const app = await engine.openApp({ projectKey, analysisDepth: 'binding-observation' });
    const report = engine.frameworkReport({ projectKey });
    const result = app.ask({ kind: 'template-rename-from-typescript', newName: 'buyerName', cursor: {
      filePath: path.join(fixture.root, projectKey, 'app.ts'), offset: model.indexOf('recipientName') + 1,
      line: 0, character: 0,
    } });
    const edges = report.value.active.packages.filter(edge => edge.kind !== 'type' && edge.role === 'compiler');
    return {
      current: () => [semanticRuntimeAnalysisReceiptFor(result)?.isCurrent(), semanticRuntimeAnalysisReceiptFor(report)?.isCurrent()],
      proposal: result.value as SemanticTemplateRenameResult,
      compiler: edges.find(row => row.name === compiler),
    };
  };
  try {
    const peer = await read(runtime, 'requests');
    const clean = await read();
    expect(clean.proposal.edits.map(edit => edit.oldText)).toEqual(['recipientName', 'recipientName']);
    fixture.swap('patch');
    expect.soft(clean.current()).toEqual([false, false]);
    const changed = await read();
    expect.soft(changed.compiler?.viteRemap).toBe('both');
    expect.soft(changed.proposal).toMatchObject({ status: 'not-available', edits: [] });
    const cold = await open();
    try {
      expect((await read(cold)).proposal).toMatchObject({ status: 'not-available', edits: [] });
    } finally { cold.retireWorkspaceIncarnation(); }

    fixture.config("({command})=>({resolve:{preserveSymlinks:true,dedupe:command==='serve'?['@aurelia/runtime-html']:[]}})");
    expect((await read()).compiler?.viteRemap).toBe('serve');
    for (const config of ['{resolve:{preserveSymlinks:true}}', rootOnly.replace('true', 'false')]) {
      fixture.config(config);
      expect((await read()).proposal.edits).toEqual(clean.proposal.edits);
    }
    fixture.config(rootOnly);
    expect((await read()).compiler?.viteRemap).toBe('both');
    fixture.swap('vendor');
    expect((await read()).proposal.edits).toEqual(clean.proposal.edits);
    expect(peer.current()).toEqual([true, true]);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);
