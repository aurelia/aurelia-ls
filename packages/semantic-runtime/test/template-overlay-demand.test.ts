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
