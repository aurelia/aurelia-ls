import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { SemanticRuntime } from '@aurelia-ls/semantic-runtime';
import { declarations, routerReviewApp } from '../../semantic-runtime/test/support/router-review-app.js';
import { SemanticRuntimeSessionRegistry } from '../src/session-registry.js';
import { aureliaTaskOperations } from '../src/tasks/index.js';

function client(workspaceRoot: string) {
  const sessions = new SemanticRuntimeSessionRegistry();
  const tools = aureliaTaskOperations(sessions);
  const call = async (name: string, args: object = {}) => {
    const result = await tools.find(tool => tool.name === name)!.invoke({ workspaceRoot, ...args });
    const text = result.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n');
    return { text, answer: result.structuredContent.value };
  };
  return {
    call, dispose: () => sessions.disposeAll(),
    map: (args: object = {}) => call('aurelia_map', args),
  };
}

function follow(text: string, kind: string) {
  return JSON.parse(text.split('\n').find(line => line.startsWith(kind + ' call: '))!.slice(kind.length + 7));
}

test('a renamed package cannot substitute a new sole project for a held check or feature page', async () => {
  const app = routerReviewApp();
  const api = client(app.root);
  const save = (name: string) => app.save('package.json', JSON.stringify({
    name, dependencies: { '@aurelia/runtime-html': '2.0.0-rc.2' },
  }));
  const scope = { projectKey: 'warehouse' };
  try {
    save('warehouse');
    const first = await api.call('aurelia_check', { ...scope, view: 'baseline' });
    const compare = JSON.parse(first.text.match(/^After saving: (.+)$/m)![1]!);
    const page = await api.map({ ...scope, view: 'files', page: { size: 1 } });
    const next = follow(page.text, 'Next');

    save('deliveries');
    const lost = await api.call(compare.name, compare.arguments);
    expect(lost.answer).toMatchObject({
      result: 'answered', selection: 'absent', coverage: 'not-applicable',
      value: { view: 'projects', choices: [{ projectKey: 'deliveries' }] },
    });
    expect(lost.text).toContain('aurelia_check was not run');
    expect(lost.text).not.toContain('No projects found');
    expect(lost.answer).not.toHaveProperty('value.totals');
    const choice = follow(lost.text, 'Map');
    expect(choice.arguments).toMatchObject({ workspaceRoot: app.root, projectKey: 'deliveries' });
    expect(choice.arguments).not.toHaveProperty('since');
    expect((await api.call(choice.name, choice.arguments)).answer).toMatchObject({
      result: 'answered', value: { view: 'features', projectKey: 'deliveries' },
    });
    const stale = await api.call(next.name, next.arguments);
    expect(stale.answer).toMatchObject({ result: 'invalid', value: { nextCall: null } });
    expect(stale.answer).not.toHaveProperty('value.choices');
    expect((await api.map({ ...scope, filePath: 'app.html' })).answer).toMatchObject({ selection: 'absent' });
    expect((await api.call('aurelia_migration', { ...scope, filePath: 'app.html', compareTo: 'installed' })).answer)
      .toMatchObject({ selection: 'absent' });

    save('warehouse');
    expect((await api.call(compare.name, compare.arguments)).answer).toMatchObject({
      result: 'answered', value: { ...scope, comparison: 'reported', rows: [] },
    });
  } finally { await api.dispose(); app.dispose(); }
}, 60_000);

test.each([true, false])('a blocked task can reach project 13 (first row is an app: %s)', async firstApp => {
  const seed = routerReviewApp();
  const root = mkdtempSync(path.join(tmpdir(), 'map-projects-'));
  const api = client(root);
  try {
    for (let i = 1; i <= 13; i++) {
      const name = 'wing-' + String(i).padStart(2, '0');
      const dir = path.join(root, name);
      cpSync(seed.root, dir, { recursive: true });
      const plain = i === 1 && !firstApp;
      if (plain) writeFileSync(path.join(dir, 'app.ts'), 'export const util = 1;');
      writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
        name, dependencies: plain ? {} : { '@aurelia/runtime-html': '2.0.0-rc.2' },
      }));
    }
    const orphaned = await api.call('aurelia_check', { page: { size: 0, cursor: 'not-a-project-page' } });
    expect(orphaned.answer).toMatchObject({
      result: 'invalid', selection: 'not-applicable', coverage: 'not-applicable', value: { nextCall: null },
    });
    expect(orphaned.answer).not.toHaveProperty('value.choices');
    expect(orphaned.text).toContain('restart without a cursor');
    expect(orphaned.text).not.toMatch(/^(?:Next|Map) call:/mu);

    // A fresh check can offer a chooser, but only the map can continue it.
    const blocked = await api.call('aurelia_check', { page: { size: 0 } });
    expect(blocked.text).toContain('aurelia_check was not run');
    expect(blocked.text).not.toMatch(/^Map call:/mu);
    const next = follow(blocked.text, 'Next');
    expect(blocked.text.indexOf('Next call:')).toBeLessThan(blocked.text.indexOf('Project:'));
    expect(next.name).toBe('aurelia_map');
    expect(next.arguments.page.cursor).not.toContain('not-a-project-page');
    expect(blocked.answer).toMatchObject({
      selection: 'ambiguous', page: { totalRows: 13, returnedRows: 12 },
      value: { appCandidates: firstApp ? 13 : 12, more: true, nextCall: next },
    });
    const last = await api.call(next.name, next.arguments);
    const open = follow(last.text, 'Map');
    expect(last.answer).toMatchObject({
      page: { totalRows: 13, returnedRows: 1 },
      value: { choices: [{ projectKey: 'wing-13', mapCall: open }], nextCall: null, more: false },
    });
    expect(last.text).not.toContain('Next call:');
    const project = await api.call(open.name, open.arguments);
    expect(project.answer).toMatchObject({ value: { projectKey: 'wing-13', view: 'features' } });
    expect(project.text).toContain('wing-13/app.html');
    expect(project.text).not.toContain('wing-12/');
    const zero = await api.map({ view: 'projects', page: { size: 0 } });
    const start = follow(zero.text, 'Next');
    expect(start.arguments.page.size).toBeGreaterThan(0);
    expect(zero.answer).toMatchObject({ page: { returnedRows: 0, totalRows: 13 }, value: { choices: [], nextCall: start } });
    expect((await api.call(start.name, start.arguments)).text).toContain('wing-01');
    cpSync(seed.root, path.join(root, 'wing-14'), { recursive: true });
    const stale = await api.call(next.name, next.arguments);
    expect(stale.answer).toMatchObject({ result: 'invalid', value: { nextCall: null } });
    expect(stale.text).not.toContain('Map call:');
  } finally {
    await api.dispose();
    seed.dispose();
    rmSync(root, { recursive: true, force: true });
  }
}, 90_000);

test('route, declaration and file reads keep local and shared uses distinct across saved registration changes', async () => {
  const seed = routerReviewApp();
  const root = mkdtempSync(path.join(tmpdir(), 'map-visibility-'));
  const api = client(root);
  const save = (file: string, text: string) => writeFileSync(path.join(root, file), text);
  try {
    cpSync(seed.root, path.join(root, 'desk'), { recursive: true });
    save('desk/package.json', '{"name":"desk","dependencies":{"@aurelia/runtime-html":"2.0.0-rc.2"}}');
    save('desk/app.ts', `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import { route, RouterConfiguration } from '@aurelia/router';
import { Intake } from './intake';
import { Badge } from '../shared';
import template from './app.html';
@route({routes:[{id:'desk-route',path:'inbox',component:Intake}]})
@customElement({ name:'desk-app', template }) export class App {}
new Aurelia().register(StandardConfiguration,RouterConfiguration,Badge).app({host:document.body, component:App}).start();`);
    save('desk/app.html', '<desk-badge></desk-badge><au-viewport></au-viewport>');
    save('shared.ts', `import { customElement } from '@aurelia/runtime-html';
import template from './shared.html';
@customElement({ name:'desk-badge', template }) export class Badge {}`);
    save('shared.html', 'Shared');
    const local = `import { customElement } from '@aurelia/runtime-html';
import template from './intake.html';
@customElement({ name:'desk-badge', template:'Local' }) class Badge {}
@customElement({ name:'intake-panel', template, dependencies:[Badge] }) export class Intake {}`;
    save('desk/intake.ts', local);
    const filePath = 'desk/intake.html';
    save(filePath, '<desk-badge></desk-badge>');
    save('desk/unrelated.html', '<desk-badge></desk-badge>');

    const route = await api.map({ query: 'INBOX' });
    expect(route.answer).toMatchObject({ value: {
      counts: { root: 1, route: 1 },
      rows: [{ kind: 'route', id: 'desk-route', paths: ['inbox'], source: { filePath: 'desk/app.ts' },
        component: { className: 'Intake', template: filePath, declaration: 'desk/intake.ts' } }],
    } });
    expect(route.text).toContain('Check scope: entire project');
    const template = follow(route.text, 'Related template');
    expect(template.arguments.filePath).toBe(filePath);
    expect(route.answer).toMatchObject({ value: { templateCall: template } });
    for (const query of ['desk\\intake.html', './desk/intake.html', path.join(root, filePath)]) {
      const byPath = await api.map({ query });
      expect(byPath.text).toContain('Route id="desk-route"');
      expect(byPath.text).toContain('Check scope: entire project');
    }
    const reverse = await api.call(template.name, template.arguments);
    expect(reverse.text).toContain('Route id="desk-route"');
    expect(reverse.text).toContain('Check scope: this file');
    expect(reverse.text).not.toContain('shared.html');
    expect(JSON.stringify(reverse.answer)).not.toMatch(/kernel:|ProductHandle|componentIndex/u);
    const usage = (template: string) => expect.objectContaining({ value: expect.objectContaining({
      rows: expect.arrayContaining([expect.objectContaining({
        kind: 'use', lookup: 'desk-badge',
        consumer: expect.objectContaining({ template: filePath }),
        component: expect.objectContaining({ className: 'Badge', template }),
      })]),
    }) });
    expect(reverse.answer).toEqual(usage('desk/intake.ts'));
    const unowned = await api.map({ filePath: 'shared.html' });
    expect(unowned.answer).toMatchObject({ selection: 'absent' });
    const observed = await api.map({ filePath: 'shared.html', projectKey: 'desk' });
    expect(observed.text).toContain('desk/app.html');
    expect(observed.text).not.toContain('Check call:');
    expect(observed.answer).toMatchObject({ value: { checkCall: null } });
    const noLinks = await api.map({ filePath: 'desk/unrelated.html' });
    expect(noLinks.answer).toMatchObject({ value: { rows: [], role: 'template' } });
    expect(noLinks.text).toContain('No linked feature');

    const first = await api.map({ filePath, page: { size: 1 } });
    const next = follow(first.text, 'Next');
    expect((await api.call(next.name, next.arguments)).answer).toMatchObject({ result: 'answered' });
    expect((await api.map({ ...next.arguments, query: 'Badge' })).answer).toMatchObject({ result: 'invalid' });
    save('desk/intake.ts', local.replace('[Badge]', '[]'));
    const stale = await api.call(next.name, next.arguments);
    expect(stale.answer).toMatchObject({ result: 'invalid', value: { nextCall: null } });
    expect(stale.text).not.toContain('Check call:');
    const rerouted = await api.map({ filePath });
    expect(rerouted.answer).toEqual(usage('shared.html'));
    const shared = follow(rerouted.text, 'Related template');
    expect(shared.arguments.filePath).toBe('shared.html');
    expect((await api.call(shared.name, shared.arguments)).answer)
      .toMatchObject({ value: { authored: false, checkCall: null } });
    save('desk/intake.ts', local);
    expect((await api.map({ filePath })).answer).toEqual(usage('desk/intake.ts'));
  } finally {
    await api.dispose();
    seed.dispose();
    rmSync(root, { recursive: true, force: true });
  }
}, 90_000);

test('a size-zero file list can select a sole non-app project without treating an HTML file as a feature', async () => {
  const app = routerReviewApp();
  const api = client(app.root);
  try {
    app.save('app.ts', 'export const text = 1;');
    app.save('app.html', 'plain');
    const first = await api.map({ view: 'files', page: { size: 0 } });
    expect(first.answer).toMatchObject({ result: 'answered', page: { returnedRows: 0 }, value: { view: 'files', rows: [] } });
    const next = follow(first.text, 'Next');
    const files = await api.call(next.name, next.arguments);
    expect(files.text).toContain('app.html');
    expect(files.text).not.toContain('template owner');
  } finally {
    await api.dispose();
    app.dispose();
  }
});

test('search covers the entire feature set and does not echo unbounded route aliases', async () => {
  const app = routerReviewApp();
  const api = client(app.root);
  try {
    const long = 'a'.repeat(14_000);
    const paths = ['archive', long, 'second', 'third', 'fourth', 'last-place'];
    app.save('app.ts', declarations.replace("path:'archive'", 'path:' + JSON.stringify(paths)));
    const zero = await api.map({ query: 'last-place', page: { size: 0 } });
    expect(zero.answer).toMatchObject({ page: { returnedRows: 0, totalRows: 1 }, value: { rows: [] } });
    const start = follow(zero.text, 'Next');
    expect(start.arguments.query).toBe('last-place');
    const page = await api.call(start.name, start.arguments);
    expect(page.answer).toMatchObject({ page: { totalRows: 1 }, value: {
      rows: [{ abbreviated: true, pathCount: paths.length, source: { filePath: 'app.ts' }, kind: 'route' }],
      nextCall: null,
    } });
    expect(page.text).toContain('Abbreviated');
    expect(JSON.stringify(page)).not.toContain(long.slice(0, 400));
    const miss = await api.map({ query: 'no-such-route' });
    expect(miss.answer).toMatchObject({ value: { rows: [], templateCall: null } });
    expect(miss.text).toContain('applied routes');
  } finally {
    await api.dispose();
    app.dispose();
  }
}, 90_000);

test('file maps and project browsing preserve the exact scope of the next task', async () => {
  const app = routerReviewApp();
  const api = client(app.root);
  try {
    const files = await api.map({ view: 'files', page: { size: 1 } });
    const show = follow(files.text, 'Map');
    const again = follow(files.text, 'Next');
    expect(files.answer).toMatchObject({ value: { rows: [{ filePath: 'app.html', mapCall: show }], nextCall: again } });
    const second = await api.call(again.name, again.arguments);
    expect(second.text).toContain('app.ts');
    const feature = await api.call(show.name, show.arguments);
    const check = follow(feature.text, 'Check');
    expect(check.arguments.filePath).toBe(path.join(app.root, 'app.html'));
    expect(feature.answer).toMatchObject({ value: {
      role: 'template', rows: expect.arrayContaining([expect.objectContaining({
        elementName: 'router-app', template: 'app.html', registration: 'app.ts', declaration: 'app.ts',
      })]), checkCall: check,
    } });
    expect((await api.call(check.name, check.arguments)).answer).toMatchObject({ result: 'answered' });
    expect((await api.call('aurelia_check', { filePath: 'app.html', projectKey: 'different' })).answer)
      .toMatchObject({ selection: 'absent' });
    expect((await api.map({ filePath: 'absent.html' })).answer).toMatchObject({ selection: 'absent' });
    expect((await api.map({ view: 'features', page: again.arguments.page })).answer)
      .toMatchObject({ result: 'invalid', value: { nextCall: null } });
  } finally {
    await api.dispose();
    app.dispose();
  }
}, 90_000);

test('the feature map, input contract and file check reuse the compiler but a broad request still sees the peer', async () => {
  const app = routerReviewApp();
  const sessions = new SemanticRuntimeSessionRegistry();
  const tasks = aureliaTaskOperations(sessions);
  const scope = { workspaceRoot: app.root };
  const ask = async (name: string, args: object) => {
    const reply = await tasks.find(task => task.name === name)!.invoke({ ...scope, ...args });
    return reply.structuredContent.value;
  };
  const opened = () => sessions.overview(scope, { cachedAppLimit: 2 },
    value => value.sessions[0]!.analysisCache!.value);
  const template = '<price-box amount.bind="total"></price-box><audit-box></audit-box>';
  const owner = `import { Aurelia, StandardConfiguration, customElement, bindable } from '@aurelia/runtime-html';
import template from './app.html';
import audit from './audit.html';
@customElement({ name: 'price-box', template: 'price' }) class Price { @bindable amount = 0; }
@customElement({ name: 'audit-box', template: audit }) class Audit { value = 2; }
@customElement({ name: 'desk', template, dependencies: [Price, Audit] }) class Desk { total = 2; }
new Aurelia().register(StandardConfiguration).app({ host: document.body, component: Desk }).start();`;
  const here = { filePath: 'app.html', offset: template.indexOf('amount') };
  app.save('app.ts', owner);
  app.save('app.html', template);
  app.save('audit.html', '<p>${absent}</p>');
  try {
    const first = await ask('aurelia_map', { query: 'price-box', page: { size: 1 } });
    expect(first).toMatchObject({ value: {
      rows: [{ kind: 'use', component: { className: 'Price' } }], nextCall: { name: 'aurelia_map' },
    } });
    expect(await opened()).toMatchObject({ compactOwnershipCount: 1, cachedAppCount: 0 });
    const direct = await ask('aurelia_explain', here);
    expect(direct).toMatchObject({ value: { selectedBindable: { usageEffectiveMode: 'toView' } } });
    const contract = await ask('aurelia_explain', { ...here, view: 'bindables' });
    expect(contract).toMatchObject({ value: { rows: [{ name: 'amount', valueType: 'number' }] } });
    expect(await ask('aurelia_check', { filePath: here.filePath })).toMatchObject({
      coverage: 'complete', value: { rows: [], templateScope: { representedFiles: 1 } },
    });
    const follow = (first as { value: { nextCall: { arguments: object } } }).value.nextCall;
    expect(await ask('aurelia_map', follow.arguments)).toMatchObject({ result: 'answered',
      value: { rows: [{ kind: 'component', className: 'Price' }] } });
    expect(await opened()).toMatchObject({ cachedApps: [{ runtimeTemplateFileCount: 1 }] });
    const all = await ask('aurelia_check', {});
    expect(all).toMatchObject({ value: { rows: expect.arrayContaining([
      expect.objectContaining({ source: expect.objectContaining({ path: 'audit.html' }) }),
    ]) } });
    expect((await opened()).cachedApps[0]).not.toHaveProperty('runtimeTemplateFileCount');
    expect(await ask('aurelia_map', follow.arguments)).toMatchObject({ result: 'answered',
      value: { rows: [{ kind: 'component', className: 'Price' }] } });

    // The unpaged task still issues a page if the byte cap or the default size clips it.
    app.save('app.html', template + Array.from({ length: 10 }, (_, i) => '<i>${unknown' + i + '}</i>').join(''));
    const findings = await ask('aurelia_check', { filePath: here.filePath });
    const tail = (findings as { value: { nextCall: { arguments: object } } }).value.nextCall;
    expect(tail).toBeTruthy();
    await ask('aurelia_explain', { filePath: 'audit.html', offset: 6 });
    expect(await ask('aurelia_check', tail.arguments)).toMatchObject({ result: 'answered', page: { totalRows: 10 } });
    app.save('app.html', template);
    expect(await ask('aurelia_check', tail.arguments)).toMatchObject({ result: 'invalid' });

    // The full catalog knows the peer, but no cursor has requested it in this
    // generation. A direct contract probe must acquire that subject first.
    app.save('audit.html', '<p>${value}</p>');
    await ask('aurelia_explain', here);
    const [active] = (await opened()).cachedApps;
    expect(active).toMatchObject({ runtimeTemplateFileCount: 1 });
    const peer = await sessions.run(scope, ({ runtime }) => runtime.answerAppQuery({
      projectKey: active!.projectKey, kind: 'template-resource-availability', includeTypeSurfaces: true,
      cursor: { filePath: path.join(app.root, 'audit.html'), line: 0, character: 6, offset: 6 },
      inquiryProfile: 'mcp-orientation', appRetention: 'retain-app',
    }));
    expect(peer).toMatchObject({ result: 'answered', selection: 'exact',
      value: { selectedTemplate: { definitionName: 'audit-box', source: { path: 'audit.html' } } } });
  } finally { await sessions.disposeAll(); app.dispose(); }
}, 90_000);

test('file pages use the admitted project root without evaluating a build profile', async () => {
  const app = routerReviewApp();
  const tmp = mkdtempSync(path.join(tmpdir(), 'task-map-source-root-'));
  const root = path.join(tmp, 'workspace');
  const factor = path.join(tmp, 'factor.ts');
  const api = client(root);
  const build = vi.spyOn(SemanticRuntime.prototype, 'buildProfile');
  try {
    for (const id of ['desk', 'peer']) {
      app.save('package.json', JSON.stringify({ name: id, dependencies: { '@aurelia/runtime-html': '2.0.0-rc.2' } }));
      cpSync(app.root, path.join(root, id), { recursive: true });
    }
    writeFileSync(factor, 'export const factor = 1;');
    writeFileSync(path.join(root, 'peer/vite.config.ts'),
      "import { factor } from '../../factor'; export default { define: { VALUE: factor } };");
    const selector = { projectKey: 'peer', view: 'files' };
    const empty = await api.map({ ...selector, page: { size: 0 } });
    expect(empty.answer).toMatchObject({ value: { rows: [], projectRoot: path.join(root, 'peer') } });
    const first = await api.map({ ...selector, page: { size: 1 } });
    expect(first.answer).toMatchObject({ value: { rows: [{ filePath: 'peer/app.html' }] } });
    const next = follow(first.text, 'Next');
    // This cold listing describes source membership. An external build-only
    // dependency is not a second issuer; a new source in the project is relevant.
    writeFileSync(factor, 'export const factor = 2;');
    const page = await api.call(next.name, next.arguments);
    expect(page.answer).toMatchObject({ value: { rows: [{ filePath: 'peer/app.ts' }] } });
    writeFileSync(path.join(root, 'peer/added.ts'), 'export const added = true;');
    expect((await api.call(next.name, next.arguments)).answer).toMatchObject({ result: 'invalid', value: { nextCall: null } });
    expect(build).not.toHaveBeenCalled();
  } finally {
    build.mockRestore();
    await api.dispose();
    app.dispose();
    rmSync(tmp, { recursive: true, force: true });
  }
}, 60_000);
