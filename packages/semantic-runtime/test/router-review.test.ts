import { afterEach, expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { SemanticAppQueryKind as Q } from '../src/api/contracts.js';
import type * as Contracts from '../src/api/contracts.js';
import { chained, declarations, links, parameterLinks, routerReviewApp } from './support/router-review-app.js';

const cleanups: (() => void)[] = [];
afterEach(() => { for (const dispose of cleanups.splice(0)) dispose(); });
function project() {
  const app = routerReviewApp();
  cleanups.push(app.dispose);
  return app;
}
async function open(workspaceRoot: string) {
  const runtime = await createSemanticRuntime({ workspaceRoot });
  cleanups.push(() => runtime.retireWorkspaceIncarnation());
  return runtime.openApp({ analysisDepth: 'binding-observation' });
}
function inspect(app: Awaited<ReturnType<typeof open>>, line: number, template = links, compare = false) {
  const lines = template.split('\n');
  const character = lines[line]!.indexOf('"') + (lines[line]!.includes('route: ') ? 9 : 2);
  const offset = lines.slice(0, line).reduce((sum, text) => sum + text.length + 1, character);
  return app.ask({
    kind: Q.TemplateCursorInfo, cursor: { filePath: 'app.html', line, character, offset },
    ...(compare ? { routerComparison: 'redesign-2595' as const } : {}),
  }).value as Contracts.SemanticTemplateCursorInfoResult;
}

// Click results from RC.2 (route-tree.ts createAndAppendNodes), not snapshots of analyzer output.
test('childless id beats a colliding path; an id edit changes the winner without an HTML edit', async () => {
  const { root, save } = project();
  for (const id of ['reports', 'records', 'reports']) {
    save('app.ts', declarations.replace("id:'reports'", "id:'" + id + "'"));
    const app = await open(root);
    const collision = id === 'reports';
    const targetKind = collision ? 'route-id' : 'route-path';
    const routeConfigId = collision ? id : 'report-list';
    for (const line of [0, 1]) {
      expect(inspect(app, line).selectedRouteTarget).toMatchObject({ targetKind, routeConfigId });
    }
    const before = inspect(app, 0);
    expect(before.routerComparison).toBeUndefined();
    const completion = app.ask({
      kind: Q.TemplateCompletions, cursor: { filePath: 'app.html', line: 0, character: 10, offset: 10 },
    }).value as Contracts.SemanticTemplateCompletionResult;
    const routes = completion.candidates.filter(row => row.candidateKind === 'router-route');
    const reports = routes.filter(row => row.name === 'reports');
    expect(reports).toHaveLength(1);
    expect(reports[0]?.summary).toContain(collision ? 'Archive' : 'Report');
    expect(routes.some(row => row.name === 'router-app' || row.name === 'items/:id')).toBe(false);
    const bare = inspect(app, 0, links, true).routerComparison!;
    expect(bare).toMatchObject({
      target: 'redesign-2595', installedVersion: '2.0.0-rc.2', slot: 'primary',
      status: collision ? 'changed' : 'unchanged',
      installed: { href: '/reports', click: { component: collision ? 'Archive' : 'Report' } },
      preview: { href: '/reports', click: { component: 'Report', address: '/reports' } },
      withLegacyUrlSyntax: { reloadAfterClick: { component: collision ? 'Archive' : 'Report' } },
    });
    if (collision) expect(bare.alternatives).toMatchObject([{ value: 'route: reports', href: '/archive' }]);
    expect(inspect(app, 0)).toEqual(before);
    expect(inspect(app, 1, links, true).routerComparison).toMatchObject({
      slot: 'route', status: 'changed',
      preview: { href: collision ? '/archive' : null, click: collision ? { component: 'Archive' } : null },
    });
    expect(inspect(app, 2, links, true).routerComparison?.status).toBe('unchanged');
    expect(inspect(app, 2).selectedRouteTarget).toMatchObject({ targetKind: 'route-path', routeConfigId: id });
    expect((app.ask({ kind: Q.RouterIssues }).value as Contracts.SemanticRouterIssuesResult).rows).toHaveLength(0);
    const paths = (app.ask({ kind: Q.RecognizedRoutes }).value as Contracts.SemanticRecognizedRoutesResult).rows.map(row => row.path).sort();
    const winner = collision ? 'archive' : 'reports';
    expect(paths).toEqual(['archive', winner, winner].sort());
    const nodes = (app.ask({ kind: Q.RouteNodes }).value as Contracts.SemanticRouteNodesResult).rows.filter(row => row.parentLabel != null);
    expect(nodes.filter(row => row.componentName === 'archive-route')).toHaveLength(collision ? 3 : 1);
    expect(nodes.filter(row => row.componentName === 'report-route')).toHaveLength(collision ? 0 : 2);
  }
}, 90_000);

test('two actual missing links, one repair and restoration keep independent diagnostics', async () => {
  const { root, save } = project();
  for (const count of [2, 1, 2]) {
    save('app.html', links.replace('route: reports', 'typo').replace('reports', count === 2 ? 'typo' : 'archive'));
    const app = await open(root);
    const issues = (app.ask({ kind: Q.RouterIssues }).value as Contracts.SemanticRouterIssuesResult).rows.filter(row => row.frameworkErrorCode === 'AUR3401');
    expect(issues).toHaveLength(count);
    expect(new Set(issues.map(row => row.source?.start)).size).toBe(count);
    expect((app.ask({ kind: Q.AppDiagnostics }).value as Contracts.SemanticAppDiagnosticsResult).rows.filter(row => row.frameworkErrorCode === 'AUR3401')).toHaveLength(count);
  }
}, 90_000);

test('a shadowing LoadCustomAttribute or absent router contributes no router sites', async () => {
  const { root, save } = project();
  const local = declarations.replace('@route(', "@customAttribute('load') class LoadCustomAttribute {}\n@route(")
    .replace("name:'router-app',", "name:'router-app', dependencies:[LoadCustomAttribute],");
  for (const source of [local, declarations, declarations.replace(',RouterConfiguration)', ')'), local]) {
    save('app.ts', source);
    const app = await open(root);
    const count = source === declarations ? 3 : 0;
    expect((app.ask({ kind: Q.ControlUseInventory }).value as Contracts.SemanticControlUseInventoryResult).rows.filter(row => row.targetAttribute === 'load')).toHaveLength(count);
    expect((app.ask({ kind: Q.ViewportInstructionTrees }).value as Contracts.SemanticViewportInstructionTreesResult).rows).toHaveLength(count);
    expect((app.ask({ kind: Q.RecognizedRoutes }).value as Contracts.SemanticRecognizedRoutesResult).rows).toHaveLength(count);
    expect((app.ask({ kind: Q.RouterIssues }).value as Contracts.SemanticRouterIssuesResult).rows).toHaveLength(0);
    if (!count) {
      expect(inspect(app, 0).selectedRouteTarget).toBeNull();
      expect(inspect(app, 0, links, true).routerComparison).toBeUndefined();
    }
  }
}, 90_000);

test('a fresh address is a new lookup, including a second id shadowing the generated path', async () => {
  const { root, save } = project();
  save('app.ts', chained);
  const app = await open(root);
  for (const line of [0, 1]) {
    const review = inspect(app, line, links, true).routerComparison!;
    expect(review.installed).toMatchObject({
      click: { component: 'Archive', address: '/archive' },
      reloadAfterClick: { component: 'Further', address: '/more' },
      copiedHref: { component: 'Archive' },
    });
    expect(review.alternatives).toHaveLength(0);
    expect(review.withLegacyUrlSyntax).toMatchObject({
      href: line === 0 ? '/reports' : '/archive',
      click: { component: line === 0 ? 'Report' : 'Archive' },
      savedAddress: { component: 'Archive' },
      copiedHref: { component: line === 0 ? 'Archive' : 'Further' },
      reloadAfterClick: { component: line === 0 ? 'Archive' : 'Further' },
    });
  }
}, 60_000);

test('named viewport punctuation becomes parameter data; legacy reads, clicks and reloads differ', async () => {
  const { root, save } = project();
  save('app.html', parameterLinks);
  for (const hash of [false, true]) {
    save('app.ts', hash ? declarations.replace(',RouterConfiguration)', ',RouterConfiguration.customize({useUrlFragmentHash:true}))') : declarations);
    const app = await open(root);
    const base = hash ? '/#/' : '/';
    for (const line of [0, 1]) {
      const review = inspect(app, line, parameterLinks, true).routerComparison!;
      const href = base + 'items/42@main';
      const original = { parameters: { id: '42' }, viewport: 'main' };
      const absorbed = { parameters: { id: '42@main' }, viewport: 'main' };
      const escaped = { ...absorbed, address: base + 'items/42%40main' };
      expect(review).toMatchObject({
        status: 'changed', slot: line === 0 ? 'primary' : 'href',
        installed: { href, click: { ...original, address: href } },
        preview: { href, click: absorbed, savedAddress: absorbed, reloadAfterClick: absorbed },
        withLegacyUrlSyntax: { href, click: escaped, savedAddress: original, copiedHref: original, reloadAfterClick: escaped },
        alternatives: [{ value: 'items/42', href: base + 'items/42' }],
      });
    }
    const plain = inspect(app, 2, parameterLinks, true).routerComparison!;
    expect(plain.installed?.click?.address).toBe(base + 'items/42@main');
    expect(plain.preview?.click?.address).toBe(base + 'items/42');
  }
}, 60_000);

test('live values, changed primary lowering, unclosed routes, viewport fallback and full residue are not clean results', async () => {
  const { root, save } = project();
  const dynamic = [
    '<a load.bind="destination">bound</a>',
    '<a load="route: reports; context.bind: where">context</a>',
    '<a load="unknown">unknown</a>',
    '<au-viewport></au-viewport>',
  ].join('\n');
  save('app.html', dynamic);
  save('app.ts', declarations.replace('class App {}', 'class App { getRouteConfig() { return window.routes; } }'));
  const app = await open(root);
  for (const line of [0, 1, 2]) {
    expect(inspect(app, line, dynamic, true).routerComparison).toMatchObject({
      status: 'unknown', preview: null, alternatives: [],
    });
  }
  expect(app.emission.routeRecognition.readIssues()).toHaveLength(0);
  save('app.ts', declarations.replace("path:'archive'", "path:''"));
  for (const fallback of [true, false]) {
    save('app.html', dynamic.replace('<au-viewport>', fallback ? '<au-viewport fallback="reports">' : '<au-viewport>'));
    const rebuilt = await open(root);
    expect(rebuilt.emission.routeRecognition.readIssues().filter(issue => issue.path === 'unknown')).toHaveLength(fallback ? 0 : 1);
  }
}, 90_000);


test('the explicit slot cannot borrow a bare recommendation when viewport punctuation is data', async () => {
  const { root, save } = project();
  const template = parameterLinks.replace('load="items/42@main"', 'load="route: items/42@main"');
  save('app.html', template);
  const review = inspect(await open(root), 0, template, true).routerComparison!;
  expect(review.preview).toMatchObject({ href: null, click: null });
  expect(review.withLegacyUrlSyntax?.click).toBeNull();
  expect(review.alternatives).toMatchObject([{ value: 'items/42', href: '/items/42' }]);
  expect(review.hoverLines.join(' ')).not.toMatch(/click writes|undefined|%40/);
  const alternative = template.replace('route: items/42@main', review.alternatives[0]!.value);
  save('app.html', alternative);
  const checked = inspect(await open(root), 0, alternative, true).routerComparison!;
  expect(checked.preview?.click?.parameters).toEqual(review.installed?.click?.parameters);
  expect(checked.preview?.href).not.toBe(review.installed?.href);
}, 60_000);

test('a slash chain is a path on RC.2 even when the preview accepts the whole spelling as an id', async () => {
  const { root, save } = project();
  const template = links.replaceAll('reports', 'items/42');
  save('app.html', template);
  save('app.ts', declarations.replace("id:'reports'", "id:'items/42'"));
  const app = await open(root);
  expect(inspect(app, 0, template, true).routerComparison?.status).toBe('unchanged');
  const review = inspect(app, 1, template, true).routerComparison!;
  expect(review).toMatchObject({
    installed: { href: '/items/42', click: { component: 'Item', match: 'path', parameters: { id: '42' } } },
    preview: { href: '/archive', click: { component: 'Archive', match: 'id' } },
  });
  expect(review.reason).toMatch(/RC\.2 matches .*path.*preview selects .*id/);
  expect(review.hoverLines.join(' ')).not.toMatch(/same href|id wins before path/i);
}, 60_000);

test('dynamic hash options cannot use defaults as a closed address proof', async () => {
  const { root, save } = project();
  for (const config of ['{useUrlFragmentHash: window.flag}', 'window.settings']) {
    save('app.ts', declarations.replace(',RouterConfiguration)', ',RouterConfiguration.customize(' + config + '))'));
    const app = await open(root);
    expect(inspect(app, 0, links, true).routerComparison).toMatchObject({ status: 'unknown', alternatives: [] });
  }
}, 60_000);

test('a retry by id does not swallow child instructions or re-interpret a generated alias', async () => {
  const { root, save } = project();
  save('app.html', '<a load="reports/typo">missing child</a>\n<au-viewport></au-viewport>');
  save('app.ts', declarations
    .replace("template:'Archive'", "template:'<au-viewport></au-viewport>'")
    .replace("path:'archive',component:Archive", "path:'archive',component:Archive,routes:[{path:'valid',component:Item}]")
    .replace("id:'report-list',path:'reports'", "id:'report-list',path:'elsewhere'"));
  const app = await open(root);
  expect(app.emission.routeTree.readRouteNodes().filter(node => node.parent != null)).toHaveLength(0);
  expect(app.emission.routeRecognition.readIssues().map(issue => issue.path)).toEqual(['typo']);

  save('app.html', '<a load="route: reports; params.bind: {a:1, b:2}">alias</a>\n<au-viewport></au-viewport>');
  save('app.ts', declarations.replace("path:'archive'", "path:['stats','stats/:a/:b','stats/:a']"));
  const alias = await open(root);
  expect(alias.emission.routeRecognition.readRecognizedRoutes().map(row => row.path)).toEqual(['stats/1']);
  const nodes = alias.emission.routeTree.readRouteNodes().filter(node => node.parent != null);
  expect(nodes).toMatchObject([{ params: [{ name: 'a', value: '1' }], queryParams: [{ name: 'b', value: '2' }] }]);
}, 60_000);


test('a literal id containing the old viewport suffix is not itself a changed parameter', async () => {
  const { root, save } = project();
  const template = parameterLinks.replace('load="items/42@main"', 'load="route: items/42@main"');
  save('app.html', template);
  save('app.ts', declarations.replace("id:'reports'", "id:'items/42@main'"));
  const app = await open(root);
  const review = inspect(app, 0, template, true).routerComparison!;
  expect(review).toMatchObject({
    installed: { click: { component: 'Item', parameters: { id: '42' } } },
    preview: { href: '/archive', click: { component: 'Archive', match: 'id', parameters: {} } },
    withLegacyUrlSyntax: {
      savedAddress: { component: 'Item', parameters: { id: '42' } },
      reloadAfterClick: { component: 'Archive', address: '/archive' },
    },
    alternatives: [{ value: 'items/42', href: '/items/42' }],
  });
  expect(review.reason).toContain('entire id');
  expect(review.hoverLines.join(' ')).not.toContain('42%40main');
  expect(inspect(app, 1, template, true).routerComparison?.preview?.click).toMatchObject({
    component: 'Item', parameters: { id: '42@main' },
  });
}, 60_000);

test('fallback strings try the applied child table before element lookup; a closed miss still reports', async () => {
  const { root, save } = project();
  for (const name of ['reports', 'archive', 'items/42', 'not-registered']) {
    save('app.ts', declarations.replace('routes:[', "fallback:'" + name + "', routes:["));
    const app = await open(root);
    const issues = (app.ask({ kind: Q.RouterIssues }).value as Contracts.SemanticRouterIssuesResult).rows;
    expect(issues.map(issue => issue.frameworkErrorCode)).toEqual(name === 'not-registered' ? ['AUR3552'] : []);
  }
}, 90_000);

test('both cursor projections respect a guarded destination and competing address writers', async () => {
  const { root, save } = project();
  const competing = links.replace('load="reports"', `load="reports" href.bind="'archive'"`);
  for (const [source, template, check] of [
    [declarations.replace('class Archive {}', 'class Archive { canLoad() { return false; } }'), links, /guard/i],
    [declarations, competing, /host|intercept|attribute/i],
  ] as const) {
    save('app.ts', source);
    save('app.html', template);
    const app = await open(root);
    for (const routerComparison of ['redesign-2595', 'redesign-2595-a46dfd2565'] as const) {
      const cursor = { filePath: 'app.html', line: 0, character: 10, offset: 10 };
      const result = app.ask({ kind: Q.TemplateCursorInfo, cursor, routerComparison }).value as Contracts.SemanticTemplateCursorInfoResult;
      expect(result.routerComparison).toMatchObject({ status: 'unknown', reason: expect.stringMatching(check),
        installed: null, preview: null, withLegacyUrlSyntax: null, alternatives: [] });
    }
  }
}, 90_000);
