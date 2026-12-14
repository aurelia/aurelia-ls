import path from 'node:path';
import { expect, test } from 'vitest';

import { semanticRuntimeAnalysisReceiptFor } from '../src/api/analysis-receipt.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { LATEST_ROUTER_MIGRATION_TARGET } from '../src/framework/versions.js';
import { declarations, routerReviewApp } from './support/router-review-app.js';

const request = { projectKey: 'ops', target: LATEST_ROUTER_MIGRATION_TARGET, inquiryProfile: 'lsp-cursor' } as const;
const shared = `import { IRouter as Service } from '@aurelia/router';
export { Service as Nav };
const id = 'reports';
export const name = id;`;

const app = `import { resolve } from '@aurelia/kernel';
import { AppTask } from '@aurelia/runtime-html';
import { IRouter } from '@aurelia/router';
import { Nav, target } from '@gateway';
import { Nav as Erased } from './erased';
` + declarations.replace('class App {}', `class App {
  readonly router = resolve(Nav);
  readonly erased = resolve(Erased);
  mutable = resolve(IRouter);
  go() { const { router } = this; return router.load('reports'); }
  alias() { return this.router.load(target); }
  object() { const component = target; return this.router.load({ component }); }
  invalid() { return this.erased.load('erased'); }
  swap(value: IRouter) { this.mutable = value; return this.mutable.load('replaced'); }
}`).replace('StandardConfiguration,RouterConfiguration)', `StandardConfiguration,RouterConfiguration,
  AppTask.creating(IRouter, service => { void service.load('reports'); }))`);

const other = `import { resolve } from '@aurelia/kernel';
import { customElement } from '@aurelia/runtime-html';
import { Nav } from '@gateway';
import { Missing } from './absent';
@customElement({name:'other-page',template:'Other'}) export class Other {
  readonly router = resolve(Nav);
  readonly missing = resolve(Missing);
  go() { const { router } = this; return router.load('reports'); }
  unknown() { return this.missing.load('missing'); }
}`;

test('imperative reads follow configured imports and the aggregate AppTask across a closed barrel change', async () => {
  const { root, save, dispose } = routerReviewApp('installed');
  save('tsconfig.json', JSON.stringify({
    files: [], references: ['shell', 'other', 'shared'].map(name => ({ path: './tsconfig.' + name + '.json' })),
  }));
  const configure = (name: string, files: string[], gateway?: string) => save('tsconfig.' + name + '.json', JSON.stringify({
    files, compilerOptions: {
      target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', types: [], strict: true, skipLibCheck: true,
      paths: gateway == null ? undefined : { '@gateway': [gateway] },
    },
  }));
  configure('shell', ['app.ts', 'typings.d.ts'], './gateway.ts');
  configure('other', ['other.ts', 'local.ts'], './local.ts');
  configure('shared', ['gateway.ts', 'shared.ts', 'erased.ts']);
  save('app.ts', app);
  save('other.ts', other);
  save('local.ts', 'export class Nav { load(target: string) {} }');
  save('gateway.ts', "export * from './shared'; export { name as target } from './shared';");
  save('erased.ts', "export type * from './shared';");
  save('shared.ts', shared);
  const open = () => createSemanticRuntime({ workspaceRoot: root, projects: [{ rootDir: root, projectKey: request.projectKey }] });
  const warm = await open();
  const inspect = (runtime: typeof warm, files: string[]) => Object.fromEntries(files.map(file => {
    const result = runtime.routerMigration({
      ...request, kind: 'imperative', source: { filePath: path.join(root, file) }, page: { size: 20 },
    });
    const { rows, revision } = result.value;
    // Both consumers spell this call identically. Only one imports the registered router.
    const script = file === 'app.ts' ? app : other;
    const start = script.indexOf("'reports'", script.indexOf('router.load('));
    const go = rows.find(row => row.source.start === start);
    expect(go, file).toBeDefined();
    const edit = runtime.routerMigrationEdit({ ...request, revision, siteId: go!.siteId }).value;
    return [file, {
      rows: rows.map(row => ({
        text: row.text, status: row.status, owner: row.owner, source: row.source,
        before: row.before?.destination, after: row.after?.destination,
      })),
      edit: { status: edit.status, replacement: edit.edit?.newText },
    }] as const;
  }));
  try {
    const files = ['app.ts', 'other.ts'];
    const before = inspect(warm, files);
    const declaration = { filePath: path.join(root, 'app.ts') };
    const changed = {
      text: "'reports'", status: 'changed',
      before: { component: 'Archive', declaration }, after: { component: 'Report', declaration },
    };
    const task = { ...changed, source: { start: app.indexOf("'reports'", app.indexOf('service.load(')) } };
    expect(before['app.ts']).toMatchObject({
      rows: [
        changed, { ...changed, text: 'target' },
        { text: '{ component }', status: 'unchanged', before: { component: 'Archive' }, after: { component: 'Archive' } },
        { text: "'erased'", status: 'gap' }, { text: "'replaced'", status: 'gap' }, task,
      ],
      edit: { status: 'proposed', replacement: "{ component: 'reports' }" },
    });
    expect(before['other.ts']).toMatchObject({
      rows: [{ text: "'reports'", status: 'not-ours' }, { text: "'missing'", status: 'gap' }],
      edit: { status: 'refused' },
    });
    for (const source of [shared.replace('export { Service', 'export type { Service'), shared]) {
      const prior = warm.routerMigration(request);
      save('shared.ts', source);
      expect(semanticRuntimeAnalysisReceiptFor(prior)?.isCurrent()).toBe(false);
      const current = inspect(warm, files);
      const cold = await open();
      try { expect(inspect(cold, [...files].reverse())).toEqual(current); }
      finally { cold.retireWorkspaceIncarnation(); }
      if (source === shared) expect(current).toEqual(before);
      else {
        expect(current['other.ts']).toEqual(before['other.ts']);
        expect(current['app.ts']).toMatchObject({
          rows: [...Array(5).fill({ status: 'gap' }), task], edit: { status: 'refused' },
        });
      }
    }
  } finally { warm.retireWorkspaceIncarnation(); dispose(); }
}, 180_000);
