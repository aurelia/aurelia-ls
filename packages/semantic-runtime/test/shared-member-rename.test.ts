import { expect, test } from 'vitest';
import type { SemanticTemplateReferencesResult, SemanticTemplateRenameResult } from '../src/api/contracts.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { routerReviewApp } from './support/router-review-app.js';

const markup = '<p>Quote: ${choice.code}</p>';
const left = 'export interface Offer { code: string; discount: number; }';
const component = `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import type { Offer } from './offer';
import type { Price } from './price';
import template from './app.html';
@customElement({ name: 'price-quote', template }) export class App { choice!: Offer | Price; }
new Aurelia().register(StandardConfiguration).app({ host: document.body, component: App }).start();`;

async function quote(right: string) {
  const fixture = routerReviewApp();
  fixture.save('app.html', markup);
  fixture.save('app.ts', component);
  fixture.save('offer.ts', left);
  fixture.save('price.ts', right);
  fixture.save('log.ts', 'export interface Log { code: string; }');
  const runtime = await createSemanticRuntime({ workspaceRoot: fixture.root });
  const app = await runtime.openApp({ analysisDepth: 'binding-observation', includeAuthoringTemplates: true });
  const cursor = (filePath: string, text: string) => {
    const offset = text.indexOf('code') + 1;
    expect(offset).toBeGreaterThan(0);
    return { filePath, line: 0, character: offset, offset };
  };
  return {
    template: cursor('app.html', markup),
    offer: cursor('offer.ts', left),
    price: () => cursor('price.ts', right),
    log: cursor('log.ts', 'export interface Log { code: string; }'),
    app,
    dispose() { runtime.retireWorkspaceIncarnation(); fixture.dispose(); },
  };
}

test('a common value type is not authority to change one declaration behind a shared member read', async () => {
  const q = await quote('export interface Price { code: string; amount: number; }');
  try {
    expect(q.app.ask({ kind: 'template-cursor-info', cursor: q.template })).toMatchObject({
      result: 'answered', value: { selectedMember: { name: 'code', typeDisplay: 'string' } },
    });
    for (const cursor of [q.template, q.offer, q.price()]) {
      const kind = cursor === q.template ? 'template-rename' : 'template-rename-from-typescript';
      for (const newName of [undefined, 'sku']) {
        expect(q.app.ask({ kind, cursor, newName })).toMatchObject({
          result: 'answered', coverage: 'open',
          value: { status: 'not-available', reason: 'shared-template-targets', edits: [] },
        });
      }
      const references = q.app.ask({ kind: 'template-references', cursor, includeDeclaration: true });
      expect(references).toMatchObject({ result: 'answered', coverage: 'open' });
      const { rows, candidateRows } = references.value as SemanticTemplateReferencesResult;
      const start = markup.indexOf('code');
      expect([...rows, ...candidateRows].map(row => row.source)).toContainEqual(
        expect.objectContaining({ path: 'app.html', start, end: start + 4 }),
      );
      if (cursor === q.template) expect(rows.some(row => row.source?.path === 'app.html')).toBe(true);
    }
    expect(q.app.ask({ kind: 'template-rename-from-typescript', cursor: q.log, newName: 'sku' }))
      .toMatchObject({ value: { reason: 'no-aurelia-references', edits: [] } });
  } finally { q.dispose(); }
}, 60_000);

test.each([
  "export type Price = { amount: number } & Record<'code', string>;",
  'export interface Price { [key: string]: string; }',
])('a branch without a concrete declaration cannot consent to rename: %s', async price => {
  const q = await quote(price);
  try {
    for (const cursor of [q.template, q.offer]) {
      expect(q.app.ask({
        kind: cursor === q.template ? 'template-rename' : 'template-rename-from-typescript', cursor, newName: 'sku',
      })).toMatchObject({ value: { reason: 'shared-template-targets', edits: [] } });
    }
  } finally { q.dispose(); }
}, 60_000);

test('a single TypeScript rename covering the override and its base still moves the template', async () => {
  const price = "import type { Offer } from './offer'; export interface Price extends Offer { code: string; }";
  const q = await quote(price);
  try {
    for (const cursor of [q.template, q.offer, q.price()]) {
      const result = q.app.ask({
        kind: cursor === q.template ? 'template-rename' : 'template-rename-from-typescript', cursor, newName: 'sku',
      }).value as SemanticTemplateRenameResult;
      expect(result.status).toBe('available');
      expect(result.edits).toHaveLength(3);
      for (const [file, text] of [['app.html', markup], ['offer.ts', left], ['price.ts', price]] as const) {
        const start = text.indexOf('code');
        expect(result.edits).toContainEqual(expect.objectContaining({
          oldText: 'code', newText: 'sku', source: expect.objectContaining({ path: file, start, end: start + 4 }),
        }));
      }
    }
  } finally { q.dispose(); }
}, 60_000);
