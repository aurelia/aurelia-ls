import path from 'node:path';
import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { InterpolationInstruction, TextBindingInstruction } from '../src/template/instruction-ir.js';
import { ContentBinding } from '../src/template/runtime-binding.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const workspaceRoot = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-convention-minimal-app');
const file = path.join(workspaceRoot, 'src/my-app.html');
const config = path.join(workspaceRoot, 'aurelia.project.json');
const projectKey = 'app';
const markup = '<!-- 🌿 -->\r\n<textarea>\r\n&amp; A ${m&#101;ssage}${message}</textarea><title>${message}</title>'
  + '<p>${message}</p><svg><title>${message}</title></svg><div textcontent="${message}"></div>';

test('config, comparison and reversal select native lowering on the same decoded expression holes', async () => {
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(file, markup);
  const runtime = await createSemanticRuntime({
    workspaceRoot, projects: [{ rootDir: workspaceRoot, projectKey }],
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  async function check(active: boolean) {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation', projectKey });
    const resource = app.emission.templates.resources.find(row => row.compilation.definition.name === 'my-app')!;
    const instructions = resource.compilation.compiledTemplate.instructions;
    expect(instructions.filter(i => i instanceof TextBindingInstruction)).toHaveLength(active ? 2 : 5);
    expect(instructions.filter(i => i instanceof InterpolationInstruction).map(i => i.isTextContent))
      .toEqual(active ? [true, true, undefined] : [undefined]);
    const content = resource.runtimeAnalysis.runtimeRendering.bindings.filter(row => row instanceof ContentBinding);
    expect(content).toHaveLength(5);
    expect(new Set(content.map(row => row.instructionProductHandle)).size).toBe(active ? 4 : 5);

    const answer = runtime.frameworkReport({ projectKey, compareTo: active ? 'installed' : 'master-af62886741' });
    const { changes, proposed } = answer.value;
    const nativeChanges = changes.filter(row => row.rule === 'native-text');
    expect(nativeChanges.map(row => markup.slice(row.start, row.end))).toEqual(['m&#101;ssage', 'message', 'message']);
    expect(nativeChanges.every(row => row.kind === 'changed' && row.filePath === file)).toBe(true);
    expect(proposed?.packages).toEqual(answer.value.active.packages);
    expect(proposed?.observations.filter(row => row.rule === 'native-text').map(row => row.value))
      .toEqual(Array(3).fill(active ? 'text-node' : 'element-content'));
    expect(app.isCurrent()).toBe(true);
    return answer.value.active;
  }

  try {
    const initial = await check(false);
    overlay.write(config, JSON.stringify({ version: 2, frameworkProfile: 'master-af62886741' }));
    await check(true);
    overlay.write(config, JSON.stringify({ version: 2, frameworkProfile: 'installed' }));
    expect(await check(false)).toEqual(initial);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);
