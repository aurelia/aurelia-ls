import { expect, test } from 'vitest';
import {
  SemanticAppQueryKind as Q,
  type SemanticControlUseInventoryResult,
  type SemanticRecognizedRoutesResult,
  type SemanticRouteNodesResult,
  type SemanticTemplateCursorInfoResult,
  type SemanticViewportInstructionTreesResult,
} from '../src/api/contracts.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { routerReviewApp } from './support/router-review-app.js';

const link = '<a load="reports">link</a>\n<au-viewport></au-viewport>';

async function review(shared: boolean, local: boolean, reverse = false) {
  const { root, save, dispose } = routerReviewApp();
  const registrations = [
    'new Aurelia().register(StandardConfiguration, RouterConfiguration).app({host:document.body, component:FirstApp}).start();',
    'new Aurelia().register(StandardConfiguration, RouterConfiguration.customize({useUrlFragmentHash:true})).app({host:document.body, component:SecondApp}).start();',
  ];
  save('app.html', link);
  if (!shared) save('second.html', link);
  save('app.ts', `import { route, RouterConfiguration } from '@aurelia/router';
import { Aurelia, StandardConfiguration, customAttribute, customElement } from '@aurelia/runtime-html';
import template from './app.html';
${shared ? '' : "import second from './second.html';"}
@customElement({name:'archive-route',template:'Archive'}) export class Archive {}
@customElement({name:'report-route',template:'Report'}) export class Report {}
@customElement({name:'second-route',template:'Second'}) export class Second {}
@customAttribute('load') class LoadCustomAttribute {}
@route({routes:[{id:'reports',path:'archive',component:Archive}, {id:'first-list',path:'reports',component:Report}]})
@customElement({name:'first-app',template}) export class FirstApp {}
@route({routes:[{id:'second-list',path:'reports',component:Second}]})
@customElement({name:'second-app',template:${shared ? 'template' : 'second'}${local ? ', dependencies:[LoadCustomAttribute]' : ''}}) export class SecondApp {}
${(reverse ? registrations.reverse() : registrations).join('\n')}
`);
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  try {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const cursor = (filePath: string) => {
      const offset = link.indexOf('reports') + 1;
      const answer = app.ask({
        kind: Q.TemplateCursorInfo, cursor: { filePath, line: 0, character: offset, offset },
        routerComparison: 'redesign-2595',
      });
      const site = answer.value as SemanticTemplateCursorInfoResult;
      const active = app.ask({ kind: Q.NavigationContext, cursor: { filePath, line: 0, character: offset } });
      expect(active.result).toBe('answered');
      expect(active.value).toMatchObject({ rows: site.navigationContext?.rows ?? [] });
      expect(active.selection).toBe(shared ? 'ambiguous' : local && filePath === 'second.html' ? 'absent' : 'exact');
      return { coverage: answer.coverage, ...site };
    };
    const controls = app.ask({ kind: Q.ControlUseInventory }).value as SemanticControlUseInventoryResult;
    const trees = app.ask({ kind: Q.ViewportInstructionTrees }).value as SemanticViewportInstructionTreesResult;
    const recognized = app.ask({ kind: Q.RecognizedRoutes }).value as SemanticRecognizedRoutesResult;
    const nodes = app.ask({ kind: Q.RouteNodes }).value as SemanticRouteNodesResult;
    const owners = local ? ['first-app'] : ['first-app', 'second-app'];
    expect(controls.rows.filter(row => row.targetAttribute === 'load').map(row => row.definitionName).sort()).toEqual(owners);
    expect(trees.rows.map(row => row.routeContext?.label).sort()).toEqual(owners);
    expect(recognized.rows.map(row => [row.routeContext?.label, row.path]).sort()).toEqual(
      local ? [['first-app', 'archive']] : [['first-app', 'archive'], ['second-app', 'reports']],
    );
    expect(nodes.rows.filter(row => row.parentLabel != null).map(row => [row.parentLabel, row.componentName]).sort()).toEqual(
      local ? [['first-app', 'archive-route']] : [['first-app', 'archive-route'], ['second-app', 'second-route']],
    );
    expect(app.ask({ kind: Q.RouterIssues }).value).toMatchObject({ rows: [] });
    return { first: cursor('app.html'), second: shared ? null : cursor('second.html') };
  } finally {
    runtime.retireWorkspaceIncarnation();
    dispose();
  }
}

test('identical links in two app roots retain their own resource, route table and hash option', async () => {
  for (const local of [false, true]) {
    const { first, second } = await review(false, local);
    expect(first.selectedRouteTarget).toMatchObject({ targetKind: 'route-id', routeConfigId: 'reports' });
    expect(first.routerComparison).toMatchObject({
      status: 'changed', installed: { click: { component: 'Archive' } },
      preview: { href: '/reports', click: { component: 'Report' } },
    });
    expect(first.navigationContext?.rows).toMatchObject([{ owner: 'FirstApp', outcome: {
      destination: { component: 'Archive' }, href: '/reports', address: '/archive',
    } }]);
    if (local) {
      expect(second?.navigationContext).toBeUndefined();
      expect(second?.selectedRouteTarget).toBeNull();
      expect(second?.routerComparison).toBeUndefined();
    } else {
      expect(second?.navigationContext?.rows).toMatchObject([{ owner: 'SecondApp', outcome: {
        destination: { component: 'Second' }, href: '/#/reports',
      } }]);
      expect(second?.selectedRouteTarget).toMatchObject({ targetKind: 'route-path', routeConfigId: 'second-list' });
      expect(second?.routerComparison).toMatchObject({
        status: 'unchanged', installed: { click: { component: 'Second' } },
        preview: { href: '/#/reports', click: { component: 'Second' } },
      });
    }
  }
}, 60_000);

test('a shared source has no single destination, even when the first owner selected a local namesake', async () => {
  for (const local of [false, true]) {
    for (const reverse of [false, true]) {
      const { first } = await review(true, local, reverse);
      expect(first.sharedOwnerContexts?.map(owner => [owner.ownerName, owner.selectedRouteTarget?.routeConfigId ?? null]).sort())
        .toEqual([['FirstApp', 'reports'], ['SecondApp', local ? null : 'second-list']]);
      expect(first.navigationContext?.rows.map(row => [row.owner, row.status, row.outcome?.destination?.component ?? null]).sort())
        .toEqual([['FirstApp', 'planned', 'Archive'], ['SecondApp', local ? 'unknown' : 'planned', local ? null : 'Second']]);
      expect(first.coverage).toBe('open');
      expect(first.routerComparison).toMatchObject({
        status: 'unknown', owner: null, registration: null, installed: null, preview: null, alternatives: [],
      });
      expect(first.selectedRouteTarget).toBeNull();
    }
  }
}, 90_000);
