import path from 'node:path';
import { expect, test } from 'vitest';
import { assessFrameworkMigration } from '../src/api/migration-assessment.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const root = path.resolve(import.meta.dirname, '../fixtures/pressure/di-provider-activation');
const main = path.join(root, 'src/main.ts');
const source = `
import { DI as kernel, inject, newInstanceOf } from '@aurelia/kernel';
import { Aurelia } from '@aurelia/runtime-html';
class App {}
class Base { static inject = ['a']; }
class Derived extends Base { static inject = ['b']; }
class Unrelated extends Base { static inject = ['c']; }
@inject('a') class One {}
@inject('b') class Two extends One {}
const other = { getDependencies(key: unknown) {} };
other.getDependencies(Unrelated);
kernel.getDependencies(Base);
kernel.getDependencies(Derived);
const service = kernel.createInterface('service');
const Default = kernel.createInterface(builder => builder.instance(1));
const c = kernel.createContainer();
try { c.get(service); } catch {}
try { c.getResolver(service, true); } catch {}
c.getResolver(service, false);
c.get(Default);
try { c.get(newInstanceOf(service)); } catch {}
try { c.get('absent'); } catch {}
new Aurelia(c).app({ component: App, host: document.body });
`;

test('DI compares cache ownership and failed interface lookups, not every container call or static inject spelling', async () => {
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(main, source);
  const runtime = await createSemanticRuntime({
    workspaceRoot: root, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  const projectKey = runtime.workspace.projects[0]!.projectKey;
  try {
    const active = await runtime.openApp({ analysisDepth: 'binding-observation', projectKey });
    const diCodes = () => active.diIssues({ size: 100 }).value.rows
      .filter(row => row.containerApiCall != null)
      .sort((a, b) => a.source!.start! - b.source!.start!).map(row => row.frameworkErrorCode);
    expect(diCodes()).toEqual(['AUR0012', 'AUR0012', 'AUR0017', 'AUR0009']);
    for (const compareTo of ['2.0.0-rc.0', '2.0.0-rc.1', '2.0.0-rc.2'] as const) {
      const report = runtime.frameworkReport({ projectKey, compareTo });
      const review = assessFrameworkMigration(report).rows.filter(row => row.rule.startsWith('di-') && row.source);
      const sites = review.map(row => source.slice(row.source!.start, row.source!.end)).sort();
      expect(sites).toEqual(['Derived', 'Two', 'c.get(newInstanceOf(service))', 'c.get(service)', 'c.getResolver(service, true)']);
      const self = compareTo === '2.0.0-rc.2';
      expect(review.every(row => row.status === (self ? 'unchanged' : 'changed'))).toBe(true);
      const code = review.find(row => row.before?.includes('AUR0012'))!;
      expect(code.before).toContain('AUR0012');
      expect(code.after).toContain(self ? 'AUR0012' : 'AUR0009');
      const fresh = review.find(row => row.before?.includes('AUR0017'));
      expect(fresh?.after).toContain(self ? 'AUR0017' : 'TypeError');
    }
    expect(diCodes()).toEqual(['AUR0012', 'AUR0012', 'AUR0017', 'AUR0009']);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);
