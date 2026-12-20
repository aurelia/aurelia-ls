import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import {
  createSemanticRuntime, NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority,
  type SemanticTemplateReferencesResult, type SemanticTemplateRenameResult,
} from '../src/index.js';

const root = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-minimal-app');
const view = path.join(root, 'src/app.html');
const script = path.join(root, 'src/app.ts');

test('a resource target cannot retarget an inferred source or turn into an element bindable', async () => {
  const ordinary = '<div order-flag></div><div order-flag.bind="orderFlag"></div>';
  const bare = ordinary.replace('="orderFlag"', '');
  const alias = '<div order-hint></div><div order-hint.bind></div>';
  const panel = '<panel-card order-flag.bind="orderFlag"></panel-card>';
  const f = await fixture(ordinary, 'orderFlag = true; orderHint = true; shipFlag = false;',
    `import {customAttribute,bindable} from 'aurelia';
@customAttribute({name:'order-flag',aliases:['order-hint']}) class Flag { @bindable value = false; }
@customElement({name:'panel-card',template:'Panel'}) class Panel { @bindable enabled = false; @bindable({attribute:'public-state'}) state = false; }`);
  try {
    await f.change(script,f.model.replace('  template,','  template, dependencies:[Flag,Panel],'));
    for (const html of [bare,bare.replace('.bind>', '.bind="">'),bare.replace('.bind>', '.two-way>')]) {
      await f.change(view,html);
      for (const dest of [undefined,'ship-flag']) {
        const r = f.plan(view,'order-flag>',dest);
        expect(r,html+': '+r.displayText).toMatchObject({status:'not-available',edits:[]});
        expect(r.displayText).toMatch(/implicit.*app\.html/i);
      }
    }
    await f.change(view,ordinary+alias);
    const safe = f.plan(view,'order-flag>','ship-flag');
    expect(safe,safe.displayText).toMatchObject({status:'available'});
    expect(safe.edits.map(e=>e.oldText)).toEqual(['order-flag','order-flag','order-flag']);
    expect(f.plan(view,'order-hint>','ship-flag')).toMatchObject({status:'not-available',edits:[]});
    expect(f.plan(view,'order-flag>','enabled').edits).toHaveLength(3);
    await f.change(view,ordinary+panel);
    for (const dest of ['enabled','public-state']) {
      const r = f.plan(view,'order-flag>',dest);
      expect(r,r.displayText).toMatchObject({reason:'name-conflict',edits:[]});
      expect(r.displayText).toMatch(/bindable/i);
    }
    expect(f.plan(view,'order-flag>','state').edits).toHaveLength(4);
    expect(f.plan(view,'panel-card','let')).toMatchObject({reason:'name-conflict',edits:[]});
    expect(f.plan(view,'panel-card','letter-card').edits).toHaveLength(3);
    await f.change(view,ordinary);
    expect(f.plan(view,'order-flag>','enabled').edits).toHaveLength(3);
  } finally { f.dispose(); }
}, 90_000);

test('a folded key still pressures rename through recovery and a disputed dotted listener', async () => {
  const expression = "record($this['amo'+'unt'])";
  const markup = (command:string, value:string) => '<button '+command+'="'+value+'"></button><p>${amount} ${other}</p>';
  const good = markup('click.trigger','record(amount)');
  const f = await fixture(good, 'amount = 42; other = 88; record(n:number) {}');
  try {
    expect(f.plan(script,'amount =','price').edits).toHaveLength(3);
    const broken = markup('click.trigger',expression.slice(0,-1));
    await f.change(view,broken);
    for (const [file,marker] of [[script,'amount ='],[view,'amount}']] as const) {
      const plan = f.plan(file,marker,'price');
      expect(plan,plan.displayText).toMatchObject({reason:'unresolved-candidates',edits:[]});
      expect(plan.candidateRows.map(row=>row.source?.start)).toEqual([broken.indexOf("'amo'")]);
    }
    expect(f.plan(script,'other =','spare').edits).toHaveLength(2);
    await f.change(view,good);
    expect(f.plan(script,'amount =','price').edits).toHaveLength(3);
    await f.change(path.join(root,'src/main.ts'),`
      import {Aurelia, StandardConfiguration} from '@aurelia/runtime-html';
      import {BindingCommand, TriggerBindingCommand} from '@aurelia/template-compiler';
      import {App} from './app';
      const Stop=BindingCommand.define({name:'other',aliases:['stop']},class extends TriggerBindingCommand{});
      new Aurelia().register(StandardConfiguration, Stop).app({ host: document.body, component: App }).start();`);
    for (const key of ["'amo'+'unt'", "`amo${'unt'}`"]) {
      const listener = markup('click.trigger:left.stop','record($this['+key+'])');
      await f.change(view,listener);
      for (const [file,marker] of [[script,'amount ='],[view,'amount}'],[view,key]] as const) {
        const plan = f.plan(file,marker,'price');
        expect(plan,key+' '+marker+': '+plan.displayText).toMatchObject({reason:'unresolved-candidates',editBlocker:'listener-target-unverified',edits:[]});
      }
      expect(f.plan(script,'other =','spare').edits).toHaveLength(2);
    }
    await f.change(view,markup('click.trigger:left.stop',"record($this['pri'+'ce'])"));
    expect(f.plan(script,'amount =','price')).toMatchObject({reason:'unresolved-candidates',edits:[]});
    expect(f.plan(script,'amount =','total').edits).toHaveLength(2);
  } finally { f.dispose(); }
}, 90_000);


test('effective children and slotted hooks keep their concrete callback even across inheritance', async () => {
  const viewText = '<i>Child</i><b>${items.length} ${badges.length} ${count}</b>';
  const f = await fixture(viewText, `count = 0;
    @slot('i') badges: unknown[] = [];
    itemsChanged() { this.count++; } badgesChanged() { this.count++; }
    entriesChanged() {} report() {}`,
    "import {children as kids, slotted as slot} from 'aurelia'; class Base { @kids('i') items: unknown[] = []; }");
  try {
    const inherited = f.model.replace('class App {','class App extends Base {');
    await f.change(script,inherited);
    for (const [field,kind] of [['items','children'],['badges','slotted']] as const) {
      for (const [file,marker] of [[script,field+':'],[view,field+'.length'],[script,field+'Changed()']] as const) {
        for (const dest of [undefined, 'newItems']) {
          const r = f.plan(file,marker,dest);
          expect(r, marker + ': ' + r.displayText).toMatchObject({reason:'name-conflict',edits:[]});
          expect(r.displayText).toContain('@'+kind);
        }
      }
    }
    expect(f.plan(script,'count =','tally').edits).toHaveLength(4);
    const explicit = inherited.replace("@kids('i')","@kids({query:'i',callback:'report'})");
    await f.change(script,explicit);
    expect(f.plan(script,'items:', 'newItems').edits.map(e=>e.oldText)).toEqual(['items','items']);
    expect(f.plan(script,'report()', 'newHandler')).toMatchObject({reason:'name-conflict',edits:[]});
    const unobserved = inherited.replace('itemsChanged()', 'earlier()');
    await f.change(script,unobserved);
    expect(f.plan(script,'items:', 'newItems').edits).toHaveLength(2);
    expect(f.plan(script,'items:', 'entries')).toMatchObject({reason:'name-conflict',edits:[]});
    expect(f.plan(script,'report()', 'itemsChanged')).toMatchObject({reason:'name-conflict',edits:[]});
    await f.change(script,inherited);
    expect(f.plan(script,'items:', 'newItems').edits).toEqual([]);
  } finally { f.dispose(); }
}, 90_000);


test('checker-linked escaped reads and finite key aliases cannot disappear behind a complete TypeScript family', async () => {
  const fields = String.raw`count = 3; amount = 5; price = 7; total = 11;
    read() { const key = "price"; return this.co\u0075nt + this["am\u006funt"] + this[key] + this["total"]; }`;
  const f = await fixture('<p>${count} ${amount} ${price} ${total}</p>', fields,
    String.raw`class Peer { total = 0; read() { const key = "total"; return this.to\u0074al + this[key]; } }`);
  try {
    for (const [member,use,spelling] of [
      ['count', String.raw`co\u0075nt`, String.raw`co\u0075nt`],
      ['amount', String.raw`am\u006funt`, String.raw`am\u006funt`],
      ['price','key]', 'key'],
    ] as const) {
      const expected = f.model.lastIndexOf(use);
      const refs = f.refs(view,member+'}');
      expect(refs.rows.map(r=>[r.source?.start,r.source?.end]),member).toContainEqual([expected,expected+spelling.length]);
      expect(refs.coverage).toBe('open');
      expect(refs.rows.filter(r=>r.source?.path==='src/app.ts')).toHaveLength(2);
      for (const [file,marker] of [[script,member+' ='],[view,member+'}'],...(member === 'price' ? [] : [[script,use]] as const)] as const) {
        const plan = f.plan(file,marker,'next');
        expect(plan,marker+': '+plan.displayText).toMatchObject({status:'not-available',edits:[]});
      }
    }
    const plan = f.plan(script,'total = 11','next');
    expect(plan,plan.displayText).toMatchObject({status:'available'});
    expect(plan.edits.map(e=>e.oldText)).toEqual(['total','total','total']);
    await f.change(script,f.model.replace('this[key] +','this["price"] +'));
    expect(f.plan(script,'price =','itemPrice').edits).toHaveLength(3);
    await f.change(script,f.model);
    expect(f.plan(script,'price =','itemPrice').edits).toEqual([]);
  } finally { f.dispose(); }
}, 90_000);


test('closed expression keys remain whole member references, never replacement fragments', async () => {
  const keys = ["'label' + 'Text'", '`labelText`', "`label${'Text'}`", "('label' + ('Te' + 'xt'))", "'labelText'"];
  const viewFor = (key:string) => '<p>${labelText} ${$this['+key+']} ${other}</p>';
  const f = await fixture(viewFor(keys[0]!), "labelText = 'Lamp'; other = 'Pen';");
  try {
    for (const key of keys) {
      const current = viewFor(key);
      await f.change(view,current);
      const refs = f.refs(view,'labelText}');
      const uses = refs.rows.filter(r=>r.source?.path==='src/app.html').map(r=>[r.source?.start,r.source?.end]);
      expect(uses,key).toEqual([[current.indexOf('labelText'),current.indexOf('labelText')+9],[current.indexOf(key),current.indexOf(key)+key.length]]);
      for (const [file,marker] of [[script,'labelText ='],[view,'labelText}']] as const) {
        const plan = f.plan(file,marker,'heading');
        expect(plan,key+': '+plan.displayText).toMatchObject({status:'not-available',edits:[]});
      }
      expect(f.plan(script,'other =','note').edits).toHaveLength(2);
    }
    await f.change(view,'<p>${labelText} ${$this.labelText}</p>');
    expect(f.plan(script,'labelText =','heading').edits).toHaveLength(3);
  } finally { f.dispose(); }
}, 90_000);


test('repeat shorthand cannot move its row key, but an explicit local can move independently', async () => {
  const markup = '<p repeat.for="{part, cost: local} of rows">${part} ${local}</p>';
  const f = await fixture(markup, "rows = [{part:'Pen',cost:3},{part:'Book',cost:8}];");
  try {
    for (const origin of ['part, cost','part}']) {
      const r = f.plan(view, origin, 'sku');
      expect(r,r.displayText).toMatchObject({reason:'source-not-editable',edits:[]});
      expect(r.displayText).toMatch(/repeat.*key/i);
    }
    const safe = f.plan(view,'local} of','price');
    expect(safe,safe.displayText).toMatchObject({status:'available'});
    expect(safe.edits.map(e=>e.source?.start)).toEqual([markup.indexOf('local'),markup.lastIndexOf('local')]);
    const alias = markup.replace('{part,', '{part: part,');
    await f.change(view,alias);
    const plan = f.plan(view,'part}', 'sku');
    expect(plan,plan.displayText).toMatchObject({status:'available'});
    expect(plan.edits.map(e=>e.source?.start)).toEqual([alias.indexOf('part,'),alias.lastIndexOf('part')]);
    expect(f.plan(view,'part}', 'local').edits).toHaveLength(0);
  } finally { f.dispose(); }
}, 90_000);

test('script-only fallback stops on row sources and typed payload keys, not similarly named data', async () => {
  const html = '<p repeat.for="{part} of rows">${part}</p><p repeat.for="{part: local} of rows">${local}</p>'
    + '<button click.trigger="send({ticket})"></button><button click.trigger="send({ticket: other})"></button>';
  const f = await fixture(html, `rows = [{part:'Pen'},{part:'Book'}]; ticket = 2; other = 3;
    send(data: { ticket: number }) { return data.ticket; }
    unrelated = {part: 'spare'}; ignore(data: { ticket: string }) { return data.ticket; }`);
  try {
    for (const [marker,key] of [["part:'Pen'",'part'],["part:'Book'",'part'],['ticket: number','ticket'],['ticket; }','ticket']] as const) {
      for (const newName of [undefined, 'sku']) {
        const r = f.plan(script,marker,newName);
        expect(r, marker + ': ' + r.displayText).toMatchObject({reason:'unresolved-candidates',edits:[]});
        expect(r.displayText).toMatch(/key.*app\.html/i);
        expect(r.candidateRows.map(row=>row.source?.start)).toEqual([html.indexOf('{'+key)+1,html.indexOf('{'+key+':')+1]);
      }
    }
    for (const marker of ["part: 'spare'",'ticket: string']) {
      expect(f.plan(script,marker).reason).toBe('no-aurelia-references');
    }
    await f.change(view,'<p>${ticket}</p>');
    for (const marker of ["part:'Pen'",'ticket: number']) expect(f.plan(script,marker).reason).toBe('no-aurelia-references');
    await f.change(view,html);
    expect(f.plan(script,'ticket: number','newKey').reason).toBe('unresolved-candidates');
  } finally { f.dispose(); }
}, 90_000);


test('a known command selection or custom pattern is not proof of dormant value text', async () => {
  const hidden = '<button click.trigger:left.stop="run($event)"></button>';
  const ordinary = '<button click.trigger="run($event)"></button><button click.trigger="extra()"></button>';
  const f = await fixture(hidden + ordinary, 'run(event:Event) {} extra() {} spare() {}');
  try {
    const main = path.join(root,'src/main.ts');
    const registration = (declaration: string, value: string) => `
      import {Aurelia, StandardConfiguration} from '@aurelia/runtime-html';
      import {BindingCommand, TriggerBindingCommand, attributePattern, AttrSyntax} from '@aurelia/template-compiler';
      import {App} from './app';
      ${declaration}
      new Aurelia().register(StandardConfiguration, ${value}).app({ host: document.body, component: App }).start();`;
    for (const [declaration,value] of [
      ['const Stop=BindingCommand.define({name:"other",aliases:["stop"]},class extends TriggerBindingCommand{});','Stop'],
      ['@attributePattern({pattern:"click.trigger:left.stop",symbols:""}) class P {"click.trigger:left.stop"(name:string,value:string){return new AttrSyntax(name,value,"click","trigger");}}','P'],
    ] as const) {
      await f.change(main, registration(declaration,value));
      for (const [file,marker] of [[script,'run(event'],[view,'run($event)'],[view,'run($event)"></button><button click.trigger="extra']] as const) {
        const r = f.plan(file,marker,'later');
        expect(r, value + ': ' + r.displayText).toMatchObject({reason:'unresolved-candidates',editBlocker:'listener-target-unverified',edits:[]});
      }
      expect(f.plan(script,'extra()','more').edits).toHaveLength(2);
      await f.change(view, hidden.replace('run(', 'retry(') + ordinary);
      expect(f.plan(script,'spare()', 'retry')).toMatchObject({reason:'unresolved-candidates',edits:[]});
      await f.change(view, hidden);
      expect(f.plan(script,'run(event')).toMatchObject({reason:'unresolved-candidates',edits:[]});
      await f.change(view, hidden.replace('run($event)',"'run'") + ordinary);
      expect(f.plan(script,'run(event','later').edits).toHaveLength(2);
      await f.change(view, hidden + ordinary);
    }
  } finally { f.dispose(); }
}, 90_000);


test('closed reads in an unfinished call survive as candidates, not replaceable tokens', async () => {
  const full = '<button click.trigger="save(amount)"></button>\r\n<p>${amount} ${other}</p>';
  const broken = full.replace('amount)', 'amount');
  const f = await fixture(full, 'amount = 42; other = 88; save(n: number) {}');
  try {
    for (let i = 0; i < 2; i++) {
      expect(f.plan(script,'amount =','price').edits).toHaveLength(3);
      await f.change(view, broken);
      for (const [file,marker] of [[script,'amount ='],[view,'amount}'],[view,'amount"'],[script,'save(n:']] as const) {
        for (const name of [undefined,'price']) {
          const r = f.plan(file,marker,name);
          expect(r, marker + ': ' + r.displayText).toMatchObject({status:'not-available',reason:'unresolved-candidates', edits:[]});
          expect(r.displayText).toMatch(/incomplete.*app\.html/i);
          expect(r.candidateRows.map(row=>row.source?.start)).toEqual([full.indexOf(marker.slice(0,4))]);
        }
      }
      const refs = f.refs(view,'amount}');
      expect(refs.coverage).toBe('open');
      expect(refs.candidateRows.map(row=>row.source?.start)).toEqual([full.indexOf('amount')]);
      expect(f.plan(script,'other =','spare').edits).toHaveLength(2);
      await f.change(view, full);
    }
    await f.change(view, broken.replace('save(amount', 'save(row.amount').replace('<button','<button repeat.for="row of [{amount:1}]"'));
    expect(f.plan(script,'amount =','price').edits).toHaveLength(2);
    await f.change(view, broken.replace('<button','<button repeat.for="amount of [1,2]"'));
    expect(f.plan(script,'amount =','price').edits).toHaveLength(2);
  } finally { f.dispose(); }
}, 90_000);


async function fixture(markup: string, fields: string, declarations = '') {
  const model = readFileSync(script, 'utf8').replace("message = 'Hello semantic runtime';", () => fields)
    .replace('@customElement({', () => declarations + '\n@customElement({');
  const files = new Map([[view, markup], [script, model]]);
  const runtime = await createSemanticRuntime({
    workspaceRoot: root, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost({
      readFile: file => files.get(path.resolve(file)), fileExists: file => files.has(path.resolve(file)) || undefined,
    })),
  });
  const open = () => runtime.openApp({ analysisDepth: 'binding-observation', includeAuthoringTemplates: true });
  let app = await open();
  function cursor(filePath: string, marker: string) {
    const text = files.get(filePath)!;
    const start = text.indexOf(marker);
    if (start < 0) throw new Error('Missing ' + marker);
    const offset = start + 1;
    const prefix = text.slice(0, offset).split('\n');
    return { filePath, line: prefix.length - 1, character: prefix.at(-1)!.length, offset };
  }
  return {
    model,
    async change(file: string, text: string) { files.set(file, text); app = await open(); },
    refs(file: string, marker: string) {
      const result = app.ask({ kind: 'template-references', cursor: cursor(file, marker), includeDeclaration: true, page: { size: 100 } });
      return { coverage: result.coverage, ...result.value as SemanticTemplateReferencesResult };
    },
    plan(file: string, marker: string, newName?: string, detail: 'compact' | 'handles' = 'compact') {
      const result = app.ask({ kind: file === script ? 'template-rename-from-typescript' : 'template-rename',
        cursor: cursor(file, marker), newName, detail });
      return result.value as SemanticTemplateRenameResult;
    },
    dispose() { runtime.retireWorkspaceIncarnation(); },
  };
}

function expectEdits(plan: SemanticTemplateRenameResult, inputs: readonly [string, string, string, string][]) {
  expect(plan, plan.displayText).toMatchObject({ status: 'available', reason: null, candidateRows: [] });
  expect(plan.edits.map(e => [e.source?.path, e.source?.start, e.source?.end, e.oldText, e.newText])).toEqual(
    inputs.map(([file, text, before, after]) => {
      const start = text.indexOf(before);
      expect(start).toBeGreaterThanOrEqual(0);
      return ['src/' + path.basename(file), start, start + before.length, before, after];
    }),
  );
}

test('an implicit binding reads a property but the same token also names the target', async () => {
  const body = 'disabled = true; flip() { this.disabled = !this.disabled; } value = "original"; firstName = "Ada"; other = 1;';
  const markup = '<button disabled.bind>Go</button>\r\n<input value.bind><input first-name.bind><p>${disabled} ${value} ${firstName} ${other}</p>';
  const f = await fixture(markup, body);
  try {
    for (const [name, next] of [['disabled','isDisabled'], ['value','address'], ['firstName','label']] as const) {
      for (const [file, marker] of [[script,name+' ='], [view,name+'}']] as const) {
        for (const destination of [undefined, next, 'flip']) {
          const r = f.plan(file, marker, destination);
          expect(r, r.displayText).toMatchObject({
            status: 'not-available', edits: [], typeScriptReferenceCount: name === 'disabled' ? 3 : 1,
          });
          expect(r.displayText).toMatch(/implicit.*app\.html/i);
        }
      }
    }
    const refs = f.refs(view, 'disabled}').rows;
    expect(refs.map(row => row.source?.start)).toContain(markup.indexOf('disabled.bind'));
    expect(refs.filter(row => row.source?.path === 'src/app.ts').map(row => row.source?.start))
      .toEqual([...f.model.matchAll(/\bdisabled\b/g)].map(match => match.index));
    expectEdits(f.plan(script,'other =','spare'), [[view, markup, 'other','spare'],[script, f.model,'other','spare']]);
    for (const suffix of ['=""', "=''"]) {
      await f.change(view, '<input value.bind'+suffix+'>\n<span>Never edit me</span>${value}');
      expect(f.plan(script,'value =','address')).toMatchObject({status:'not-available', edits:[]});
      expect(f.plan(view,'value}','address')).toMatchObject({status:'not-available', edits:[]});
    }
    const direct = '<input value.bind="value">';
    await f.change(view, direct);
    const healthy = f.plan(script, 'value =','address');
    expect(healthy.edits.map(e=>[e.source?.start,e.oldText,e.newText])).toEqual([
      [direct.lastIndexOf('value'),'value','address'],[f.model.indexOf('value ='),'value','address'],
    ]);
  } finally { f.dispose(); }
}, 90_000);

test('only the inferred segment of a multi-binding shares its target with the source', async () => {
  const markup = '<div hint="tone.bind:; other-text.bind: theme"></div><p>${tone}</p>';
  const attribute = `import { customAttribute, bindable } from 'aurelia';
@customAttribute('hint') class Hint { @bindable tone = ''; @bindable otherText = ''; }`;
  const f = await fixture(markup, "tone = 'warm'; theme = 'dark';", attribute);
  try {
    const active = f.model.replace('  template,', '  template, dependencies: [Hint],');
    await f.change(script, active);
    const uses = f.refs(view, 'tone}').rows.filter(row => row.source?.path === 'src/app.html');
    expect(uses.map(row => row.source?.start)).toEqual([markup.indexOf('tone.bind'), markup.indexOf('tone}')]);
    for (const [file, marker] of [[script, 'tone = \'warm'], [view, 'tone}']] as const) {
      expect(f.plan(file, marker, 'accent')).toMatchObject({
        status: 'not-available', reason: 'source-not-editable', edits: [],
        displayText: expect.stringContaining('implicit binding'),
      });
    }
    expectEdits(f.plan(script, 'theme =', 'palette'), [
      [view, markup, 'theme', 'palette'], [script, active, 'theme', 'palette'],
    ]);
  } finally { f.dispose(); }
}, 90_000);

test('resource renames check other registrations, aliases and formerly native targets in the affected scope', async () => {
  const markup = [
    '<invoice-card></invoice-card><payment-card></payment-card>',
    '<button type="button" mark-up></button><button mark-alt></button>',
    '<section AS-ELEMENT="depart-card"></section><section as-element="dep&#97;rt-two"></section>',
    '<section DOCK-HOLD></section><section DOCK-RIGHT.bind="amount"></section>',
    '<section data-limit="sales-card" class="mark-sale"></section>',
    '<span>${amount | dollars} ${amount | pounds}</span><plain-card></plain-card>',
  ].join('\n');
  const resources = `import {customAttribute, valueConverter} from 'aurelia';
@customElement({name:'invoice-card',template:'Invoice'}) class Invoice {}
@customElement({name:'payment-card',aliases:['cash-card'],template:'Payment'}) class Payment {}
@customAttribute('mark-up') class Mark {}
@customAttribute('mark-alt') class Alt {}
@valueConverter('dollars') class Dollars { toView(n:number){ return 'USD'+n; } }
@valueConverter('pounds') class Pounds { toView(n:number){ return 'GBP'+n; } }`;
  const f = await fixture(markup, 'amount = 42;', resources);
  try {
    const model = f.model.replace('  template,', '  template, dependencies:[Invoice,Payment,Mark,Alt,Dollars,Pounds],');
    await f.change(script, model);
    for (const [from,to] of [
      ['invoice-card','payment-card'], ['invoice-card','cash-card'], ['invoice-card','button'],
      ['invoice-card','input'], ['invoice-card','plain-card'], ['dollars','pounds'],
      ['invoice-card','depart-card'],['invoice-card','depart-two'],
      ['mark-up','mark-alt'], ['mark-up','type'],['mark-up','as-element'],['mark-up','containerless'],
      ['mark-up','dock-hold'],['mark-up','dock-right'],
    ] as const) {
      const plan = f.plan(view,from,to);
      expect(plan, from + ' → ' + to + ': ' + plan.displayText).toMatchObject({status:'not-available',reason:'name-conflict', edits:[]});
    }
    for (const [from,to] of [['invoice-card','sales-card'],['dollars','euros'],['mark-up','mark-sale']] as const) {
      const safe = f.plan(view,from,to);
      expect(safe,safe.displayText).toMatchObject({status:'available'});
      const positions = [...markup.matchAll(new RegExp(from,'g'))].map(m=>m.index);
      expect(safe.edits.map(e=>[e.source?.start,e.oldText,e.newText])).toEqual(
        [...positions,model.indexOf(from)].map(start=>[start,from,to]));
    }
  } finally { f.dispose(); }
}, 90_000);

test('resource names must survive the browser parser and the consuming attribute grammar', async () => {
  const markup = '<invoice-card caption="panel"></invoice-card><section order-flag="panel">Check</section><div>Next</div>';
  const f = await fixture(markup, "panel = 'active';", `import {customAttribute, bindable} from 'aurelia';
@customElement({name:'invoice-card',template:'<b>\${caption}</b>'}) class Invoice { @bindable caption = ''; }
@customAttribute('order-flag') class Flag { @bindable value = ''; }`);
  try {
    await f.change(script, f.model.replace('  template,', '  template, dependencies:[Invoice,Flag],'));
    // The browser turns image into img, discards frameset and swallows
    // following markup after plaintext. svg and math switch namespaces.
    for (const name of ['image', 'frameset', 'plaintext', 'svg', 'math']) {
      expect(f.plan(view, 'invoice-card', name), name)
        .toMatchObject({ status: 'not-available', reason: 'name-conflict', edits: [] });
    }
    const bindableConflicts = ['ref', 'auSlot', 'asElement', 'containerless'];
    for (const [file, marker, conflicts, expected] of [
      [view, 'order-flag', ['ref', 'au-slot', 'as-element', 'containerless'], 2],
      [view, 'caption=', bindableConflicts, 3],
      [script, 'caption =', bindableConflicts, 3],
    ] as const) {
      for (const name of conflicts) {
        expect(f.plan(file, marker, name), marker + ' → ' + name)
          .toMatchObject({ status: 'not-available', reason: 'name-conflict', edits: [] });
      }
      expect(f.plan(file, marker, 'heading').edits).toHaveLength(expected);
    }
    expect(f.plan(view, 'invoice-card', 'notes').edits).toHaveLength(3);
    // The compiler reads ref.bind as a bind command, not the bare ref pattern.
    await f.change(view, markup.replaceAll('="panel"', '.bind="panel"'));
    for (const name of ['ref', 'as-element', 'containerless']) {
      expect(f.plan(view, 'order-flag', name), name).toMatchObject({
        status: 'available', edits: [{ oldText: 'order-flag', newText: name }, { oldText: 'order-flag', newText: name }],
      });
    }
    expect(f.plan(script, 'caption =', 'ref').edits).toHaveLength(3);
    // An as-element value is a lookup key, not an actual tag in the HTML parser.
    await f.change(view, '<div as-element="invoice-card"></div>');
    for (const name of ['image', 'button']) {
      expect(f.plan(view, 'invoice-card', name).edits.map(edit => edit.newText)).toEqual([name, name]);
    }
  } finally { f.dispose(); }
}, 60_000);

test('moving an actual native host changes its identity, unlike editing only an as-element lookup', async () => {
  const markup = '<svg></svg><button></button><canvas></canvas><xmp></xmp><notes></notes><invoice-card></invoice-card>';
  const f = await fixture(markup, '', `
declare global { interface HTMLElementTagNameMap { 'invoice-card': HTMLElement; } }
@customElement({name:'svg',template:'Vector'}) class Vector {}
@customElement({name:'button',template:'Pay'}) class Pay {}
@customElement({name:'canvas',template:'Picture'}) class Picture {}
@customElement({name:'xmp',template:'Text'}) class TextView {}
@customElement({name:'notes',template:'Notes'}) class Notes {}
@customElement({name:'invoice-card',template:'Invoice'}) class Invoice {}`);
  try {
    const model = f.model.replace('  template,', '  template, dependencies:[Vector,Pay,Picture,TextView,Notes,Invoice],');
    await f.change(script, model);
    for (const name of ['svg', 'button', 'canvas', 'xmp']) {
      expect(f.plan(view, name, 'summary-panel'), name)
        .toMatchObject({ status: 'not-available', reason: 'name-conflict', edits: [] });
    }
    // Neither a non-hyphenated key nor a user augmentation of the DOM map is a native host.
    for (const name of ['notes', 'invoice-card']) {
      expect(f.plan(view, name, 'summary-panel').edits.map(e => e.oldText)).toEqual([name, name, name]);
    }
    const alias = '<div as-element="svg"></div>';
    await f.change(view, alias);
    expectEdits(f.plan(view, 'svg', 'summary-panel'), [
      [view, alias, 'svg', 'summary-panel'], [script, model, 'svg', 'summary-panel'],
    ]);
    await f.change(view, alias + '<svg></svg>');
    expect(f.plan(view, 'svg', 'summary-panel')).toMatchObject({ reason: 'name-conflict', edits: [] });
  } finally { f.dispose(); }
}, 60_000);

test('multi-binding names use attribute patterns, but not the outer HTML special-attribute switch', async () => {
  const plain = '<section order-flag="value: yes; caption: panel"></section>';
  const command = plain.replace('caption:', 'caption.bind:');
  const f = await fixture(plain, "panel = 'active';", `import {customAttribute, bindable} from 'aurelia';
@customAttribute('order-flag') class Flag {
  @bindable value = '';
  @bindable caption = 'none';
  binding() { document.body.dataset.active = this.caption; }
}`);
  try {
    const model = f.model.replace('  template,', '  template, dependencies:[Flag],');
    await f.change(script, model);
    for (const markup of [plain, command, plain]) {
      await f.change(view, markup);
      for (const [file, marker] of [[view, 'caption'], [script, 'caption =']] as const) {
        for (const name of ['heading', 'ref', 'containerless']) {
          const result = f.plan(file, marker, name);
          if (markup === plain && name === 'ref') {
            // RefAttributePattern targets 'element', which Flag doesn't have (AUR0707).
            expect(result).toMatchObject({ status: 'not-available', reason: 'name-conflict', edits: [] });
            continue;
          }
          expect(result, result.displayText).toMatchObject({ status: 'available' });
          expect(result.edits.map(e => [e.source?.path, e.source?.start, e.source?.end, e.oldText, e.newText])).toEqual(
            ([['app.html', markup], ['app.ts', model]] as const).flatMap(([fileName, text]) =>
              [...text.matchAll(/caption/g)].map(match => ['src/' + fileName, match.index, match.index + 7, 'caption', name])),
          );
        }
      }
    }
  } finally { f.dispose(); }
}, 60_000);

test('a member rename cannot turn an untouched fallback into a read or a call on the same receiver', async () => {
  const peer = '<p>${item.price} ${ticket.discount}</p>';
  const f = await fixture(peer, 'item = new Quote(); ticket = new Ticket();', `
    class Quote { [key: string]: number | undefined; price = 42; }
    class Ticket { discount = 8; }
  `);
  try {
    const origins = [[view, 'price}'], [script, 'price =']] as const;
    for (const [file, marker] of origins) {
      expect(f.plan(file, marker, 'discount').edits.map(e => e.oldText)).toEqual(['price', 'price']);
    }
    for (const read of ["item['discount']", "item['dis' + 'count']", 'item.discount', 'item?.discount']) {
      await f.change(view, peer + '<p>${' + read + ' ?? 0}</p>');
      for (const [file, marker] of origins) {
        expect(f.plan(file, marker, 'discount'), read + ' from ' + marker)
          .toMatchObject({ status: 'not-available', reason: 'name-conflict', edits: [] });
        expect(f.plan(file, marker, 'amount').edits).toHaveLength(2);
      }
    }
    await f.change(view, peer);
    expect(f.plan(view, 'price}', 'discount').edits).toHaveLength(2);
    await f.change(script, f.model.replace('[key: string]: number | undefined; price = 42;', 'price() { return 42; }'));
    await f.change(view, '<p>${item.price()}</p><button click.trigger="item.discount?.()">Apply</button>');
    for (const file of [view, script]) {
      expect(f.plan(file, 'price()', 'discount')).toMatchObject({ reason: 'name-conflict', edits: [] });
      expect(f.plan(file, 'price()', 'amount').edits).toHaveLength(2);
    }
  } finally { f.dispose(); }
}, 90_000);

test('a computed fallback retains the receiver and the set of possible keys independently', async () => {
  const markup = '<p>${title} / ${$this[field] ?? "untitled"}</p>';
  const f = await fixture(markup, "title = 'Post'; field: 'topic' | 'note' = 'topic'; note = 'Note';");
  try {
    for (const [file, marker] of [[script, 'title ='], [view, 'title}']] as const) {
      expect(f.plan(file, marker, 'topic')).toMatchObject({ status: 'not-available', edits: [] });
      expect(f.plan(file, marker, 'headline').edits.map(e => e.oldText)).toEqual(['title', 'title']);
    }
    await f.change(script, f.model.replace("'topic' | 'note'", 'string'));
    expect(f.plan(view, 'title}', 'topic')).toMatchObject({ status: 'not-available', edits: [] });
    await f.change(script, f.model.replace("'topic' | 'note' = 'topic'", 'number = 1'));
    expect(f.plan(view, 'title}', 'topic').edits).toHaveLength(2);
    await f.change(script, f.model);
    await f.change(view, markup.replace('${title} / ', ''));
    expect(f.plan(script, 'title =', 'topic')).toMatchObject({ reason: 'name-conflict', edits: [] });
    expect(f.plan(script, 'title =', 'headline')).toMatchObject({ reason: 'no-aurelia-references', edits: [] });
  } finally { f.dispose(); }
}, 90_000);

test('a numeric or optional key can still name an ordinary JS property', async () => {
  const f = await fixture('<b>${item.price}</b><i>${item[key] ?? 0}</i>',
    'item = new Quote(); key: number = NaN;',
    'class Quote { [k: string]: number | undefined; price = 42; }');
  try {
    for (const [type, blocked, safe] of [
      ['number = NaN', 'NaN', 'amount'],
      ['number = Infinity', 'Infinity', 'amount'],
      ["'other' | undefined = undefined", 'undefined', 'amount'],
      ['0 | 1 = 0', null, 'NaN'],
    ] as const) {
      await f.change(script, f.model.replace('number = NaN', type));
      for (const [file, marker] of [[script, 'price ='], [view, 'price}']] as const) {
        if (blocked) expect(f.plan(file, marker, blocked)).toMatchObject({reason: 'name-conflict', edits: []});
        expect(f.plan(file, marker, safe).edits.map(row => row.oldText)).toEqual(['price', 'price']);
      }
    }
  } finally { f.dispose(); }
}, 60_000);

test('the runtime controller write is not a free member destination on a component', async () => {
  const f = await fixture('<p>${amount} ${row.total}</p>', 'amount = 42; row = { total: 3 };');
  try {
    for (const [file,marker] of [[script,'amount ='],[view,'amount}']] as const) {
      expect(f.plan(file,marker,'$controller')).toMatchObject({status:'not-available',reason:'name-conflict', edits:[]});
      expect(f.plan(file,marker,'controller').edits).toHaveLength(2);
    }
    expect(f.plan(view,'total}','$controller').edits).toHaveLength(2);
  } finally { f.dispose(); }
}, 60_000);

test('a shorthand object value also supplies a payload key, unlike an explicit identical alias', async () => {
  const bad = '<button click.trigger="send({nested: {ticket}})"></button>\r\n<p>${ticket}</p>';
  const f = await fixture(bad, 'ticket = 4089; send(data: {nested: {ticket:number}}) { return data.nested.ticket; }');
  try {
    for (const [file, marker] of [[script,'ticket ='],[view,'ticket}</p>'],[view,'ticket}})']] as const) {
      for (const destination of [undefined,'currentTicket']) {
        const r = f.plan(file,marker,destination,'handles');
        expect(r,r.displayText).toMatchObject({status:'not-available', edits:[]});
        expect(r.displayText).toMatch(/shorthand.*app\.html/i);
      }
    }
    const explicit = bad.replace('{ticket}', '{ticket: ticket}');
    await f.change(view, explicit);
    const a = f.plan(view,'ticket}</p>','currentTicket');
    const b = f.plan(script,'ticket =','currentTicket');
    expect(a.status).toBe('available');
    expect(a.edits).toEqual(b.edits);
    expect(a.edits.map(e=>[e.source?.start,e.oldText,e.newText])).toEqual([
      [explicit.indexOf('ticket}}'),'ticket','currentTicket'], [explicit.lastIndexOf('ticket'),'ticket','currentTicket'],
      [f.model.indexOf('ticket ='),'ticket','currentTicket'],
    ]);
    await f.change(view,bad);
    expect(f.plan(script,'ticket =','note')).toMatchObject({status:'not-available', edits:[]});
  } finally { f.dispose(); }
}, 90_000);
