import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import type { SemanticNavigationContext, SemanticRuntimeAnswer } from '@aurelia-ls/semantic-runtime';
import { navigationFixture } from '../../../scripts/application-histories/navigation.mjs';
import { declarations, linkedRouterReviewApp } from '../../semantic-runtime/test/support/router-review-app.js';
import { SemanticRuntimeSessionRegistry } from '../src/session-registry.js';
import { aureliaTaskOperations } from '../src/tasks/index.js';
import { cli } from './support/entries.js';

type Inspection = SemanticRuntimeAnswer<{
  navigationContext?: SemanticNavigationContext & { placementCount: number };
  nextCall: { name: string; arguments: Record<string, unknown> } | null;
}>;

test('a shared link keeps every mount reachable on the same restricted inspection task', async () => {
  const app = linkedRouterReviewApp();
  const scope = { workspaceRoot: app.root, filePath: 'app.html', offset: 10, excludedWorkspaceRoots: ['old'] };
  const sessions = new SemanticRuntimeSessionRegistry();
  const task = aureliaTaskOperations(sessions).find(t => t.name === 'aurelia_explain')!;
  const inspect = async (args: object) => {
    const reply = await task.invoke(args);
    const text = reply.content.map(item => item.type === 'text' ? item.text : '').join('\n');
    return { text, ...reply.structuredContent.value as Inspection };
  };
  const script = declarations + Array.from({ length: 6 }, (_, index) => `
@route({routes:[{id:'other',path:'reports',component:Report}]})
@customElement({name:'other-${index}-app', template}) export class Other${index} {}
new Aurelia().register(StandardConfiguration,RouterConfiguration).app({host:document.body, component:Other${index}}).start();`).join('');
  try {
    app.save('app.ts', script);
    app.save('app.html', '<a load="reports">x</a><au-viewport></au-viewport>');
    const first = await inspect(scope);
    expect(first.value, first.text).toMatchObject({
      navigationContext: { placementCount: 7 },
      nextCall: { name: task.name, arguments: { view: 'navigation', excludedWorkspaceRoots: ['old'] } },
    });
    expect(first.text).toContain('No single current placement');
    const placements = [...first.value.navigationContext!.rows];
    const held = first.value.nextCall!;
    let next = first.value.nextCall;
    while (next) {
      expect(next.name).toBe(task.name);
      const tail = await inspect(next.arguments);
      expect(tail.result, tail.text).toBe('answered');
      expect(tail.value.navigationContext!.rows.length).toBeGreaterThan(0);
      placements.push(...tail.value.navigationContext!.rows);
      expect(placements.length).toBeLessThanOrEqual(7);
      next = tail.value.nextCall;
    }
    expect(placements.map(row => row.owner).sort()).toEqual(['App', 'Other0', 'Other1', 'Other2', 'Other3', 'Other4', 'Other5']);
    expect(placements.map(row => row.outcome?.destination?.component).sort()).toEqual(['Archive', ...Array(6).fill('Report')]);
    app.save('app.ts', script.replace("id:'reports'", "id:'records'"));
    expect(await inspect(held.arguments)).toMatchObject({ result: 'invalid', value: { nextCall: null } });
    const latest = await inspect(scope);
    expect(latest.value.navigationContext!.rows.every(row => row.outcome?.destination?.component === 'Report')).toBe(true);
  } finally { await sessions.disposeAll(); app.dispose(); }
}, 120_000);

test('JavaScript CLI: distinguish a parent path, an ancestor ID, a bad child link, overrides and a local namesake', () => {
  const app = navigationFixture({ language: 'js', profile: 'freeze-5ca34bb1f0' });
  try {
    // Keep an actual package boundary for each service. A declarations-only
    // alias or a workspace-level node_modules link doesn't prove the provider.
    const modules = path.join(app.root, 'node_modules/@aurelia');
    mkdirSync(modules, { recursive: true });
    for (const name of ['router', 'runtime-html', 'kernel']) {
      const installed = realpathSync(path.resolve(import.meta.dirname, '../../semantic-runtime/node_modules/@aurelia', name));
      symlinkSync(installed, path.join(modules, name), process.platform === 'win32' ? 'junction' : 'dir');
    }
    const cases = ['profile-sibling', 'profile-id', 'profile-bare', 'profile-root', 'profile-override',
      'profile-dynamic', 'profile-tab', 'dispatch-call', 'dispatch-link'];
    const requests = cases.map(id => {
      const row = app.cases.find((item: { id: string }) => item.id === id)!;
      return { name: 'explain', arguments: { workspaceRoot: app.root, filePath: row.file, ...row.position } };
    });
    const result = execFileSync(process.execPath, [cli, '--jsonl'], {
      input: requests.map(req => JSON.stringify(req) + '\n').join(''), encoding: 'utf8', windowsHide: true,
    });
    const replies = result.trim().split('\n').map(line => JSON.parse(line).value as Inspection);
    expect(replies).toHaveLength(cases.length);
    const read = (id: string) => replies[cases.indexOf(id)]!.value.navigationContext!.rows;
    const profile = { component: 'Profile' }, account = { component: 'Account' };
    expect(read('profile-sibling')).toMatchObject([{ origin: profile, start: account,
      outcome: { destination: { component: 'Security', match: 'path' } } }]);
    expect(read('profile-id')).toMatchObject([{ origin: profile, start: profile, matched: account, ancestor: true,
      outcome: { destination: { component: 'Security', match: 'id' } } }]);
    expect(read('profile-bare')).toMatchObject([{ status: 'failure', start: profile,
      outcome: { href: '/account/profile/security', destination: null } }]);
    expect(read('profile-root')).toMatchObject([{ receiver: 'IRouter', explicitContext: false, context: 'root',
      outcome: { destination: { component: 'CompanySecurity' } } }]);
    expect(read('profile-override')).toMatchObject([{ receiver: 'IRouter', explicitContext: true,
      origin: profile, start: account, outcome: { destination: { component: 'Security' } } }]);
    expect(read('profile-dynamic')).toMatchObject([{ status: 'unknown', receiver: 'IRouter', origin: profile, start: null }]);
    expect(replies[cases.indexOf('profile-tab')]!.value).not.toHaveProperty('navigationContext');
    for (const id of ['dispatch-call', 'dispatch-link']) {
      expect(read(id).map(row => row.outcome?.destination?.component).sort()).toEqual(['NorthReports', 'SouthReports']);
    }
  } finally { app.dispose(); }
}, 120_000);
