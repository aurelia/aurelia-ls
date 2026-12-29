// Public stdio obligations for the synthetic trace only. No timing, readiness query or retry.
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const scenarios = ['edit', 'tag', 'cancel'];

const app = '<line-card row.bind="item" title.bind="item.caption"></line-card>\r\n<p>${item.cost}</p>\r\n<audit-card></audit-card>';
const line = '<p>🧾 ${row.cost}</p>\r\n<span>${title.toUpperCase()}</span>';
const audit = '<p>${item.cost}</p>';
const active = audit + '\r\n<line-card row.bind="item" title.bind="item.cost"></line-card>';

function check(ok, step) {
  if (!ok) throw new Error('Trace workload failed: ' + step);
}

// Same boot-admitted shape as the language-server integration fixtures.
// Directory and service lifetimes belong to the caller.
export function makeFixture(directory) {
  mkdirSync(directory, { recursive: true });
  const root = realpathSync.native(directory);
  check(!readdirSync(root).length, 'expected empty workspace');
  mkdirSync(join(root, 'src'));
  const files = {
    'package.json': JSON.stringify({ name: 'invoice-desk', private: true, type: 'module',
      dependencies: { aurelia: '^2.0.0-rc.2' }, devDependencies: { typescript: '^6.0.3' } }),
    'tsconfig.json': JSON.stringify({ compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler',
      target: 'ES2022', allowArbitraryExtensions: true, strict: true, skipLibCheck: true, noEmit: true }, include: ['src'] }),
    'src/views.d.ts': "declare module '*.html' { const text: string; export default text; }",
    'src/main.ts': "import Aurelia from 'aurelia'; import { App } from './app'; Aurelia.app(App).start();",
    'src/app.html': app,
    'src/app.ts': [
      "import { customElement } from 'aurelia'; import template from './app.html';",
      "import { Entry } from './entry'; import { Entry as Other } from './other';",
      "import { LineCard } from './line'; import { AuditCard } from './audit';",
      "@customElement({ name: 'invoice-board', template, dependencies: [LineCard, AuditCard] })",
      "export class App { item = new Entry(); peer = new Other(); }",
    ].join('\n'),
    'src/line.html': line,
    'src/line.ts': [
      "import { customElement, bindable } from 'aurelia'; import template from './line.html';",
      "@customElement({ name: 'line-card', template })",
      "export class LineCard { @bindable row: any; @bindable title = 'local'; }",
    ].join('\n'),
    'src/audit.html': audit,
    'src/audit.ts': [
      "import { customElement } from 'aurelia'; import template from './audit.html';",
      "import { LineCard } from './line'; import { Entry } from './entry';",
      "@customElement({ name: 'audit-card', template, dependencies: [LineCard] })",
      "export class AuditCard { item = new Entry(); }",
    ].join('\n'),
    'src/entry.ts': 'export class Entry {\n  cost = 21;\n  caption = "Tea";\n}',
    'src/other.ts': 'export class Entry {\n  cost = 88;\n  caption = "Pie";\n}',
  };
  for (const [file, text] of Object.entries(files)) writeFileSync(join(root, file), text, { flag: 'wx' });
  return { root };
}

const pos = (line, character) => ({ line, character });
const span = (line, start, end) => ({ start: pos(line, start), end: pos(line, end) });
function matches(a, b) {
  return a?.start?.line === b.start.line && a.start.character === b.start.character &&
    a.end?.line === b.end.line && a.end.character === b.end.character;
}

// The third argument to client methods is a local label, never part of params.
export async function play(client, { root }, scenario = 'edit') {
  check(scenarios.includes(scenario), 'unknown scenario');
  const results = [];
  const uri = file => pathToFileURL(join(root, 'src', file)).href;
  const doc = file => ({ uri: uri(file + '.html') });
  const send = (step, method, params) => client.send('textDocument/' + method, params, step);
  const open = (file, text) => send('open-' + file, 'didOpen',
    { textDocument: { ...doc(file), languageId: 'html', version: 1, text } });
  const change = (step, file, version, text) => send(step, 'didChange',
    { textDocument: { ...doc(file), version }, contentChanges: [{ text }] });
  const close = file => send('discard-' + file, 'didClose', { textDocument: doc(file) });
  const point = (file, line, column) => ({ textDocument: doc(file), position: pos(line, column) });
  const ask = async (step, method, params) => {
    const reply = await client.ask('textDocument/' + method, params, step);
    check(reply != null, step);
    results.push({ step, outcome: 'answer', reply });
    return reply;
  };
  const hover = async (step, file, range, text) => {
    const card = await ask(step, 'hover', point(file, range.start.line, range.start.character + 1));
    check(matches(card.range, range) && card.contents?.value?.split('\n').includes(text) &&
      !card.contents.value.includes('missing-expression-member'), step);
  };
  const cost = span(0, 12, 16);
  const diagnostic = { textDocument: doc('line'), identifier: 'aurelia' };
  let previousResultId;
  const pull = async (step, name, range, owner) => {
    const reply = await ask(step, 'diagnostic', { ...diagnostic, ...(previousResultId && { previousResultId }) });
    check(reply.kind === 'full' && typeof reply.resultId === 'string' && reply.resultId &&
      reply.resultId !== previousResultId && Array.isArray(reply.items) && reply.items.length === (name ? 1 : 0), step);
    previousResultId = reply.resultId;
    if (!name) return;
    const [item] = reply.items;
    check(item?.code === 'missing-expression-member' && item.severity === 2 && item.source === 'aurelia' &&
      matches(item.range, range) && item.message.includes('"' + name + '"'), step);
    const offer = item.data?.semanticRuntime?.suggestion;
    const target = offer?.actionTarget?.source;
    check(offer?.targetMemberName === name && target?.path === 'src/' + owner &&
      target.anchor?.path === target.path, step + ' repair owner');
  };

  if (scenario === 'tag') {
    await open('app', app);
    const tag = await ask('tag', 'hover', point('app', 0, 2));
    check(matches(tag.range, span(0, 1, 10)) && tag.contents?.value?.includes('LineCard'), 'tag');
    await hover('next-member', 'app', span(1, 10, 14), 'cost: number');
    await open('line', line + '\r\n<label>${row.toll}</label>');
    const child = async (phase, owner) => {
      // Same declaration name, type and coordinates. Same warning, different suggested owner.
      const links = await ask(phase + '-definition', 'definition', point('line', 0, 13));
      check(links.length === 1 && links[0].targetUri === uri(owner) &&
        matches(links[0].targetSelectionRange, span(1, 2, 6)), phase + ' definition');
      await pull(phase + '-issues', 'toll', span(2, 13, 17), owner);
    };
    await child('original', 'entry.ts');
    await change('switch', 'app', 2, app.replace('row.bind="item"', 'row.bind="peer"'));
    await child('draft', 'other.ts');
    await close('app');
    await child('restored', 'entry.ts');
  } else if (scenario === 'edit') {
    await open('line', line);
    await pull('first');
    await hover('price', 'line', cost, 'cost: number');
    const same = await ask('unchanged', 'diagnostic', { ...diagnostic, previousResultId });
    check(same.kind === 'unchanged' && same.resultId === previousResultId && !Object.hasOwn(same, 'items'), 'unchanged');
    const draft = line.replace('row.cost', 'row.cos');
    await change('type', 'line', 2, draft);
    const partial = span(0, 12, 15);
    await pull('typo', 'cos', partial, 'entry.ts');
    const list = await ask('complete', 'completion', point('line', 0, 15));
    const choices = list.items?.filter(item => item.label === 'cost');
    check(list.isIncomplete === false && choices?.length === 1, 'complete');
    const [choice] = choices;
    const edit = choice.textEdit;
    check(matches(edit?.range, partial) && choice.detail?.includes('number') &&
      choice.data?.semanticRuntime?.candidateKind === 'type-member' &&
      !choice.command && !choice.additionalTextEdits?.length, 'completion edit');
    // Actually apply the offered edit, not a local replacement, and demand a positive answer after clearing.
    const restored = draft.slice(0, edit.range.start.character) + edit.newText + draft.slice(edit.range.end.character);
    check(restored === line, 'apply');
    await change('accept', 'line', 3, restored);
    await pull('repaired');
    await hover('recovered', 'line', cost, 'cost: number');
    await open('audit', audit);
    await hover('sibling', 'audit', span(0, 10, 14), 'cost: number');
    await change('write', 'audit', 2, active);
    await pull('incoming', 'toUpperCase', span(1, 14, 25), 'line.ts');
    await hover('mixed', 'line', span(1, 8, 13), 'title: string | number');
    await close('audit');
    await pull('withdrawn');
    await hover('return', 'line', span(1, 8, 13), 'title: string');
  } else {
    await open('line', line);
    const cold = client.start('textDocument/hover', point('line', 0, 13), 'kept');
    const second = client.start('textDocument/diagnostic', diagnostic, 'abandoned');
    const pair = Promise.allSettled([cold.reply, second.reply]);
    await second.cancel();
    const [kept, lost] = await pair;
    check(kept.status === 'fulfilled' && matches(kept.value?.range, cost) &&
      kept.value.contents?.value?.split('\n').includes('cost: number'), 'kept');
    check(lost.status === 'rejected' && lost.reason?.code === -32800, 'expected client cancellation');
    results.push({ step: 'kept', outcome: 'answer', reply: kept.value },
      { step: 'abandoned', outcome: 'cancelled', reply: lost.reason.code });
    await pull('next-pull');
    await hover('next-hover', 'line', cost, 'cost: number');
  }
  // Don't leak payloads. Compare the whole reply except workspace location and session-specific result IDs.
  return results.map(({ step, outcome, reply }) => {
    const body = JSON.stringify(reply, (key, value) => key === 'resultId' ? '<id>' : value)
      .replaceAll(pathToFileURL(root).href, '<workspace>').replaceAll(JSON.stringify(root).slice(1, -1), '<workspace>');
    return { step, outcome, digest: createHash('sha256').update(body).digest('hex') };
  });
}
