import path from 'node:path';
import { expect, test } from 'vitest';
import { createSemanticRuntime, type SemanticTemplateRenameResult, type SemanticTemplateReferencesResult } from '../src/index.js';
import { routerReviewApp } from './support/router-review-app.js';
import { SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { DeclarationFrameworkHost } from './framework-package-fixture.js';
import { semanticAppQueryKey } from '../src/api/app-query-identity.js';
import { semanticAppQueryCatalogShape, unsupportedSemanticAppQuerySelectorFields } from '../src/api/app-query-catalog.js';

function setup(members: string, extra = '', inherits = '', uncertain = false, view?: string) {
  const fixture = routerReviewApp();
  const script = `import {Aurelia, StandardConfiguration, customElement} from '@aurelia/runtime-html';
import template from './app.html';
${extra}
@customElement({name:'app-root',template})
export class App ${inherits} { ${members} }
new Aurelia().register(StandardConfiguration).app({component:App,host:document.body}).start();`;
  fixture.save('app.ts', script);
  fixture.save('app.html', view ?? (uncertain
    ? '<button click.trigger:left.stop.prevent="hold()">Hold</button>'
    : '<button click.trigger="hold()">Hold</button>'));
  const run = async () => {
    const runtime = await createSemanticRuntime({
      workspaceRoot: fixture.root, ...(uncertain && { projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new DeclarationFrameworkHost()) }),
    });
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    function cursor(marker: string) {
      expect(script.indexOf(marker)).toBeGreaterThan(-1);
      const offset = script.indexOf(marker) + Math.max(marker.indexOf('hold'), 0) + 1;
      const prefix = script.slice(0, offset).split('\n');
      return { filePath: path.join(fixture.root, 'app.ts'), offset, line: prefix.length - 1, character: prefix.at(-1)!.length };
    }
    const rename = (marker: string, newName?: string, retainDormantListeners?: true) =>
      app.ask({ kind: 'template-rename-from-typescript', cursor: cursor(marker), newName, retainDormantListeners }).value as SemanticTemplateRenameResult;
    const refs = (marker: string) =>
      app.ask({ kind: 'template-references', cursor: cursor(marker) }).value as SemanticTemplateReferencesResult;
    return { rename, refs, script, dispose: () => { runtime.retireWorkspaceIncarnation(); fixture.dispose(); } };
  };
  return run();
}

test('recognize quoted TS usages without claiming unrelated literal text or consuming the delimiters', async () => {
  const { rename, refs, script, dispose } = await setup(
    'hold() {} run() { this["hold"](); this[`hold`](); }',
    "const message = 'hold'; type Handler = App['hold']; class Other { hold(){} run() { this['hold']() } }",
  );
  try {
    for (const marker of ['this["hold"]', 'this[`hold`]', "App['hold']"]) {
      const prepared = rename(marker);
      expect.soft(prepared.status, marker + ': ' + prepared.displayText).toBe('available');
      expect.soft(prepared.activeSource && script.slice(prepared.activeSource.start, prepared.activeSource.end)).toBe('hold');
      const result = rename(marker, 'pause');
      expect.soft(result.status, result.displayText).toBe('available');
      expect.soft(result.edits).toHaveLength(5);
      expect.soft(result.edits.filter(edit => edit.source?.path?.endsWith('app.html'))).toHaveLength(1);
      expect.soft(result.edits.every(edit => edit.oldText === 'hold' && edit.newText === 'pause')).toBe(true);
      expect.soft(refs(marker).rows.some(row => row.source?.path?.endsWith('app.html'))).toBe(true);
    }
    expect(rename("message = 'hold'", 'pause').reason).toBe('no-source-backed-member');
    expect(rename("this['hold']", 'pause').reason).toBe('no-aurelia-references');
  } finally { dispose(); }
}, 90_000);

test.each(['"hold"', '["hold"]'])('a literal declaration %s must not let TS leave a real listener behind', async key => {
  const { rename, dispose } = await setup(key + '() {} run() { this.hold(); }');
  try {
    for (const marker of [key, 'this.hold']) {
      const plan = rename(marker, 'pause');
      expect(plan, plan.displayText).toMatchObject({ status: 'not-available', reason: 'typescript-symbol-unavailable', edits: [] });
    }
  } finally { dispose(); }
}, 90_000);

test.each([
  ['interface Handler { hold(): void }', 'implements Handler', 'hold(): void'],
  ['class Handler { hold() {} }', 'extends Handler', 'Handler { hold()'],
])('do not leave the implementing class template behind from %s', async (owner, inherits, marker) => {
  const { rename, refs, dispose } = await setup('hold() {}', owner, inherits);
  try {
    const plan = rename(marker, 'pause');
    expect(plan.status, plan.displayText).toBe('available');
    expect(plan.edits.map(row => row.oldText)).toEqual(['hold', 'hold', 'hold']);
    expect(plan.edits.some(row => row.source?.path?.endsWith('app.html'))).toBe(true);
    expect(refs(marker).rows.some(row => row.source?.path?.endsWith('app.html'))).toBe(true);
  } finally { dispose(); }
}, 90_000);

test('an editor can keep the provider for a possible destination on any implementing receiver', async () => {
  const { rename, dispose } = await setup(
    'price = 42;', 'interface Quote { price: number } class Ticket { price = 7; }', 'implements Quote', false,
    "<span>${$this['discount'] ?? 0}</span>",
  );
  try {
    for (const marker of ['price: number', 'price = 42']) {
      expect(rename(marker, 'discount')).toMatchObject({ reason: 'name-conflict', edits: [] });
      expect(rename(marker, 'priceTag').reason).toBe('no-aurelia-references');
      expect(rename(marker, undefined, true)).toMatchObject({ status: 'available', templateReferenceCount: 0 });
      expect(rename(marker, 'discount', true)).toMatchObject({ reason: 'name-conflict', edits: [] });
      const safe = rename(marker, 'priceTag', true);
      expect(safe.edits.map(edit => edit.newText)).toEqual(['priceTag', 'priceTag']);
      expect(safe.edits.every(edit => edit.source?.path?.endsWith('app.ts'))).toBe(true);
    }
    expect(rename('price = 7', undefined, true).reason).toBe('no-aurelia-references');
    expect(rename('price = 7', 'discount', true).reason).toBe('no-aurelia-references');
  } finally { dispose(); }
}, 60_000);

test('reject an escaped selection that TypeScript would silently omit from its own rename', async () => {
  const { rename, dispose } = await setup(String.raw`hold() {} run() { this["h\u006fld"](); }`);
  try {
    expect(rename(String.raw`h\u006fld`, 'pause')).toMatchObject({
      status: 'not-available', reason: 'typescript-rename-not-allowed', edits: [],
    });
  } finally { dispose(); }
}, 90_000);

test('a disputed listener veto reaches quoted usages and declarations in the same TS family, not a namesake', async () => {
  const { rename, dispose } = await setup(
    'hold() {} run() { this["hold"](); }',
    "interface Handler { hold(): void } class Other { hold(){} run() { this['hold']() } }", 'implements Handler', true,
  );
  try {
    for (const marker of ['this["hold"]', 'hold(): void', 'hold() {}']) {
      expect.soft(rename(marker, 'pause'), marker).toMatchObject({
        status: 'not-available', reason: 'unresolved-candidates', editBlocker: 'listener-target-unverified', edits: [],
      });
    }
    expect(rename("this['hold']", 'pause').reason).toBe('no-aurelia-references');
  } finally { dispose(); }
}, 90_000);

test('a new spelling cannot capture a disputed listener through an implementing owner', async () => {
  const { rename, dispose } = await setup(
    'spare() {}', 'interface Handler { spare(): void }', 'implements Handler', true,
  );
  try {
    for (const marker of ['spare(): void', 'spare() {}']) {
      expect.soft(rename(marker, 'hold'), marker).toMatchObject({
        status: 'not-available', reason: 'unresolved-candidates', editBlocker: 'listener-target-unverified', edits: [],
      });
      expect(rename(marker, 'pause').reason).toBe('no-aurelia-references');
    }
  } finally { dispose(); }
}, 90_000);

test('only an editor asking to keep a conditional receiver gets a current TS plan, never hypothetical HTML edits', async () => {
  const { rename, dispose } = await setup('spare() {}', 'class Other { own(){} }', '', true);
  try {
    for (const retain of [undefined, true, undefined, true] as const) {
      const current = rename('spare()', 'backup', retain);
      if (retain) {
        expect(rename('spare()', undefined, retain)).toMatchObject({
          status: 'available', templateReferenceCount: 0, edits: [],
        });
        expect(current).toMatchObject({
          status: 'available', templateReferenceCount: 0, candidateRows: [],
          edits: [{ oldText: 'spare', newText: 'backup', source: { path: expect.stringContaining('app.ts') } }],
        });
      } else {
        expect(current.reason).toBe('no-aurelia-references');
      }
      expect(rename('own()', 'backup', retain).reason).toBe('no-aurelia-references');
      expect(rename('spare()', 'hold', retain)).toMatchObject({
        status: 'not-available', editBlocker: 'listener-target-unverified', edits: [],
      });
    }
  } finally { dispose(); }
}, 90_000);

test('only TS-initiated conditional rename changes query identity', () => {
  const ordinary = { kind: 'template-rename-from-typescript' as const, newName: 'pause' };
  const retained = { ...ordinary, retainDormantListeners: true as const };
  expect(semanticAppQueryCatalogShape(retained)).toEqual(retained);
  expect(semanticAppQueryKey(ordinary)).not.toEqual(semanticAppQueryKey(retained));
  const wrongOrigin = { ...retained, kind: 'template-rename' as const };
  expect(unsupportedSemanticAppQuerySelectorFields(wrongOrigin)).toEqual(['retainDormantListeners']);
  expect(semanticAppQueryCatalogShape(wrongOrigin)).not.toHaveProperty('retainDormantListeners');
});
