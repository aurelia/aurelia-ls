import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import {
  createSemanticRuntime, NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority,
  type SemanticTemplateRenameResult,
} from '../src/index.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const root = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-minimal-app');
const config = path.join(root, 'aurelia.project.json');
const view = path.join(root, 'src/app.html');
const script = path.join(root, 'src/app.ts');
const markup = '<p>${message} ${missingField}</p>';
const model = readFileSync(script, 'utf8').replace('message =', 'ordinary = 0; message =');

function cursor(filePath: string, marker: string) {
  const text = filePath === view ? markup : model;
  const offset = text.indexOf(marker) + 1;
  expect(offset).toBeGreaterThan(0);
  const lines = text.slice(0, offset).split('\n');
  return { filePath, line: lines.length - 1, character: lines.at(-1)!.length, offset };
}

test('a rejected or partially ignored source boundary cannot widen an edit, even in a retained session', async () => {
  const overlay = new MutableProjectSourceOverlay(new Map([[view, markup], [script, model]]));
  const runtime = await createSemanticRuntime({
    workspaceRoot: root,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  async function check(text: string, permitted: boolean) {
    overlay.write(config, text);
    const app = await runtime.openApp({ analysisDepth: 'binding-observation', includeAuthoringTemplates: true });
    const read = app.ask({ kind: 'template-references', cursor: cursor(view, 'message'), includeDeclaration: true });
    expect(read.value).toMatchObject({ rows: [expect.anything(), expect.anything()] });
    for (const file of [view, script]) {
      for (const newName of [undefined, 'title']) {
        const answer = app.ask({
          kind: file === script ? 'template-rename-from-typescript' : 'template-rename',
          cursor: cursor(file, 'message'), newName,
        });
        const plan = answer.value as SemanticTemplateRenameResult;
        if (permitted) {
          expect(plan.status).toBe('available');
          if (newName) expect(plan.edits.map(e => [e.source?.path, e.oldText, e.newText])).toEqual([
            ['src/app.html', 'message', 'title'], ['src/app.ts', 'message', 'title'],
          ]);
        } else {
          expect(answer.coverage).toBe('open');
          expect(plan).toMatchObject({
            status: 'not-available', reason: 'source-not-editable', edits: [],
            displayText: expect.stringContaining('aurelia.project.json'),
          });
        }
      }
    }
    const actions = app.ask({ kind: 'template-code-actions', cursor: cursor(view, 'missingField'), diagnosticProjection: 'type-projection' });
    expect(actions.value).toMatchObject({ rows: permitted ? [expect.anything()] : [] });
    const ordinary = app.ask({ kind: 'template-rename-from-typescript', cursor: cursor(script, 'ordinary'), newName: 'counter' });
    expect(ordinary.value).toMatchObject({ reason: 'no-aurelia-references', edits: [] });
  }
  try {
    await check('{"version":1}', true);
    await check('{"version":1,"frameworkProfile":"installed","authoredSources":{"excludedRoots":["src"]}}', false);
    await check('{"version":1,"authoredSources":{"excludedRoot":["src"]}}', false);
    // Keep effective membership constant. A real exclusion change needs a fresh workspace.
    await check('{"version":1,"authoredSources":{"excludedRoots":[false]}}', false);
    await check('{"version":1,"findings":false}', true);
    await check('{"version":2,"frameworkProfile":"installed"}', true);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);
