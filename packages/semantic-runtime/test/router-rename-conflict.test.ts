import path from 'node:path';
import { expect, test } from 'vitest';
import {
  createSemanticRuntime, NodeSemanticRuntimeProjectInputHost, SemanticAppQueryKind,
  SemanticRuntimeProjectInputAuthority, type SemanticTemplateRenameResult,
} from '../src/index.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';
import { declarations, routerReviewApp } from './support/router-review-app.js';

const model = `@customElement({
  name: 'trip-link',
  template: '<span title.bind="href">\${caption} \${address}</span>'
})
class Trip {
  value = '';
  get href() { return this.value; }
  set href(v: string) { this.value = v; }
  caption = 'Board';
  address = '';
}
@customElement({ name:'other-link', template:'<span title.bind="href">Other</span>' })
class Other { href = ''; }
@customElement({ name:'label-link', template:'<span title.bind="label">Schedule</span>' })
class Label { label = ''; }
@customElement({ name:'own-link', template:'<span title.bind="href">Local</span>', bindables: ['load'] })
class Own { load = ''; href = ''; }
`;

async function fixture(markup: string, definitions = model, names = 'Trip, Other, Label, Own') {
  const app = routerReviewApp('installed');
  const source = declarations.replace('@route(', definitions + '@route(')
    .replace('class App {}', 'class App { key = "address"; }')
    .replace(',RouterConfiguration)', ',RouterConfiguration,' + names + ')');
  app.save('app.ts', source);
  app.save('app.html', markup);
  const overlay = new MutableProjectSourceOverlay();
  const file = path.join(app.root, 'app.ts');
  const runtime = await createSemanticRuntime({
    workspaceRoot: app.root, projects: [{ projectKey: 'travel', rootDir: app.root }],
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  async function rename(marker: string, newName?: string, template = false) {
    const offset = source.indexOf(marker);
    expect(offset, marker).toBeGreaterThanOrEqual(0);
    const live = await runtime.openApp({ projectKey: 'travel', analysisDepth: 'binding-observation' });
    return live.ask({
      kind: template ? SemanticAppQueryKind.TemplateRename : SemanticAppQueryKind.TemplateRenameFromTypeScript,
      cursor: { filePath: file, offset, line: 0, character: 0 }, newName,
    }).value as SemanticTemplateRenameResult;
  }
  return {
    rename,
    update: (next: string) => overlay.write(path.join(app.root, 'app.html'), next),
    dispose: () => { runtime.retireWorkspaceIncarnation(); app.dispose(); },
  };
}

const blocked = { status: 'not-available', edits: [], displayText: expect.stringMatching(/router load.*app\.html.*writes/i) };

test('load writes to the actual hydrated view model, including as-element and external links', async () => {
  const app = await fixture(`<a load="reports" as-element="trip-link">Board</a>
    <a load="reports">Native</a><other-link></other-link>
    <label-link load="reports" data-external></label-link>
    <own-link load="reports"></own-link><au-viewport></au-viewport>`);
  try {
    expect(await app.rename('href()', 'link')).toMatchObject(blocked);
    expect(await app.rename('href(v:', 'link')).toMatchObject(blocked);
    expect(await app.rename('href">', 'link', true)).toMatchObject(blocked);
    expect(await app.rename('href()')).toMatchObject(blocked);
    expect(await app.rename('label =', 'href')).toMatchObject({
      ...blocked, reason: 'name-conflict', displayText: expect.stringContaining('capture'),
    });
    expect(await app.rename('caption =', 'heading')).toMatchObject({ status: 'available' });
    expect(await app.rename("href = ''; }", 'link')).toMatchObject({ status: 'available' });
    expect(await app.rename('href">Local', 'link', true)).toMatchObject({ status: 'available' });
  } finally { app.dispose(); }
}, 90_000);

test('the compiler-selected output can move or become dynamic without editing the receiver', async () => {
  const initial = '<trip-link load="route: reports; attribute: address"></trip-link><au-viewport></au-viewport>';
  const app = await fixture(initial);
  try {
    expect(await app.rename('address =', 'url')).toMatchObject(blocked);
    expect(await app.rename('href()', 'link')).toMatchObject({ status: 'available' });
    app.update(initial.replace('attribute: address', "attribute.bind: 'address'"));
    expect(await app.rename('address =', 'url')).toMatchObject(blocked);
    expect(await app.rename('href()', 'link')).toMatchObject({ status: 'available' });
    app.update(initial.replace('attribute: address', 'attribute.bind: key'));
    expect(await app.rename('href()', 'link')).toMatchObject({
      ...blocked, reason: 'unresolved-candidates', displayText: expect.stringContaining('dynamic'),
    });
    app.update(initial.replace('attribute: address', 'attribute: ${key}'));
    expect(await app.rename('address =', 'url')).toMatchObject(blocked);
    app.update(initial.replace('attribute: address', 'attribute.from-view: key'));
    expect(await app.rename('href()', 'link')).toMatchObject({ ...blocked, reason: 'name-conflict' });
    expect(await app.rename('address =', 'url')).toMatchObject({ status: 'available' });
    app.update('<trip-link href="reports"></trip-link><a load="reports"></a><au-viewport></au-viewport>');
    expect(await app.rename('href()', 'link')).toMatchObject({ status: 'available' });
    app.update(initial);
    expect(await app.rename('address =', 'url')).toMatchObject(blocked);
  } finally { app.dispose(); }
}, 90_000);

test('a base declaration and a write-only property both matter without an explicit consumer expression', async () => {
  const app = await fixture(`<inherited-link load="reports"></inherited-link>
    <inherited-link load="route: reports; attribute.bind: key"></inherited-link>
    <write-only load="reports"></write-only><au-viewport></au-viewport>`, `
class LinkBase { href = 'original'; }
@customElement({ name: 'inherited-link', template: 'Inherited' })
class Inherited extends LinkBase {}
@customElement({ name: 'write-only', template: 'Only' })
class Only { set href(v: string) {} }
`, 'Inherited, Only');
  try {
    expect(await app.rename("href = 'original'", 'address')).toMatchObject({ ...blocked, reason: 'name-conflict' });
    expect(await app.rename('href(v:', 'url')).toMatchObject({ ...blocked, reason: 'name-conflict' });
  } finally { app.dispose(); }
}, 60_000);

test('a same-named local attribute never acquires the router writer on a JavaScript receiver', async () => {
  const app = routerReviewApp('installed');
  const receiver = `export class Ticket {
    static $au = { type: 'custom-element', name: 'ticket-link', template: '<span title.bind="href">Ticket</span>' };
    href = '';
  }`;
  const source = "import { Ticket } from './ticket';\n" + declarations.replace(',RouterConfiguration)', ',RouterConfiguration,Ticket)');
  const local = source.replace('@route(', "@customAttribute('load') class LocalLoad {}\n@route(")
    .replace("name:'router-app',", "name:'router-app', dependencies:[LocalLoad],");
  app.save('tsconfig.json', JSON.stringify({ compilerOptions: {
    target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', types: [], allowJs: true, skipLibCheck: true,
  } }));
  app.save('app.ts', local);
  app.save('ticket.js', receiver);
  app.save('app.html', '<a as-element="ticket-link" load="reports"></a><au-viewport></au-viewport>');
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const cursor = { filePath: path.join(app.root, 'ticket.js'), offset: receiver.indexOf('href ='), line: 0, character: 0 };
    for (const script of [local, source, local]) {
      app.save('app.ts', script);
      const result = await runtime.answerAppQuery({
        kind: SemanticAppQueryKind.TemplateRenameFromTypeScript, cursor, newName: 'address',
      });
      expect(result.value).toMatchObject(script === local ? { status: 'available' } : blocked);
    }
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 60_000);
