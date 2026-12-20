import { mkdirSync, readFileSync, renameSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { routerInterpretation } from '../src/router/interpretation.js';
import { FREEZE_PROFILE, LATEST_ROUTER_MIGRATION_TARGET, SEMANTIC_FRAMEWORK_TARGETS } from '../src/framework/versions.js';
import { frameworkRules } from '../src/framework/release-rules.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import {
  SemanticAppQueryKind as Q, type SemanticRouterOptionsResult, type SemanticTemplateCursorInfoResult,
} from '../src/api/contracts.js';
import { ManagedSemanticWorkspaceSession } from '../src/index.js';
import { routerFrameworkObservations } from '../src/api/router-comparison.js';
import { declarations, links, parameterLinks, renamed, routerReviewApp } from './support/router-review-app.js';

const rc0 = '2.0.0-rc.0';
const rc1 = '2.0.0-rc.1';
const rc2 = '2.0.0-rc.2';
const master = 'master-af62886741';
const proposal = 'redesign-2595';
test('router owners and release reports use the same three cells on every supported target', () => {
  for (const target of SEMANTIC_FRAMEWORK_TARGETS) {
    const rules = new Map(frameworkRules(target, []).map(row => [row.id, row.state]));
    const active = routerInterpretation(target)!;
    expect(rules.get('router.convention-id')).toBe(active.conventionId ? 'enabled' : 'disabled');
    expect(rules.get('router.lazy-factory')).toBe(active.deferredFactory ? 'enabled' : 'disabled');
    expect(rules.get('router.link')).toBe(active.splitPathAndIdentity ? 'enabled' : 'disabled');
  }
  expect(routerInterpretation(null)).toBeNull();
});

const cleanups: (() => void)[] = [];
afterEach(() => { for (const dispose of cleanups.splice(0).reverse()) dispose(); });

// Install just a local declaration fixture for resolution and replacement tests.
// No executable router is loaded; expected config values are from native RC controls.
function fixture() {
  const app = routerReviewApp();
  cleanups.push(app.dispose);
  const local = 'node_modules/@aurelia/router';
  const dependency = (name: string, version: string, parent = '') => {
    const dir = parent + 'node_modules/@aurelia/' + name;
    mkdirSync(path.join(app.root, dir), { recursive: true });
    app.save(dir + '/package.json', JSON.stringify({ name: '@aurelia/' + name, version, types: 'index.d.ts' }));
    app.save(dir + '/index.d.ts', name === 'runtime-html' ? `
      export declare class Aurelia {
        register(...args: unknown[]): this;
        app(root: unknown): this;
        start(): Promise<void>;
      }
      export declare const StandardConfiguration: object;
      export declare function customElement(value: unknown): ClassDecorator;
      export declare function customAttribute(value: unknown): ClassDecorator;
    ` : 'export {};');
  };
  mkdirSync(path.join(app.root, local), { recursive: true });
  const tsconfig = JSON.parse(readFileSync(path.join(app.root, 'tsconfig.json'), 'utf8'));
  tsconfig.compilerOptions.paths = {
    '@aurelia/*': ['./node_modules/@aurelia/*/index.d.ts'],
    '@aurelia/kernel': [path.resolve(import.meta.dirname, '../node_modules/@aurelia/kernel/dist/types/index.d.ts').replaceAll('\\', '/')],
  };
  app.save('tsconfig.json', JSON.stringify(tsconfig));
  // The key exists on all three releases. A nominal InterfaceSymbol is what
  // lets the creating task and the registered singleton refer to the same key.
  app.save(local + '/index.d.ts', `
    export declare const IRouter: import('@aurelia/kernel').InterfaceSymbol<IRouter>;
    export interface IRouter {}
    export declare const RouterConfiguration: { customize(config: object): object };
    export declare function route(config: unknown): ClassDecorator;
  `);
  const install = (version: string, name = '@aurelia/router') => {
    app.save(local + '/package.json', JSON.stringify({ name, version, types: 'index.d.ts' }));
    dependency('runtime-html', version);
    dependency('route-recognizer', version);
  };
  const select = (frameworkProfile: string) =>
    app.save('aurelia.project.json', JSON.stringify({ version: 2, frameworkProfile }));
  install(rc2);
  const open = async () => {
    const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
    cleanups.push(() => runtime.retireWorkspaceIncarnation());
    const opened = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const options = (opened.ask({ kind: Q.RouterOptions }).value as SemanticRouterOptionsResult).rows[0];
    const observations = routerFrameworkObservations(runtime.workspace.store, opened.emission);
    const cursor = (line: number) => opened.ask({
      kind: Q.TemplateCursorInfo, cursor: { filePath: 'app.html', line, character: line === 1 ? 17 : 10 },
      routerComparison: proposal,
    }).value as SemanticTemplateCursorInfoResult;
    return { runtime, opened, cursor, options, observations };
  };
  return { ...app, install, select, open, dependency };
}

const convention = declarations.replace('@route({routes:[', `
@customElement({name:'plain-child',template:'Child'}) class PlainChild { static nav = false; }
@route({path:'named'})
@customElement({name:'named-child',template:'Named'}) class NamedChild { static nav = false; }
@route('short')
@customElement({name:'short-child',template:'Short'}) class ShortChild { static nav = false; }
@route({routes:[PlainChild, NamedChild, ShortChild, { path:'mount', component:PlainChild },`);

test('RC.0/1 bare children differ from mounts, RC.2 derives the convention id and respects static nav', async () => {
  const app = fixture();
  app.save('app.ts', convention);
  for (const version of [rc0, rc1, rc2]) {
    app.install(version);
    const { opened, options, cursor, observations } = await app.open();
    expect(options).toMatchObject({ installedRouterVersion: version, activeProfile: version });
    const applied = opened.emission.routes.readRouteConfigs().filter(row => row.stage === 'applied');
    const config = (value: string) => applied.find(row => row.paths[0] === value)!;
    expect(config('plain-child')).toMatchObject({ id: version === rc2 ? 'plain-child' : null, nav: version !== rc2 });
    expect(config('plain-child').idSourceAddressHandle == null).toBe(version !== rc2);
    expect(config('named')).toMatchObject({ id: 'named', nav: version !== rc2 });
    expect(config('short')).toMatchObject({ id: 'short', nav: false });
    expect(config('mount').id).toBe('mount');
    const plain = observations.find(row => row.rule === 'router.convention-id' && row.value.includes('PlainChild'));
    expect(plain?.message).toContain(version === rc2 ? 'key "plain-child"' : 'key "router-app/plain-child"');
    expect(cursor(0).selectedRouteTarget?.routeConfigId).toBe('reports');
    expect(cursor(0).routerComparison).toMatchObject({
      activeProfile: version, installedVersion: version, status: 'changed',
      installed: { click: { component: 'Archive' } }, preview: { click: { component: 'Report' } },
    });
  }
}, 90_000);

test('a configuration export without a resolver key cannot authorize a cursor comparison', async () => {
  const app = fixture();
  const file = 'node_modules/@aurelia/router/index.d.ts';
  app.save(file, readFileSync(path.join(app.root, file), 'utf8')
    .replace("export declare const IRouter: import('@aurelia/kernel').InterfaceSymbol<IRouter>;", ''));
  const { cursor, runtime, opened } = await app.open();
  const row = runtime.routerMigration({ projectKey: opened.emission.project.projectKey, target: proposal }).value.rows[0]!;
  expect(row.status).toBe('unknown');
  expect(row.reason).toContain('IRouter provider');
  expect(cursor(0).routerComparison).toMatchObject({ status: 'unknown', reason: row.reason, alternatives: [] });
}, 60_000);

test('managed href and load adopted the deployment base in different releases', async () => {
  const app = fixture();
  app.save('app.ts', declarations.replace(',RouterConfiguration)', ",RouterConfiguration.customize({basePath:'/app/',useUrlFragmentHash:true}))"));
  const text = links.replace('load="route: reports"', 'href="reports"');
  app.save('app.html', text);
  for (const version of [rc0, rc1, rc2]) {
    app.install(version);
    const { observations } = await app.open();
    const rows = observations.filter(row => row.rule === 'router.link');
    const find = (attribute: string) => rows.find(row => text.slice(row.start, row.end) === attribute)!;
    const load = find('load="reports"');
    const href = find('href="reports"');
    expect(load.value).toContain(version === rc2 ? 'href /app/#/reports' : 'href /#/reports');
    expect(href.value).toContain(version === rc0 ? 'href /#/reports' : 'href /app/#/reports');
    expect(load.value).toContain('writes /app/#/archive');
    expect(load.filePath).toBe(path.join(app.root, 'app.html'));
  }
}, 90_000);

// Factory timing and id priority changed separately. A component can
// supply a competing id unless its parent fixes a different one.
test.each([
  [rc0, 'installed', false, false],
  [rc1, 'installed', false, false],
  [rc2, 'installed', false, false],
  [rc2, master, true, false],
  [rc2, proposal, true, true],
  [rc2, LATEST_ROUTER_MIGRATION_TARGET, true, true],
  [rc2, FREEZE_PROFILE, true, true],
] as const)('factory evidence and string priority: %s using %s', async (version, profile, deferred, split) => {
  const app = fixture();
  app.install(version);
  app.select(profile);
  app.save('later.ts', `import { route } from '@aurelia/router';
    import { customElement } from '@aurelia/runtime-html';
    @route({id:'reports'})
    @customElement({name:'later-view',template:'Later'}) export class Later {}`);
  const source = (id: string) => declarations.replace('routes:[', `routes:[{${id}path:'later',component:()=>import('./later')},`);
  app.save('app.ts', source(''));
  const uncertain = await app.open();
  expect(uncertain.options).toMatchObject({ installedRouterVersion: version, activeProfile: profile === 'installed' ? version : profile });
  const lazy = uncertain.observations.filter(row => row.rule === 'router.lazy-factory');
  expect(lazy).toHaveLength(1);
  expect(lazy[0]?.message).toContain(deferred ? 'deferred until' : 'during route table setup');
  const bare = uncertain.cursor(0).selectedRouteTarget;
  if (split) expect(bare?.routeConfigId).toBe('report-list');
  else expect(bare).toBeNull();
  expect(uncertain.cursor(1).selectedRouteTarget).toBeNull();
  const identity = uncertain.observations.find(row => row.rule === 'router.link' && row.start === links.indexOf('load="route:'));
  expect(identity).toMatchObject({ state: 'unknown', value: expect.stringContaining('discovery') });

  app.save('app.ts', source("id:'later',"));
  const disjoint = await app.open();
  expect(disjoint.cursor(0).selectedRouteTarget?.routeConfigId).toBe(split ? 'report-list' : 'reports');
  expect(disjoint.cursor(1).selectedRouteTarget?.routeConfigId).toBe('reports');
  const explicit = disjoint.observations.find(row => row.rule === 'router.link' && row.start === links.indexOf('load="route:'));
  expect(explicit).toMatchObject({ state: 'known', value: expect.stringContaining('click Archive via id') });
}, 90_000);

test('persistent redesign is not master: explicit identity misses and @main data do not use RC fallback', async () => {
  const app = fixture();
  app.select(proposal);
  app.save('app.ts', renamed);
  const missing = await app.open();
  expect(missing.cursor(1).selectedRouteTarget).toBeNull();
  const failure = missing.observations.find(row => row.rule === 'router.link' && row.start === links.indexOf('load="route:'));
  expect(failure?.state).toBe('known');
  expect(failure?.value).toMatch(/no generated href; click not inferred/i);
  expect(failure?.value).toContain('AUR3405');
  expect(missing.opened.emission.routeRecognition.readIssues()).toHaveLength(0);
  app.save('app.html', parameterLinks);
  const param = await app.open();
  expect(param.opened.emission.routeRecognition.readRecognizedRoutes()[0]?.parameters[0]?.value).toBe('42@main');
  expect(param.observations.filter(row => row.rule === 'router.link')[0]?.value).toContain('id=42@main');
}, 90_000);

test('profile and package changes invalidate old report receipts without changing HTML or TS', async () => {
  const app = fixture();
  const session = new ManagedSemanticWorkspaceSession({ workspaceRoot: app.root });
  const read = () => session.runWithReceipt(({ runtime }) => {
    const projectKey = runtime.summary({ projectPage: { size: 1 } }).value.projects[0]!.projectKey;
    return runtime.frameworkReport({ projectKey, compareTo: proposal }).value;
  });
  const first = await read();
  try {
    expect(first.value.changes.some(change => change.rule === 'router.link' && change.before?.includes('Archive'))).toBe(true);
    expect(first.value.unchanged.some(row => row.rule === 'router.link' && row.value.includes('/archive'))).toBe(true);
    app.select(proposal);
    expect(await session.run(({ tryAbsorbReceipt }) => tryAbsorbReceipt(first.receipt))).toBe(false);
    const changed = await read();
    try {
      expect(changed.value.active.observations.some(row => row.rule === 'router.link' && row.value.includes('click Report'))).toBe(true);
      expect(changed.value.changes).toHaveLength(0);
    } finally { changed.receipt.dispose(); }
    app.select('installed');
    app.install('99.0.0');
    const unknown = await read();
    try {
      expect(unknown.value.active.observations.filter(row => row.rule === 'router.link').map(row => row.state))
        .toEqual(['unknown', 'unknown', 'unknown']);
      app.install(rc2);
      expect(await session.run(({ tryAbsorbReceipt }) => tryAbsorbReceipt(unknown.receipt))).toBe(false);
    } finally { unknown.receipt.dispose(); }
    const restored = await read();
    try {
      expect(restored.value.changes.filter(change => change.rule.startsWith('router.')))
        .toEqual(first.value.changes.filter(change => change.rule.startsWith('router.')));
    } finally { restored.receipt.dispose(); }
  } finally {
    first.receipt.dispose();
    await session.dispose();
  }
}, 120_000);

test('a nested runtime with identical version still cannot lend DI keys; mismatched recognizer also stays open', async () => {
  const app = fixture();
  app.dependency('runtime-html', rc2, 'node_modules/@aurelia/router/');
  const { runtime, options, cursor, opened } = await app.open();
  expect(options?.installedRouterVersion).toBe(rc2);
  expect(opened.emission.routeRecognition.readRecognizedRoutes()).toHaveLength(0);
  expect(cursor(0).selectedRouteTarget).toBeNull();
  expect(cursor(0).routerComparison).toMatchObject({
    status: 'unknown', reason: expect.stringContaining('runtime-html'), alternatives: [],
  });
  const result = runtime.frameworkReport({ projectKey: opened.emission.project.projectKey, compareTo: proposal }).value;
  expect(result.active.observations.filter(row => row.rule === 'router.link').map(row => row.state))
    .toEqual(['unknown', 'unknown', 'unknown']);
  expect(result.changes.some(change => change.rule.startsWith('router.'))).toBe(false);
  expect(result.unchanged.some(change => change.rule.startsWith('router.'))).toBe(false);

  const other = fixture();
  other.dependency('route-recognizer', rc0);
  expect((await other.open()).cursor(0).routerComparison?.reason).toContain('route-recognizer');
  other.dependency('route-recognizer', rc2);
  expect((await other.open()).cursor(0).routerComparison?.status).toBe('changed');
}, 90_000);


test('the registration can request a preview under a published manifest version without selecting its rules', async () => {
  const app = fixture();
  const projectKey = 'travel';
  const save = (spec: string) => app.save('package.json', JSON.stringify({
    name: projectKey, dependencies: { '@aurelia/router': spec },
  }));
  const release = 'npm:@aurelia/router@' + rc2;
  save(release);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root, projects: [{ rootDir: app.root, projectKey }] });
  try {
    const target = 'redesign-2595-a46dfd2565';
    const review = { projectKey, target } as const;
    const active = runtime.routerMigration(review).value;
    const { siteId } = active.rows[0]!;
    expect(active.rows[0]!.before?.destination?.component).toBe('Archive');
    expect(runtime.routerMigrationEdit({ ...review, siteId, revision: active.revision }).value.status).toBe('proposed');

    save('https://user:private-marker@pkg.pr.new/@aurelia/router@2595');
    expect(runtime.routerMigration({ ...review, siteId }).result).toBe('invalid');
    const changed = runtime.routerMigration(review).value;
    expect(changed.revision).not.toBe(active.revision);
    const row = changed.rows[0]!;
    expect(row).toMatchObject({
      installedVersion: rc2, activeProfile: null, before: null, after: null, alternatives: [],
      reason: expect.stringMatching(/preview/i),
    });
    const blocked = runtime.routerMigrationEdit({ ...review, siteId: row.siteId, revision: changed.revision }).value;
    expect(blocked).toMatchObject({ status: 'refused', edit: null, proposalId: null });
    const report = runtime.frameworkReport({ projectKey, compareTo: target }).value;
    expect(report.active.rules.find(r => r.id === 'router.link')?.state).toBe('unknown');
    expect(JSON.stringify({ changed, blocked, report })).not.toContain('private-marker');

    save(release);
    expect(runtime.routerMigration(review).value).toEqual(active);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);

test('the router’s own preview dependencies cannot prove released behavior or bypass a physical mismatch', async () => {
  const app = fixture();
  app.save('node_modules/@aurelia/router/package.json', JSON.stringify({
    name: '@aurelia/router', version: rc2, types: 'index.d.ts',
    dependencies: { '@aurelia/route-recognizer': 'https://pkg.pr.new/aurelia/aurelia/@aurelia/route-recognizer@95ee0f2' },
  }));
  const automatic = await app.open();
  expect(automatic.options).toMatchObject({ installedRouterVersion: rc2, activeProfile: null });
  expect(automatic.opened.emission.routeRecognition.readRecognizedRoutes()).toHaveLength(0);
  expect(automatic.cursor(0).selectedRouteTarget).toBeNull();
  expect(automatic.cursor(0).routerComparison).toMatchObject({
    status: 'unknown', reason: expect.stringMatching(/preview/i), alternatives: [],
  });

  // This is a deliberate interpretation, not identification of the running build.
  app.select('redesign-2595-a46dfd2565');
  const explicit = await app.open();
  expect(explicit.cursor(0).selectedRouteTarget?.routeConfigId).toBe('report-list');
  app.dependency('runtime-html', rc2, 'node_modules/@aurelia/router/');
  const split = await app.open();
  expect(split.cursor(0).selectedRouteTarget).toBeNull();
  expect(split.cursor(0).routerComparison?.reason).toContain('runtime-html');
}, 90_000);

test('only the registration with a nested conflicting runtime loses its plan; repair restores it', async () => {
  const app = fixture();
  const inner = 'inner/node_modules/@aurelia/router';
  mkdirSync(path.join(app.root, inner), { recursive: true });
  app.save(inner + '/index.d.ts', readFileSync(path.join(app.root, 'node_modules/@aurelia/router/index.d.ts'), 'utf8'));
  app.save(inner + '/package.json', JSON.stringify({ name: '@aurelia/router', version: rc2, types: 'index.d.ts' }));
  app.save('inner/config.ts', "import {RouterConfiguration} from '@aurelia/router'; export const config = RouterConfiguration.customize({});");
  app.save('second.html', links);
  app.save('app.ts', declarations + `
    import { config } from './inner/config';
    import second from './second.html';
    @route({routes:[{id:'list',path:'reports',component:Report}]})
    @customElement({name:'second-app',template:second}) export class Second {}
    new Aurelia().register(StandardConfiguration,config).app({host:document.body, component:Second}).start();
  `);
  // The actual importer's node_modules edge, not the top-level paths alias,
  // determines the package behind the second registration.
  const tsconfig = JSON.parse(readFileSync(path.join(app.root, 'tsconfig.json'), 'utf8'));
  // Both registrations need a real service key. Remove the package redirect,
  // not the fixture's kernel declaration needed to resolve InterfaceSymbol.
  delete tsconfig.compilerOptions.paths['@aurelia/*'];
  app.save('tsconfig.json', JSON.stringify(tsconfig));
  app.dependency('runtime-html', rc1, inner + '/');
  const session = new ManagedSemanticWorkspaceSession({ workspaceRoot: app.root });
  const read = () => session.runWithReceipt(({ runtime }) => {
    const projectKey = runtime.summary({ projectPage: { size: 1 } }).value.projects[0]!.projectKey;
    const rows = runtime.frameworkReport({ projectKey }).value.active.observations.filter(row => row.rule === 'router.link');
    return [ 'app.html', 'second.html' ].map(file =>
      rows.filter(row => row.filePath === path.join(app.root, file)).map(row => row.state));
  });
  const bad = await read();
  try {
    expect(bad.value).toEqual([['known','known','known'], ['unknown','unknown','unknown']]);
    // Keep application source fixed: withdraw only the duplicate installation.
    const nested = path.join(app.root, inner, 'node_modules');
    const away = path.join(app.root, inner, 'parked-dependencies');
    renameSync(nested, away);
    expect(await session.run(({ tryAbsorbReceipt }) => tryAbsorbReceipt(bad.receipt))).toBe(false);
    const repaired = await read();
    try {
      expect(repaired.value[0]).toEqual(bad.value[0]);
      expect(repaired.value[1]?.[0]).toBe('known');

      // A preview request made by just this router's implementation
      // does not change the root registration with the same version.
      const manifest = inner + '/package.json';
      const published = readFileSync(path.join(app.root, manifest), 'utf8');
      app.save(manifest, JSON.stringify({
        name: '@aurelia/router', version: rc2, types: 'index.d.ts',
        dependencies: { '@aurelia/runtime-html': 'https://pkg.pr.new/@aurelia/runtime-html@2595' },
      }));
      const preview = await read();
      try {
        expect(preview.value).toEqual(bad.value);
        app.save(manifest, published);
        expect(await session.run(({ tryAbsorbReceipt }) => tryAbsorbReceipt(preview.receipt))).toBe(false);
        const release = await read();
        try { expect(release.value).toEqual(repaired.value); } finally { release.receipt.dispose(); }
      } finally { preview.receipt.dispose(); }

      renameSync(away, nested);
      expect(await session.run(({ tryAbsorbReceipt }) => tryAbsorbReceipt(repaired.receipt))).toBe(false);
      const restored = await read();
      try { expect(restored.value).toEqual(bad.value); } finally { restored.receipt.dispose(); }
    } finally { repaired.receipt.dispose(); }
  } finally {
    bad.receipt.dispose();
    await session.dispose();
  }
}, 120_000);

test('an empty-path layout passes the whole path on from RC.2; RC.0/1 instead reach fallback', async () => {
  const app = fixture();
  app.save('app.html', '<a load="shops">child</a><au-viewport></au-viewport>');
  app.save('app.ts', declarations.replace('@route({routes:[', `
    @route({routes:[{path:'shops',component:Item}]})
    @customElement({name:'parent-shell',template:'<au-viewport></au-viewport>'}) class Shell {}
    @route({routes:[{path:'',component:Shell},`));
  for (const version of [rc0, rc1, rc2]) {
    app.install(version);
    const { opened, observations, cursor } = await app.open();
    const planned = opened.emission.routeTree.readRouteNodes().filter(row => row.parent != null);
    const issues = opened.emission.routeRecognition.readIssues().map(issue => issue.frameworkErrorCode);
    const link = observations.find(row => row.rule === 'router.link');
    if (version === rc2) {
      expect(planned.map(row => row.component?.localName)).toEqual(['Shell', 'Item']);
      expect(issues).toEqual([]);
      expect(cursor(0).selectedRouteTarget?.matchedName).toBe('shops');
      expect(link?.value).toContain('click Item via empty parent');
    } else {
      expect(issues).toEqual(['AUR3401']);
      expect(planned).toHaveLength(0);
      expect(link?.value).toContain('AUR3401');
    }
  }
}, 90_000);

test('active recognition, the cursor and the two historical projections share release-specific base handling', async () => {
  const app = fixture();
  app.save('app.html', '<a load="/apple">Fruit</a><au-viewport></au-viewport>');
  app.save('app.ts', declarations
    .replace("path:'archive'", "path:'le'")
    .replace("path:'reports'", "path:'apple'")
    .replace(',RouterConfiguration)', ",RouterConfiguration.customize({basePath:'/app/'}))"));
  for (const version of [rc0, rc1, rc2]) {
    app.install(version);
    const { opened, cursor, runtime } = await app.open();
    const current = version === rc2;
    expect(opened.emission.routeRecognition.readRecognizedRoutes()[0]?.path).toBe(current ? 'apple' : 'le');
    expect(cursor(0).selectedRouteTarget?.routeConfigId).toBe(current ? 'report-list' : 'reports');
    for (const target of [proposal, 'redesign-2595-a46dfd2565'] as const) {
      const { rows } = runtime.routerMigration({ projectKey: opened.emission.project.projectKey, target }).value;
      expect(rows[0]?.before?.address).toBe(current ? '/app/apple' : '/app/le');
      expect(rows[0]?.after?.address).toBe('/app/apple');
    }
    expect(cursor(0).selectedRouteTarget?.routeConfigId).toBe(current ? 'report-list' : 'reports');
  }
}, 120_000);

test('a later release can fix the written URL without recovering old issued links', async () => {
  const app = fixture();
  app.save('app.html', '<a load="sales/item/foo%20bar">Booking</a><au-viewport></au-viewport>');
  app.save('app.ts', declarations.replace('@route({routes:[', `
    @route({routes:[{path:'item/:id',component:Item}]})
    @customElement({name:'parent-shell',template:'<au-viewport></au-viewport>'}) class Shell {}
    @route({routes:[{path:'sales',component:Shell},`));
  for (const [version, issued] of [[rc0, '/sales/i/item/foo%20bar'], [rc1, '/sales/item/foo%20bar/item/foo%20bar']] as const) {
    app.install(version);
    const { runtime, opened } = await app.open();
    const review = { projectKey: opened.emission.project.projectKey, compareTo: rc2 } as const;
    const { active, proposed } = runtime.frameworkReport(review).value;
    const link = proposed!.observations.find(row => row.rule === 'router.link')!;
    expect(active.observations.find(row => row.rule === 'router.link')?.value).toContain('writes ' + issued);
    expect(link.value).toContain('writes /sales/item/foo%20bar if navigation succeeds; reload → Item id=foo bar');
    expect(link.message).toContain('Prior written URL ' + issued + ' → no matching route');
    expect(link.value).not.toContain('Prior');
    expect(runtime.frameworkReport(review).value.proposed).toEqual(proposed);
  }
}, 120_000);

test('a configured fallback can match an ancestor path but not an ancestor id alone', async () => {
  const app = fixture();
  for (const fallback of ['archive', 'report-list']) {
    app.save('app.ts', declarations.replace("path:'items/:id'", "path:'items/:id', fallback:'" + fallback + "'"));
    const { opened } = await app.open();
    const issues = opened.emission.routeRecognition.readIssues().map(issue => issue.frameworkErrorCode);
    expect(issues).toEqual(fallback === 'archive' ? [] : ['AUR3552']);
  }
}, 60_000);
