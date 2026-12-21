import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import type { SemanticTemplateRenameResult } from '../src/api/contracts.js';
import { linkedRouterReviewApp } from './support/router-review-app.js';

const page = `import {resolve} from '@aurelia/kernel';
import {route, RouterConfiguration, IRouteContext} from '@aurelia/router';
import {Aurelia, StandardConfiguration, customElement} from '@aurelia/runtime-html';
import template from './card.html';
interface Incoming { itemId: string }
interface Ordinary { itemId: string }
interface Child { params: { itemId: string } }
@customElement({name:'delivery-card', template})
class Card {
  routeParams = resolve(IRouteContext).getRouteParameters<{ itemId: string }>();
  helper = resolve(IRouteContext).getRouteParameters<{ 'queryKey': string }>({includeQueryParams:true});
  ordinary: Ordinary = {itemId:'user'};
  displayed = '';
  loading(params: Incoming, child: Child) {
    this.displayed = params.itemId + child.params.itemId;
  }
}
@route({routes:[{id:'item',path:'items/:itemId',component:Card}]})
@customElement({name:'delivery-desk',template:'<au-viewport></au-viewport>'})
class App {}
new Aurelia().register(StandardConfiguration,RouterConfiguration).app({host:document.body, component:App}).start();`;
const markup = '<h2>${routeParams.itemId}</h2><p title.bind="routeParams.itemId">${ordinary.itemId}</p><p>${helper.queryKey}</p>';

function point(text: string, marker: string, key: string) {
  const offset = text.indexOf(marker) + marker.lastIndexOf(key) + 1;
  expect(text.indexOf(marker), marker).toBeGreaterThanOrEqual(0);
  expect(marker.lastIndexOf(key)).toBeGreaterThanOrEqual(0);
  const lines = text.slice(0, offset).split('\n');
  return { filePath: text === page ? 'app.ts' : 'card.html', line: lines.length - 1, character: lines.at(-1)!.length, offset };
}

test('type-only key edits cannot rename runtime route inputs; keep references and local members', async () => {
  const app = linkedRouterReviewApp();
  app.save('app.ts', page);
  app.save('card.html', markup);
  const runtime = await createSemanticRuntime({workspaceRoot: app.root});
  try {
    const current = await runtime.openApp({analysisDepth:'binding-observation'});
    const rename = (cursor: ReturnType<typeof point>, newName?: string) => current.ask({
      kind: cursor.filePath === 'app.ts' ? 'template-rename-from-typescript' : 'template-rename',
      cursor, newName,
    }).value as SemanticTemplateRenameResult;
    for (const [file, marker, key] of [
      [markup, 'routeParams.itemId', 'itemId'], [markup, 'title.bind="routeParams.itemId"', 'itemId'],
      [page, 'getRouteParameters<{ itemId: string }>', 'itemId'],
      [markup, 'helper.queryKey', 'queryKey'], [page, "'queryKey'", 'queryKey'],
      [page, 'interface Incoming { itemId:', 'itemId'], [page, 'params.itemId +', 'itemId'],
      [page, 'interface Child { params: { itemId:', 'itemId'], [page, 'child.params.itemId', 'itemId'],
    ] as const) {
      const cursor = point(file, marker, key);
      for (const next of [undefined, 'receiptCode']) {
        const plan = rename(cursor, next);
        expect(plan, marker).toMatchObject({
          status:'not-available', reason:'route-parameter-key', editBlocker:'route-parameter-key', edits:[],
        });
        expect(plan.displayText).toContain(key);
      }
    }
    const refs = current.ask({
      kind:'template-references', cursor: point(markup,'routeParams.itemId','itemId'), includeDeclaration:true,
    });
    expect(refs.value).toMatchObject({ editBlocker:'route-parameter-key', rows: expect.arrayContaining([
      expect.objectContaining({ source: expect.objectContaining({ start: markup.indexOf('itemId') }) }),
      expect.objectContaining({ source: expect.objectContaining({ start: markup.lastIndexOf('routeParams.itemId') + 'routeParams.'.length }) }),
    ]) });
    for (const [file, marker, key] of [
      [markup, 'routeParams.itemId', 'routeParams'], [markup, 'ordinary.itemId', 'itemId'],
      [page, 'interface Ordinary { itemId:', 'itemId'],
    ] as const) {
      const plan = rename(point(file, marker, key), 'receiptCode');
      expect(plan, marker).toMatchObject({status: 'available'});
      expect(plan.edits.length).toBeGreaterThan(0);
    }
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 90_000);
