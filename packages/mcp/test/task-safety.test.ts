import { expect, test, vi } from 'vitest';
import { LATEST_ROUTER_MIGRATION_TARGET } from '@aurelia-ls/semantic-runtime';
import { routerReviewApp } from '../../semantic-runtime/test/support/router-review-app.js';
import { SemanticRuntimeSessionRegistry } from '../src/session-registry.js';
import { aureliaTaskOperations } from '../src/tasks/index.js';

test('rejects unusable selectors before workspace admission can mask the error with a chooser', async () => {
  const app = routerReviewApp();
  const registry = new SemanticRuntimeSessionRegistry();
  const run = vi.spyOn(registry, 'run').mockRejectedValue(new Error('unexpected project selection'));
  const tasks = aureliaTaskOperations(registry);
  const filePath = 'app.html';
  const compareTo = LATEST_ROUTER_MIGRATION_TARGET;
  const cases: [string, object, RegExp][] = [
    ['explain', { filePath }, /offset/u],
    ['explain', { filePath, line: 2 }, /character/u],
    ['explain', { filePath, offset: 2, page: { size: 1 } }, /bindables/u],
    ['rename', { filePath, offset: 0, line: 0, character: 0 }, /not both/u],
    ['rename', { filePath, offset: 0, expectedText: 'caption' }, /newName/u],
    ['check', { view: 'summary', since: 'other' }, /since/u],
    ['check', { view: 'baseline', page: { size: 0 } }, /baseline/u],
    ['map', { filePath, view: 'files' }, /features/u],
    ['framework', { view: 'rules', packageName: 'aurelia' }, /view=packages/u],
    ['migration', { compareTo, area: 'i18n' }, /routing only/u],
    ['migration', { compareTo: '2.0.0-rc.2', offset: 0 }, /filePath/u],
    ['migration', { compareTo, offset: 0 }, /filePath/u],
    ['migration', { compareTo, detail: 'full' }, /siteId/u],
    ['migration', { compareTo: 'installed', view: 'navigation' }, /router proposal/u],
    ['migration', { compareTo: 'installed', rowId: 'finding', filePath }, /rowId/u],
  ];
  try {
    for (const [name, input, message] of cases) {
      const task = tasks.find(t => t.name === 'aurelia_' + name)!;
      await expect(task.invoke({ workspaceRoot: app.root, ...input })).rejects.toThrow(message);
    }
    expect(run).not.toHaveBeenCalled();
  } finally {
    run.mockRestore();
    await registry.disposeAll();
    app.dispose();
  }
});

test('a shifted alias and a new caller both invalidate a reviewed rename, for different reasons', async () => {
  const app = routerReviewApp();
  const sessions = new SemanticRuntimeSessionRegistry();
  const rename = aureliaTaskOperations(sessions).find(t => t.name === 'aurelia_rename')!;
  const card = `import { bindable, customElement } from '@aurelia/runtime-html';
import template from './card.html';
@customElement({ name: 'desk-card', template }) export class Card {
  @bindable({ attribute: 'display-label' }) labelText = 'Item';
}`;
  const start = `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import template from './app.html';
import { Card } from './card';
@customElement({ name: 'desk-app', template, dependencies: [Card] }) export class App { title='Item'; }
new Aurelia().register(StandardConfiguration).app({ host: document.body, component: App }).start();`;
  const request = {
    workspaceRoot: app.root, filePath: 'card.ts', offset: card.indexOf('labelText') + 1,
    newName: 'caption', expectedText: 'labelText',
  };
  async function ask(input: object) {
    const reply = await rename.invoke(input);
    return {
      text: reply.content.flatMap(p => p.type === 'text' ? [p.text] : []).join('\n'),
      answer: reply.structuredContent.value,
    };
  }
  try {
    app.save('app.ts', start);
    app.save('app.html', '<desk-card display-label.bind="title"></desk-card>');
    app.save('card.ts', card);
    const markup = '<em id="preview">${labelText}</em>';
    app.save('card.html', markup);
    const absent = { workspaceRoot: app.root, filePath: 'card.html', offset: markup.indexOf('preview') };
    const reference = await ask(absent);
    const guarded = await ask({ ...absent, expectedText: 'preview', newName: 'title' });
    expect(guarded.answer).toMatchObject({ result: 'invalid', value: { nextCall: null } });
    expect(guarded.text).toContain((reference.answer as { summary: string }).summary);
    expect(guarded.text).not.toContain('Restart without a cursor');
    expect(guarded.answer).not.toHaveProperty('value.edits');
    expect(guarded.answer).not.toHaveProperty('value.recheckCall');
    const first = await ask({ ...request, page: { size: 1 } });
    const next = JSON.parse(first.text.match(/^Next call: (.+)$/mu)![1]!);
    const recheck = JSON.parse(first.text.match(/^Recheck call: (.+)$/mu)![1]!);
    expect(first.answer).toMatchObject({ value: {
      selectedText: 'labelText', editCount: 2, partial: true, preservedAliases: { total: 1 }, nextCall: next, recheckCall: recheck,
    } });
    expect(first.text.split('\n')[0]).toContain('1 of 2');
    expect(recheck.arguments.expectedText).toBe('labelText');
    expect((await ask(next.arguments)).answer).toMatchObject({ value: { partial: true, nextCall: null } });
    expect((await ask(recheck.arguments)).answer).toMatchObject({ result: 'answered', value: { editCount: 2 } });

    // Every old span is untouched. Its validity is not a proof of completeness.
    app.save('app.ts', start + '\nexport function render(card: Card) { return card.labelText; }');
    const invalid = await ask(recheck.arguments);
    expect(invalid.answer).toMatchObject({ result: 'invalid', value: { nextCall: null } });
    expect(invalid.text).not.toContain('Proposed edits');
    const fresh = await ask(request);
    expect(fresh.answer).toMatchObject({ value: { editCount: 3, partial: false } });
    expect(fresh.text).toContain('app.ts@');

    // The identical coordinates now select a real *different* surface.
    const delta = card.indexOf('labelText') - card.indexOf('display-label');
    app.save('card.ts', card.replace('@bindable', ' '.repeat(delta) + '@bindable'));
    const blocked = await ask(request);
    expect(blocked.answer).toMatchObject({ result: 'invalid', value: { nextCall: null } });
    expect(blocked.text).toContain('display-label');
    expect(blocked.text).not.toContain('Proposed edits');
    const intended = await ask({ ...request, expectedText: 'display-label' });
    expect(intended.answer).toMatchObject({ value: {
      selectedText: 'display-label', editKinds: expect.arrayContaining(['bindable-attribute-alias-declaration']),
    } });
    expect(intended.text).not.toContain('card.html');

    // The file is still owned but neither issued point fits it anymore.
    app.save('card.ts', 'export class Card {}');
    for (const call of [next, recheck]) {
      const lost = await ask(call.arguments);
      expect(lost.answer).toMatchObject({
        result: 'invalid', selection: 'not-applicable', coverage: 'not-applicable',
      });
      expect((lost.answer as { value: unknown }).value).toEqual({ projectKey: expect.any(String), nextCall: null });
      expect(lost.text).toContain('Refresh the source location');
      expect(lost.text).not.toContain('Proposed edits');
    }
    await expect(ask(request)).rejects.toThrow(/outside/);
    app.save('card.ts', card);
    expect((await ask(request)).answer).toMatchObject({ value: { selectedText: 'labelText', editCount: 3 } });
  } finally {
    await sessions.disposeAll();
    app.dispose();
  }
}, 90_000);
