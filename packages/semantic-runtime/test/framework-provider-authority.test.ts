import path from 'node:path';
import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { assessFrameworkMigration } from '../src/api/migration-assessment.js';
import { SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { MetadataFrameworkHost } from './framework-package-fixture.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const root = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-convention-minimal-app');
const entry = path.join(root, 'src/main.ts');
const config = path.join(root, 'vite.config.ts');

// Keep all import locators, but never claim checkout JS is a published RC.0.
class MetadataOnly extends MetadataFrameworkHost {
  override readFile(file: string): string | undefined {
    if (/[/\\]dist[/\\](?:cjs|esm)[/\\]index(?:\.dev)?\.[cm]js$/u.test(file)) return undefined;
    const text = super.readFile(file);
    if (!text || path.basename(file) !== 'package.json') return text;
    const pkg = JSON.parse(text);
    return pkg.name === 'aurelia' || pkg.name?.startsWith('@aurelia/')
      ? JSON.stringify({ ...pkg, version: '2.0.0-rc.0' }) : text;
  }
}

async function fixture(source: string) {
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(entry, source);
  const redirect = (name?: string) => overlay.write(config, 'export default '
    + JSON.stringify({ resolve: { alias: name ? { [name]: './redirect.js' } : {} } }));
  redirect();
  const runtime = await createSemanticRuntime({
    workspaceRoot: root, projectDiscovery: 'single-root',
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new MetadataOnly(overlay)),
  });
  const projectKey = runtime.workspace.projects[0]!.projectKey;
  async function check() {
    const app = await runtime.openApp({ projectKey, analysisDepth: 'binding-observation' });
    const answer = runtime.frameworkReport({ projectKey, compareTo: '2.0.0-rc.2' });
    const rows = assessFrameworkMigration(answer).rows.filter(row => row.source);
    const calls = new Map(app.diIssues({ size: 100 }).value.rows.map(row =>
      [source.slice(row.source?.start ?? 0, row.source?.end ?? 0), row.frameworkErrorCode]));
    return {
      calls,
      sites: new Map(rows.map(row => [source.slice(row.source!.start, row.source!.end), row.status])),
      errors: app.emission.observation.issues.filter(row => row.frameworkErrorCode === 'AUR0228').length,
      remapped: answer.value.active.packages.filter(edge => edge.viteRemap).map(edge => edge.specifier),
    };
  }
  return { check, redirect, dispose: () => runtime.retireWorkspaceIncarnation() };
}

test('remapping a facade affects its consumers, not direct imports in the same file', async () => {
  const { check, redirect, dispose } = await fixture(`
    import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
    import { computed as facade, DI as indirect, inject as through, resolve } from 'aurelia';
    import { DI as direct, inject, resolve as fromKernel } from '@aurelia/kernel';
    import { computed as leaf, IObservation } from '@aurelia/runtime';
    @customElement({name:'rc-root',template:'<p>ready</p>'})
    export class App {
      value = 1;
      @facade('value') viaFacade(){return this.value}
      @leaf('value') viaLeaf(){return this.value}
      readonly watch = resolve(IObservation);
      readonly clean = fromKernel(IObservation);
      bind(){
        this.watch.watch(this,'value',()=>{}, {immediate:false});
        this.clean.watch(this,'value',()=>{}, {immediate:false});
      }
    }
    @through('A') class Parent {}
    @through('B') class Child extends Parent {}
    @inject('A') class Base {}
    @inject('B') class Derived extends Base {}
    const c = indirect.createContainer();
    const d = direct.createContainer();
    const F = indirect.createInterface('F');
    const K = direct.createInterface('K');
    try { c.get(F); } catch {}
    try { d.get(F); } catch {}
    try { d.get(K); } catch {}
    new Aurelia().register(StandardConfiguration).app({ host:document.body, component:App }).start();
  `);
  try {
    const before = await check();
    expect(before.errors).toBe(2);
    expect(before.calls.get('c.get(F)')).toBe('AUR0009');
    redirect('aurelia');
    const mixed = await check();
    expect(mixed.remapped).toContain('aurelia');
    expect(mixed.errors).toBe(1);
    expect(mixed.calls.get('c.get(F)')).toBeNull();
    expect(mixed.calls.get('d.get(F)')).toBeNull();
    expect(mixed.calls.get('d.get(K)')).toBe('AUR0009');
    for (const use of ["@facade('value')", 'Child', 'c.get(F)', 'd.get(F)', "this.watch.watch(this,'value',()=>{}, {immediate:false})"]) {
      expect(mixed.sites.get(use), use).toBe('unknown');
    }
    for (const use of ["@leaf('value')", 'Derived', 'd.get(K)', "this.clean.watch(this,'value',()=>{}, {immediate:false})"]) {
      expect(mixed.sites.get(use), use).toBe('changed');
    }
    redirect('@aurelia/runtime');
    const leaf = await check();
    expect(leaf.errors).toBe(0);
    expect(leaf.sites.get("@facade('value')")).toBe('unknown');
    expect(leaf.sites.get("@leaf('value')")).toBe('unknown');
    expect(leaf.calls.get('c.get(F)')).toBe('AUR0009');
    redirect();
    expect(await check()).toEqual(before);
  } finally { dispose(); }
}, 120_000);

test('a deferred handler keeps the failure at its authored call through aliases and remaps', async () => {
  const inputs = ['direct', 'container', 'interface', 'defer', 'alias', 'string'];
  const defer = (id: string) => `${id === 'defer' ? 'Via' : 'Reg'}.defer('.handler-${id}', Reg.instance('fallback', true))`;
  const { check, redirect, dispose } = await fixture(`
    import { DI as Local, Registration as Reg } from '@aurelia/kernel';
    import { DI as Facade, Registration as Via } from 'aurelia';
    import { Aurelia, customElement } from '@aurelia/runtime-html';
    ${inputs.map((id, i) => `
      const c${i} = ${id === 'container' ? 'Facade' : 'Local'}.createContainer();
      const k${i} = ${id === 'interface' ? 'Facade' : 'Local'}.createInterface('Missing${i}');
      c${i}.register(${id === 'alias' ? 'Via' : 'Reg'}.aliasTo(${id === 'string' ? "'missing'" : 'k' + i}, '.handler-${id}'));
      c${i}.register(${defer(id)});
      @customElement({ name: 'rc-${id}', template: '<template>${id}</template>' }) class App${i} {}
      new Aurelia(c${i}).app({ host: document.body, component: App${i} });
    `).join('\n')}
  `);
  try {
    const before = await check();
    for (const id of inputs) {
      expect(before.calls.get(defer(id)), id).toBe('AUR0009');
      expect(before.sites.get(defer(id)), id).toBe(id === 'string' ? undefined : 'changed');
    }
    redirect('aurelia');
    const mixed = await check();
    expect(mixed.calls.get(defer('direct'))).toBe('AUR0009');
    expect(mixed.calls.get(defer('string'))).toBe('AUR0009');
    for (const id of ['container', 'interface', 'defer', 'alias']) {
      expect(mixed.calls.get(defer(id)), id).toBeNull();
      expect(mixed.sites.get(defer(id)), id).toBe('unknown');
    }
    redirect();
    expect(await check()).toEqual(before);
  } finally { dispose(); }
}, 120_000);
