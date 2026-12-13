import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { SemanticAppQueryKind, type SemanticTemplateDiagnosticsResult } from '../src/api/contracts.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const root = fileURLToPath(new URL('../fixtures/pressure/app-pattern-convention-minimal-app/', import.meta.url));
const file = path.join(root, 'src/my-app.html');
const component = path.join(root, 'src/my-app.ts');
const source = [
  "type Entry = { kind: 'a', a: string } | { kind: 'b', b: string } | { kind: 'c', c: string };",
  'export class MyApp {',
  "  entry: Entry = { kind: 'a', a: 'initial' };",
  '}',
].join('\n');
const first = '<p if.bind="entry.kind === \'a\'">${entry.a}</p>';
const middle = '<p else class="branch" if.bind="entry.kind === \'b\'">${entry.b}</p>';
const last = '<p else>${entry.c} ${entry.a}</p>';

async function inspect(markup: string, preview: boolean, script = source) {
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(file, markup);
  overlay.write(component, script);
  const runtime = await createSemanticRuntime({ workspaceRoot: root,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  if (preview) runtime.frameworkSupport.selectCompilerPreview('post-rc2-preview');
  try {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const resource = app.emission.templates.resources.find(row => row.compilation.definition.name === 'my-app')!;
    const answer = app.ask({ kind: SemanticAppQueryKind.TemplateDiagnostics, sourceFile: { filePath: file }, page: { size: 100 } });
    const rows = (answer.value as SemanticTemplateDiagnosticsResult).rows;
    return {
      orphans: rows.filter(row => row.frameworkErrorCode === 'AUR0810').map(row => row.source?.start),
      missing: rows.filter(row => row.diagnosticKind === 'missing-expression-member')
        .map(row => markup.slice(row.source?.start, row.source?.end)),
      links: resource.runtimeAnalysis.scopes.templateControllerLinks.map(link => link.sourceInstruction.controllerName),
    };
  } finally {
    runtime.retireWorkspaceIncarnation();
  }
}

test('a linked Else narrows the trailing branch to the remaining variant, unlike RC.2', async () => {
  const markup = first + middle + last;
  expect(await inspect(markup, false)).toEqual({
    orphans: [markup.lastIndexOf('else')], missing: ['c', 'a'], links: ['else'],
  });
  expect(await inspect(markup, true)).toEqual({ orphans: [], missing: ['a'], links: ['else', 'else'] });
}, 60_000);

test('controller-free bindings do not break runtime adjacency or false-edge narrowing', async () => {
  // Runtime characterization, not advice to place unrelated markup between branches.
  const markup = first + '<p>${entry.kind}</p>' + middle + '<div title.bind="entry.kind"></div>' + last;
  expect(await inspect(markup, true)).toEqual({ orphans: [], missing: ['a'], links: ['else', 'else'] });
}, 60_000);

test.each([
  '<p repeat.for="item of [entry]"></p>',
  '<template portal="body"><p if.bind="entry"></p></template>',
])('an intervening controller cannot lend a false branch to an orphan: %s', async between => {
  const markup = first + middle + between + last;
  expect(await inspect(markup, true)).toEqual({
    orphans: [markup.lastIndexOf('else')], missing: ['c', 'a'], links: ['else'],
  });
}, 60_000);
