import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { FREEZE_PROFILE } from '../src/framework/versions.js';
import { declarations, linkedRouterReviewApp } from './support/router-review-app.js';

test('a route edit cannot spend the absence of an inherited hook or a competing inherited id', async () => {
  const app = linkedRouterReviewApp();
  const base = (body: string) => app.save('base.ts', 'export class Parent { ' + body + ' }');
  const source = (parent: string, child = '') => app.save('app.ts', parent + '\n' +
    declarations.replace('class App {}', 'class App extends Base {' + child + '}'));
  base('static getRouteConfig() { return {}; }');
  const imported = "import { Parent } from './base'; class Base extends Parent {}";
  source(imported);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const query = { projectKey, target: FREEZE_PROFILE, inquiryProfile: 'lsp-cursor' } as const;
    function inspect(label: string, eligible = false) {
      const { rows, revision } = runtime.routerMigration(query).value;
      const link = rows.find(row => row.text === 'load="reports"')!;
      const proposal = runtime.routerMigrationEdit({ ...query, revision, siteId: link.siteId }).value;
      expect(proposal.status === 'proposed', label + ': ' + proposal.reason).toBe(eligible);
      if (!eligible) expect(proposal.edit).toBeFalsy();
    }
    inspect('static namesake is not an instance hook', true);
    base("getRouteConfig() { return { routes: [{ id:'audit', path:'reports', component:Account }] }; }");
    inspect('imported grandparent hook');
    base("['getRouteConfig'] = () => ({ routes: [] });");
    inspect('computed key on the parent');
    base('ordinary() {}');
    inspect('same component after removing the hook', true);
    const item = (prefix: string, member: string) => app.save('app.ts', prefix + '\n' +
      declarations.replace('class Item {}', 'class Item extends Base { ' + member + ' }')
        .replace("id:'item',", ''));
    item("class Base { static id = 'reports' }", '');
    inspect('inherited id competes with the target route');
    item("class Base { static id = 'reports' }", "static id = 'item';");
    inspect('own id shadows parent', true);
    item('class Base {}', "static get id() { return 'reports'; }");
    inspect('do not assume absence of a static accessor');
    base("static id = 'reports';");
    item(imported, '');
    inspect('a different module owns the initializer');
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 120_000);
