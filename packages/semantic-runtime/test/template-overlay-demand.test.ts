import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { semanticRuntimeAnalysisReceiptFor } from '../src/api/analysis-receipt.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { SemanticRuntimeProjectInputReadKind, semanticRuntimeProjectInputFileReadKey } from '../src/kernel/project-input.js';
import { TypeSystemProjectBuilder } from '../src/type-system/project.js';
import { routerReviewApp } from './support/router-review-app.js';

test('one template checks every shared owner but defers unrelated overlays in the same checker', async () => {
  const { root, save, dispose } = routerReviewApp();
  save('app.ts', `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
    import template from './app.html';
    import './second'; import './other'; import './last';
    @customElement({ name: 'app-root', template }) export class App { format(n: number) { return n; } }
    new Aurelia().register(StandardConfiguration).app({ host: document.body, component: App }).start();`);
  save('app.html', '<p>${format(1)}</p>');
  save('second.ts', `import { customElement } from '@aurelia/runtime-html';
    import template from './app.html';
    @customElement({ name: 'second-view', template }) export class Second { format(n: number) { return n; } }`);
  save('other.ts', `import { customElement } from '@aurelia/runtime-html';
    import template from './other.html';
    @customElement({ name: 'other-view', template }) export class Other { render(n: number) { return n; } }`);
  save('other.html', '<p>${render(true)}</p>');
  save('last.ts', `import { customElement } from '@aurelia/runtime-html';
    @customElement({ name: 'last-view', template: '<p>\${submit()}</p>' }) export class Last { submit(n: number) { return n; } }`);
  save('orphan.html', '<p>Unclaimed</p>');
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  try {
    const app = await runtime.openApp({
      analysisDepth: 'binding-observation', templateAnalysisBreadth: 'resource-local', includeAuthoringTemplates: true,
    });
    const run = (filePath: string) => app.appDiagnostics({ kind: 'app-diagnostics', sourceFile: { filePath } });
    const probe = path.join(root, 'optional.d.ts');
    const probeKey = semanticRuntimeProjectInputFileReadKey(SemanticRuntimeProjectInputReadKind.FileExistence, probe);
    const checked: string[] = [];
    const built: string[] = [];
    const build = TypeSystemProjectBuilder.prototype.build;
    vi.spyOn(TypeSystemProjectBuilder.prototype, 'build').mockImplementation(function (this: TypeSystemProjectBuilder, ...args) {
      const checker = build.apply(this, args);
      for (const source of args[2]?.overlaySources ?? []) {
        built.push(path.basename(source.compilerContextFile!));
      }
      const { program } = checker;
      const diagnose = program.getSemanticDiagnostics;
      vi.spyOn(program, 'getSemanticDiagnostics').mockImplementation((file, token) => {
        const owner = file && checker.readOverlaySourceForProgramSourceFile(file)?.compilerContextFile;
        if (owner) {
          checked.push(path.basename(owner));
          // A late checker lookup must be witnessed on the first read and on reuse.
          if (path.basename(owner) === 'other.ts') checker.project.inputGeneration.host.fileExists(probe);
        }
        return diagnose.call(program, file, token);
      });
      return checker;
    });

    expect(run('orphan.html').value.rows).toHaveLength(0);
    expect(built).toEqual([]);
    expect(checked).toEqual([]);
    const first = run('app.html');
    expect(first.value.templateScope).toMatchObject({ appResources: 1, authoringResources: 1, sharedFiles: 1 });
    expect([...built].sort()).toEqual(['app.ts', 'last.ts', 'other.ts', 'second.ts']);
    expect([...checked].sort()).toEqual(['app.ts', 'second.ts']);
    expect(semanticRuntimeAnalysisReceiptFor(first)?.projectInputReads.some(read => read.readKey === probeKey)).toBe(false);
    const other = run('other.html');
    expect(other.value.rows.some(row => row.missingInput === 'typescript:TS2345')).toBe(true);
    expect(checked.at(-1)).toBe('other.ts');
    const hover = app.ask({ kind: 'template-cursor-info', cursor: { filePath: 'other.html', line: 0, character: 6 } });
    expect(hover.value).toMatchObject({ selectedCall: { openReason: expect.stringContaining('TS2345') } });
    expect(checked).toHaveLength(3);
    const all = app.appDiagnostics({ kind: 'app-diagnostics' });
    expect(all.value.rows.filter(row => row.source?.path === 'other.html')).toEqual(other.value.rows);
    expect(all.value.rows.some(row => row.source?.path === 'last.ts' && row.missingInput === 'typescript:TS2554')).toBe(true);
    expect(run('last.ts').value.rows).toEqual(all.value.rows.filter(row => row.source?.path === 'last.ts'));
    expect(checked.at(-1)).toBe('last.ts');
    expect(checked).toHaveLength(4);
    expect(built).toHaveLength(4);
    for (const answer of [other, hover, all]) {
      const receipt = semanticRuntimeAnalysisReceiptFor(answer);
      expect(receipt?.projectInputReads.some(read => read.readKey === probeKey)).toBe(true);
      expect(receipt?.isCurrent()).toBe(true);
    }
    save('optional.d.ts', 'export {};');
    for (const answer of [other, hover, all]) {
      expect(semanticRuntimeAnalysisReceiptFor(answer)?.validate().changedReadKeys).toContain(probeKey);
    }
  } finally {
    vi.restoreAllMocks();
    runtime.retireWorkspaceIncarnation();
    dispose();
  }
}, 60_000);

test('a single template checks its whole configured context, not an aggregate or a sibling ambient scope', async () => {
  const { root, save, dispose } = routerReviewApp();
  const options = JSON.parse(readFileSync(path.join(root, 'tsconfig.json'), 'utf8')).compilerOptions;
  save('tsconfig.json', JSON.stringify({ files: [], references: [{ path: './shell.json' }, { path: './tools.json' }] }));
  save('shell.json', JSON.stringify({ compilerOptions: options, files: ['app.ts', 'shell.d.ts', 'typings.d.ts'] }));
  save('tools.json', JSON.stringify({ compilerOptions: options, files: ['west.ts', 'tools.d.ts', 'typings.d.ts'] }));
  const euro = 'interface Currency { eur: true }';
  const dollar = 'interface Currency { usd: true }';
  save('shell.d.ts', euro);
  save('tools.d.ts', dollar);
  save('app.ts', `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
    import template from './app.html';
    @customElement({ name: 'board-app', template }) export class Board { accept(value: keyof Currency) { return value; } }
    new Aurelia().register(StandardConfiguration).app({ host: document.body, component: Board }).start();`);
  save('west.ts', `import { customElement } from '@aurelia/runtime-html';
    import template from './west.html';
    @customElement({ name: 'west-panel', template }) export class West { accept(value: keyof Currency) { return value; } }`);
  save('app.html', '<p>💸 ${accept("usd")}</p>');
  save('west.html', '<p>${accept("eur")}</p>');
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  const read = (file: string) => {
    const filePath = path.join(root, file);
    return runtime.answerAppQuery({
      kind: 'app-diagnostics', analysisDepth: 'binding-observation', appRetention: 'retain-app',
      includeAuthoringTemplates: true, sourceFilePath: filePath, sourceFile: { filePath },
      diagnosticProjection: 'type-projection', inquiryProfile: 'lsp-diagnostics',
    });
  };
  const builds = vi.spyOn(TypeSystemProjectBuilder.prototype, 'build');
  try {
    const problem = (file: string, start: number) => ({
      value: { rows: [{ typeScriptDiagnosticCode: 2345, source: { path: file, start, end: start + 5 } }] },
    });
    const first = await read('app.html');
    expect(first).toMatchObject(problem('app.html', 15));
    const i = builds.mock.calls.findIndex(args => args[2]?.templateImportBase != null);
    expect(i).toBeGreaterThanOrEqual(0);
    const overlay = builds.mock.results[i]!.value;
    expect(overlay.diagnosticPrograms()).toHaveLength(1);
    expect(path.basename(overlay.configFilePath)).toBe('shell.json');
    expect(overlay.readProgramSourceFileByProjectPath('tools.d.ts')).toBeNull();
    save('shell.d.ts', dollar);
    expect(semanticRuntimeAnalysisReceiptFor(first)?.isCurrent()).toBe(false);
    expect(await read('app.html')).toMatchObject({ value: { rows: [] } });
    save('shell.d.ts', euro);
    expect(await read('app.html')).toMatchObject(problem('app.html', 15));
    expect(await read('west.html')).toMatchObject(problem('west.html', 12));
    expect(await read('app.html')).toMatchObject(problem('app.html', 15));
  } finally { builds.mockRestore(); runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);
