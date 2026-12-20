import { expect, test } from 'vitest';
import {
  createSemanticRuntime,
  SemanticAppQueryKind,
  type SemanticTemplateCompletionResult,
  type SemanticTemplateDiagnosticsResult,
} from '../src/index.js';
import { routerReviewApp } from './support/router-review-app.js';

// Keep neighboring accepted forms in the same component. A diagnostic on the
// right token of the wrong binding must not pass by matching a code or label.
const form = [
  '<foo-card tone="blue" marker="hello" hint="soft" other.ref="reference" click.trigger:stop="save()"></foo-card>',
  '<button click.trigger="save()" element.ref="element" title.attr="">OK</button>',
  '<div if="x" title="alpha"></div>',
  '<input value.bind="name & updateTrigger">',
  '<input value.bind="name & signal">',
  '<input value.bind="name & signal:\'changed\'">',
  '<input value.bind="name & self">',
  '<button click.trigger="save() & self">Save</button>',
  '<button click.trigger="save() & signal:\'changed\'">Save</button>',
  '<button click.trigger="save() & attr">Save</button>',
  '<input value.bind="name & debounce:50 & throttle:10">',
  '<input value.bind="name & debounce:50 & debounce:10">',
  '<input value.bind="name & updateTrigger:\'blur\'">',
  '<span textcontent.to-view="name & updateTrigger:\'blur\'"></span>',
  '<div id.two-way="name & updateTrigger:\'change\'"></div>',
  '<input value.bind="name & validate:\'bad\'">',
  '<input value.bind="name & validate:\'change\':5">',
  '<input value.bind="name & validate:\'change\':null:null:true">',
  '<input value.bind="getName() & validate">',
  '<button click.trigger="save() & validate">save</button>',
  '<input value.bind="name & validate">',
  '<input value.bind="name & missing">',
  '<input value.bind="name | missing">',
  '<div missing.bnid="name"></div>',
  '<div>${notAFunction()} ${knownNull.x} ${knownNull[\'x\']}</div>',
  '<div id="😀" value.bind="a +"></div><div>${legitTypo}</div>',
  '<p>${knownNull?.x} ${knownNull?.["x"]}</p>',
  '<third-party-element user-token="abc"></third-party-element>',
].join('\r\n');

test('dispatch form: command, behavior and runtime failures name the actual operand and a relevant remedy', async () => {
  const app = routerReviewApp();
  app.save('app.html', form);
  app.save('app.ts', [
    "import {Aurelia, StandardConfiguration, customElement, customAttribute, bindable} from '@aurelia/runtime-html';",
    "import {ValidationHtmlConfiguration} from '@aurelia/validation-html';",
    "import template from './app.html';",
    "@customElement({name:'foo-card',template:''}) class Card { @bindable tone:'blue'|'red'='blue'; @bindable marker='yes'; }",
    "@customAttribute('hint') class Hint { @bindable value:'soft'|'loud'='soft'; }",
    "@customElement({ name: 'my-app', template, dependencies:[Card,Hint],strict:true }) export class App {",
    "  name='Moon'; title='Title'; reference:unknown; element:unknown; save() {} getName(){return this.name}",
    "  notAFunction='x'; knownNull=null;",
    "}",
    "new Aurelia().register(StandardConfiguration,ValidationHtmlConfiguration).app({component:App,host:document.body}).start();",
  ].join('\n'));
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const session = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const check = session.ask({
      kind: SemanticAppQueryKind.TemplateDiagnostics, sourceFile: { filePath: 'app.html' }, page: { size: 100 },
    });
    const { rows } = check.value as SemanticTemplateDiagnosticsResult;
    const cases: [number, string, string, RegExp][] = [
      [1, 'AUR0751', 'other', /same element/],
      [4, 'AUR0802', 'updateTrigger', /event.*blur/],
      [5, 'AUR0818', 'signal', /signal name/],
      [7, 'AUR0801', 'self', /listener/],
      [9, 'AUR0817', 'signal', /handleChange/],
      [10, 'AUR9994', 'attr', /property/],
      [11, 'AUR9996', 'debounce', /rate.limit/],
      [12, 'AUR0102', 'debounce', /duplicate/],
      [14, 'AUR0803', 'updateTrigger', /from-view/],
      [15, 'AUR9992', 'updateTrigger', /event-backed observer/],
      [16, 'AUR4202', 'validate', /changeOrBlur/],
      [17, 'AUR4203', 'validate', /ValidationController/],
      [18, 'AUR4201', 'validate', /trigger, controller, and rules/],
      [19, 'AUR4205', 'validate', /property path/],
      [20, 'AUR4200', 'validate', /property binding/],
      [22, 'AUR0101', 'missing', /binding behavior/],
      [23, 'AUR0103', 'missing', /converter/],
      [24, 'AUR0713', 'bnid', /template/],
      [25, 'AUR0111', 'notAFunction()', /callable/],
      [25, 'AUR0114', 'knownNull.x', /nullish/],
      [25, 'AUR0115', "knownNull['x']", /nullish/],
      [26, 'AUR0155', '', /expression/],
    ];
    const located = rows.filter(row => row.frameworkErrorCode != null).map(row => {
      const { start, end, path } = row.source!;
      expect(path).toBe('app.html');
      const line = form.slice(0, start!).split('\n').length;
      const token = form.slice(start!, end!);
      const witness = cases.find(([n, code, name]) =>
        n === line && code === row.frameworkErrorCode && name === token);
      expect(witness, row.summary).toBeDefined();
      expect(row.suggestion?.summary).toMatch(witness![3]);
      return [line, row.frameworkErrorCode, token];
    });
    // The converter bind and evaluation facts share one authored error.
    expect([...new Set(located.map(value => JSON.stringify(value)))])
      .toEqual(cases.map(([line, code, token]) => JSON.stringify([line, code, token])));
    expect(rows.filter(row => row.diagnosticKind === 'missing-expression-member')
      .map(row => form.slice(row.source!.start!, row.source!.end!))).toEqual(['legitTypo']);

    const choices = (part: string) => {
      const offset = form.indexOf(part) + 1;
      expect(offset).toBeGreaterThan(0);
      const lines = form.slice(0, offset).split('\n');
      const answer = session.ask({
        kind: SemanticAppQueryKind.TemplateCompletions,
        cursor: { filePath: 'app.html', offset, line: lines.length - 1, character: lines.at(-1)!.length },
        page: { size: 250 },
      });
      const { candidates, missingInputs } = answer.value as SemanticTemplateCompletionResult;
      for (const { edit } of candidates) {
        expect(edit.source.path).toBe('app.html');
        expect(form.slice(edit.source.start!, edit.source.end!)).toBe(part.split('.')[0]);
      }
      return { names: candidates.map(row => row.name), missingInputs, coverage: answer.coverage };
    };
    expect(choices('blue')).toMatchObject({ names: ['blue', 'red'], coverage: 'complete' });
    expect(choices('soft').names).toEqual(['loud', 'soft']);
    expect(choices('hello')).toMatchObject({ names: [], coverage: 'complete' });
    expect(choices('alpha').names).toEqual([]);
    expect(choices('other').names).toEqual(['component', 'controller', 'element', 'foo-card', 'hint']);
    expect(choices('element.ref').names).toEqual(['element']);
    const events = choices('click').names;
    expect(events).toContain('click');
    expect(new Set(events).size).toBe(events.length);
    expect(choices('stop')).toMatchObject({
      names: expect.arrayContaining(['stop', 'prevent']), coverage: 'open',
      missingInputs: expect.arrayContaining(['app-effective-event-modifier-registrations']),
    });
    expect(choices('save').names).toContain('$event');
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 60_000);
