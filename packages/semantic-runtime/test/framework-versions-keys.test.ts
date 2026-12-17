import path from 'node:path';
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { DeclarationFrameworkHost } from './support/declaration-framework-host.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { runtimeEventModifierCatalog } from '../src/template/runtime-event-modifier.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const root = path.resolve(import.meta.dirname, '../fixtures/pressure/template-ref-listener-semantics');
const file = path.join(root, 'src/template-ref-listener-semantics-app.html');
const main = path.join(root, 'src/main.ts');
const markup = '<button keydown.trigger:ctrl+z="handleMouse($event)" keyup.trigger:90="handleMouse($event)"></button>'
  + '<button keydown.trigger:122="handleMouse($event)" click.trigger:z="handleMouse($event)"></button>';

// runtime-html #2445: custom-elements.spec.ts exercises z, 90, 122. The root task overrides z only.
test('initial keyboard vocabulary follows the installed runtime before applying key-map customizations', async () => {
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(file, markup);
  overlay.write(main, readFileSync(main, 'utf8').replace(
    "mapping.keys[document.documentElement.dataset.runtimeModifier!] = 'runtime';", "mapping.keys['z'] = 'Zed';"));
  class LegacyRuntime extends DeclarationFrameworkHost {
    override readFile(name: string) {
      const text = super.readFile(name);
      return text != null && name.replaceAll('\\', '/').endsWith('/runtime-html/package.json')
        ? JSON.stringify({ ...JSON.parse(text), version: '2.0.0-rc.1' }) : text;
    }
  }
  const runtime = await createSemanticRuntime({
    workspaceRoot: root, projects: [{ projectKey: 'keys', rootDir: root }],
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new LegacyRuntime(overlay)),
  });
  try {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const mapping = app.emission.appWorld.compilerWorlds[0]!.world.runtimeKeyMappingConfiguration;
    const names = runtimeEventModifierCatalog('keydown', mapping).candidates.map(row => row.name);
    expect(names).toEqual(expect.arrayContaining(['z', '89', '121', 'upper_k']));
    expect(names).not.toContain('90');
    expect(names).not.toContain('122');
    const report = runtime.frameworkReport({ projectKey: 'keys', compareTo: '2.0.0-rc.2' }).value;
    const keyboard = report.changes.filter(row => row.rule === 'keyboard-z');
    expect(keyboard.map(row => markup.slice(row.start, row.end))).toEqual(['90', '122']);
    expect(report.unchanged.filter(row => row.rule === 'keyboard-z').map(row => row.value)).toEqual(['key:Zed']);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);
