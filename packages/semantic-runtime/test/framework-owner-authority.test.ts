import path from 'node:path';
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { semanticRuntimeAnalysisReceiptFor } from '../src/api/analysis-receipt.js';
import { SemanticAppQueryKind, type SemanticTemplateRenameResult } from '../src/api/contracts.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const root = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-minimal-app');
const view = path.join(root, 'src/app.html');
const entry = path.join(root, 'src/app.ts');
const markup = '<let recipient_name.bind="gift"></let><p>${recipientName} ${stable}</p>';
const script = readFileSync(entry, 'utf8').replace("message = 'Hello semantic runtime';",
  "gift = 'Sam'; recipientName = 'Jo'; stable = 'A4';");
const names = { affected: 'recipientName', stable: 'stable' } as const;

test('a selector-only change retires an edit before a review; verified sibling edits survive', async () => {
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(view, markup);
  overlay.write(entry, script);
  let mode: 'clean' | 'symlink' | 'forward' | 'implementation' = 'clean';
  class Host extends NodeSemanticRuntimeProjectInputHost {
    override realpath(file: string) {
      // Same bytes under the other physical location are not the same importer.
      if (mode === 'symlink' && file.replaceAll('\\', '/').endsWith('/aurelia/dist/esm/index.dev.mjs')) {
        return path.resolve(root, 'other/aurelia/dist/esm/index.dev.mjs');
      }
      return super.realpath(file);
    }
    override readFile(file: string) {
      const current = super.readFile(file);
      if (current && ((mode === 'implementation' && file.replaceAll('\\', '/').endsWith('/aurelia/dist/esm/index.mjs'))
        || (mode === 'forward' && file.replaceAll('\\', '/').endsWith('/runtime-html/dist/cjs/index.dev.cjs')))) {
        return "export * from 'other-runtime';";
      }
      return current;
    }
  }
  const runtime = await createSemanticRuntime({ workspaceRoot: root,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new Host(overlay)) });
  try {
    let previous: ReturnType<typeof semanticRuntimeAnalysisReceiptFor> = null;
    for (mode of ['clean', 'symlink', 'clean', 'forward', 'implementation', 'clean'] as const) {
      if (previous) expect(previous.isCurrent(), mode).toBe(false);
      const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
      const rename = (name: string) => {
        const offset = script.indexOf(name) + 1;
        const lines = script.slice(0, offset).split('\n');
        return app.ask({ kind: SemanticAppQueryKind.TemplateRenameFromTypeScript, newName: 'buyerName',
          cursor: { filePath: entry, offset, line: lines.length - 1, character: lines.at(-1)!.length } });
      };
      const affected = rename(names.affected);
      previous = semanticRuntimeAnalysisReceiptFor(affected);
      expect(previous?.isCurrent()).toBe(true);
      for (const id of ['let-underscores', 'event-modifier-fallback']) {
        const rule = app.emission.framework.rules.find(row => row.id === id);
        expect(rule?.state, mode).toBe(mode === 'implementation' ? 'unknown' : id === 'let-underscores' ? 'enabled' : 'disabled');
        expect(Boolean(rule?.unverifiedTarget), mode).toBe(mode === 'symlink' || mode === 'forward');
      }
      const result = affected.value as SemanticTemplateRenameResult;
      if (mode === 'clean') {
        expect(result.status).toBe('available');
        expect(result.edits.map(edit => edit.oldText)).toEqual([names.affected, names.affected]);
      } else {
        expect(result).toMatchObject({ status: 'not-available', reason: 'unresolved-candidates', edits: [] });
      }
      expect((rename(names.stable).value as SemanticTemplateRenameResult).edits.map(edit => edit.oldText))
        .toEqual([names.stable, names.stable]);
    }
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 120_000);
