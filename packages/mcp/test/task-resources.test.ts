import { mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { routerReviewApp } from '../../semantic-runtime/test/support/router-review-app.js';
import { SemanticRuntimeSessionRegistry } from '../src/session-registry.js';
import { aureliaTaskOperations } from '../src/tasks/index.js';

const markup = '<item-card></item-card><near-card></near-card>';
const setup = `import { Aurelia, StandardConfiguration, customElement, bindable } from '@aurelia/runtime-html';
import template from './app.html';
@customElement({ name: 'item-card', aliases: ['near-card'], template: 'External' })
class External { @bindable({ attribute: 'external-address' }) shipTo = 'Nowhere'; }
@customElement({ name: 'item-card', template: 'Local' })
class Local {
  @bindable({ attribute: 'display-label', mode: 6 }) titleText = 'Product';
  @bindable count = 1;
}
@customElement({ name: 'host-app', template, dependencies: [Local] }) export class App {}
new Aurelia().register(StandardConfiguration,External).app({ host:document.body, component:App }).start();`;

function fixture() {
  const app = routerReviewApp();
  app.save('app.ts', setup);
  app.save('app.html', markup);
  const sessions = new SemanticRuntimeSessionRegistry();
  const explain = aureliaTaskOperations(sessions).find(t => t.name === 'aurelia_explain')!;
  return {
    ...app,
    async ask(args: object) {
      const result = await explain.invoke({ workspaceRoot: app.root, filePath: 'app.html', offset: 2, ...args });
      return {
        text: result.content.flatMap(p => p.type === 'text' ? [p.text] : []).join('\n'),
        answer: result.structuredContent.value,
      };
    },
    async close() {
      await sessions.disposeAll();
      app.dispose();
    },
  };
}

test('reads public inputs for the selected use, not every resource sharing its name', async () => {
  const app = fixture();
  try {
    const direct = await app.ask({});
    const call = JSON.parse(direct.text.match(/^Bindables call: (.+)$/mu)![1]!);
    expect(direct.answer).toMatchObject({ value: {
      selectedDefinition: { targetName: 'Local' }, bindablesCall: call,
    } });
    expect(call).toMatchObject({ name: 'aurelia_explain', arguments: { view: 'bindables', projectKey: expect.any(String) } });
    const local = await app.ask(call.arguments);
    expect(local.answer).toMatchObject({ selection: 'exact', page: { totalRows: 2 }, value: {
      resource: { name: 'item-card', targetName: 'Local' },
      rows: [
        { attribute: 'count', attributeOrigin: 'default', name: 'count', valueType: 'number' },
        { attribute: 'display-label', attributeOrigin: 'explicit', name: 'titleText', mode: 'twoWay', valueType: 'string' },
      ],
    } });
    expect(local.text).toContain('display-label → titleText');
    expect(local.text).not.toContain('shipTo');
    expect(JSON.stringify(local.answer)).not.toContain('external-address');

    // The global definition is also visible here, but via its alias.
    const other = { ...call.arguments, offset: markup.indexOf('near-card') + 1 };
    const external = await app.ask(other);
    expect(external.answer).toMatchObject({ value: {
      resource: { targetName: 'External', matchedName: 'near-card' },
      rows: [{ attribute: 'external-address', name: 'shipTo' }],
    } });
    expect(external.text).not.toContain('titleText');
    const page = await app.ask({ ...call.arguments, page: { size: 1 } });
    const next = JSON.parse(page.text.match(/^Next call: (.+)$/mu)![1]!);
    expect(page.answer).toMatchObject({ value: { nextCall: next } });
    expect((await app.ask(next.arguments)).text).toContain('display-label → titleText');
    expect((await app.ask({ ...other, page: next.arguments.page })).answer).toMatchObject({ result: 'invalid' });
    app.save('app.ts', setup.replace('dependencies: [Local]', 'dependencies: []'));
    const stale = await app.ask(next.arguments);
    expect(stale.answer).toMatchObject({ result: 'invalid', value: { nextCall: null } });
    expect(stale.text).not.toMatch(/titleText|shipTo/u);
    expect((await app.ask(call.arguments)).text).toContain('external-address → shipTo');
  } finally { await app.close(); }
}, 90_000);

test('a shared template is not an invitation to choose whichever component was registered first', async () => {
  const app = fixture();
  try {
    app.save('app.ts', setup.replace(
      "@customElement({ name: 'host-app', template, dependencies: [Local] })",
      `@customElement({ name: 'one-view', template, dependencies: [Local] }) class First {}
@customElement({ name: 'other-view', template }) class Other {}
@customElement({ name: 'host-app', template: '<one-view></one-view><other-view></other-view>', dependencies: [First, Other] })`,
    ));
    const cursor = await app.ask({});
    expect(cursor.answer).toMatchObject({ value: { ownerCount: 2 } });
    expect(cursor.text).not.toContain('Bindables call:');
    const requested = await app.ask({ view: 'bindables' });
    expect(requested.answer).toMatchObject({
      selection: 'ambiguous', coverage: 'open', value: { nextCall: null },
    });
    expect(requested.text).not.toMatch(/titleText|shipTo|0 bindables/u);
  } finally { await app.close(); }
}, 90_000);

test('a large explicit attribute is not clipped into an apparent spelling or dumped as the first row', async () => {
  const app = fixture();
  try {
    const name = 'x'.repeat(9_500);
    app.save('app.ts', setup.replace('display-label', name));
    const result = await app.ask({ view: 'bindables' });
    expect(result.answer).toMatchObject({ page: { totalRows: 2, returnedRows: 2 }, value: {
      rows: [{ attribute: 'count' }, { name: 'titleText', attribute: null, attributeOrigin: 'explicit', omitted: ['attribute'] }],
    } });
    expect(result.text).toContain('attribute omitted');
    expect(JSON.stringify(result)).not.toContain(name.slice(0, 100));
  } finally { await app.close(); }
}, 90_000);

test('unresolved attribute configuration is not the default public spelling or an empty contract', async () => {
  const app = fixture();
  try {
    const request = { view: 'bindables' };
    app.save('app.ts', setup.replace("'display-label'", 'getAttribute()') + '\ndeclare function getAttribute(): string;');
    const zero = await app.ask({ ...request, page: { size: 0 } });
    expect(zero.answer).toMatchObject({ coverage: 'open', page: { totalRows: 2 }, value: { rows: [] } });
    const next = JSON.parse(zero.text.match(/^Next call: (.+)$/mu)![1]!);
    const list = await app.ask(next.arguments);
    expect(list.answer).toMatchObject({ coverage: 'open', value: {
      rows: [{ name: 'count' }, { name: 'titleText', attribute: null, attributeOrigin: 'open' }],
    } });
    expect(list.text).toContain('attribute unresolved');
    expect(JSON.stringify(list)).not.toContain('title-text');
    app.save('app.html', '<item-card title-text.bind="caption"></item-card>');
    const fallback = await app.ask({ offset: 13 });
    expect(fallback.answer).toMatchObject({ coverage: 'open', value: { selectedBindable: null } });
    expect(fallback.text).toContain('attribute name is unresolved');
    expect(fallback.text).not.toMatch(/Selected bindable:|Bindable: title-text|effective=twoWay/u);
    app.save('app.html', '<unknown-card></unknown-card>');
    const missing = await app.ask(request);
    expect(missing.answer).toMatchObject({ selection: 'absent', value: { nextCall: null } });
    expect(missing.text).not.toContain('0 bindables');
    expect((await app.ask(next.arguments)).answer).toMatchObject({ result: 'invalid' });
  } finally { await app.close(); }
}, 90_000);

test('a follow-up explanation rechecks an earlier, absent module even with no change to the selected file', async () => {
  const app = fixture();
  try {
    const view = '<p>${cost}</p>';
    const config = JSON.parse(readFileSync(path.join(app.root, 'tsconfig.json'), 'utf8'));
    config.compilerOptions.paths['selected-mode'] = ['./node_modules/preferred', './mode'];
    app.save('tsconfig.json', JSON.stringify(config));
    mkdirSync(path.join(app.root, 'node_modules'));
    app.save('mode.ts', 'export type Mode = number;');
    app.save('app.ts', "import type { Mode } from 'selected-mode';\n"
      + setup.replace('class App {}', 'class App { cost!: Mode; }'));
    app.save('app.html', view);
    const explain = async (typeDisplay: string) => {
      const { answer } = await app.ask({ offset: view.indexOf('cost') + 1 });
      expect(answer).toMatchObject({
        result: 'answered', selection: 'exact', value: { selectedMember: { name: 'cost', typeDisplay } },
      });
    };
    await explain('number');
    await explain('number');
    app.save('node_modules/preferred.ts', 'export type Mode = string;');
    await explain('string');
    unlinkSync(path.join(app.root, 'node_modules/preferred.ts'));
    await explain('number');
  } finally { await app.close(); }
}, 60_000);
