import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { CANDIDATE_PROFILE, FREEZE_PROFILE, LATEST_ROUTER_MIGRATION_TARGET } from '../src/framework/versions.js';
import { declarations, linkedRouterReviewApp } from './support/router-review-app.js';

const rule = 'router.navigation-recovery';

test('a later restore after refusal is not the same as restoring context nodes when canUnload cancels', async () => {
  const app = linkedRouterReviewApp();
  const script = declarations
    .replace('class Archive {}', 'class Archive { dirty = false; canUnload() { return !this.dirty; } }')
    .replace('class Report {}', 'class Report { canLoad = () => Promise.resolve(false); }')
    .replace('class Item {}', `class Item {
      canLoad() { if (false) return false; return 'archive'; }
      canUnload() { return JSON.parse('false'); }
    }`)
    .replace('class App {}', 'class App { canLoad() { return false; } }')
    .replace('routes:[', "routes:[{id:'other',path:'more',component:Report},");
  app.save('app.ts', script);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const review = runtime.frameworkReport({ projectKey, compareTo: FREEZE_PROFILE }).value;
    const guards = review.changes.filter(row => row.rule === rule);
    expect(guards.map(row => row.start)).toEqual([script.indexOf('canUnload()'), script.indexOf('canLoad =')]);
    for (const row of guards) {
      expect(row.before).toContain('retry the refused request');
      expect(row.after).toContain('targets the displayed page');
    }
    expect(review.changes.some(row => row.rule === 'router.cancel-context')).toBe(false);
    const older = runtime.frameworkReport({ projectKey, compareTo: '2.0.0-rc.1' }).value;
    expect(older.unchanged.filter(row => row.rule === rule)).toHaveLength(2);
    expect(older.changes.find(row => row.rule === 'router.cancel-context')?.after).toContain('can disagree');
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 90_000);

const source = `import { resolve, Registration } from '@aurelia/kernel';
import { IRouter, IRouterEvents as Bus } from '@aurelia/router';
` + declarations.replace('class App {}', `class App {
  router = resolve(IRouter);
  events = resolve(Bus);
  redirect = false;
  watch() {
    this.events.subscribe('au:router:navigation-error', () => {
      if (!this.router.isNavigating) void this.router.load('archive');
    });
    this.events.subscribe('au:router:navigation-cancel', () => console.log(this.router.isNavigating));
    this.events.subscribe('au:router:navigation-start', async () => {
      if (this.redirect) { this.redirect = false; await this.router.load('archive'); }
    });
    this.events.subscribe('au:router:navigation-start', () => console.log('started'));
    this.events.subscribe('au:router:navigation-start', async () => {
      await Promise.resolve();
      await this.router.load('archive');
    });
    this.events.subscribe('au:router:navigation-end', () => console.log('done'));
  }
  replaceQueued() {
    const first = this.router.load('reports');
    const second = this.router.load('archive');
    return Promise.all([first,second]);
  }
  async ordered() {
    await this.router.load('reports');
    await this.router.load('archive');
  }
  other(events: {subscribe(event:string, cb:()=>void):unknown}, fake: {load(url:string):void}) {
    events.subscribe('au:router:navigation-error', () => this.router.load('archive'));
    fake.load('reports');
    fake.load('archive');
  }
}`).replace('StandardConfiguration,RouterConfiguration)',
  'StandardConfiguration,RouterConfiguration.customize({ restorePreviousRouteTreeOnError: false }))');

test('a guard redirect waits for a cancel subscriber on RCs and the candidate, independently of failure recovery', async () => {
  const app = linkedRouterReviewApp();
  const subscriber = 'router.cancel-subscriber';
  const event = "'au:router:navigation-cancel'";
  const script = source.replace('watch() {', `watch() {
    this.events.subscribe(${event}, async () => { await this.router.load('reports'); });
    this.events.subscribe(${event}, async () => { await Promise.resolve(); await this.router.load('archive'); });`)
    .replace("events.subscribe('au:router:navigation-error', () => this.router", `events.subscribe(${event}, () => this.router`);
  app.save('app.ts', script);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const freeze = runtime.frameworkReport({ projectKey, compareTo: FREEZE_PROFILE }).value;
    expect(freeze.changes.filter(row => row.rule === subscriber)).toEqual([expect.objectContaining({
      start: script.indexOf(event), end: script.indexOf(event) + event.length,
      before: expect.stringContaining('redirect waits'), after: expect.stringContaining('can overtake'),
    })]);
    for (const compareTo of ['2.0.0-rc.0', '2.0.0-rc.1', CANDIDATE_PROFILE] as const) {
      const report = runtime.frameworkReport({ projectKey, compareTo }).value;
      expect(report.changes.some(row => row.rule === subscriber)).toBe(false);
      expect(report.unchanged.filter(row => row.rule === subscriber)).toHaveLength(1);
      expect(report.changes.some(row => row.rule === rule && row.start === script.indexOf(event))).toBe(compareTo === CANDIDATE_PROFILE);
    }
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 90_000);

test('compare conditional recovery at the registered event, queued request and explicit setting, not every load', async () => {
  const app = linkedRouterReviewApp();
  app.save('app.ts', source);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const review = runtime.frameworkReport({ projectKey, compareTo: FREEZE_PROFILE }).value;
    const changes = review.changes.filter(row => row.rule === rule);
    expect(changes.map(row => source.slice(row.start, row.end))).toEqual([
      "'au:router:navigation-error'", "'au:router:navigation-cancel'", "'au:router:navigation-start'", 'load', 'false',
    ]);
    const [error, cancel, start, waiting, disabled] = changes;
    expect(error?.before).toContain('isNavigating false');
    expect(error?.after).toContain('isNavigating is true');
    expect(cancel?.after).toContain('guard refusal still reports false');
    expect(start?.before).toContain('remain pending');
    expect(start?.after).toContain('resolves false without a navigation-cancel');
    expect(waiting?.start).toBe(source.indexOf("load('reports')"));
    expect(waiting?.before).toContain('still queued');
    expect(waiting?.after).toContain('resolves false');
    expect(disabled?.after).toContain('cleans up failed viewport work');
    expect(review.active.observations.filter(row => row.rule === rule)).toHaveLength(5);

    for (const compareTo of ['2.0.0-rc.0', '2.0.0-rc.1', '2.0.0-rc.2', LATEST_ROUTER_MIGRATION_TARGET] as const) {
      const earlier = runtime.frameworkReport({ projectKey, compareTo }).value;
      expect(earlier.changes.some(row => row.rule === rule)).toBe(false);
      expect(earlier.unchanged.filter(row => row.rule === rule)).toHaveLength(5);
    }
    app.save('app.ts', source.replace('OnError: false', 'OnError: true'));
    const enabled = runtime.frameworkReport({ projectKey, compareTo: FREEZE_PROFILE }).value;
    expect(enabled.changes.find(row => row.rule === rule && row.start === disabled!.start)?.after)
      .toContain('waits for the restore attempt');
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 90_000);

test('direct failure retries compare in reverse, without treating other exceptions as failed navigations', async () => {
  const app = linkedRouterReviewApp();
  const script = source.replace('  replaceQueued() {', `  async retry(fetchData: () => Promise<void>) {
    try { await this.router.load('reports'); } catch { await this.router.load('archive'); }
    try { await fetchData(); } catch { await this.router.load('reports'); }
    try { void this.router.load('reports'); } catch { void this.router.load('archive'); }
    return this.router.load('reports').catch(() => this.router.load('archive'));
  }
  replaceQueued() {`);
  app.save('app.ts', script);
  app.save('aurelia.project.json', JSON.stringify({ version: 2, frameworkProfile: FREEZE_PROFILE }));
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const read = runtime.frameworkReport({ projectKey, compareTo: '2.0.0-rc.2' }).value;
    const retries = read.changes.filter(row => row.rule === rule && script.slice(row.start, row.end).startsWith('catch'));
    expect(retries.map(row => row.start)).toEqual([script.indexOf('catch {'), script.indexOf('.catch(') + 1]);
    for (const row of retries) {
      expect(row.before).toContain('waits for cleanup');
      expect(row.after).toContain('race viewport cleanup');
    }
    const self = runtime.frameworkReport({ projectKey, compareTo: FREEZE_PROFILE }).value;
    expect(self.changes.filter(row => row.rule === rule)).toEqual([]);
    expect(self.unchanged.filter(row => row.rule === rule)).toHaveLength(7);
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 90_000);

test('custom event delivery, reassignment, a dynamic event and an unknown setting cannot prove recovery', async () => {
  const app = linkedRouterReviewApp();
  const custom = source.replace('console.log(this.router.isNavigating)', "this.router.load('archive')")
    .replace('StandardConfiguration,RouterConfiguration.customize',
    'StandardConfiguration,Registration.instance(Bus, {} as Bus),RouterConfiguration.customize');
  app.save('app.ts', custom);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const read = () => runtime.frameworkReport({ projectKey, compareTo: FREEZE_PROFILE }).value;
    const registered = read();
    expect(registered.active.observations.find(row => row.rule === 'router.cancel-subscriber')).toMatchObject({
      state: 'unknown', message: expect.stringContaining('IRouterEvents provider'),
    });
    const events = registered.active.observations.filter(row => row.rule === rule && custom.slice(row.start, row.end).startsWith("'au:"));
    expect(events).toHaveLength(3);
    for (const event of events) expect(event).toMatchObject({
      state: 'unknown', message: expect.stringContaining('IRouterEvents provider'),
    });
    expect(registered.changes.filter(row => row.rule === rule).map(row => custom.slice(row.start, row.end)))
      .toEqual(['load', 'false']);

    const dynamic = source.replace('watch() {', 'watch(name: "au:router:navigation-error" | "au:router:navigation-end") {')
      .replace("'au:router:navigation-error'", 'name')
      .replace('OnError: false', 'OnError: Math.random() > 0.5')
      .replace('replaceQueued() {', 'replaceQueued(other: IRouter) { this.router = other;');
    app.save('app.ts', dynamic);
    const open = read();
    const observations = open.active.observations.filter(row => row.rule === rule);
    for (const text of ['name', 'load', 'Math.random() > 0.5']) {
      const affected = observations.find(row => dynamic.slice(row.start, row.end) === text);
      expect(affected?.state, text).toBe('unknown');
      expect(open.changes.some(row => row.rule === rule && row.start === affected!.start)).toBe(false);
    }
    app.save('app.ts', custom);
    expect(read().changes).toEqual(registered.changes);
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 90_000);
