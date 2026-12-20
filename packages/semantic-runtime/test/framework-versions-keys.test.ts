import path from 'node:path';
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { DeclarationFrameworkHost } from './framework-package-fixture.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { runtimeEventModifierCatalog } from '../src/template/runtime-event-modifier.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const root = path.resolve(import.meta.dirname, '../fixtures/pressure/template-ref-listener-semantics');
const file = path.join(root, 'src/template-ref-listener-semantics-app.html');
const main = path.join(root, 'src/main.ts');
const markup = '<button keydown.trigger:ctrl+z="handleMouse($event)" keyup.trigger:90="handleMouse($event)"></button>'
  + '<button keydown.trigger:122="handleMouse($event)" click.trigger:z="handleMouse($event)"></button>';

test('shorthand preserves authored modifiers, not a synthetic command or a whole-chain replacement', async () => {
  const overlay = new MutableProjectSourceOverlay();
  const html = '<input @keydown:ctrl+90+stop="handleMouse($event)" @trigger:trigger="handleMouse($event)">'
    + '<input keyup.capture:shift+122="handleMouse($event)">';
  overlay.write(file, html);
  overlay.write(path.join(root, 'aurelia.project.json'), JSON.stringify({ version: 2, frameworkProfile: '2.0.0-rc.2' }));
  overlay.write(main, readFileSync(main, 'utf8')
    .replace('  AppTask,', '  ShortHandBindingSyntax, AppTask,')
    .replace('    StandardConfiguration,', '    StandardConfiguration, ...ShortHandBindingSyntax,')
    .replace("mapping.keys[document.documentElement.dataset.runtimeModifier!] = 'runtime';", ''));
  const runtime = await createSemanticRuntime({
    workspaceRoot: root, projects: [{ projectKey: 'keys', rootDir: root }],
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new DeclarationFrameworkHost(overlay)),
  });
  try {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const attributes = app.emission.templates.resources.flatMap(resource => resource.compilation.authoredAttributeSyntaxes);
    expect(attributes.find(row => row.rawName === '@trigger:trigger')).toMatchObject({
      command: 'trigger', commandSourceAddressHandle: null, target: 'trigger',
    });
    for (const token of ['90', '122']) {
      const start = html.indexOf(token);
      const result = await runtime.templateCompletions({
        cursor: { filePath: file, line: 0, character: start + 1 },
        page: { size: 200 },
      });
      expect(result.value.domainKind).toBe('listener-modifier');
      expect(result.value.candidates.find(row => row.name === 'enter')?.edit).toMatchObject({
        newText: 'enter', source: { start, end: start + token.length },
      });
    }
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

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
