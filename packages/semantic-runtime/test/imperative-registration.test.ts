import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';

import { createSemanticRuntime } from '../src/api/runtime.js';
import { LATEST_ROUTER_MIGRATION_TARGET } from '../src/framework/versions.js';
import { registeredRouterEdge } from '../src/router/router-package.js';

test('registration follows the admitted barrel export including aliases, namespaces and customize, but not an erased value', async () => {
  const workspaceRoot = mkdtempSync(path.resolve(import.meta.dirname, '../.tmp-imp-registry-'));
  const save = (file: string, value: string) => writeFileSync(path.join(workspaceRoot, file), value);
  const registry = path.join(workspaceRoot, 'registry.ts');
  save('package.json', JSON.stringify({ name: 'barrel', type: 'module', private: true }));
  save('tsconfig.json', JSON.stringify({
    compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', types: [] },
  }));
  function version(entry: string, value: string) {
    save('registry.ts', entry);
    save('app.ts', [
      "import { resolve } from '@aurelia/kernel';",
      "import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';",
      "import { IRouter, route } from '@aurelia/router';",
      value.startsWith('Api.') ? "import * as Api from './registry';"
        : entry.includes('export *') ? "import { RouterConfiguration as Config } from './registry';"
        : "import { Config } from './registry';",
      "@customElement({name:'one-page',template:'Page'}) export class A {}",
      "@customElement({name:'two-page',template:'Page'}) export class B {}",
      "@route({routes:[{id:'one',path:'',component:A},{id:'two',path:'one',component:B}]})",
      "@customElement({name:'shell-view',template:'<au-viewport></au-viewport>'})",
      "export class App { #router = resolve(IRouter); click(){return this.#router.load('one');} }",
      'new Aurelia().register(StandardConfiguration, ' + value + ').app({component:App,host:document.body}).start();',
    ].join('\n'));
  }
  const reexport = "export { RouterConfiguration as Config } from '@aurelia/router';";
  version(reexport, 'Config');
  const runtime = await createSemanticRuntime({ workspaceRoot, projectDiscovery: 'single-root' });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    async function read() {
      const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
      const emission = app.emission;
      const options = emission.routerOptions.readRouterOptions()[0];
      const operation = emission.appWorld.diWorld.registrationOperations.find(row =>
        row.productHandle === options?.registrationProductHandle);
      const source = operation == null ? null : emission.appWorld.configuration.evaluationBindings
        .runtimeValueSourceNodeForProduct(operation.admission.productHandle);
      const edge = registeredRouterEdge(emission.typeSystem, source);
      const rows = runtime.routerMigration({ projectKey, target: LATEST_ROUTER_MIGRATION_TARGET }).value.rows;
      return { options, edge, rows };
    }
    for (const [barrel, offered] of [
      [reexport, 'Config'],
      [reexport, 'Config.customize({})'],
      [reexport, 'Api.Config'],
      [reexport, 'Api.Config.customize({ useHref: true })'],
      ["export * from '@aurelia/router';", 'Config'],
      ["export * from '@aurelia/router';", 'Config.customize({})'],
    ] as const) {
      version(barrel, offered);
      const result = await read();
      expect(result.edge?.importer, offered).toBe(registry);
      expect(result.options).toMatchObject({
        installedRouterVersion: '2.0.0-rc.2', registrationProblem: null, linkOptionsClosed: true,
      });
      expect(result.rows).toMatchObject([{ operation: 'load', status: 'changed', text: "'one'" }]);
    }
    // The evaluator cannot enumerate an external namespace re-exported
    // through export-star. No admitted registration means no route proof.
    version("export * from '@aurelia/router';", 'Api.RouterConfiguration');
    const unresolved = await read();
    expect(unresolved.rows).toMatchObject([{ status: 'gap' }]);
    for (const erased of [
      "export type { RouterConfiguration as Config } from '@aurelia/router';",
      'export const Config = { register() {} };',
    ]) {
      version(erased, 'Config');
      const result = await read();
      expect(result.edge).toBeNull();
      expect(result.rows.some(row => row.status === 'changed' || row.status === 'unchanged')).toBe(false);
    }
    version(reexport, 'Config');
    expect((await read()).rows[0]?.status).toBe('changed');
  } finally { runtime.retireWorkspaceIncarnation(); rmSync(workspaceRoot, { recursive: true, force: true }); }
}, 60_000);
