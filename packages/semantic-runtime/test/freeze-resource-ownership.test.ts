import { expect, test } from 'vitest';
import path from 'node:path';
import { createSemanticRuntime, type SemanticApp } from '../src/api/runtime.js';
import type { SemanticResourceIssuesResult, SemanticTemplateCursorInfoResult, SemanticTemplateRenameResult } from '../src/api/contracts.js';
import { assessFrameworkMigration } from '../src/api/migration-assessment.js';
import { semanticRuntimeAnalysisReceiptFor as receipt } from '../src/api/analysis-receipt.js';
import { FREEZE_PROFILE } from '../src/framework/versions.js';
import { linkedRouterReviewApp } from './support/router-review-app.js';

const freeze = FREEZE_PROFILE;
const config = (frameworkProfile: string) => JSON.stringify({ version: 2, frameworkProfile });
const imports = `import { Aurelia, StandardConfiguration, customElement as element, customAttribute,
  bindable as input, children as kids, slotted as slot, CustomElement } from '@aurelia/runtime-html';
import template from './app.html';`;
const base = "class Quote { @input price = 3; currency='EUR'; }";
const exchange = "@element('cash-box') class Exchange extends Quote { @input currency='MYR'; }";
const order = "@element({name:'ticket-order',template:'${currency}'}) class Order extends Quote { @input item=''; }";
const panel = (dependencies: string) => `@element({name:'demo-panel',template,dependencies:[${dependencies}]}) class Panel {}
new Aurelia().register(StandardConfiguration).app({host:document.body, component:Panel}).start();`;
const currency = { filePath: 'app.html', offset: 16, line: 0, character: 16 };
const selected = (app: SemanticApp) => (app.ask({kind: 'template-cursor-info', cursor: currency})
  .value as SemanticTemplateCursorInfoResult).displayText;
const fields = (app: SemanticApp, owner: string) => {
  const d = app.emission.resources.readDefinitions().find(d => 'name' in d && d.name === owner);
  if (!d || !('bindables' in d)) throw Error('Missing ' + owner);
  return d.bindables.map(row => [row.name, row.attribute]);
};

test('a later sibling can receive an input through shared RC metadata, not on the freeze', async () => {
  const { root, save, dispose } = linkedRouterReviewApp();
  const model = (early: boolean) => [imports, base, ...(early ? [exchange, order] : [order, exchange]), panel('Order')].join('\n');
  save('app.ts', model(true));
  save('app.html', '<ticket-order currency.bind="code"></ticket-order>');
  save('aurelia.project.json', config('installed'));
  const runtime = await createSemanticRuntime({workspaceRoot: root, projectDiscovery: 'single-root'});
  const open = () => runtime.openApp({analysisDepth:'binding-observation'});
  const projectKey = runtime.workspace.projects[0]!.projectKey;
  const clean = [['price', 'price'], ['item', 'item']];
  try {
    const active = await open();
    const review = runtime.frameworkReport({projectKey, compareTo: freeze});
    const rows = assessFrameworkMigration(review).rows.filter(row => row.rule === 'bindable-inheritance' && row.source);
    expect(rows.some(row => row.status === 'changed' && row.source?.start === model(true).indexOf('@input currency'))).toBe(true);
    expect(fields(active,'ticket-order')).toEqual([clean[0], ['currency','currency'], clean[1]]);
    expect(selected(active)).toContain('Selected bindable: currency');
    expect(active.isCurrent()).toBe(true);
    save('app.ts', model(false));
    expect(receipt(review)?.isCurrent()).toBe(false);
    expect(fields(await open(),'ticket-order')).toEqual(clean);
    expect(selected(await open())).not.toContain('Selected bindable: currency');
    save('app.ts', model(true));
    save('aurelia.project.json', config(freeze));
    expect(fields(await open(),'ticket-order')).toEqual(clean);
    expect(fields(await open(),'cash-box')).toEqual([['price','price'],['currency','currency']]);
    const same = runtime.frameworkReport({projectKey, compareTo:freeze});
    expect(same.value.changes).toEqual([]);
    expect(same.value.unchanged.some(row => row.rule === 'bindable-inheritance')).toBe(true);
    for (const compareTo of ['2.0.0-rc.0', '2.0.0-rc.1', '2.0.0-rc.2'] as const) {
      expect(runtime.frameworkReport({projectKey, compareTo}).value.changes.some(row => row.rule === 'bindable-inheritance')).toBe(true);
    }
    save('aurelia.project.json', config('installed'));
    expect(runtime.frameworkReport({projectKey, compareTo:freeze}).value.changes).toEqual(review.value.changes);
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 120_000);

test.each(['imperative', 'intermediate'] as const)('follow %s writes to a later RC sibling, but not across reordering or isolated metadata', async kind => {
  const { root, save, dispose } = linkedRouterReviewApp();
  const ancestor = 'class Quote { @input price = 3; }';
  const early = kind === 'imperative' ? `class Cash extends Quote { currency='MYR'; }
    CustomElement.define({ name:'cash-box',bindables:['currency'] }, Cash);`
    : `class Cash extends Middle { @input currency='MYR'; }`;
  const later = order.replace('extends Quote', kind === 'imperative' ? 'extends Quote' : 'extends Middle')
    .replace('@input item', "currency='EUR'; @input item");
  const source = (first:boolean) => [imports,ancestor,'class Middle extends Quote {}',
    ...first ? [early,later] : [later,early], panel('Order')].join('\n');
  save('app.ts', source(true));
  save('app.html', '<ticket-order currency.bind="code" item.bind="code"></ticket-order>');
  save('aurelia.project.json', config('installed'));
  const runtime = await createSemanticRuntime({workspaceRoot: root, projectDiscovery: 'single-root'});
  const open = () => runtime.openApp({analysisDepth:'binding-observation',includeAuthoringTemplates:true});
  const rename = (app: SemanticApp, marker: string, text = source(true)) => {
    const offset = text.indexOf(marker)+2;
    return app.ask({kind:'template-rename-from-typescript',newName:'money',
      cursor:{filePath:'app.ts',offset,line:0,character:offset}}).value as SemanticTemplateRenameResult;
  };
  try {
    const active = await open();
    expect(fields(active,'ticket-order')).toContainEqual(['currency','currency']);
    expect(selected(active)).toContain('Selected bindable: currency');
    for (const token of ["currency='MYR'", "currency='EUR'"]) {
      const r = rename(active,token);
      expect(r,r.displayText).toMatchObject({reason:'unresolved-candidates',edits:[]});
      expect(r.displayText).toMatch(/shared/i);
    }
    const safe = active.ask({kind:'template-rename',cursor:{...currency,offset:36,character:36},newName:'title'}).value;
    expect(safe).toMatchObject({status:'available'});
    save('app.ts',source(false));
    const reordered = await open();
    expect(active.isCurrent()).toBe(false);
    expect(fields(reordered,'ticket-order')).not.toContainEqual(['currency','currency']);
    save('app.ts',source(true));
    save('aurelia.project.json',config(freeze));
    const isolated = await open();
    expect(fields(isolated,'ticket-order')).not.toContainEqual(['currency','currency']);
    expect(rename(isolated,"currency='EUR'").status).toBe('available');
    save('aurelia.project.json',config('installed'));
    expect(rename(await open(),"currency='EUR'").reason).toBe('unresolved-candidates');
    if (kind === 'imperative') {
      const dynamic = source(true).replace("currency='EUR';", '');
      save('app.ts', dynamic);
      expect(rename(await open(),"currency='MYR'",dynamic).reason).toBe('unresolved-candidates');
    }
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 120_000);

test.each(['sibling', 'base'] as const)('a shared %s key cannot be moved for an independent member family', async kind => {
  const { root, save, dispose } = linkedRouterReviewApp();
  const content = [
    imports, kind === 'sibling' ? "class Quote { @input price = 3; }"
      : "@element({name:'x-base',bindables:['currency']}) class Quote {}",
    `@element('cash-box') class Exchange extends Quote {
      ${kind === 'sibling' ? '@input ' : ''}currency='MYR'; read() { return this.currency; }
    }`,
    order.replace("@input item='';", "currency='EUR'; @input item='';"),
    panel('Order'),
  ].join('\n');
  save('app.ts', content);
  save('app.html', '<ticket-order currency.bind="code" item.bind="code"></ticket-order>');
  save('aurelia.project.json', config(kind === 'sibling' ? 'installed' : freeze));
  const runtime = await createSemanticRuntime({workspaceRoot: root, projectDiscovery: 'single-root'});
  try {
    const app = await runtime.openApp({analysisDepth:'binding-observation'});
    const stop = { status: 'not-available', reason: 'unresolved-candidates', edits: [] };
    const plan = app.ask({kind:'template-rename', cursor:currency, newName:'money'}).value as SemanticTemplateRenameResult;
    expect(plan,plan.displayText).toMatchObject(stop);
    expect(plan.displayText).toMatch(/shared/i);
    for (const token of ["currency='MYR'", "currency='EUR'"]) {
      const offset = content.indexOf(token) + 2;
      const cursor = { filePath: 'app.ts', offset, line: 0, character: offset };
      const script = app.ask({ kind:'template-rename-from-typescript', cursor, newName:'money' }).value as SemanticTemplateRenameResult;
      expect(script,script.displayText).toMatchObject(stop);
    }
    const safe = app.ask({kind:'template-rename',cursor:{...currency,offset:36,character:36},newName:'title'}).value;
    expect(safe).toMatchObject({status:'available'});
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

test('declared component and attribute inputs cross modules; a nearer static list replaces defaults', async () => {
  const { root, save, dispose } = linkedRouterReviewApp();
  const shared = `import {customElement, customAttribute} from '@aurelia/runtime-html';
    const publicName='amount';
    @customElement({name:'base-input',bindables:{price:{attribute:publicName}}})
    export class Base { static bindables=['currency']; price=1; }
    export class Middle extends Base {}
    @customAttribute({name:'base-mark',bindables:['color']}) export class Mark {}`;
  save('base.ts', shared);
  save('app.ts', [imports, "import {Middle, Mark} from './base';",
    "@element('price-card') class Card extends Middle { static bindables=['local']; }",
    "@customAttribute('price-mark') class Badge extends Mark { @input extra=1; }",
    "class Raw {} CustomElement.define({ name:'x-origin', bindables:['code'] }, Raw);",
    "@element('code-cell') class Cell extends Raw {}",
    panel('Card,Badge,Cell')].join('\n'));
  save('app.html', '<price-card amount.bind="count" price-mark></price-card>');
  save('aurelia.project.json', config(freeze));
  const runtime = await createSemanticRuntime({workspaceRoot: root, projectDiscovery:'single-root'});
  try {
    const first = await runtime.openApp();
    expect(fields(first,'price-card')).toEqual([['price','amount'],['local','local']]);
    expect(fields(first,'price-mark')).toEqual([['color','color'],['extra','extra']]);
    expect(fields(first,'code-cell')).toEqual([['code','code']]);
    save('base.ts', shared.replace('amount','total'));
    expect(first.isCurrent()).toBe(false);
    expect(fields(await runtime.openApp(),'price-card')[0]).toEqual(['price','total']);
    save('base.ts', shared);
    save('aurelia.project.json',config('installed'));
    expect(fields(await runtime.openApp(),'price-card')[0]).toEqual(['price','amount']);
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 90_000);

test('an inherited content field can switch observer kind; selectors do not identify the field', async () => {
  const { root, save, dispose } = linkedRouterReviewApp();
  const shared = `import { children } from '@aurelia/runtime-html';
    export class Toolbar { @children('i') actions; @children('i') pinned; }`;
  save('base.ts',shared);
  const script = [imports, "import { Toolbar } from './base';",
    "@element('x-next') class Next extends Toolbar { @slot('i') actions; @kids('i') extra; }",
    "@element('x-other') class Other extends Toolbar {}",
    "function children(...args: unknown[]) { return () => {}; }",
    "@element('x-fake') class Fake { @children('not real') actions; }",
    panel('Next, Other, Fake')].join('\n');
  save('app.ts',script);
  save('app.html', '<x-next/><x-other/>');
  save('aurelia.project.json',config(freeze));
  const runtime = await createSemanticRuntime({workspaceRoot:root, projectDiscovery:'single-root'});
  const hooks = (app: SemanticApp, owner: string) => {
    const d = app.emission.resources.readDefinitions().find(d => 'name' in d && d.name === owner)!;
    return 'dependencies' in d ? d.dependencies.filter(row => row.registryKind).map(row => [row.keyName,row.localName]) : [];
  };
  const child = (field: string) => ['ChildrenLifecycleHooks',field];
  try {
    const active = await runtime.openApp();
    expect(hooks(active,'x-fake')).toEqual([]);
    expect(hooks(active,'x-next')).toEqual([['SlottedLifecycleHooks','actions'],child('pinned'),child('extra')]);
    expect(hooks(active,'x-other')).toEqual([child('actions'),child('pinned')]);
    const review = runtime.frameworkReport({projectKey:active.project.projectKey,compareTo:'2.0.0-rc.2'});
    const changed = review.value.changes.filter(x=>x.rule==='content-observer-inheritance');
    expect(changed.some(x => x.filePath===path.join(root,'app.ts') && x.start===script.indexOf('@slot'))).toBe(true);
    save('app.ts',script.replace("@slot('i') actions","@slot('i') choices"));
    expect(receipt(review)?.isCurrent()).toBe(false);
    expect(hooks(await runtime.openApp(),'x-next')).toEqual([child('actions'),child('pinned'),['SlottedLifecycleHooks','choices'],child('extra')]);
    save('app.ts',script);
    save('aurelia.project.json', config('installed'));
    const installed = await runtime.openApp();
    const sharedHooks = [child('actions'),child('pinned'),['SlottedLifecycleHooks','actions'],child('extra')];
    expect(hooks(installed,'x-next')).toEqual(sharedHooks);
    expect(hooks(installed,'x-other')).toEqual(sharedHooks);
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
},90_000);

test('a same-type compiler copy is not a new declaration, and a real annotation retains the declared alias', async () => {
  const { root, save, dispose } = linkedRouterReviewApp();
  const script = [imports,
    "import { CustomAttribute as Attr } from '@aurelia/runtime-html';",
    "class Price { price = 3; }",
    "Attr.annotate(Price, 'bindables', { price: {attribute: 'unit-cost', callback: 'paid', mode:'twoWay'} });",
    "@customAttribute('cost') class Cost extends Price { @input marker = 1; }",
    "class Raw {}",
    "CustomElement.define({ name:'x-base', bindables:['price'] }, Raw);",
    "CustomElement.define({ ...CustomElement.getDefinition(Raw), name:'x-copy', bindables:['extra'] }, Raw);",
    "@element('price-view') class View extends Raw {}",
    "const impostor = { annotate(...args: unknown[]) {} };",
    "class Another {} impostor.annotate(Another, 'bindables', { bad:true });",
    "@element('fake-view') class Fake extends Another {}",
    panel('Cost, View, Fake')].join('\n');
  save('app.ts', script);
  save('app.html', '<price-view cost></price-view>');
  save('aurelia.project.json', config(freeze));
  const runtime = await createSemanticRuntime({workspaceRoot: root, projectDiscovery: 'single-root'});
  try {
    const active = await runtime.openApp();
    expect(fields(active,'price-view')).toEqual([['price','price']]);
    expect(fields(active,'fake-view')).toEqual([]);
    expect(fields(active,'cost')).toEqual([['price','unit-cost'], ['marker','marker']]);
    const changes = runtime.frameworkReport({projectKey:active.project.projectKey, compareTo:'2.0.0-rc.2'}).value.changes;
    expect(changes.filter(x=>x.rule==='bindable-inheritance').map(x=>script.slice(x.start,x.end)))
      .toEqual(expect.arrayContaining([expect.stringContaining('Attr.annotate'), expect.stringContaining('getDefinition')]));
    save('aurelia.project.json', config('installed'));
    expect(fields(await runtime.openApp(),'price-view')).toEqual([['price','price'],['extra','extra']]);
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
},60_000);

test('AUR9989 follows the installed observer to its declaring file, not the overridden or unrelated field', async () => {
  const { root, save, dispose } = linkedRouterReviewApp();
  const original = `import { children as observe } from '@aurelia/runtime-html';
    export class Toolbar { @observe('i span') actions; }`;
  save('base.ts',original);
  save('app.ts',[imports, "import { Toolbar } from './base';",
    "@element('x-next') class Next extends Toolbar { @slot('i') actions; }",
    "function children(...args: unknown[]) { return () => {}; }",
    "@element('x-fake') class Fake { @children('i span') actions; }",
    panel('Next,Fake')].join('\n'));
  save('app.html','<x-next><i></i></x-next>');
  save('aurelia.project.json', config('installed'));
  const runtime = await createSemanticRuntime({workspaceRoot: root, projectDiscovery: 'single-root'});
  const issues = async () => ((await runtime.openApp()).ask({kind:'resource-issues',page:{size:100}})
    .value as SemanticResourceIssuesResult).rows.filter(row => row.frameworkErrorCode === 'AUR9989');
  try {
    const first = await issues();
    expect(first).toHaveLength(1);
    expect(first[0]?.source?.path).toBe('base.ts');
    expect(original.slice(first[0]?.source?.start!,first[0]?.source?.end!)).toContain('i span');
    save('aurelia.project.json', config(freeze));
    expect(await issues()).toEqual([]);
    save('aurelia.project.json', config('installed'));
    save('base.ts',original.replace('i span','i'));
    expect(await issues()).toEqual([]);
    save('base.ts',original);
    expect(await issues()).toMatchObject([{source:{path:'base.ts'}}]);
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
},90_000);
