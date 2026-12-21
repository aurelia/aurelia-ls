import path from 'node:path';
import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { describeAddress, semanticExactSourceReference } from '../src/api/source-reference.js';
import {
  SemanticAppQueryKind, type SemanticTemplateCursorInfoResult, type SemanticTemplateReferencesResult, type SemanticTemplateRenameResult,
} from '../src/api/contracts.js';
import { FREEZE_PROFILE } from '../src/framework/versions.js';
import { frameworkTargetRule } from '../src/framework/release-rules.js';
import { SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { TemplateCompilerReadView, TemplateCompilerWorldAuthority } from '../src/template/compiler-read-view.js';
import { ListenerBindingInstruction } from '../src/template/instruction-ir.js';
import { resourceLocalDynamicTemplateInstructions } from '../src/template/runtime-resource-ownership.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';
import { DeclarationFrameworkHost } from './framework-package-fixture.js';

const root = path.resolve(import.meta.dirname, '../fixtures/pressure/template-ref-listener-semantics');
const file = path.join(root, 'src/template-ref-listener-semantics-app.html');
const component = path.join(root, 'src/template-ref-listener-semantics-app.ts');
const main = path.join(root, 'src/main.ts');
const rule = 'event-modifier-fallback';
const rc2 = '2.0.0-rc.2';
const buttons = (...names: string[]) => names.map(name => '<button ' + name + '="handleMouse($event)"></button>').join('');
const short = '...ShortHandBindingSyntax';

async function open(
  html: string, register = '', profile: string = FREEZE_PROFILE, declarations = '', receiver?: string, script?: string,
  overlay = new MutableProjectSourceOverlay(),
) {
  overlay.write(path.join(root, 'aurelia.project.json'), JSON.stringify({ version: 2, frameworkProfile: profile }));
  overlay.write(file, html);
  if (script != null) overlay.write(component, script);
  if (receiver != null) overlay.write(path.join(root, 'src/ref-panel.ts'), receiver);
  overlay.write(main, `
    import { Aurelia, StandardConfiguration, ShortHandBindingSyntax, IKeyMapping as Keys,
      IModifiedEventHandlerCreator, AppTask } from '@aurelia/runtime-html';
    import { Registration } from '@aurelia/kernel';
    import { bindingCommand, IBindingCommandResolver } from '@aurelia/template-compiler';
    import { TemplateRefListenerSemanticsApp } from './template-ref-listener-semantics-app';
    ${declarations}
    new Aurelia().register(StandardConfiguration,${register})
      .app({ host: document.body, component: TemplateRefListenerSemanticsApp }).start();
  `);
  return createSemanticRuntime({
    workspaceRoot: root, projects: [{ projectKey: 'events', rootDir: root }],
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new DeclarationFrameworkHost(overlay)),
  });
}

// Frozen #2616 event-modifiers.spec.ts. The raw generic command and the selected listener are different observations.
const activation = 'click.trigger:left.stop.prevent';
const generic = 'click.trigger:stop.prevent';
const capture = 'keydown.capture:ctrl:stop+prevent';
const shorthand = '@click:left.stop.prevent';
const bind = 'click.trigger:stop.bind';
const risky = 'click.trigger:left.stop.prevent.bind';
const cases = [activation, generic, capture, shorthand, risky];

test('only the frozen stack enables the listener and shortcut changes', () => {
  for (const profile of ['2.0.0-rc.0', '2.0.0-rc.1', rc2, 'master-af62886741', FREEZE_PROFILE] as const) {
    expect(frameworkTargetRule(profile, rule)).toBe(profile === FREEZE_PROFILE);
    expect(frameworkTargetRule(profile, 'keyboard-space-tab')).toBe(profile === FREEZE_PROFILE);
  }
});

test.each(['master-af62886741', FREEZE_PROFILE])('listener selection is reversible under %s, not a global separator rewrite', async profile => {
  const html = buttons(...cases, bind, 'click.trigger:stop.ref', 'click.trigger:left+stop+prevent',
    '@click:left.stop', '@order:line:changed', 'click.trigger:left..prevent', '@order.created:left.stop');
  const runtime = await open(html, short, profile);
  try {
    const { emission } = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const on = profile === FREEZE_PROFILE;
    expect(emission.framework.profile).toBe(profile);
    const reads = new TemplateCompilerReadView(runtime.workspace.store, TemplateCompilerWorldAuthority.fixed(
      emission.templates.resources.find(r => r.compilation.definition.name === 'template-ref-listener-semantics-app')!
        .compilation.compilerWorld,
    ));
    expect(reads.parseAttribute(activation, 'first()').execution.command).toBe(on ? 'trigger' : null);
    expect(reads.parseAttribute(generic, 'first()').execution.command).toBe('prevent');
    expect(reads.readParsedAttribute(generic, 'first()', true).value.execution.command).toBe(on ? 'trigger' : 'prevent');
    expect(reads.parseAttribute(generic, 'second()').execution).toMatchObject({ command: 'prevent', rawValue: 'second()' });
    const attrs = emission.templates.resources.flatMap(r => r.compilation.authoredAttributeSyntaxes);
    const attr = (name: string) => attrs.find(row => row.rawName === name);
    expect(attr(activation)?.command).toBe(on ? 'trigger' : null);
    expect(attr(generic)?.command).toBe(on ? 'trigger' : 'prevent');
    expect(attr(capture)?.command).toBe(on ? 'capture' : 'capture:ctrl:stop+prevent');
    expect(attr(shorthand)?.parts).toEqual(on ? ['click', 'trigger', 'left.stop.prevent'] : []);
    expect(attr(bind)?.command).toBe('bind');
    expect(attr('click.trigger:stop.ref')?.command).toBe('ref');
    expect(attr('click.trigger:left+stop+prevent')?.parts[2]).toBe('left+stop+prevent');
    expect(attr('@click:left.stop')?.parts[2]).toBe('left.stop');
    expect(attr('@order:line:changed')?.target).toBe('order:line:changed');
    expect(attr('click.trigger:left..prevent')?.command).toBeNull();
    expect(attr('@order.created:left.stop')?.command).toBe('stop');
    const report = runtime.frameworkReport({ projectKey: 'events', compareTo: on ? rc2 : FREEZE_PROFILE }).value;
    expect(report.changes.filter(x => x.rule === rule).map(x => html.slice(x.start, x.end))).toEqual(cases);
    expect(report.unchanged.filter(x => x.rule === rule).map(x => x.value)).toContain('primary:bind');
    expect(runtime.frameworkReport({ projectKey: 'events', compareTo: on ? FREEZE_PROFILE : rc2 }).value.changes).toEqual([]);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);

test('a refused surrogate does not publish its staged fallback listener as active', async () => {
  const name = 'id.trigger:left.stop';
  const html = '<template ' + name + '="handleMouse($event)">' + buttons(name) + '</template>';
  const runtime = await open(html);
  try {
    const { emission } = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const rows = emission.framework.observations.filter(r => r.rule === rule).sort((a, b) => a.start - b.start);
    expect(rows.map(r => [r.filePath, html.slice(r.start, r.end), r.start, r.value])).toEqual([
      [file, name, html.indexOf(name), 'AUR0702'],
      [file, name, html.lastIndexOf(name), 'listener:trigger:id'],
    ]);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);

test('a registered alias takes priority; shorthand without its pattern cannot borrow a long listener', async () => {
  const html = buttons(generic, activation, shorthand, '@click:left.stop');
  const runtime = await open(html, 'Action', FREEZE_PROFILE,
    "@bindingCommand({name: 'do', aliases: ['prevent']}) class Action { ignoreAttr = true; build() { throw new Error(); } }");
  try {
    const report = runtime.frameworkReport({ projectKey: 'events', compareTo: rc2 }).value;
    expect(report.unchanged.filter(x => x.rule === rule).map(x => x.value)).toEqual(['primary:prevent']);
    expect(report.changes.filter(x => x.rule === rule).map(x => html.slice(x.start, x.end))).toEqual([activation]);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test.each([
  "Registration.instance(Keys, { meta: [], keys: { space: 'Tab' } })",
  "Registration.instance(IModifiedEventHandlerCreator, { type: 'keydown', getHandler() { return () => true; } })",
])('replacement service %s does not inherit a verified default shortcut', async register => {
  const runtime = await open(buttons('keydown.trigger:space'), register);
  try {
    const { emission } = await runtime.openApp({ analysisDepth: 'binding-observation' });
    expect(emission.framework.observations.filter(x => x.rule === 'keyboard-space-tab').map(x => x.state)).toEqual(['unknown']);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('a custom resolver is not evidence that the first command declined', async () => {
  const runtime = await open(buttons(generic), 'Registration.instance(IBindingCommandResolver, {get(){throw new Error()}})');
  try {
    const { emission } = await runtime.openApp({ analysisDepth: 'binding-observation' });
    expect(emission.framework.observations.filter(x => x.rule === rule).map(x => x.state)).toEqual(['unknown']);
    expect(emission.templates.resources.flatMap(r => r.compilation.authoredAttributeSyntaxes)
      .find(row => row.rawName === generic)?.syntaxKind).toBe('open');
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('Space and Tab are per-token, after task overrides, with no keyboard inference on mouse or unrelated keys', async () => {
  const html = buttons('keydown.trigger:ctrl+space+space', '@keyup:tab+prevent', 'click.trigger:space', 'keydown.trigger:enter');
  const runtime = await open(html, short + ", AppTask.creating(Keys, m => { m.keys['tab'] = 'AltTab'; })");
  try {
    const report = runtime.frameworkReport({ projectKey: 'events', compareTo: rc2 }).value;
    expect(report.changes.filter(x => x.rule === 'keyboard-space-tab')
      .map(x => [x.start, html.slice(x.start, x.end), x.before, x.after])).toEqual([
        [html.indexOf('space'), 'space', expect.stringContaining('U+0020'), expect.stringContaining('“Space”')],
        [html.indexOf('space') + 6, 'space', expect.stringContaining('U+0020'), expect.stringContaining('“Space”')],
      ]);
    expect(report.unchanged.filter(x => x.rule === 'keyboard-space-tab').map(x => x.value)).toEqual(['key:AltTab']);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('capture sees the chosen target and a receiving alias cannot reinterpret it', async () => {
  const runtime = await open('<ref-panel ' + generic + '="handleMouse($event)"></ref-panel>', '', FREEZE_PROFILE, '', `
    import { customElement } from '@aurelia/runtime-html';
    import { bindingCommand } from '@aurelia/template-compiler';
    @bindingCommand({name: 'do', aliases: ['prevent']}) class Action { ignoreAttr = true; build() { throw new Error(); } }
    @customElement({
      name: 'ref-panel', dependencies: [Action], capture: target => target === 'click',
      template: '<button ...$attrs></button><button ${generic}="local()"></button>',
    }) export class RefPanel { local() {} }
  `);
  try {
    const { emission } = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const sites = emission.framework.observations.filter(x => x.rule === rule);
    expect(sites.map(x => x.value).sort()).toEqual(['capture:trigger:click', 'primary:prevent']);
    const spread = emission.templates.resources.flatMap(resourceLocalDynamicTemplateInstructions)
      .filter(instruction => instruction instanceof ListenerBindingInstruction);
    expect(spread).toMatchObject([{ eventName: 'click', eventModifier: 'stop.prevent' }]);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

// Declaration-only installations are not authority for deciding whether the extra listener participates in an edit.
const script = `import { customElement } from '@aurelia/runtime-html';
import template from './template-ref-listener-semantics-app.html';
export class Other { hold(){} }
export class Card { hold(){} }
@customElement({ name: 'desk-app', template })
export class TemplateRefListenerSemanticsApp {
  card = new Card(); cards = [this.card];
  hold(){} archive(){} spare(){} untouched(){}
}`;

test.each(['installed', FREEZE_PROFILE])('a possible listener prevents a partial rename even with zero visible uses under %s', async profile => {
  const html = '<button click.trigger:left.stop.prevent="hold()"></button>'
    + '<input click.trigger:right.stop.prevent="missing()">'
    + '<button click.trigger:left+stop+prevent="archive()"></button>';
  const runtime = await open(html, '', profile, '', undefined, script);
  try {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation', includeAuthoringTemplates: true });
    const ask = (text: string, marker: string, newName?: string) => {
      const offset = text.lastIndexOf(marker) + 1;
      const lines = text.slice(0, offset).split('\n');
      return app.ask({
        kind: text === html ? SemanticAppQueryKind.TemplateRename : SemanticAppQueryKind.TemplateRenameFromTypeScript,
        cursor: { filePath: text === html ? file : component, offset, line: lines.length - 1, character: lines.at(-1)!.length },
        newName,
      }).value as SemanticTemplateRenameResult;
    };
    for (const result of [ask(script, 'hold()'), ask(script, 'hold()', 'pause'),
      ask(html, 'hold()', 'pause'), ask(script, 'spare()', 'missing')]) {
      expect(result).toMatchObject({
        status: 'not-available', reason: 'unresolved-candidates', editBlocker: 'listener-target-unverified', edits: [],
      });
    }
    const start = html.indexOf('hold');
    expect(ask(script, 'hold()').candidateRows).toMatchObject([{ source: { start, end: start + 4 } }]);
    expect(ask(script, 'archive()', 'submit')).toMatchObject({ status: 'available', edits: [{}, {}] });
    expect(ask(script, 'untouched()', 'irrelevant').reason).toBe('no-aurelia-references');
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('one disputed listener has an exact spelling, not a proven binding or an editable family', async () => {
  const html = '<!-- 📦 -->\r\n<button click.trigger:left.stop.prevent="hold()"></button>'
    + '<button click.trigger:left+stop+prevent="hold()"></button>'
    + '<button click.trigger="archive()"></button>'
    + '<button click.trigger:left.stop.prevent="spare"></button>';
  const runtime = await open(html, '', 'installed', '', undefined, script);
  try {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation', includeAuthoringTemplates: true });
    const cursor = (offset: number, filePath = file) => {
      const prefix = (filePath === file ? html : script).slice(0, offset).split('\n');
      return { filePath, offset, line: prefix.length - 1, character: prefix.at(-1)!.length };
    };
    const start = html.indexOf('hold');
    const site = { start, end: start + 'hold'.length };
    const disputed = cursor(start + 1);
    const editBlocker = 'listener-target-unverified';
    const references = app.ask({ kind: 'template-references', cursor: disputed, page: { size: 0 } });
    expect.soft(references).toMatchObject({
      selection: 'ambiguous', coverage: 'open',
      value: { editBlocker, selectedMemberName: 'hold', targetSource: null, rows: [], candidateRows: [] },
    });
    const info = app.ask({ kind: 'template-cursor-info', cursor: disputed });
    expect(info.value).not.toHaveProperty('handles');
    const inspect = (offset: number) => {
      const read = app.ask({ kind: 'template-cursor-info', cursor: cursor(offset), detail: 'handles' });
      const value = read.value as SemanticTemplateCursorInfoResult;
      const handle = value.handles!.activeSourceAddressHandle;
      const stored = semanticExactSourceReference(describeAddress(runtime.workspace.store, handle));
      return { selection: read.selection, active: value.activeSource, handle, stored };
    };
    // The stored plain value covers hold(), not hold. A handle for the
    // wider span must not survive the choice of a more specific token.
    expect(inspect(start + 1)).toMatchObject({ selection: 'ambiguous', active: site, handle: null });
    const confirmed = html.lastIndexOf('hold');
    expect(inspect(confirmed + 1)).toMatchObject({
      selection: 'exact', active: { start: confirmed, end: confirmed + 4 }, handle: null,
    });
    // A plain candidate whose entire value is the token still has an
    // authentic address. Don't discard handles solely because a call is uncertain.
    for (const [at, text, selection] of [
      [html.indexOf('spare'), 'spare', 'ambiguous'],
      [html.indexOf('click.trigger="archive'), 'click', 'exact'],
    ] as const) {
      const span = { path: expect.stringMatching(/app\.html$/), start: at, end: at + text.length };
      expect(inspect(at + 1)).toMatchObject({ selection, active: span, stored: span });
    }
    expect.soft(info).toMatchObject({
      selection: 'ambiguous', coverage: 'open', summary: references.summary,
      value: { activeSource: site, selectedDefinition: null, selectedMember: null, selectedCall: null,
        uncertainty: { category: editBlocker, affectedDomain: 'member', affectedLocus: 'selected-member' } },
    });
    const blocked = app.ask({ kind: 'template-rename', cursor: disputed, newName: 'send' });
    expect(blocked).toMatchObject({
      summary: references.summary, coverage: 'open',
      value: { editBlocker, activeSource: site, status: 'not-available', edits: [] },
    });

    // The second call is unambiguous. Its member and declaration stay
    // navigable even though the same method may have a second consumer.
    const exact = cursor(html.lastIndexOf('hold') + 1);
    expect(app.ask({ kind: 'template-cursor-info', cursor: exact })).toMatchObject({
      selection: 'exact', value: { selectedMember: { name: 'hold' } },
    });
    for (const [filePath, offset] of [[file, exact.offset], [component, script.lastIndexOf('hold()') + 1]] as const) {
      const read = app.ask({ kind: 'template-references', cursor: cursor(offset, filePath), includeDeclaration: true });
      expect(read).toMatchObject({
        selection: 'exact', coverage: 'open',
        value: { editBlocker, targetSource: { start: script.lastIndexOf('hold()') }, candidateRows: [{ source: site }] },
      });
      const { rows } = read.value as SemanticTemplateReferencesResult;
      expect(rows).toHaveLength(2);
      expect(rows).toContainEqual(expect.objectContaining({
        source: expect.objectContaining({ path: expect.stringMatching(/app\.ts$/), start: script.lastIndexOf('hold()') }),
      }));
      expect(rows).toContainEqual(expect.objectContaining({
        source: expect.objectContaining({ path: expect.stringMatching(/app\.html$/), start: html.lastIndexOf('hold') }),
      }));
    }
    const safe = cursor(html.indexOf('archive') + 1);
    expect(app.ask({ kind: 'template-references', cursor: safe }).value).not.toHaveProperty('editBlocker');
    expect(app.ask({ kind: 'template-rename', cursor: safe, newName: 'save' }).value)
      .toMatchObject({ status: 'available', edits: [{}, {}] });
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('possible listener reads use the receiver, not every same-spelled identifier', async () => {
  const html = '<button click.trigger:left.stop.prevent="card.hold()"></button>'
    + '<button click.trigger:left.stop.prevent="cards.map(hold => hold)"></button>'
    + '<div repeat.for="hold of cards"><button click.trigger:left.stop.prevent="hold"></button></div>'
    + '<button click.trigger:left.stop.prevent="archive(\'hold\')"></button>';
  const runtime = await open(html, '', 'installed', '', undefined, script);
  try {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation', includeAuthoringTemplates: true });
    const answer = (owner: string) => {
      const offset = script.indexOf('hold()', script.indexOf('class ' + owner)) + 1;
      const lines = script.slice(0, offset).split('\n');
      return app.ask({
        kind: SemanticAppQueryKind.TemplateRenameFromTypeScript, newName: 'pause',
        cursor: { filePath: component, offset, line: lines.length - 1, character: lines.at(-1)!.length },
      }).value as SemanticTemplateRenameResult;
    };
    expect(answer('Card').editBlocker).toBe('listener-target-unverified');
    expect(answer('Other').reason).toBe('no-aurelia-references');
    const appResult = answer('TemplateRefListenerSemanticsApp');
    expect([appResult.reason, appResult.editBlocker, appResult.candidateRows.map(row => row.source?.start)])
      .toEqual(['no-aurelia-references', undefined, []]);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('a possible captured listener tracks its calling scope through receiver changes and restoration', async () => {
  const source = script.replace('export class Other', `
    @customElement({ name: 'child-box', capture: target => target === 'click', template: '<button ...$attrs></button>' })
    export class Child`).replace("name: 'desk-app', template", "name: 'desk-app', dependencies: [Child], template");
  const html = '<div repeat.for="hold of cards"><child-box click.trigger:left.stop.prevent="$parent.hold()"></child-box></div>';
  const overlay = new MutableProjectSourceOverlay();
  const runtime = await open(html, '', 'installed', '', undefined, source, overlay);
  try {
    for (const card of [false, true, false]) {
      overlay.write(file, card ? html.replace('$parent.hold()', '$parent.card.hold()') : html);
      const app = await runtime.openApp({ analysisDepth: 'binding-observation', includeAuthoringTemplates: true });
      const rename = (owner: string) => {
        const offset = source.indexOf('hold()', source.indexOf('class ' + owner)) + 1;
        const lines = source.slice(0, offset).split('\n');
        return app.ask({
          kind: SemanticAppQueryKind.TemplateRenameFromTypeScript, newName: 'pause',
          cursor: { filePath: component, offset, line: lines.length - 1, character: lines.at(-1)!.length },
        }).value as SemanticTemplateRenameResult;
      };
      const parent = 'TemplateRefListenerSemanticsApp';
      expect(rename(card ? 'Card' : parent).editBlocker).toBe('listener-target-unverified');
      expect(rename(card ? parent : 'Card').reason).toBe('no-aurelia-references');
      expect(rename('Child').reason).toBe('no-aurelia-references');
    }
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);
