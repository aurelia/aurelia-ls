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
    const alias: string = 'ship' + 'ment';
    const { note } = this as { note?: string };
    const model = this as unknown as Record<string, unknown>;
    return (this as {topic?: string}).topic
      ?? (this as {summary?: string})['summary']
      ?? (this as {fallback?: string})[field]
      ?? (this as unknown as Record<string, unknown>)['pre' + 'view']
      ?? model?.hint
      ?? model[alias]
      ?? model[\`dis\${'play'}\`]
      ?? note
      ?? ('reserved' in this ? 'reserved' : 'default');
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
      for (const destination of ['topic', 'summary', 'fallback', 'preview', 'hint', 'shipment', 'display', 'note', 'reserved']) {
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

test('a same-width receiver change cannot silently orphan a script lookup outside the TS edit set', async () => {
  const app = routerReviewApp();
  const source = `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import template from './app.html';
@customElement({ name: 'task-form', template })
export class App {
  peer = { title: 'Unrelated' };
  title = 'New';
  get notice() {
    const peer = this.peer;
    const data = this as {title?: string};
    return peer.title ?? 'default';
  }
}
new Aurelia().register(StandardConfiguration).app({ host: document.body, component: App }).start();`;
  const markup = '<input value.bind="title"><output>${notice}</output>';
  app.save('app.html', markup);
  app.save('app.ts', source);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    for (const expression of ['peer.title', 'data.title', "data['title']", "data['ti'+'tle']", 'peer.title']) {
      app.save('app.ts', source.replace('peer.title', expression));
      const current = await runtime.openApp({ analysisDepth: 'binding-observation' });
      for (const [file, offset] of [
        ['app.ts', source.indexOf("title = 'New'")],
        ['app.html', markup.indexOf('title')],
      ] as const) {
        const answer = current.ask({
          kind: file === 'app.ts' ? 'template-rename-from-typescript' : 'template-rename',
          cursor: { filePath: path.join(app.root, file), offset, line: 0, character: 0 },
          newName: 'headline',
        });
        const plan = answer.value as SemanticTemplateRenameResult;
        if (expression === 'peer.title') {
          expect(plan, plan.displayText).toMatchObject({ status: 'available' });
          expect(plan.edits.map(e => e.source?.start)).toEqual([markup.indexOf('title'), source.indexOf("title = 'New'")]);
        } else {
          expect(plan, expression + ': ' + plan.displayText)
            .toMatchObject({ status: 'not-available', reason: 'typescript-rename-not-allowed', edits: [] });
          expect(answer.coverage).toBe('open');
        }
      }
    }
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 90_000);
