import { expect, test } from 'vitest';
import { assessFrameworkMigration } from '../src/api/migration-assessment.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { linkedRouterReviewApp } from './support/router-review-app.js';

const rc0 = '2.0.0-rc.0';
const rc1 = '2.0.0-rc.1';
const rc2 = '2.0.0-rc.2';

// Shared shell and routed owner; neither class name nor the link spelling
// identifies a placement. In production JIT both /sales and /support show a
// Local target in the old router and Company in RC.2 after a rooted click.
const section = `<a load="/target">Home</a>
<a href="/target">Managed</a>
<a load="target">Here</a>
<a load="../../../target">Root</a>
<au-viewport></au-viewport>`;
const shell = '<a load="sales/item/foo%20bar">Booking</a><au-viewport></au-viewport>';
const script = `import { resolve } from '@aurelia/kernel';
import { route, RouterConfiguration, IRouter, IRouteContext } from '@aurelia/router';
import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import template from './app.html';
import nested from './section.html';
@customElement({name:'hq-page',template:'Company'}) class Company {}
@customElement({name:'local-page',template:'Local'}) class Local {}
@customElement({name:'item-page',template:'Item'}) class Item {}
@route({routes:[{path:'target',component:Local},{path:'item/:id',component:Item}]})
@customElement({name:'local-section',template:nested}) class Section {
  readonly router=resolve(IRouter); readonly context=resolve(IRouteContext);
  go(){return this.router.load('/target',{context:this.context});}
  global(){return this.router.load('/target');}
  unrelated(){return {load: (x:string) => x}.load('/target');}
}
@route({routes:[{path:'sales',component:Section},{path:'support',component:Section},{path:'target',component:Company}]})
@customElement({name:'hq-app',template}) class App {}
new Aurelia().register(StandardConfiguration,RouterConfiguration.customize({basePath:'/'}))
  .app({host:document.body, component:App}).start();`;

test('release reviews follow a contextual link and method per authored mount without changing the live project', async () => {
  const app = linkedRouterReviewApp();
  app.save('app.ts', script);
  app.save('app.html', shell);
  app.save('section.html', section);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const review = (compareTo: typeof rc0 | typeof rc1 | typeof rc2) =>
      assessFrameworkMigration(runtime.frameworkReport({ projectKey, compareTo })).rows.filter(r => r.area === 'routing');
    const before = review(rc2);
    expect(before.some(row => row.status === 'changed')).toBe(false);
    for (const target of [rc0, rc1] as const) {
      const rows = review(target);
      const links = rows.filter(r => r.rule === 'router.link' && r.source?.start === section.indexOf('load="/target"')
        && r.source.filePath.endsWith('section.html'));
      expect(links).toHaveLength(2);
      expect(new Set(links.map(row => row.id)).size).toBe(2);
      expect(new Set(links.map(row => row.placement?.key)).size).toBe(2);
      for (const mount of ['sales','support']) {
        const link = links.find(row => row.placement?.label === 'App /' + mount)!;
        expect(link).toMatchObject({ status: 'changed', before: expect.stringContaining('click Company'),
          after: expect.stringContaining('writes /' + mount + '/target') });
        const { start, end } = link.placement!;
        expect(script.slice(start, end)).toBe("{path:'" + mount + "',component:Section}");
        const call = rows.find(row => row.placement?.key === link.placement?.key && row.source?.start === script.indexOf("'/target'"))!;
        expect(call).toMatchObject({ status: 'changed', after: expect.stringContaining('load Local') });
        expect(rows.find(row => row.placement?.key === link.placement?.key
          && row.source?.start === script.indexOf("'/target'", script.indexOf('global()')))?.status).toBe('unchanged');
        expect(rows.find(row => row.placement?.key === link.placement?.key
          && row.source?.start === section.indexOf('load="target"'))?.status).toBe('unchanged');
        const href = rows.find(row => row.placement?.key === link.placement?.key && row.source?.start === section.indexOf('href='))!;
        expect(href.after).toContain('href ' + (target === rc1 ? '/' : '') + mount + '/target;');
        expect(rows.find(row => row.placement?.key === link.placement?.key
          && row.source?.start === section.indexOf('load="..'))?.after).toContain('href /../../target;');
      }
      expect(rows.some(row => row.source?.start === script.lastIndexOf("'/target'"))).toBe(false);
      // #2401: correct click and rendered href are NOT evidence of a good written URL.
      const nested = rows.find(row => row.rule === 'router.link' && row.source?.filePath.endsWith('app.html'))!;
      expect(nested.status).toBe('changed');
      expect(nested.before).toContain('writes /sales/item/foo%20bar if navigation succeeds; reload → Item id=foo bar');
      expect(nested.after).toContain('href /sales/item/foo%20bar; click Item id=foo bar');
      expect(nested.after).toContain(target === rc0 ? 'writes /sales/i/item/foo%20bar' : 'writes /sales/item/foo%20bar/item/foo%20bar');
      expect(nested.after).not.toContain('reload → Item');
    }
    expect(review(rc2)).toEqual(before);
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 120_000);
