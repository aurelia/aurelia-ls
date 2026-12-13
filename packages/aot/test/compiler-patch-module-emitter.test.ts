import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { SourceMap } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { CustomElement } from '@aurelia/runtime-html';
import { CustomExpression } from '@aurelia/expression-parser';
import { createSemanticRuntime } from '@aurelia-ls/semantic-runtime';
import {
  materializeSemanticAppTemplateCompilerHandoffs,
  TemplateCompilerCompiledHandoffState,
  TemplateCompilerFrameworkInstructionType,
  type TemplateCompilerCompiledHandoffInstructionValue,
  type TemplateCompilerCompiledHandoffTree,
  type TemplateCompilerCompiledHandoffValue,
} from '@aurelia-ls/semantic-runtime/browser-template';
import { JSDOM } from 'jsdom';
import { beforeAll, describe, expect, it } from 'vitest';

import { AotCompilerPatchModuleEmitter } from '../src/compiler-patch-module-emitter.js';
import {
  AOT_COMPILER_PATCH_RUNTIME_MODULE_ID,
  AOT_COMPILER_PATCH_RUNTIME_MODULE_SOURCE,
} from '../src/compiler-patch-runtime-module.js';
import { AOT_RUNTIME_MODULE_SPECIFIER } from '../src/source-transform.js';
import {
  AOT_COMPILED_DEFINITION_IDENTITY,
  AOT_RUNTIME_SPREAD_CAPTURE,
  AOT_RUNTIME_SPREAD_PLAN,
  AOT_RUNTIME_SPREAD_PLAN_PROTOCOL,
  AotTemplateCompiler,
} from '../src/runtime-configuration.js';
import { AotTemplateModuleEmitter } from '../src/template-module-emitter.js';

const repositoryRoot = path.resolve(import.meta.dirname, '../../..');
const fixtureRoot = path.resolve(repositoryRoot, 'packages/aot-assurance/fixtures/g0');
const templatePath = path.resolve(fixtureRoot, 'src/g0-app.html');
const stateFormRoot = path.resolve(
  repositoryRoot,
  'packages/semantic-runtime/fixtures/pressure/app-pattern-state-backed-form',
);
const stateFormTemplatePath = path.resolve(stateFormRoot, 'src/components/state-backed-form.html');
const builtInTemplateControllerRoot = path.resolve(
  repositoryRoot,
  'packages/semantic-runtime/fixtures/pressure/template-controller-built-ins',
);
const builtInTemplateControllerPath = path.resolve(
  builtInTemplateControllerRoot,
  'src/template-controller-built-ins-app.html',
);
const localTemplateRoot = path.resolve(
  repositoryRoot,
  'packages/semantic-runtime/fixtures/pressure/resource-registration-local-templates',
);
const localTemplatePath = path.resolve(localTemplateRoot, 'src/local-templates-app.html');
let handoff: TemplateCompilerCompiledHandoffValue;
let sourceText: string;
let stateFormHandoff: TemplateCompilerCompiledHandoffValue;
let stateFormSourceText: string;
let builtInTemplateControllerHandoff: TemplateCompilerCompiledHandoffValue;
let builtInTemplateControllerSourceText: string;
let localTemplateHandoff: TemplateCompilerCompiledHandoffValue;
let localTemplateSourceText: string;

beforeAll(async () => {
  const runtime = await createSemanticRuntime({
    workspaceRoot: fixtureRoot,
    projectDiscovery: 'single-root',
    storeKey: 'aot-compiler-patch-module-emitter',
  });
  try {
    const app = await runtime.openApp({
      analysisDepth: 'runtime-topology',
      includeAuthoringTemplates: true,
      telemetry: { inquiryProfile: 'aot' },
    });
    const batch = materializeSemanticAppTemplateCompilerHandoffs({
      app,
      templateSourcePaths: [templatePath],
      includeAuthoringResources: true,
    });
    const resource = batch.resources[0];
    if (resource?.state !== TemplateCompilerCompiledHandoffState.Exact) {
      throw new Error(resource?.reasons.map((reason) => reason.summary).join(' ') ?? 'No compiler handoff.');
    }
    handoff = resource.value;
    sourceText = await readFile(templatePath, 'utf8');
    app.requireCurrent();
  } finally {
    runtime.retireWorkspaceIncarnation();
  }
}, 20_000);

beforeAll(async () => {
  const runtime = await createSemanticRuntime({
    workspaceRoot: stateFormRoot,
    projectDiscovery: 'single-root',
    storeKey: 'aot-compiler-patch-module-emitter-state-form',
  });
  try {
    const app = await runtime.openApp({
      analysisDepth: 'runtime-topology',
      includeAuthoringTemplates: true,
      telemetry: { inquiryProfile: 'aot' },
    });
    const batch = materializeSemanticAppTemplateCompilerHandoffs({
      app,
      includeAuthoringResources: true,
    });
    const resource = batch.resources.find((candidate) => candidate.value?.resourceName === 'state-backed-form');
    if (resource?.state !== TemplateCompilerCompiledHandoffState.Exact) {
      throw new Error(resource?.reasons.map((reason) => reason.summary).join(' ') ?? 'No state-form handoff.');
    }
    stateFormHandoff = resource.value;
    stateFormSourceText = await readFile(stateFormTemplatePath, 'utf8');
    app.requireCurrent();
  } finally {
    runtime.retireWorkspaceIncarnation();
  }
}, 45_000);

beforeAll(async () => {
  const runtime = await createSemanticRuntime({
    workspaceRoot: builtInTemplateControllerRoot,
    projectDiscovery: 'single-root',
    storeKey: 'aot-compiler-patch-module-emitter-built-in-template-controllers',
  });
  try {
    const app = await runtime.openApp({
      analysisDepth: 'runtime-topology',
      includeAuthoringTemplates: true,
      telemetry: { inquiryProfile: 'aot' },
    });
    const batch = materializeSemanticAppTemplateCompilerHandoffs({
      app,
      templateSourcePaths: [builtInTemplateControllerPath],
      includeAuthoringResources: true,
    });
    const resource = batch.resources.find((candidate) =>
      candidate.value?.resourceName === 'template-controller-built-ins-app'
    );
    if (resource?.state !== TemplateCompilerCompiledHandoffState.Exact) {
      throw new Error(resource?.reasons.map((reason) => reason.summary).join(' ') ?? 'No built-in-TC handoff.');
    }
    builtInTemplateControllerHandoff = resource.value;
    builtInTemplateControllerSourceText = await readFile(builtInTemplateControllerPath, 'utf8');
    app.requireCurrent();
  } finally {
    runtime.retireWorkspaceIncarnation();
  }
}, 30_000);

beforeAll(async () => {
  const runtime = await createSemanticRuntime({
    workspaceRoot: localTemplateRoot,
    projectDiscovery: 'single-root',
    storeKey: 'aot-compiler-patch-module-emitter-local-templates',
  });
  try {
    const app = await runtime.openApp({
      analysisDepth: 'runtime-topology',
      includeCompilerOccurrencePrecedents: true,
      telemetry: { inquiryProfile: 'aot' },
    });
    const batch = materializeSemanticAppTemplateCompilerHandoffs({ app });
    const resource = batch.resources.find((candidate) => candidate.value?.resourceName === 'local-templates-app');
    if (resource?.state !== TemplateCompilerCompiledHandoffState.Exact) {
      throw new Error(resource?.reasons.map((reason) => reason.summary).join(' ') ?? 'No local-template handoff.');
    }
    localTemplateHandoff = resource.value;
    localTemplateSourceText = await readFile(localTemplatePath, 'utf8');
    app.requireCurrent();
  } finally {
    runtime.retireWorkspaceIncarnation();
  }
}, 45_000);

describe('AOT compiler patch module emitter', () => {
  it('maps each generated operation to its own authored span and clears generated gaps in both carriers', () => {
    const request = { handoff, projectRoot: fixtureRoot, sourcePath: templatePath, sourceText };
    const position = (text: string, index: number): [number, number] => {
      expect(index).toBeGreaterThanOrEqual(0);
      const lines = text.slice(0, index).split('\n');
      return [lines.length - 1, lines.at(-1)!.length];
    };
    const authored = (needle: string) => {
      const [originalLine, originalColumn] = position(sourceText, sourceText.indexOf(needle));
      return { originalSource: templatePath, originalLine, originalColumn };
    };
    for (const emitter of [new AotTemplateModuleEmitter(), new AotCompilerPatchModuleEmitter()]) {
      const artifact = emitter.emit(request);
      const map = new SourceMap({ ...artifact.map, sourceRoot: '' });
      const at = (token: string) => map.findEntry(...position(artifact.code, artifact.code.indexOf(token)));
      expect(at('createElement("h1")')).toMatchObject(authored('<h1 id="headline">'));
      expect(at('append("Increment")')).toMatchObject(authored('Increment</button>'));
      expect(at('setAttribute("id", "headline")')).toMatchObject(authored('id="headline"'));
      expect(at('"name": "increment"')).toMatchObject(authored('click.trigger="increment()"'));
      expect(at('"name": "addItem"')).toMatchObject(authored('click.trigger="addItem()"'));
      expect(at('"name": "doubled"')).toMatchObject(authored('doubled}</output>'));
      expect(at('$platformDocument =')).toMatchObject({ originalSource: undefined });
      expect(at('createComment("au")')).toMatchObject({ originalSource: undefined });
      expect(at('export const template')).toMatchObject({ originalSource: undefined });
    }
  });

  it('appends distinct literal text and marker nodes without reparsing, including empty text', async () => {
    const value = withNativeConstructionTree('platform', 'template-contents');
    const data = ['', '<b>&amp;</b>', 'left', 'right', '', 'au', ' '];
    const leaves = data.map((text, i) => {
      const leaf = { nodeId: `leaf-${i}`, text, source: null, fieldProvenance: [] };
      return text === 'au'
        ? { ...leaf, nodeKind: 'comment' as const, semanticKind: 'compiler-marker' }
        : { ...leaf, nodeKind: 'text' as const, textKind: 'ordinary' };
    });
    const input: TemplateCompilerCompiledHandoffValue = {
      ...value,
      definitions: value.definitions.map(definition => definition.definitionId !== value.rootDefinitionId ? definition : {
        ...definition,
        header: { ...definition.header, dependencies: [] },
        tree: {
          ...definition.tree,
          nodes: [
            ...definition.tree.nodes.map(node => node.nodeId === 'inert-probe'
              ? { ...node, children: leaves.map(leaf => leaf.nodeId) } : node),
            ...leaves,
          ],
        },
      }),
    };
    for (const emitter of [new AotTemplateModuleEmitter(), new AotCompilerPatchModuleEmitter()]) {
      const artifact = emitter.emit({ handoff: input, projectRoot: fixtureRoot, sourcePath: templatePath, sourceText });
      expect(artifact.code).not.toContain('createTextNode(');
      const { template } = await importPatchModule(artifact.code, artifact.digest);
      const nested = template.content.querySelector('template')!.content;
      const children = Array.from(nested.firstElementChild!.childNodes);
      expect(children.map(child => child.nodeValue)).toEqual(data);
      expect(children.map(child => child.nodeType)).toEqual([3, 3, 3, 3, 3, 8, 3]);
      expect(children.every(child => child.ownerDocument === nested.ownerDocument)).toBe(true);
    }
  });

  it('realizes raw i18n keys with framework behavior in both complete modules and carrier patches', async () => {
    const rawKey = '[title]greeting;hello';
    const source = handoff.definitions[0]!.rows[0]![0]!;
    const translation: TemplateCompilerCompiledHandoffInstructionValue = {
      type: TemplateCompilerFrameworkInstructionType.TranslationBinding,
      from: { value: rawKey, interpolation: undefined },
      to: 't', mode: 2,
    };
    // Projection/currentness is covered by the shared compiler suite; this test owns realization only.
    const input: TemplateCompilerCompiledHandoffValue = {
      ...handoff,
      definitions: handoff.definitions.map(definition => definition.definitionId === handoff.rootDefinitionId
        ? {
            ...definition, header: { ...definition.header, dependencies: [] },
            rows: [[{ ...source, value: translation }]], surrogates: [{ ...source, value: translation }],
          }
        : definition),
    };
    for (const emitter of [new AotTemplateModuleEmitter(), new AotCompilerPatchModuleEmitter()]) {
      const artifact = emitter.emit({ handoff: input, projectRoot: fixtureRoot, sourcePath: templatePath, sourceText });
      const imported = await importPatchModule(artifact.code, artifact.digest);
      for (const instruction of [imported.instructions[0]![0]!, imported.surrogates[0]!]) {
        expect(instruction.type).toBe(100);
        expect(instruction.to).toBe('t');
        expect(instruction.mode).toBe(2);
        const from = instruction.from as CustomExpression;
        expect(from).toBeInstanceOf(CustomExpression);
        expect(from.evaluate()).toBe(rawKey);
        expect(from.bind()).toBeUndefined();
        expect(from.unbind()).toBeUndefined();
        expect(from).not.toHaveProperty('interpolation');
      }
    }
  });

  for (const [carrierOwnerDocument, contentOwnerDocument] of [
    ['template-contents', 'template-contents'],
    ['platform', 'template-contents'],
    ['platform', 'platform'],
  ] as const) {
    it(`constructs native elements inertly with ${carrierOwnerDocument} carrier and ${contentOwnerDocument} content`, async () => {
      const dom = new JSDOM('<!doctype html><html><body></body></html>');
      const document = dom.window.document;
      const constructed: string[] = [];
      const reactions: string[] = [];
      class NativeProbe extends dom.window.HTMLElement {
        static observedAttributes = ['data-ready'];
        constructor() {
          super();
          constructed.push(`probe:${this.getAttribute('data-ready')}:${this.childNodes.length}`);
        }
        attributeChangedCallback(name: string, oldValue: string | null, value: string | null) {
          reactions.push(`${name}:${oldValue}:${value}`);
        }
      }
      class NativeButton extends dom.window.HTMLButtonElement {
        constructor() {
          super();
          constructed.push(`button:${this.getAttribute('is')}`);
        }
      }
      document.defaultView!.customElements.define('aot-native-probe', NativeProbe);
      document.defaultView!.customElements.define('aot-native-button', NativeButton, { extends: 'button' });
      try {
        const artifact = new AotCompilerPatchModuleEmitter().emit({
          handoff: withNativeConstructionTree(carrierOwnerDocument, contentOwnerDocument),
          projectRoot: fixtureRoot,
          sourcePath: templatePath,
          sourceText,
        });
        const imported = await importPatchModule(artifact.code, artifact.digest, dom);
        expect(constructed).toEqual([]);
        expect(reactions).toEqual([]);
        const content = imported.template.content;
        const inertDocument = document.createElement('template').content.ownerDocument;
        expect(imported.template.ownerDocument).toBe(carrierOwnerDocument === 'platform' ? document : inertDocument);
        expect(content.ownerDocument).toBe(contentOwnerDocument === 'platform' ? document : inertDocument);
        expect(content.querySelector('template')!.content.ownerDocument).toBe(inertDocument);
        const probe = content.querySelector('aot-native-probe')!;
        expect(Array.from(probe.childNodes, node => node.nodeValue)).toEqual(['left', 'right']);
        const realized = document.importNode(content, true);
        expect(constructed).toEqual(['probe:yes:2', 'button:aot-other-button', 'button:null']);
        expect(reactions).toEqual(['data-ready:null:yes']);
        const buttons = realized.querySelectorAll('button');
        expect(buttons[0]).toBeInstanceOf(NativeButton);
        expect(buttons[1]).toBeInstanceOf(NativeButton);
        expect(buttons[2]).not.toBeInstanceOf(NativeButton);
        expect(buttons[2]!.getAttribute('is')).toBe('aot-native-button');
        expect(realized.querySelector('template')!.content.firstElementChild).not.toBeInstanceOf(NativeProbe);
        constructed.length = 0;
        reactions.length = 0;
        // Rendering.createNodes caches the source fragment: later views use cloneNode followed by adoptNode.
        const cachedView = document.adoptNode(content.cloneNode(true));
        expect(constructed).toEqual(contentOwnerDocument === 'platform'
          ? ['probe:yes:2', 'button:aot-other-button', 'button:null']
          : []);
        document.body.append(cachedView);
        expect(constructed).toEqual(['probe:yes:2', 'button:aot-other-button', 'button:null']);
        expect(reactions).toEqual(['data-ready:null:yes']);
      } finally {
        dom.window.close();
      }
    });
  }

  it('rejects a compiled tree without document affiliation or native creation inputs', () => {
    for (const field of ['carrierOwnerDocument', 'contentOwnerDocument', 'customElementIs', 'parserInertScript', 'nativeRangeInitialization'] as const) {
      const value = withNativeConstructionTree('platform', 'template-contents');
      const tree = value.definitions.find(definition => definition.definitionId === value.rootDefinitionId)!.tree;
      if (field === 'carrierOwnerDocument' || field === 'contentOwnerDocument') Reflect.deleteProperty(tree, field);
      else Reflect.deleteProperty(tree.nodes.find(node => node.nodeKind === 'element')!, field);
      expect(() => new AotCompilerPatchModuleEmitter().emit({
        handoff: value, projectRoot: fixtureRoot, sourcePath: templatePath, sourceText,
      })).toThrowError(expect.objectContaining({ code: 'AOT_ARTIFACT_INVALID_HANDOFF' }));
    }
  });

  it('preserves parser-inert script creation separately from script text and DOM children on void elements', async () => {
    const value = withNativeConstructionTree('platform', 'template-contents');
    const root = value.definitions.find(definition => definition.definitionId === value.rootDefinitionId)!;
    const common = { source: null, fieldProvenance: [] };
    const baseElement = {
      ...common, nodeKind: 'element' as const, namespace: 'html', namespaceUri: 'http://www.w3.org/1999/xhtml',
      customElementIs: null, parserInertScript: false, nativeRangeInitialization: null,
      attributeIds: [], children: [], templateContentNodeId: null,
    };
    const tree: TemplateCompilerCompiledHandoffTree = {
      ...root.tree,
      nodes: [
        ...root.tree.nodes.filter(node => node.nodeId === 'carrier' || node.nodeId === 'content').map(node => node.nodeId === 'content'
          ? { ...node, children: ['parsed-script', 'dynamic-script', 'void'] }
          : node),
        { ...baseElement, nodeId: 'parsed-script', tagName: 'script', parserInertScript: true,
          customElementIs: 'original-script"<&>\r', attributeIds: ['changed-script-is'], children: ['parsed-left', 'parsed-right'] },
        { ...baseElement, nodeId: 'dynamic-script', tagName: 'script', children: ['dynamic-text'] },
        { ...baseElement, nodeId: 'void', tagName: 'input', children: ['void-child'] },
        { ...baseElement, nodeId: 'void-child', tagName: 'span' },
        { ...common, nodeId: 'parsed-left', nodeKind: 'text', text: 'left', textKind: 'static' },
        { ...common, nodeId: 'parsed-right', nodeKind: 'text', text: 'right', textKind: 'static' },
        { ...common, nodeId: 'dynamic-text', nodeKind: 'text', text: 'dynamic', textKind: 'static' },
      ],
      attributes: [{
        ...common, attributeId: 'changed-script-is', ownerNodeId: 'parsed-script', name: 'is', value: 'changed-script',
        namespaceUri: null, prefix: null,
      }],
    };
    const artifact = new AotCompilerPatchModuleEmitter().emit({
      handoff: { ...value, definitions: value.definitions.map(definition => definition === root ? { ...root, tree } : definition) },
      projectRoot: fixtureRoot, sourcePath: templatePath, sourceText,
    });
    expect(artifact.code.match(/\.innerHTML =/g)).toHaveLength(1);
    expect(artifact.code).toContain('original-script&quot;&lt;&amp;&gt;&#13;');
    const dom = new JSDOM('<!doctype html><html><body></body></html>');
    try {
      const imported = await importPatchModule(artifact.code, artifact.digest, dom);
      const scripts = imported.template.content.querySelectorAll('script');
      expect(scripts).toHaveLength(2);
      expect(scripts[0]!.getAttribute('is')).toBe('changed-script');
      expect(Array.from(scripts[0]!.childNodes, node => node.nodeValue)).toEqual(['left', 'right']);
      expect(scripts[1]!.textContent).toBe('dynamic');
      const realized = dom.window.document.importNode(imported.template.content, true);
      expect(realized.querySelector('input')!.firstElementChild!.tagName).toBe('SPAN');
      // JSDOM does not preserve HTML script already-started state; the content-moves Chromium golden checks execution.
    } finally {
      dom.window.close();
    }
  });

  it('shares the carrier transform runtime module contract', () => {
    expect(AOT_COMPILER_PATCH_RUNTIME_MODULE_ID).toBe(AOT_RUNTIME_MODULE_SPECIFIER);
    expect(AOT_COMPILER_PATCH_RUNTIME_MODULE_SOURCE).toContain('export function applyCompiledCustomElement');
  });

  it('restores parsed range inputs before compiler removals without dirtying values or reordering retained attributes', async () => {
    const value = withNativeConstructionTree('platform', 'template-contents');
    const root = value.definitions.find(definition => definition.definitionId === value.rootDefinitionId)!;
    const common = { source: null, fieldProvenance: [] };
    const input = {
      ...common, nodeKind: 'element' as const, tagName: 'input', namespace: 'html',
      namespaceUri: 'http://www.w3.org/1999/xhtml', customElementIs: null, parserInertScript: false,
      children: [], templateContentNodeId: null,
    };
    const attributes = [
      { name: 'type' as const, value: 'range' }, { name: 'min' as const, value: '80' }, { name: 'max' as const, value: '100' },
    ];
    const tree: TemplateCompilerCompiledHandoffTree = {
      ...root.tree,
      nodes: [
        ...root.tree.nodes.filter(node => node.nodeId === 'carrier' || node.nodeId === 'content').map(node => node.nodeId === 'content'
          ? { ...node, children: ['minimum', 'kind'] } : node),
        { ...input, nodeId: 'minimum', attributeIds: ['minimum-id', 'minimum-type', 'minimum-max'],
          nativeRangeInitialization: { attributes, removals: ['min'] } },
        { ...input, nodeId: 'kind', attributeIds: ['kind-id', 'kind-min', 'kind-max'],
          nativeRangeInitialization: { attributes, removals: ['type'] } },
      ],
      attributes: [
        ...[['id', 'minimum'], ['type', 'range'], ['max', '100']].map(([name, value]) => ({
          ...common, attributeId: `minimum-${name}`, ownerNodeId: 'minimum', name: name!, value: value!, namespaceUri: null, prefix: null,
        })),
        ...[['id', 'kind'], ['min', '80'], ['max', '100']].map(([name, value]) => ({
          ...common, attributeId: `kind-${name}`, ownerNodeId: 'kind', name: name!, value: value!, namespaceUri: null, prefix: null,
        })),
      ],
    };
    const artifact = new AotCompilerPatchModuleEmitter().emit({
      handoff: { ...value, definitions: value.definitions.map(definition => definition === root ? { ...root, tree } : definition) },
      projectRoot: fixtureRoot, sourcePath: templatePath, sourceText,
    });
    expect(artifact.code).not.toMatch(/\.value\s*=/);
    const dom = new JSDOM('<!doctype html><html><body></body></html>');
    try {
      const imported = await importPatchModule(artifact.code, artifact.digest, dom);
      const minimum = imported.template.content.querySelector('#minimum')!;
      const kind = imported.template.content.querySelector('#kind')!;
      expect(Array.from(minimum.attributes, attribute => [attribute.name, attribute.value]))
        .toEqual([['id', 'minimum'], ['type', 'range'], ['max', '100']]);
      expect(Array.from(kind.attributes, attribute => [attribute.name, attribute.value]))
        .toEqual([['id', 'kind'], ['min', '80'], ['max', '100']]);
      // Browser assurance owns numeric sanitization, clean/dirty value updates, resets and repeated runtime cloning.
      expect(minimum.hasAttribute('value')).toBe(false);
      expect(kind.hasAttribute('value')).toBe(false);
    } finally { dom.window.close(); }
  });

  it('keeps the static patch available when runtime spread closure is nonexact', () => {
    const artifact = new AotCompilerPatchModuleEmitter().emit({
      handoff: {
        ...handoff,
        spreadClosure: {
          state: 'open',
          reasons: [{
            reasonKind: 'spread-compilation-open',
            summary: 'Runtime spread compilation remains open.',
            stableKeys: ['open-spread'],
            source: null,
          }],
        },
      },
      projectRoot: fixtureRoot,
      sourcePath: templatePath,
      sourceText,
    });

    expect(artifact.needsCompile).toBe(false);
    expect(artifact.code).toContain('export default $definition0;');
  });

  it('emits and imports exact built-in template-controller array repeat wires', async () => {
    const artifact = new AotCompilerPatchModuleEmitter().emit({
      handoff: builtInTemplateControllerHandoff,
      projectRoot: builtInTemplateControllerRoot,
      sourcePath: builtInTemplateControllerPath,
      sourceText: builtInTemplateControllerSourceText,
    });
    expect(artifact.needsCompile).toBe(false);
    expect(artifact.code.match(/ArrayDestructuring/gu)).toHaveLength(3);
    expect(artifact.code.match(/DestructuringAssignmentLeaf/gu)).toHaveLength(6);
    expect(artifact.code).toContain('void 0');

    const imported = await importPatchModule(artifact.code, artifact.digest);
    expect(imported.needsCompile).toBe(false);
    const serialized = JSON.stringify(imported.instructions);
    expect(serialized.match(/ArrayDestructuring/gu)).toHaveLength(3);
    expect(serialized).toContain('"value":2');
  }, 20_000);

  it('emits only compiler-owned root fields while retaining complete generated definitions', async () => {
    const pressuredHandoff = withAuthoredExecutableMetadata(handoff);
    const request = {
      handoff: pressuredHandoff,
      projectRoot: fixtureRoot,
      sourcePath: templatePath,
      sourceText,
    };

    expect(() => new AotTemplateModuleEmitter().emit(request)).toThrowError(
      expect.objectContaining({ code: 'AOT_ARTIFACT_UNSUPPORTED_HEADER' }),
    );

    const artifact = new AotCompilerPatchModuleEmitter().emit(request);
    expect(artifact.address).toBe(pressuredHandoff.address);
    expect(artifact.digest).toMatch(/^sha256:[0-9a-f]{64}$/u);
    expect(artifact.code).not.toContain('import ');
    expect(artifact.code).not.toContain('AuthoredLocalDependency');
    expect(artifact.code).not.toContain('authoredCapturePredicate');
    expect(artifact.code).not.toContain('authoredBindableSetter');
    expect(artifact.code).not.toContain('authoredWatchCallback');
    expect(artifact.code).not.toContain('authoredProcessContent');

    const imported = await importPatchModule(artifact.code, artifact.digest);
    expect(Object.keys(imported).sort()).toEqual([
      'compilerAddedDependencies',
      'default',
      'hasSlots',
      'instructions',
      'needsCompile',
      'surrogates',
      'template',
    ]);
    expect(Object.keys(imported.default).sort()).toEqual([
      'compilerAddedDependencies',
      'hasSlots',
      'instructions',
      'needsCompile',
      'surrogates',
      'template',
    ]);
    expect(imported.compilerAddedDependencies).toEqual([]);
    expect(imported.needsCompile).toBe(false);
    expect(imported.default.template).toBe(imported.template);
    expect(imported.default.instructions).toBe(imported.instructions);

    const generatedDefinitions = collectGeneratedDefinitions(imported.instructions);
    expect(generatedDefinitions).toHaveLength(3);
    for (const definition of generatedDefinitions) {
      expect(Object.keys(definition).sort()).toEqual([
        'aliases',
        'bindables',
        'capture',
        'containerless',
        'dependencies',
        'enhance',
        'hasSlots',
        'instructions',
        'name',
        'needsCompile',
        'shadowOptions',
        'strict',
        'surrogates',
        'template',
        'type',
      ]);
      expect(definition).toMatchObject({
        type: 'custom-element',
        dependencies: [],
        needsCompile: false,
      });
      expect(definition.template.nodeName).toBe('TEMPLATE');
      expect(Array.isArray(definition.instructions)).toBe(true);
    }
  }, 20_000);

  it('patches the existing framework definition without replacing authored executable metadata', async () => {
    const artifact = new AotCompilerPatchModuleEmitter().emit({
      handoff,
      projectRoot: fixtureRoot,
      sourcePath: templatePath,
      sourceText,
    });
    const imported = await importPatchModule(artifact.code, artifact.digest);
    const helper = await importRuntimeHelper();
    const authoredDependency = class AuthoredDependency {};
    const authoredCapture = (attribute: string): boolean => attribute.startsWith('data-');
    const authoredSetter = (value: unknown): string => String(value).trim();
    const authoredWatchCallback = (): void => { };
    const authoredWatch = {
      expression: 'value',
      callback: authoredWatchCallback,
      flush: 'sync' as const,
    };
    const authoredProcessContent = (): boolean => true;
    class CarrierComponent {}
    const Type = CustomElement.define({
      name: 'aot-patch-carrier',
      aliases: ['aot-patch-alias'],
      template: '<p>authored</p>',
      dependencies: [authoredDependency],
      capture: authoredCapture,
      bindables: { value: { set: authoredSetter } },
      watches: [authoredWatch],
      processContent: authoredProcessContent,
    }, CarrierComponent);
    const definition = CustomElement.getDefinition(Type);

    const returnedType = helper.applyCompiledCustomElement(Type, imported.default);
    const patched = CustomElement.getDefinition(Type);
    expect(returnedType).toBe(Type);
    expect(patched).toBe(definition);
    const identity = Object.getOwnPropertyDescriptor(imported.default, AOT_COMPILED_DEFINITION_IDENTITY);
    expect(identity).toMatchObject({ enumerable: false, value: expect.any(String) });
    expect(Object.getOwnPropertyDescriptor(patched, AOT_COMPILED_DEFINITION_IDENTITY)).toMatchObject(identity!);
    expect(patched.aliases).toEqual(['aot-patch-alias']);
    expect(patched.template).toBe(imported.template);
    expect(patched.instructions).toBe(imported.instructions);
    expect(patched.surrogates).toBe(imported.surrogates);
    expect(patched.hasSlots).toBe(imported.hasSlots);
    expect(patched.needsCompile).toBe(false);
    expect(patched.dependencies).toEqual([authoredDependency]);
    expect(patched.capture).toBe(authoredCapture);
    expect(patched.bindables.value?.set).toBe(authoredSetter);
    expect(patched.watches).toEqual([authoredWatch]);
    expect(patched.processContent).toBe(authoredProcessContent);
  }, 20_000);

  it('stamps an HTML-only definition when its register function realizes the resource', async () => {
    const standaloneHandoff: TemplateCompilerCompiledHandoffValue = {
      ...handoff,
      definitions: handoff.definitions.map((definition) => definition.definitionId === handoff.rootDefinitionId
        ? { ...definition, header: { ...definition.header, dependencies: [] } }
        : definition
      ),
    };
    const artifact = new AotTemplateModuleEmitter().emit({
      handoff: standaloneHandoff, projectRoot: fixtureRoot, sourcePath: templatePath, sourceText,
    });
    const complete = await importPatchModule(artifact.code, artifact.digest) as unknown as {
      register(container: { register(Type: Function): void }): void;
    };
    const registered: Function[] = [];
    const container = { register(Type: Function) { registered.push(Type); } };
    complete.register(container);
    complete.register(container);
    expect(registered).toHaveLength(2);
    expect(registered[1]).toBe(registered[0]);
    expect(Object.getOwnPropertyDescriptor(CustomElement.getDefinition(registered[0]!), AOT_COMPILED_DEFINITION_IDENTITY))
      .toMatchObject({ enumerable: false, value: expect.any(String) });
  }, 20_000);

  it('materializes scoped local Types in two passes with exact owner, peer, and nested dependencies', async () => {
    const artifact = new AotCompilerPatchModuleEmitter().emit({
      handoff: localTemplateHandoff,
      projectRoot: localTemplateRoot,
      sourcePath: localTemplatePath,
      sourceText: localTemplateSourceText,
    });
    expect(artifact.code).toContain('CustomElement.generateType');
    expect(artifact.code).toContain('materializeCompilerAddedDependencies');
    const standaloneHandoff: TemplateCompilerCompiledHandoffValue = {
      ...localTemplateHandoff,
      definitions: localTemplateHandoff.definitions.map((definition) =>
        definition.definitionId !== localTemplateHandoff.rootDefinitionId
          ? definition
          : { ...definition, header: { ...definition.header, dependencies: [] } }
      ),
    };
    const completeArtifact = new AotTemplateModuleEmitter().emit({
      handoff: standaloneHandoff,
      projectRoot: localTemplateRoot,
      sourcePath: localTemplatePath,
      sourceText: localTemplateSourceText,
    });
    const complete = await importPatchModule(completeArtifact.code, completeArtifact.digest) as unknown as {
      readonly dependencies: readonly Function[];
    };
    expect(complete.dependencies.map((Type) => CustomElement.getDefinition(Type).name)).toEqual([
      'local-chip',
      'local-icon',
      'outer-local',
    ]);
    const standaloneOwnerType = CustomElement.getDefinition(complete.dependencies[0]!).dependencies[0] as Function;
    expect(standaloneOwnerType.name).toBe('LocalTemplatesApp');
    expect(CustomElement.getDefinition(standaloneOwnerType).dependencies).toEqual(complete.dependencies);

    const imported = await importPatchModule(artifact.code, artifact.digest);
    const helper = await importRuntimeHelper();
    const authoredDependency = class AuthoredDependency {};
    class LocalOwner {}
    const OwnerType = CustomElement.define({
      name: 'local-templates-app',
      template: '<p>authored</p>',
      dependencies: [authoredDependency],
    }, LocalOwner);
    helper.applyCompiledCustomElement(OwnerType, imported.default);
    const ownerDefinition = CustomElement.getDefinition(OwnerType);
    expect(Object.getOwnPropertyDescriptor(CustomElement.getDefinition(standaloneOwnerType), AOT_COMPILED_DEFINITION_IDENTITY)?.value)
      .toBe(Object.getOwnPropertyDescriptor(ownerDefinition, AOT_COMPILED_DEFINITION_IDENTITY)?.value);
    const directTypes = ownerDefinition.dependencies.slice(1) as Function[];
    const localIdentities = directTypes.map((Type) =>
      Object.getOwnPropertyDescriptor(CustomElement.getDefinition(Type), AOT_COMPILED_DEFINITION_IDENTITY)?.value as string
    );
    expect(localIdentities.every((identity) => typeof identity === 'string')).toBe(true);
    expect(new Set(localIdentities).size).toBe(directTypes.length);
    expect(complete.dependencies.map((Type) =>
      Object.getOwnPropertyDescriptor(CustomElement.getDefinition(Type), AOT_COMPILED_DEFINITION_IDENTITY)?.value
    )).toEqual(localIdentities);
    expect(directTypes.map((Type) => Type.name)).toEqual(['LocalChip', 'LocalIcon', 'OuterLocal']);
    expect(directTypes.map((Type) => CustomElement.getDefinition(Type).name)).toEqual([
      'local-chip',
      'local-icon',
      'outer-local',
    ]);

    const [localChip, localIcon, outerLocal] = directTypes;
    const localChipDefinition = CustomElement.getDefinition(localChip!);
    const localIconDefinition = CustomElement.getDefinition(localIcon!);
    const outerLocalDefinition = CustomElement.getDefinition(outerLocal!);
    expect(localChipDefinition.dependencies).toEqual([authoredDependency, OwnerType, localIcon, outerLocal]);
    expect(localIconDefinition.dependencies).toEqual([authoredDependency, OwnerType, localChip, outerLocal]);
    expect(outerLocalDefinition.dependencies.slice(0, 4)).toEqual([
      authoredDependency,
      OwnerType,
      localChip,
      localIcon,
    ]);
    const nestedType = outerLocalDefinition.dependencies[4] as Function;
    expect(CustomElement.getDefinition(nestedType).name).toBe('nested-local');
    expect(CustomElement.getDefinition(nestedType).dependencies).toEqual([
      authoredDependency,
      OwnerType,
      localChip,
      localIcon,
      outerLocal,
    ]);
  }, 30_000);

  it('attaches exact state-form spread plans to capture arrays and their retained syntax objects', async () => {
    const semanticCases = stateFormHandoff.definitions.flatMap((definition) => definition.rows.flat())
      .flatMap((instruction) => 'spreadPlan' in instruction.value
        ? instruction.value.spreadPlan?.cases ?? []
        : []
      );
    expect(semanticCases).toHaveLength(2);
    for (const [index, spreadCase] of semanticCases.entries()) {
      Object.assign(spreadCase.target, {
        definitionName: `diagnostic-only-target-${index}`,
        definitionKey: `au:resource:custom-element:diagnostic-only-target-${index}`,
      });
    }
    const artifact = new AotCompilerPatchModuleEmitter().emit({
      handoff: stateFormHandoff,
      projectRoot: stateFormRoot,
      sourcePath: stateFormTemplatePath,
      sourceText: stateFormSourceText,
    });
    expect(artifact.code).toContain(`Symbol.for(${JSON.stringify(AOT_RUNTIME_SPREAD_PLAN_PROTOCOL)})`);
    expect(artifact.code).not.toContain('spreadPlan:');
    expect(artifact.code).not.toContain('ExpressionParser');
    expect(artifact.code).not.toContain('.parse(');

    const imported = await importPatchModule(artifact.code, artifact.digest);
    const owners = collectRuntimeInstructions(imported.instructions).filter((instruction) =>
      instruction.captures != null
      && Object.prototype.hasOwnProperty.call(instruction.captures, AOT_RUNTIME_SPREAD_PLAN)
    );
    expect(owners).toHaveLength(2);
    const compiler = new AotTemplateCompiler();
    for (const owner of owners) {
      const captures = owner.captures!;
      const descriptor = Object.getOwnPropertyDescriptor(captures, AOT_RUNTIME_SPREAD_PLAN);
      expect(descriptor).toMatchObject({ enumerable: false });
      expect(Object.keys(owner)).not.toContain('spreadPlan');
      const cases = descriptor!.value as readonly RuntimeSpreadPlanCase[];
      expect(cases).toHaveLength(1);
      for (const [ordinal, capture] of captures.entries()) {
        expect(Object.getOwnPropertyDescriptor(capture, AOT_RUNTIME_SPREAD_CAPTURE)).toMatchObject({
          enumerable: false,
          value: { plan: cases, ordinal },
        });
      }
      expect(cases[0]).toMatchObject({
        captureOrdinals: captures.map((_, ordinal) => ordinal),
        requestorName: 'field-shell',
        requestorKey: 'au:resource:custom-element:field-shell',
        targetNamespaceUri: 'http://www.w3.org/1999/xhtml',
        targetLocalName: 'input',
        targetDefinitionMatch: 'structural',
        targetDefinitionName: null,
        targetDefinitionKey: null,
      });
      const requestor = {
        name: cases[0]!.requestorName, key: cases[0]!.requestorKey,
        [AOT_COMPILED_DEFINITION_IDENTITY]: cases[0]!.requestorDefinitionIdentity,
      };
      const instructions = compiler.compileSpread(
        requestor,
        captures,
        new Proxy({}, { get() { throw new Error('compileSpread read the runtime container'); } }),
        { namespaceURI: cases[0]!.targetNamespaceUri, localName: cases[0]!.targetLocalName },
      );
      expect(instructions).toBe(cases[0]!.instructions);
      expect(instructions.map((instruction) => instruction.type)).toEqual([34, 12]);
    }
  }, 20_000);
});

interface RuntimeCompilerPatch {
  readonly template: HTMLTemplateElement;
  readonly instructions: readonly (readonly RuntimeInstruction[])[];
  readonly surrogates: readonly RuntimeInstruction[];
  readonly hasSlots: boolean;
  readonly needsCompile: false;
  readonly compilerAddedDependencies: readonly unknown[];
}

interface RuntimeCompilerPatchModule extends RuntimeCompilerPatch {
  readonly default: RuntimeCompilerPatch;
}

interface RuntimeInstruction extends Record<string, unknown> {
  readonly captures?: readonly unknown[];
  readonly def?: RuntimeGeneratedDefinition;
  readonly instruction?: RuntimeInstruction;
  readonly projections?: Readonly<Record<string, RuntimeGeneratedDefinition>> | null;
  readonly props?: readonly RuntimeInstruction[];
  readonly instructions?: readonly RuntimeInstruction[];
}

interface RuntimeSpreadPlanCase {
  readonly captureOrdinals: readonly number[];
  readonly requestorName: string;
  readonly requestorKey: string;
  readonly requestorDefinitionIdentity: string | null;
  readonly targetNamespaceUri: string | null;
  readonly targetLocalName: string;
  readonly targetDefinitionMatch: 'structural' | 'explicit-definition';
  readonly targetDefinitionName: string | null;
  readonly targetDefinitionKey: string | null;
  readonly instructions: readonly { readonly type: number }[];
}

interface RuntimeGeneratedDefinition extends Record<string, unknown> {
  readonly template: HTMLTemplateElement;
  readonly instructions: readonly (readonly RuntimeInstruction[])[];
}

async function importPatchModule(code: string, digest: string, suppliedDom?: JSDOM): Promise<RuntimeCompilerPatchModule> {
  const outputRoot = await mkdtemp(path.resolve(repositoryRoot, 'packages/aot/.tmp-compiler-patch-'));
  const outputPath = path.resolve(outputRoot, 'compiler-patch.mjs');
  const dom = suppliedDom ?? new JSDOM('<!doctype html><html><body></body></html>');
  const previousDocument = globalThis.document;
  try {
    await writeFile(outputPath, code, 'utf8');
    Object.defineProperty(globalThis, 'document', { configurable: true, value: dom.window.document });
    return await import(`${pathToFileURL(outputPath).href}?digest=${digest}`) as RuntimeCompilerPatchModule;
  } finally {
    Object.defineProperty(globalThis, 'document', { configurable: true, value: previousDocument });
    if (suppliedDom == null) dom.window.close();
    await rm(outputRoot, { recursive: true, force: true });
  }
}

function withNativeConstructionTree(
  carrierOwnerDocument: TemplateCompilerCompiledHandoffTree['carrierOwnerDocument'],
  contentOwnerDocument: TemplateCompilerCompiledHandoffTree['contentOwnerDocument'],
): TemplateCompilerCompiledHandoffValue {
  const common = { source: null, fieldProvenance: [] };
  const element = (nodeId: string, tagName: string, customElementIs: string | null = null) => ({
    ...common, nodeId, nodeKind: 'element' as const, tagName, namespace: 'html',
    namespaceUri: 'http://www.w3.org/1999/xhtml', customElementIs,
    parserInertScript: false, nativeRangeInitialization: null,
    attributeIds: [] as string[], children: [] as string[], templateContentNodeId: null as string | null,
  });
  const tree: TemplateCompilerCompiledHandoffTree = {
    ...common,
    compilerCarrierNodeId: 'carrier', compilerContentNodeId: 'content', carrierOwnerDocument, contentOwnerDocument,
    nodes: [
      { ...element('carrier', 'template'), templateContentNodeId: 'content' },
      { ...common, nodeId: 'content', nodeKind: 'fragment', children: ['probe', 'changed', 'removed', 'added', 'retained'] },
      { ...element('probe', 'aot-native-probe'), attributeIds: ['ready'], children: ['left', 'right'] },
      { ...common, nodeId: 'left', nodeKind: 'text', text: 'left', textKind: 'static' },
      { ...common, nodeId: 'right', nodeKind: 'text', text: 'right', textKind: 'static' },
      { ...element('changed', 'button', 'aot-native-button'), attributeIds: ['changed-is'] },
      element('removed', 'button', 'aot-native-button'),
      { ...element('added', 'button'), attributeIds: ['added-is'] },
      { ...element('retained', 'template'), templateContentNodeId: 'retained-content' },
      { ...common, nodeId: 'retained-content', nodeKind: 'fragment', children: ['inert-probe'] },
      element('inert-probe', 'aot-native-probe'),
    ],
    attributes: [
      { ...common, attributeId: 'ready', ownerNodeId: 'probe', name: 'data-ready', value: 'yes', namespaceUri: null, prefix: null },
      { ...common, attributeId: 'changed-is', ownerNodeId: 'changed', name: 'is', value: 'aot-other-button', namespaceUri: null, prefix: null },
      { ...common, attributeId: 'added-is', ownerNodeId: 'added', name: 'is', value: 'aot-native-button', namespaceUri: null, prefix: null },
    ],
  };
  return {
    ...handoff,
    definitions: handoff.definitions.map(definition => definition.definitionId === handoff.rootDefinitionId
      ? { ...definition, tree }
      : definition),
  };
}

async function importRuntimeHelper(): Promise<{
  readonly applyCompiledCustomElement: (Type: Function, patch: RuntimeCompilerPatch) => Function;
}> {
  const outputRoot = await mkdtemp(path.resolve(repositoryRoot, 'packages/aot/.tmp-compiler-patch-runtime-'));
  const outputPath = path.resolve(outputRoot, 'runtime.mjs');
  try {
    await writeFile(outputPath, AOT_COMPILER_PATCH_RUNTIME_MODULE_SOURCE, 'utf8');
    return await import(`${pathToFileURL(outputPath).href}?source=compiler-patch`) as {
      readonly applyCompiledCustomElement: (Type: Function, patch: RuntimeCompilerPatch) => Function;
    };
  } finally {
    await rm(outputRoot, { recursive: true, force: true });
  }
}

function collectGeneratedDefinitions(rows: readonly (readonly RuntimeInstruction[])[]): RuntimeGeneratedDefinition[] {
  const definitions: RuntimeGeneratedDefinition[] = [];
  const visit = (instruction: RuntimeInstruction): void => {
    if (instruction.def != null) definitions.push(instruction.def);
    if (instruction.projections != null) definitions.push(...Object.values(instruction.projections));
    instruction.props?.forEach(visit);
    instruction.instructions?.forEach(visit);
  };
  rows.flat().forEach(visit);
  return definitions;
}

function collectRuntimeInstructions(rows: readonly (readonly RuntimeInstruction[])[]): RuntimeInstruction[] {
  const instructions: RuntimeInstruction[] = [];
  const definitions = new Set<RuntimeGeneratedDefinition>();
  const visitDefinition = (definition: RuntimeGeneratedDefinition): void => {
    if (definitions.has(definition)) return;
    definitions.add(definition);
    definition.instructions.flat().forEach(visit);
  };
  const visit = (instruction: RuntimeInstruction): void => {
    instructions.push(instruction);
    if (instruction.def != null) visitDefinition(instruction.def);
    if (instruction.projections != null) Object.values(instruction.projections).forEach(visitDefinition);
    instruction.props?.forEach(visit);
    instruction.instructions?.forEach(visit);
    if (instruction.instruction != null) visit(instruction.instruction);
  };
  rows.flat().forEach(visit);
  return instructions;
}

function withAuthoredExecutableMetadata(
  value: TemplateCompilerCompiledHandoffValue,
): TemplateCompilerCompiledHandoffValue {
  const root = value.definitions.find((definition) => definition.definitionId === value.rootDefinitionId);
  if (root == null || root.header.target == null || root.header.dependencies[0] == null) {
    throw new Error('Expected a real root target and dependency for metadata pressure.');
  }
  const target = root.header.target;
  const targetNamed = (localName: string) => ({ ...target, localName });
  return {
    ...value,
    definitions: value.definitions.map((definition) => definition !== root ? definition : {
      ...definition,
      header: {
        ...definition.header,
        capture: {
          kind: 'predicate',
          predicateTarget: targetNamed('authoredCapturePredicate'),
        },
        dependencies: [{
          ...definition.header.dependencies[0]!,
          keyName: 'AuthoredLocalDependency',
          localName: 'AuthoredLocalDependency',
        }],
        bindables: [{
          attribute: 'value',
          callback: 'valueChanged',
          mode: 2,
          name: 'value',
          setter: {
            kind: 'function',
            target: targetNamed('authoredBindableSetter'),
            nullable: false,
          },
          source: target.source,
          propertyTarget: targetNamed('value'),
          callbackTarget: targetNamed('valueChanged'),
          fieldProvenance: [],
        }],
        watches: [{
          expression: {
            kind: 'expression',
            propertyKey: null,
            target: targetNamed('authoredWatchExpression'),
          },
          callback: {
            kind: 'function',
            methodName: null,
            target: targetNamed('authoredWatchCallback'),
          },
          flush: 'sync',
          fieldProvenance: [],
        }],
        processContent: targetNamed('authoredProcessContent'),
      },
    }),
  } as unknown as TemplateCompilerCompiledHandoffValue;
}
