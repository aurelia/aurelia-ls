import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { createSemanticRuntime, type SemanticTemplateRenameResult } from '../src/index.js';

test('a spread shorthand names an expression, not a second bindable target', async () => {
  const workspaceRoot = path.resolve(import.meta.dirname, '../fixtures/pressure/template-spread-capture-semantics');
  const filePath = path.join(workspaceRoot, 'src/template-spread-capture-semantics-app.html');
  const html = readFileSync(filePath, 'utf8');
  const before = 'repeat.for="card of spreadCards" ...card';
  const start = html.indexOf(before);
  expect(start).toBeGreaterThan(0);
  const runtime = await createSemanticRuntime({ workspaceRoot });
  try {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation', includeAuthoringTemplates: true });
    const positions = [start + before.indexOf('card'), start + before.lastIndexOf('card')];
    for (const offset of positions) {
      const lines = html.slice(0, offset).split('\n');
      const cursor = { filePath, line: lines.length - 1, character: lines.at(-1)!.length, offset };
      const plan = (newName?: string) => app.ask({ kind: 'template-rename', cursor, newName }).value as SemanticTemplateRenameResult;
      expect(plan().status).toBe('available');
      const good = plan('entry');
      expect(good.edits.map(e => [e.source?.start, e.source?.end, e.oldText, e.newText])).toEqual(
        positions.map(i => [i, i + 4, 'card', 'entry']));
      for (const blocked of ['newEntry', '$attrs', '$bindables']) {
        expect(plan(blocked)).toMatchObject({ status: 'not-available', edits: [] });
      }
    }
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);
