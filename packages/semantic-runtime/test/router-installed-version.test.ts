import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';

import {
  ManagedSemanticWorkspaceSession,
  SemanticAppQueryKind,
  type ManagedSemanticWorkspaceOperationContext,
  type SemanticRouterOptionsResult,
} from '../src/index.js';

const rc = '2.0.0-rc.2';
const router = '@aurelia/router';
const routerTypes = 'export declare const RouterConfiguration: { customize(config: object): object };';

test('router options follow the importer of each registered value through a nested package change and reversal', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'aurelia-router-imports-'));
  const session = new ManagedSemanticWorkspaceSession({ workspaceRoot: root });
  try {
    write(root, 'package.json', JSON.stringify({ private: true, dependencies: { [router]: '*' } }));
    write(root, 'src/main.ts', `
      import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
      import { RouterConfiguration as config } from '@aurelia/router';
      import { inner } from './nested/config';
      @customElement({ name: 'outer-app', template: 'Outer' }) class Outer {}
      @customElement({ name: 'inner-app', template: 'Inner' }) class Inner {}
      @customElement({ name: 'indirect-app', template: 'Indirect' }) class Indirect {}
      function indirect(value: typeof config) { return value.customize({}); }
      new Aurelia().register(StandardConfiguration, config).app({ host: document.body, component: Outer });
      new Aurelia().register(StandardConfiguration, inner).app({ host: document.body, component: Inner });
      new Aurelia().register(StandardConfiguration, indirect(config)).app({ host: document.body, component: Indirect });
    `);
    write(root, 'src/nested/config.ts', `
      import { RouterConfiguration as config } from '@aurelia/router';
      export const inner = config.customize({ useHref: false });
    `);
    const outer = 'node_modules/@aurelia/router';
    const inner = 'src/nested/node_modules/@aurelia/router';
    for (const dir of [outer, inner]) {
      write(root, dir + '/index.d.ts', routerTypes);
      write(root, dir + '/package.json', manifest(rc));
    }

    // Both declarations initially have the same TS package id. Neither the checker dependency chosen
    // first nor the caller of register(...) is proof of the nested configuration's package owner.
    const original = await session.runWithReceipt(readVersions);
    try {
      // The factory parameter is not itself a selected import. Leave that package edge unproved.
      expect(original.value).toEqual({ Outer: rc, Inner: rc, Indirect: null });
      expect(await session.run(({ tryAbsorbReceipt }) => tryAbsorbReceipt(original.receipt))).toBe(true);
      write(root, inner + '/package.json', manifest('99.0.0'));
      expect(await session.run(({ tryAbsorbReceipt }) => tryAbsorbReceipt(original.receipt))).toBe(false);
      expect(await session.run(readVersions)).toEqual({ Outer: rc, Inner: '99.0.0', Indirect: null });
      write(root, inner + '/package.json', manifest(rc));
      expect(await session.run(readVersions)).toEqual(original.value);
    } finally {
      original.receipt.dispose();
    }
  } finally {
    await session.dispose();
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

test('a paths mapping must resolve to the router itself, not just a matching API or declared dependency', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'aurelia-router-alias-'));
  const session = new ManagedSemanticWorkspaceSession({ workspaceRoot: root });
  try {
    write(root, 'package.json', JSON.stringify({ private: true, dependencies: { [router]: rc } }));
    write(root, 'tsconfig.json', JSON.stringify({
      compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler', paths: { [router]: ['./linked/index.d.ts'] } },
      include: ['src'],
    }));
    write(root, 'src/main.ts', `
      import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
      import { RouterConfiguration } from '@aurelia/router';
      @customElement({ name: 'test-app', template: 'App' }) class App {}
      new Aurelia().register(StandardConfiguration, RouterConfiguration).app({ host: document.body, component: App });
    `);
    expect(await session.run(readVersions)).toEqual({ App: null });
    write(root, 'linked/index.d.ts', routerTypes);
    write(root, 'linked/package.json', manifest(rc, 'namesake'));
    expect(await session.run(readVersions)).toEqual({ App: null });
    write(root, 'linked/package.json', manifest(rc));
    expect(await session.run(readVersions)).toEqual({ App: rc });
    write(root, 'linked/package.json', manifest(rc, 'namesake'));
    expect(await session.run(readVersions)).toEqual({ App: null });
  } finally {
    await session.dispose();
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

async function readVersions({ runtime }: ManagedSemanticWorkspaceOperationContext) {
  const answer = await runtime.answerAppQuery({ kind: SemanticAppQueryKind.RouterOptions, appRetention: 'retain-app' });
  const { rows } = answer.value as SemanticRouterOptionsResult;
  return Object.fromEntries(rows.map(row => [row.appRootComponentName, row.installedRouterVersion]));
}

function manifest(version: string, name = router): string {
  return JSON.stringify({ name, version, types: 'index.d.ts' });
}

function write(root: string, relative: string, text: string): void {
  const file = path.join(root, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}
