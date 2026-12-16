import { createHash } from 'node:crypto';
import path from 'node:path';

import type { SemanticApp } from '@aurelia-ls/semantic-runtime';
import {
  CustomElementTemplateModuleRole,
  ResourceCarrierKind,
  RuntimeRegistrationRequirementSelectionKind,
  TemplateCompilerFrameworkInstructionType as Instruction,
  type SemanticAppRuntimeRegistrationRequirements,
  type TemplateCompilerCompiledHandoffInstructionValue,
} from '@aurelia-ls/semantic-runtime/browser-template';
import { AotCompilerPatchModuleEmitter } from './compiler-patch-module-emitter.js';
import type { SemanticAotRuntimeConfigurationEvidence, WatchedInput } from './semantic-artifact-provider.js';
import { AotTemplateModuleEmitter, type AotTemplateModuleEmissionRequest } from './template-module-emitter.js';

/** Development-only proof for replacing ordinary text nodes without rerunning the component. */
export interface AotHotTemplate {
  readonly key: string;
  readonly signature: string;
  readonly revision: string;
  readonly fields: readonly { readonly id: string; readonly tag: string; readonly text: string }[];
}

const textHosts = new Set([
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'span', 'div', 'strong', 'em', 'small', 'b', 'i', 'label',
]);

// Sibling bindings may update native form state or compiler text placeholders. No dynamic ids,
// innerHTML, custom hydrations, forwards, or other writers that can take over a selected host.
function ordinaryBinding(value: TemplateCompilerCompiledHandoffInstructionValue): boolean {
  return value.type === Instruction.TextBinding || value.type === Instruction.ListenerBinding
    || (value.type === Instruction.PropertyBinding
      && (value.to === 'value' || value.to === 'checked' || value.to === 'disabled'));
}

/**
 * Spend the existing compiler-world proof before detachment. Never infer the application root from
 * a component name, the first requested HTML module, or which component happened to render.
 */
export function hotTemplate(
  app: SemanticApp,
  request: AotTemplateModuleEmissionRequest,
  requirements: SemanticAppRuntimeRegistrationRequirements,
  configuration: SemanticAotRuntimeConfigurationEvidence,
  inputs: readonly WatchedInput[],
  packageResolutionRevision: string,
): AotHotTemplate | undefined {
  const { handoff, sourceText, sourcePath } = request;
  const { sourceAttachment: attachment, definitionProductHandle } = handoff.address;
  const emission = app.emission;
  const [resource] = emission.templates.resources;
  if (emission.configuration.readConfiguration().appRoots.length !== 1
    || emission.templates.resources.length !== 1 || resource == null
    || resource.compilation.appRootDefinitionProductHandle !== definitionProductHandle
    || resource.compilation.definition.productHandle !== definitionProductHandle
    || resource.compilation.compilerWorld.compilerHooks.entries.length
    || resource.compilation.compilerWorld.compilerHooks.openReasons.length
    || resource.compilation.compilerWorld.issues.length || resource.compilation.compiledTemplate.openSeams.length
    || resource.compilation.compiledTemplate.issues.length || resource.compilation.compiledTemplate.rejectedAttributeParses.size
    || resource.runtimeAnalysis.runtimeRendering.controllerIssues.length
    || [requirements.resources, requirements.renderers, requirements.eventModifier].some(
      selection => selection.selectionKind !== RuntimeRegistrationRequirementSelectionKind.ExactLeaves,
    )) return;

  if (attachment?.templateSource == null || attachment.recognitionOpenReasons.length
    || path.resolve(attachment.templateSource.sourceFilePath) !== path.resolve(sourcePath)
    || handoff.source.markup !== sourceText || handoff.spreadClosure.state !== 'exact') return;
  const complete = attachment.templateModuleRole === CustomElementTemplateModuleRole.DefinitionModule
    && attachment.carrierKind === ResourceCarrierKind.Convention;
  if (!complete && !(attachment.templateModuleRole === CustomElementTemplateModuleRole.TemplateValue
    && attachment.carrierKind === ResourceCarrierKind.Decorator)) return;
  const [root] = handoff.definitions;
  if (handoff.definitions.length !== 1 || root == null || root.definitionId !== handoff.rootDefinitionId
    || root.owner.ownerKind !== 'root' || root.surrogates.length
    || root.rows.some(row => row.some(instruction => !ordinaryBinding(instruction.value)))) return;
  const { header, tree } = root;
  if (header.containerless || header.shadowOptions != null || header.hasSlots || header.enhance
    || header.processContent != null || header.dependencies.length || header.watches.length) return;

  const nodes = new Map(tree.nodes.map(node => [node.nodeId, node]));
  const content = nodes.get(tree.compilerContentNodeId);
  if (content?.nodeKind !== 'fragment') return;
  const ids = new Set<string>();
  const byHost = new Map<string, string>();
  for (const attribute of tree.attributes) {
    if (attribute.observedByHook || attribute.name === 'contenteditable') return;
    if (attribute.name !== 'id' || attribute.namespaceUri != null) continue;
    if (!attribute.value || ids.has(attribute.value) || attribute.source?.kind !== 'source-span-address') return;
    ids.add(attribute.value);
    byHost.set(attribute.ownerNodeId, attribute.value);
  }
  const fields: AotHotTemplate['fields'][number][] = [];
  const writes = new Map<string, number>();
  const unchanged: string[] = [];
  let end = 0;
  let lastHostEnd = 0;
  for (const [index, nodeId] of content.children.entries()) {
    const node = nodes.get(nodeId);
    if (node?.nodeKind !== 'element') continue;
    // A recovered or foster-parented element can appear at the root despite being authored elsewhere.
    const host = node.source;
    if (host?.kind !== 'source-span-address' || host.path !== attachment.templateSource.sourcePath
      || host.start == null || host.end == null || host.start < lastHostEnd) return;
    lastHostEnd = host.end;
    const id = byHost.get(nodeId);
    if (id == null || !textHosts.has(node.tagName)
      || node.namespace !== 'html' || node.customElementIs != null || node.children.length !== 1) continue;
    const previous = index === 0 ? null : nodes.get(content.children[index - 1]!);
    if (previous?.nodeKind === 'comment' && previous.semanticKind === 'compiler-marker') continue;
    const child = nodes.get(node.children[0]!);
    if (child?.nodeKind !== 'text' || child.textKind !== 'ordinary' || !child.text) continue;
    const span = child.source;
    if (span?.kind !== 'source-span-address' || span.path !== host.path
      || span.start == null || span.end == null || span.start < end
      || span.start <= host.start || span.end >= host.end
      || sourceText.slice(span.start, span.end) !== child.text) continue;
    unchanged.push(sourceText.slice(end, span.start));
    end = span.end;
    writes.set(child.nodeId, fields.length);
    fields.push(Object.freeze({ id, tag: node.tagName, text: child.text }));
  }
  if (fields.length === 0) return;
  unchanged.push(sourceText.slice(end));

  // Re-emit the *same* DOM/instruction graph with only these scalar writes normalized. Both the
  // authored gaps and the generated JS must agree; source-map offsets legitimately move on text edits.
  const normalized = tree.nodes.map(node => node.nodeKind === 'text' && writes.has(node.nodeId)
    ? { ...node, text: String(writes.get(node.nodeId)) } : node);
  const emitter = complete ? new AotTemplateModuleEmitter() : new AotCompilerPatchModuleEmitter();
  const { code } = emitter.emit({
    ...request,
    handoff: { ...handoff, definitions: [{ ...root, tree: { ...tree, nodes: normalized } }] },
  });
  const key = createHash('sha256').update(JSON.stringify([
    sourcePath, attachment.carrier.sourceFilePath, attachment.templateModuleRole, handoff.resourceName,
  ])).digest('hex');
  const hash = createHash('sha256').update(JSON.stringify([
    key, handoff.schemaVersion, handoff.compilerTarget, requirements, configuration, packageResolutionRevision, unchanged, [...writes], code,
  ]));
  for (const input of inputs) {
    if (path.resolve(input.fileName) !== path.resolve(sourcePath)) hash.update(JSON.stringify(input));
  }
  return Object.freeze({
    key, signature: hash.digest('hex'), revision: createHash('sha256').update(sourceText).digest('hex'),
    fields: Object.freeze(fields),
  });
}
