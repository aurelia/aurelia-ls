import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';

import { createSemanticRuntime } from '../src/api/runtime.js';
import { describeAddress } from '../src/api/source-reference.js';
import type { TemplateCompilerTarget } from '../src/compiler-target.js';
import {
  NodeSemanticRuntimeProjectInputHost,
  SemanticRuntimeProjectInputAuthority,
} from '../src/kernel/project-input.js';
import {
  materializeSemanticAppTemplateCompilerHandoffs,
  TemplateCompilerCompiledHandoffState,
} from '../src/template/browser-template.js';
import { InterpolationInstruction } from '../src/template/instruction-ir.js';
import { parseHtmlDocumentDraft } from '../src/template/html-parse-materializer.js';
import { TemplateRecoveryPolicy } from '../src/template/parse-context.js';
import { ContentBinding } from '../src/template/runtime-binding.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const workspaceRoot = fileURLToPath(new URL('../fixtures/pressure/app-pattern-convention-minimal-app/', import.meta.url));
const file = path.join(workspaceRoot, 'src/my-app.html');
const markup = '<textarea aria-label.bind="message">\r\n&amp; A ${m&#101;ssage}${message}</textarea>'
  + '<title>${message}</title><p>${message}</p><textarea>static</textarea>'
  + '<svg><title>${message}</title></svg><div textcontent="${message}"></div>';

async function compile(source: string, target: TemplateCompilerTarget) {
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(file, source);
  const runtime = await createSemanticRuntime({
    workspaceRoot,
    projectDiscovery: 'single-root',
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  try {
    if (target !== 'rc2') runtime.frameworkSupport.selectCompilerPreview(target);
    const app = await runtime.openApp({
      analysisDepth: 'binding-observation',
      includeCompilerOccurrencePrecedents: true,
      includeAuthoringTemplates: false,
      telemetry: { inquiryProfile: 'aot' },
    });
    const resource = app.emission.templates.resources.find(row => row.compilation.definition.name === 'my-app')!;
    const interpolations = resource.compilation.compiledTemplate.instructions
      .filter((row): row is InterpolationInstruction => row instanceof InterpolationInstruction)
      .map(row => ({ productHandle: row.productHandle, isTextContent: row.isTextContent }));
    const content = resource.runtimeAnalysis.runtimeRendering.bindings
      .filter((binding): binding is ContentBinding => binding instanceof ContentBinding)
      .map(binding => ({
        instruction: binding.instructionProductHandle,
        index: binding.expressionChainIndex,
        source: describeAddress(runtime.workspace.store, binding.sourceAddressHandle),
      }));
    const batch = materializeSemanticAppTemplateCompilerHandoffs({ app, templateSourcePaths: [file] });
    const resultRefreshes = app.bindingObservedDependencies({ size: 100 }, 'handles').value.rows
      .filter(row => row.occurrence.dependencyKind === 'binding-result-collection-read'
        && row.occurrence.accessUse.phase === 'source-evaluation')
      .map(row => ({
        start: row.occurrence.accessUse.source?.start,
        guards: row.occurrence.accessUse.executionQualifiers.map(q => q.kind),
      }));
    const handoff = batch.resources.find(row => row.resourceName === 'my-app')!;
    expect(handoff.state, handoff.reasons.map(reason => reason.summary).join('\n'))
      .toBe(TemplateCompilerCompiledHandoffState.Exact);
    expect(handoff.value?.compilerTarget).toBe(target);
    return { interpolations, content, resultRefreshes, definitions: handoff.value!.definitions,
      targets: batch.runtimeRegistrationRequirements.nodeObserverLocator.targets };
  } finally {
    runtime.retireWorkspaceIncarnation();
  }
}

describe('native textarea and title content', () => {
  test.each(['\n', '\r\n', '\r', '&#10;', '&NewLine;'])('ignores just one initial textarea LF (%j)', prefix => {
    const source = `<textarea>${prefix}</textarea><textarea>${prefix}  body</textarea><title>${prefix}body</title>`;
    const [empty, area, title] = parseHtmlDocumentDraft(source, TemplateRecoveryPolicy.Strict).rootNodes;
    expect(empty!.children).toEqual([]);
    expect(area!.children[0]!.decodedText?.value).toBe('  body');
    expect(area!.children[0]!.decodedText?.offsets?.[2]).toBe(prefix.length + 2);
    expect(title!.children[0]!.decodedText?.value ?? title!.children[0]!.text).toBe('\nbody');
  });

  test('RC.2 keeps a text target for each expression inside the native element', async () => {
    const { definitions, interpolations, content, resultRefreshes } = await compile(markup, 'rc2');
    // The five text holes are ContentBindings. The attribute hole is an InterpolationPartBinding.
    expect(resultRefreshes).toHaveLength(6);
    for (const { start, guards } of resultRefreshes) {
      expect(guards).toEqual(start === markup.lastIndexOf('message')
        ? ['runtime-array-result-guard'] : ['runtime-array-result-guard', 'binding-result-changed-guard']);
    }
    const { rows, tree } = definitions[0]!;
    expect(rows.map(row => row.map(item => item.value.type))).toEqual([[12], [30], [30], [30], [30], [30], [11]]);
    expect(interpolations).toHaveLength(1);
    expect(new Set(content.map(binding => binding.instruction)).size).toBe(5);
    const area = tree.nodes.find(node => node.nodeKind === 'element' && node.tagName === 'textarea');
    expect(area?.nodeKind === 'element' && area.children.length).toBe(5);
    expect(rows.at(-1)![0]!.value).not.toHaveProperty('isTextContent');
  });

  test('preview targets the element after its own attributes but binds each decoded expression independently', async () => {
    const { definitions, interpolations, content, targets, resultRefreshes } = await compile(markup, 'post-rc2-preview');
    expect(resultRefreshes).toHaveLength(6);
    for (const { guards } of resultRefreshes) expect(guards).toEqual(['runtime-array-result-guard']);
    const { rows, tree } = definitions[0]!;
    expect(rows.map(row => row.map(item => item.value.type))).toEqual([[12, 11], [11], [30], [30], [11]]);
    expect(rows[0]![1]!.value).toMatchObject({
      to: 'textContent', isTextContent: true,
      from: { $kind: 'Interpolation', parts: ['& A ', '', ''], expressions: [{ name: 'message' }, { name: 'message' }] },
    });
    expect(rows[1]![0]!.value).toMatchObject({ to: 'textContent', isTextContent: true });
    expect(rows.at(-1)![0]!.value).toMatchObject({ to: 'textContent' });
    expect(rows.at(-1)![0]!.value).not.toHaveProperty('isTextContent');
    expect(targets.map(t => [t.nodeName, t.property])).toEqual([['TEXTAREA', 'aria-label'], ['DIV', 'textContent']]);
    expect(rows[0]![1]!.scopeReads).toBeUndefined();
    expect(interpolations.map(instruction => instruction.isTextContent)).toEqual([true, true, undefined]);
    const area = content.filter(binding => binding.instruction === interpolations[0]!.productHandle);
    expect(area.map(binding => binding.index)).toEqual([0, 1]);
    expect(area.map(binding => markup.slice(binding.source!.start, binding.source!.end))).toEqual(['m&#101;ssage', 'message']);
    const root = tree.nodes.find(node => node.nodeId === tree.compilerContentNodeId)!;
    expect(root.nodeKind === 'fragment' && root.children.slice(0, 4).map(id => tree.nodes.find(node => node.nodeId === id)))
      .toMatchObject([
        { nodeKind: 'comment', text: 'au' }, { tagName: 'textarea', children: [] },
        { nodeKind: 'comment', text: 'au' }, { tagName: 'title', children: [] },
      ]);
    expect(tree.nodes).toContainEqual(expect.objectContaining({ nodeKind: 'text', text: 'static' }));
    const svgTitle = tree.nodes.find(node => node.nodeKind === 'element' && node.namespaceUri.endsWith('/svg')
      && node.tagName === 'title');
    expect(svgTitle?.nodeKind === 'element' && svgTitle.children.length).toBe(2);
  });

  test('a resolved as-element still projects its text, while a TC moves the native element and its row together', async () => {
    const { definitions } = await compile('<template>'
      + '<template as-custom-element="my-text"><section><au-slot></au-slot></section></template>'
      + '<textarea as-element="my-text">${message}</textarea>'
      + '<textarea if.bind="message" aria-label.bind="message">\n  ${message} / ${message}</textarea>'
      + '</template>', 'post-rc2-preview');
    expect(definitions[0]!.rows.map(row => row.map(item => item.value.type))).toEqual([[0], [2]]);
    expect(definitions[1]!.rows[0]![0]!.value).toMatchObject({ type: 30, from: { name: 'message' } });
    expect(definitions[2]!.rows[0]!.map(item => item.value)).toMatchObject([
      { type: 12, to: 'aria-label' },
      { type: 11, to: 'textContent', isTextContent: true, from: { parts: ['  ', ' / ', ''] } },
    ]);
  });
});
