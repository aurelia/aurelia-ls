import path from 'node:path';
import { expect, test } from 'vitest';
import { createSemanticRuntime, type SemanticTemplateRenameResult } from '../src/index.js';
import { routerReviewApp } from './support/router-review-app.js';

test('rename preserves script fallbacks that are invisible to the TypeScript rename sites', async () => {
  const app = routerReviewApp();
  const script = `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import template from './app.html';

class Peer { title = 'peer'; get notice() { return (this as {headline?: string}).headline; } }
@customElement({ name: 'task-form', template })
export class App {
  title = 'New';
  peer = new Peer();
  save() { return this.title; }
  get notice() {
    const field = 'fallback';
    const model = this as unknown as Record<string, unknown>;
    return (this as {topic?: string}).topic
      ?? (this as {summary?: string})['summary']
      ?? (this as {fallback?: string})[field]
      ?? (this as unknown as Record<string, unknown>)['pre' + 'view']
      ?? model?.hint
      ?? 'default';
  }
}
new Aurelia().register(StandardConfiguration).app({ host: document.body, component: App }).start();`;
  const markup = '<input value.bind="title"><output>${notice}</output>';
  app.save('app.ts', script);
  app.save('app.html', markup);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const project = await runtime.openApp({ analysisDepth: 'binding-observation' });
    for (const [file, offset] of [
      ['app.ts', script.indexOf("title = 'New'")],
      ['app.html', markup.indexOf('title')],
    ] as const) {
      const plan = (newName: string) => project.ask({
        kind: file === 'app.ts' ? 'template-rename-from-typescript' : 'template-rename',
        cursor: { filePath: path.join(app.root, file), offset, line: 0, character: 0 },
        newName,
      }).value as SemanticTemplateRenameResult;
      for (const destination of ['topic', 'summary', 'fallback', 'preview', 'hint']) {
        const rename = plan(destination);
        expect.soft(rename, file + ' → ' + destination + ': ' + rename.displayText)
          .toMatchObject({ status: 'not-available', reason: 'name-conflict', edits: [] });
      }
      const healthy = plan('headline');
      expect(healthy.status, healthy.displayText).toBe('available');
      expect(healthy.edits.map(edit => [edit.source?.path, edit.source?.start, edit.newText])).toEqual([
        ['app.html', markup.indexOf('title'), 'headline'],
        ['app.ts', script.indexOf("title = 'New'"), 'headline'],
        ['app.ts', script.indexOf('this.title') + 'this.'.length, 'headline'],
      ]);
    }
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 60_000);
