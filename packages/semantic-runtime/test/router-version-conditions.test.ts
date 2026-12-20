import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { ManagedSemanticWorkspaceSession } from '../src/index.js';
import { LATEST_ROUTER_MIGRATION_TARGET } from '../src/framework/versions.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { copiedRouterReviewApp, declarations, links } from './support/router-review-app.js';

// A published production entry can coexist with a patched development
// export. Selecting one is enough to describe its behavior, not to promise
// an edit preserves navigation when the other entry may be running.
test('alternate router entries veto only the affected edit and are not ordinary editor inputs', async () => {
  const app = copiedRouterReviewApp();
  const projectKey = 'travel';
  const inner = path.join(app.root, 'branch/node_modules/@aurelia/router');
  mkdirSync(inner, { recursive: true });
  cpSync(app.router, inner, { recursive: true });
  app.save('branch/config.ts', "import {RouterConfiguration} from '@aurelia/router'; export const config = RouterConfiguration.customize({});");
  app.save('second.html', links);
  app.save('app.ts', declarations + `
    import { config } from './branch/config';
    import second from './second.html';
    @route({routes:[{id:'reports',path:'archive',component:Archive},{id:'list',path:'reports',component:Report}]})
    @customElement({name:'second-app',template:second}) export class Second {}
    new Aurelia().register(StandardConfiguration,config).app({host:document.body, component:Second}).start();
  `);
  const alternate = path.join(inner, 'dist/esm/index.dev.mjs');
  const original = readFileSync(alternate, 'utf8');
  let reads = 0;
  let helper: string | null = null;
  class Host extends NodeSemanticRuntimeProjectInputHost {
    override readFile(file: string) {
      const current = super.readFile(file);
      if (path.resolve(file) === alternate) ++reads;
      if (current != null && helper && file.replaceAll('\\', '/').endsWith('/' + helper + '/dist/esm/index.dev.mjs')) {
        return current + '\nthrow new Error("never execute a package for review");';
      }
      return current;
    }
  }
  const session = new ManagedSemanticWorkspaceSession({
    workspaceRoot: app.root, projects: [{ rootDir: app.root, projectKey }],
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new Host()),
  });
  const held: { dispose(): void }[] = [];
  const query = { projectKey, target: LATEST_ROUTER_MIGRATION_TARGET, inquiryProfile: 'lsp-cursor' } as const;
  const inspect = async (file: string) => {
    const result = await session.runWithReceipt(({ runtime }) => {
      const { revision, rows } = runtime.routerMigration(query).value;
      const row = rows.find(row => row.source.filePath === path.join(app.root, file) && row.text === 'load="reports"')!;
      expect(row.status).toBe('changed');
      return runtime.routerMigrationEdit({ ...query, revision, siteId: row.siteId }).value;
    });
    held.push(result.receipt);
    return result;
  };
  const diagnostics = () => session.run(({ runtime }) => runtime.answerAppQuery({
    projectKey, kind: 'app-diagnostics', appRetention: 'retain-app', page: { size: 0 },
  }));
  try {
    await diagnostics();
    expect(reads).toBe(0);
    const outer = await inspect('app.html');
    expect(outer.value.status, outer.value.reason).toBe('proposed');
    expect(reads).toBe(0);
    const before = await inspect('second.html');
    expect(before.value.status, before.value.reason).toBe('proposed');
    expect(reads).toBeGreaterThan(0);
    expect(before.value.packageInputs?.map(file => path.normalize(file))).toContain(alternate);
    expect(before.value.packageInputs?.map(file => path.normalize(file))).toContain(path.join(inner, 'package.json'));
    expect(outer.value.packageInputs?.map(file => path.normalize(file))).not.toContain(alternate);
    expect((await inspect('second.html')).value).toEqual(before.value);
    writeFileSync(alternate, '!' + original.slice(1));
    reads = 0;
    await diagnostics();
    expect(reads).toBe(0);
    expect(await session.run(({ tryAbsorbReceipt }) => tryAbsorbReceipt(outer.receipt))).toBe(true);
    expect(await session.run(({ tryAbsorbReceipt }) => tryAbsorbReceipt(before.receipt))).toBe(false);
    const denied = await inspect('second.html');
    expect(denied.value).toMatchObject({
      status: 'refused', edit: null, proposalId: null, reason: expect.stringContaining('@aurelia/router'),
    });
    expect(denied.value.reason).toContain('dist/esm/index.dev.mjs');
    expect(denied.value.packageInputs).toBeUndefined();
    expect((await inspect('app.html')).value.status).toBe('proposed');
    writeFileSync(alternate, original);
    expect(await session.run(({ tryAbsorbReceipt }) => tryAbsorbReceipt(denied.receipt))).toBe(false);
    expect((await inspect('second.html')).value).toEqual(before.value);
    for (helper of ['route-recognizer', 'runtime-html']) {
      const answer = await inspect('app.html');
      expect(answer.value).toMatchObject({
        status: 'refused', edit: null, proposalId: null, reason: expect.stringContaining('@aurelia/' + helper),
      });
    }
    helper = null;
    expect((await inspect('app.html')).value).toEqual(outer.value);
  } finally {
    for (const receipt of held) receipt.dispose();
    await session.dispose();
    app.dispose();
  }
}, 180_000);
