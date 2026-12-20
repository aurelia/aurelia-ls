import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { expect, test } from 'vitest';

import { createSemanticRuntime } from '../src/api/runtime.js';
import { createImperativeReceiverReader } from '../src/router/imperative-receivers.js';
import { imperativeSources } from '../src/router/imperative-owners.js';
import type { ImperativeReceiver } from '../src/router/imperative-types.js';

// Use this package's installed Aurelia for declaration-backed tests. The nested copies
// below are resolution doubles: reading the manifest must not execute either module.
const routerManifest = realpathSync(path.resolve(import.meta.dirname, '../node_modules/@aurelia/router/package.json'));
const kernelManifest = realpathSync(path.resolve(import.meta.dirname, '../node_modules/@aurelia/kernel/package.json'));
const ports = `
  export { resolve as use } from '@aurelia/kernel';
  export { IRouter as Nav, IContextRouter as Local, IRouteContext as Scope } from '@aurelia/router';
`;
const testCases = `
  import { acquire, Nav, Local, Scope } from './gateway';
  import DefaultNav from './gateway';
  import { resolve, inject, lazy, IContainer } from 'aurelia';
  import * as routes from '@aurelia/router';
  import type { Nav as Declared } from './gateway';
  import { Nav as Erased } from './types';
  type Navigation = Declared;
  class Unrelated { load(_target: string) {} }

  export class Page {
    readonly #site = acquire(Nav);
    readonly contextual = acquire(Local);
    readonly scope = resolve(routes.IRouteContext);
    readonly parent = acquire(Scope).parent;
    readonly root = this.scope.root;
    readonly later = resolve(lazy(routes.IContextRouter));
    readonly cache = new Unrelated();
    readonly invalid = resolve(Erased);
    readonly viaDefault = acquire(DefaultNav);
    readonly container = resolve(IContainer);
    readonly captured = this.container.get(routes.IRouter);
    swapped = resolve(IContainer);
    unstable = resolve(routes.IRouter);
    assigned = resolve(routes.IRouter);
    swap(value: routes.IRouter) {
      this.unstable = value;
      this.swapped = resolve(IContainer);
      ({ value: this.assigned } = { value });
    }
    unused(flag: boolean) {
      this.#site.load('private');
      const alias = this.#site;
      const { contextual: child } = this;
      child.load('local');
      this.root.generateRelativePath('root');
      this.parent!.generateRootedPath('parent');
      this.later().load('lazy');
      this.container.get(routes.IRouter).load('container');
      this.captured.load('captured');
      const nested = (this.container as IContainer)!.get(routes.IRouter);
      nested.load('container-wrapper');
      this.container.get(routes.IRouteContext).generateRelativePath('container-context');
      this.swapped.get(routes.IRouter).load('container-overwrite');
      const maybe = this.container;
      maybe.get(routes.IRouter).load('container-unproven-alias');
      function changedThis(this: Page) {
        this.container.get(routes.IRouter).load('container-this');
        const { contextual } = this;
        contextual.load('destructured-this');
      }
      this.viaDefault.load('default-import');
      this.cache.load('cache');
      this.unstable.load('overwrite');
      this.assigned.load('overwrite-pattern');
      this.invalid.load('erased');
      resolve(routes.IRouter).load('ambient');
      (this.cache as unknown as routes.IRouter).load('cast');
      const choice = flag ? alias : child;
      choice.load('branch');
      { const alias = this.cache; alias.load('shadow'); }
      return () => alias.load('closure');
    }
    cycle() { const a = b; const b = a; return a.load('cycle'); }
  }
  @inject(routes.IRouter)
  export class ViaAnnotation {
    constructor(private readonly nav: routes.IRouter) {}
    run() { this.nav.load('annotation'); }
  }
  export class ViaStatic {
    static inject = [Unrelated, Nav];
    constructor(private cache: Unrelated, private readonly nav: Navigation) {}
    run() { this.nav.load('static'); this.cache.load('other-slot'); }
  }
  export class ViaDefault {
    constructor(private readonly nav = resolve(routes.Router)) {}
    run() { this.nav.load('default'); }
  }
  export class ViaShadow {
    static inject = [Unrelated];
    constructor(private nav: Navigation) {}
    run() { this.nav.load('wrong-key'); }
  }
  export function typed(router: Navigation, contextual: Local) {
    router.load('typed');
    contextual.load('unplaced');
  }
  interface IRouter { load(value: string): void }
  export function fake(resolve: (key: unknown) => IRouter) {
    const nav = resolve(routes.IRouter);
    nav.load('local-resolver');
  }
`;
const javascript = `
  // @ts-check
  import { resolve as grab } from 'aurelia';
  import { IRouter as Site } from '@aurelia/router';
  export class Commands {
    static inject = [Site];
    #router = grab(Site);
    constructor(nav) { this.client = nav; }
    go() { this.#router.load('js-field'); this.client.load('js-constructor'); }
  }
  /** @param {import('@aurelia/router').IRouter} client */
  export function go(client) { return client.load('jsdoc'); }
`;

test('service identity survives aliases and constructors but not casts, shadows or reassignment', async () => {
  const root = mkdtempSync(path.join(realpathSync(tmpdir()), 'imperative-receivers-'));
  const write = (file: string, value: string | object) => {
    const target = path.join(root, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value));
  };
  try {
    mkdirSync(path.join(root, 'node_modules/@aurelia'), { recursive: true });
    for (const name of ['aurelia', '@aurelia/router', '@aurelia/kernel']) {
      const installed = realpathSync(path.resolve(import.meta.dirname, '../node_modules', name));
      symlinkSync(installed, path.join(root, 'node_modules', name), 'junction');
    }
    write('package.json', { name: 'receivers', private: true, type: 'module' });
    write('tsconfig.json', { compilerOptions: {
      target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', types: [],
      allowJs: true, checkJs: true, strict: true, skipLibCheck: true,
    }, include: ['src'] });
    write('src/ports.ts', ports);
    write('src/gateway.ts', "export * from './ports'; export { use as acquire, Nav as default } from './ports';");
    write('src/types.ts', "export type * from './ports';");
    write('src/tools.ts', testCases);
    write('src/commands.js', javascript);
    for (const name of ['aurelia', '@aurelia/kernel']) {
      const dir = 'src/split/node_modules/' + name;
      write(dir + '/package.json', { name, version: '2.0.0-rc.2', type: 'module', main: 'index.js', types: 'index.d.ts' });
      write(dir + '/index.js', 'throw Error("do not evaluate a resolver to identify it");');
      write(dir + '/index.d.ts', name === 'aurelia'
        ? "export { resolve } from '@aurelia/kernel';"
        : 'export declare function resolve(key: unknown): any;');
    }
    write('src/split/menu.ts', [
      "import {resolve as direct} from '@aurelia/kernel';",
      "import {resolve as facade} from 'aurelia';",
      "import {IRouter} from '@aurelia/router';",
      'export class Menu { first = direct(IRouter); second = facade(IRouter);',
      "  go() { this.first.load('split-direct'); this.second.load('split-facade'); } }",
    ].join('\n'));
    for (const kind of ['nested', 'declarations']) {
      const dir = 'src/' + kind + '/node_modules/@aurelia/router';
      write(dir + '/package.json', { name: '@aurelia/router', type: 'module', version: '2.0.0-rc.2',
        main: 'index.js', types: 'index.d.ts' });
      write(dir + '/index.d.ts', 'export interface IRouter { load(value: string): void } export declare const IRouter: any;');
      if (kind === 'nested') write(dir + '/index.js', 'throw Error("must never execute");');
      write('src/' + kind + '/helper.ts',
        "import {resolve} from 'aurelia'; import {IRouter} from '@aurelia/router';"
        + "export class Commands { router = resolve(IRouter); run() { this.router.load('" + kind + "'); } }");
    }
    const runtime = await createSemanticRuntime({ workspaceRoot: root, projectDiscovery: 'single-root' });
    try {
      const app = await runtime.openApp({
        analysisDepth: 'binding-observation', projectKey: runtime.workspace.projects[0]!.projectKey,
      });
      const read = createImperativeReceiverReader(app.emission);
      const receivers = new Map<string, ImperativeReceiver | null>();
      const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
          && node.arguments[0] != null && ts.isStringLiteral(node.arguments[0])) {
          receivers.set(node.arguments[0].text, read(node.expression.expression));
        }
        ts.forEachChild(node, visit);
      };
      for (const script of imperativeSources(app.emission)) visit(script);
      for (const site of ['private', 'closure', 'js-field']) {
        expect(receivers.get(site), site).toEqual({ receiver: 'IRouter', routerManifest, kernelManifest, reason: null });
      }
      for (const [site, name] of [
        ['default', 'nav'], ['default-import', 'viaDefault'], ['container', 'container'],
        ['container-wrapper', 'container'], ['captured', 'captured'],
      ] as const) {
        expect(receivers.get(site), site).toEqual({
          receiver: 'IRouter', routerManifest, kernelManifest, reason: null, serviceMembers: [name],
        });
      }
      expect(receivers.get('container-context')).toEqual({
        receiver: 'IRouteContext', routerManifest, kernelManifest, reason: null, serviceMembers: ['container'],
      });
      expect(receivers.get('container-overwrite')?.reason).toContain('reassigned');
      expect(receivers.get('container-unproven-alias')?.reason).toBeTruthy();
      for (const name of ['container-this', 'destructured-this']) {
        expect(receivers.get(name)?.reason).toContain('callback');
      }
      for (const site of ['annotation', 'static', 'js-constructor']) {
        expect(receivers.get(site), site).toEqual({
          receiver: 'IRouter', routerManifest, reason: null, serviceMembers: [site === 'js-constructor' ? 'client' : 'nav'],
        });
      }
      for (const site of ['jsdoc', 'typed']) {
        expect(receivers.get(site), site).toEqual({ receiver: 'IRouter', contract: true, routerManifest, reason: null });
      }
      expect(receivers.get('local')).toEqual({
        receiver: 'IContextRouter', routerManifest, kernelManifest, reason: null, serviceMembers: ['contextual'],
      });
      expect(receivers.get('lazy')).toEqual({
        receiver: 'IContextRouter', routerManifest, kernelManifest, deferred: true, reason: null, serviceMembers: ['later'],
      });
      for (const context of ['parent', 'root']) {
        expect(receivers.get(context)).toEqual({
          receiver: 'IRouteContext', routerManifest, kernelManifest, context, reason: null,
          serviceMembers: context === 'root' ? ['scope', 'root'] : ['parent'],
        });
      }
      for (const site of ['local-resolver', 'cache', 'shadow', 'other-slot', 'cycle']) {
        expect(receivers.get(site), site).toBeNull();
      }
      for (const site of ['ambient', 'cast', 'branch', 'overwrite', 'overwrite-pattern', 'wrong-key', 'erased', 'unplaced', 'declarations']) {
        expect(receivers.get(site), site).toMatchObject({ reason: expect.any(String) });
      }
      expect(receivers.get('nested')).toEqual({
        receiver: 'IRouter', reason: null, kernelManifest, serviceMembers: ['router'],
        routerManifest: path.join(root, 'src/nested/node_modules/@aurelia/router/package.json'),
      });
      for (const site of ['split-direct', 'split-facade']) {
        expect(receivers.get(site), site).toEqual({
          receiver: 'IRouter', reason: null, routerManifest,
          kernelManifest: path.join(root, 'src/split/node_modules/@aurelia/kernel/package.json'),
          serviceMembers: [site === 'split-direct' ? 'first' : 'second'],
        });
      }
    } finally { runtime.retireWorkspaceIncarnation(); }
  } finally { rmSync(root, { force: true, recursive: true }); }
}, 60_000);
