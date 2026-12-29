import ts from 'typescript';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { ProjectBootFrame } from '../boot/frames.js';
import { StaticCallableExecutionBindings, type StaticCallableExecutionBinding } from '../evaluation/function-execution.js';
import { evaluationModuleKey, type ResolvedEvaluationModuleOrigin } from '../evaluation/package-origin.js';
import type { StaticProjectEvaluationResult } from '../evaluation/project-evaluation.js';
import { SourceFileRole, SourceSpanAddress, SourceSpanRole } from '../kernel/address.js';
import { AuthoredSourceTextCache } from '../kernel/authored-source-text.js';
import type { AddressHandle } from '../kernel/handles.js';
import type { KernelPublicationContext } from '../kernel/publication.js';
import { sourceTextContentRevision } from '../kernel/source-text-revision.js';
import type { KernelStore, KernelStoreRecord } from '../kernel/store.js';
import type { TypeSystemProject } from '../type-system/project.js';
import { canonicalTypeSystemPath, isTypeSystemPathAtOrUnder } from '../type-system/source-file-path.js';
import {
  CustomElementDefinition, CustomElementDefinitionContribution, CustomElementTemplateDefinition,
  CustomElementTemplateKind, CustomElementTemplateModuleRole,
} from './custom-element-definition.js';
import { readHtmlTemplateMetadata } from './html-template-metadata.js';
import type { FullResourceDefinition } from './resource-definition.js';
import { ResourceDefinitionConvergenceEmission, ResourceDefinitionConverger } from './resource-definition-converger.js';
import { ResourceDefinitionAuthoredSourceSpan, ResourceDefinitionSourceAttachment } from './resource-definition-source-attachment.js';
import { ResourceRecognitionContext, ResourceRecognitionContextIndex } from './resource-recognition-context.js';
import { ResourceRecognitionProjectResult, ResourceRecognitionSourceResult, verifyActiveConsumers } from './resource-recognition-project-pass.js';

interface TemplateRenewal {
  readonly resources: ResourceRecognitionProjectResult;
  readonly records: readonly KernelStoreRecord[];
  readonly definitions: readonly FullResourceDefinition[];
}

interface FreshResourceEvaluation {
  readonly store: KernelStore;
  readonly publication: KernelPublicationContext;
  readonly evaluation: StaticProjectEvaluationResult;
  readonly typeSystem: TypeSystemProject;
}

/**
 * Replace only external markup in a verified pre-template predecessor. This
 * proves the resource definition boundary, NOT absence of other HTML readers.
 * The caller must prove script/effect and evaluator authority,
 * revalidate every other input and reissue the entire child (not its headers).
 * Run in the new generation's read scope. No side effects on the predecessor.
 */
export function renewTemplateDefinitions(
  before: ResourceRecognitionProjectResult,
  project: ProjectBootFrame,
  changed: ReadonlySet<string>,
  current: FreshResourceEvaluation,
): TemplateRenewal | null {
  const started = performance.now();
  if (!changed.size || !project.sharesModuleLayout(before.project)) return null;
  const paths = new Map<AddressHandle, string>();
  for (const key of changed) {
    const file = project.sourceOwnership.admissionForHostPath(key);
    if (!file || file.role !== SourceFileRole.Template || !file.path.endsWith('.html')
      || canonicalTypeSystemPath(path.resolve(project.rootDir, file.path)) !== key) return null;
    paths.set(file.addressHandle, key);
  }
  const touched = (file: string) => changed.has(canonicalTypeSystemPath(path.resolve(project.rootDir, file)));
  if (before.frameworkObservations.some(row => touched(row.filePath))) return null;

  // Generated package metadata requires byte equality. Even a failed
  // bridge (no previous definition) can become active on this edit.
  for (const { packageOrigin } of current.evaluation.sources) {
    if (!packageOrigin?.buildLinks.length) continue;
    const root = canonicalTypeSystemPath(packageOrigin.packageInstance.physicalRootDir);
    for (const key of changed) if (isTypeSystemPathAtOrUnder(key, root)) return null;
  }

  const sources: ResourceRecognitionSourceResult[] = [];
  const packages = new Map<string, ResolvedEvaluationModuleOrigin>();
  const records: SourceSpanAddress[] = [];
  const definitions: CustomElementDefinition[] = [];
  const seen = new Set<string>();
  const vite = before.conventionRules.some(rule => rule.id.startsWith('vite-'));
  for (const source of before.sources) {
    const origin = before.templatePackageOrigin(source.moduleKey);
    if (origin) packages.set(evaluationModuleKey(project.rootDir, source.moduleKey), origin);
    if (paths.has(source.admission.addressHandle)
      && (source.observations.length || source.unresolvedModules.length || source.convergence.definitions.length)) return null;
    const attachments = new Map<FullResourceDefinition, ResourceDefinitionSourceAttachment>();
    const next: FullResourceDefinition[] = [];
    const spans = new Map<AddressHandle, SourceSpanAddress>();
    for (const prior of source.convergence.definitions) {
      const attachment = source.definitionSourceAttachments.get(prior);
      if (!attachment) {
        next.push(prior);
        continue;
      }
      if (attachment.nameInputSourcePaths.some(touched)
        || [attachment.carrier, attachment.target, attachment.definitionExpression, attachment.targetDeclaration,
          ...attachment.recognitionOpenReasons.map(reason => reason.source)]
          .some(span => span != null && touched(span.sourceFilePath))) return null;
      let definition = prior;
      let span = attachment.templateSource;
      if (span && touched(span.sourceFilePath)) {
        const key = canonicalTypeSystemPath(span.sourceFilePath);
        if (paths.get(span.sourceFileAddressHandle) !== key || !(prior instanceof CustomElementDefinition)
          || prior.productHandle !== attachment.definitionProductHandle || !prior.productHandle
          || prior.template?.moduleRole !== attachment.templateModuleRole
          || span.start !== 0 || span.end !== span.oldText.length) return null;
        // The imported literal is carried only into this metadata object.
        // An accessor could inspect the template through its receiver even
        // without any other lexical mention of the import.
        if (prior.template.moduleRole === CustomElementTemplateModuleRole.TemplateValue) {
          const header = source.emission.definitions.find(item => item.productHandle === attachment.headerProductHandle);
          const data = header && source.observations[header.observationIndex]?.definitionNode;
          if (!data || !ts.isObjectLiteralExpression(data) || data.properties.some(property =>
            (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property))
            || ts.isComputedPropertyName(property.name)
            || property.name.text === '__proto__'
          )) return null;
        }
        const text = project.inputGeneration.host.readFile(span.sourceFilePath);
        if (text == null) return null;
        const template = renewBody(prior.template, span.oldText, text, vite);
        if (!template?.addressHandle || spans.has(template.addressHandle)
          || prior.contributions.length !== 1 || prior.contributions[0]!.template !== prior.template) return null;
        definition = withTemplate(prior, template);
        definitions.push(definition);
        seen.add(key);
        span = new ResourceDefinitionAuthoredSourceSpan(
          span.sourceFileAddressHandle, span.sourcePath, span.sourceFilePath, 0, text.length, text,
        );
        spans.set(template.addressHandle, new SourceSpanAddress(
          template.addressHandle, span.sourceFileAddressHandle, 0, text.length, SourceSpanRole.Value,
        ));
      }
      next.push(definition);
      attachments.set(definition, reattach(attachment, project.inputGeneration.revision, span));
    }

    // Only the external value span can move here. All other source geometry
    // (including dependency locations) needs a fresh owner if affected.
    const updated: KernelStoreRecord[] = [];
    for (const record of source.convergence.records) {
      if (record.kind !== 'source-span-address' || !paths.has(record.fileHandle)) {
        updated.push(record);
        continue;
      }
      const replacement = spans.get(record.handle);
      if (!replacement || replacement.fileHandle !== record.fileHandle
        || record.start !== 0 || record.role !== SourceSpanRole.Value || record.decodedOffsets) return null;
      spans.delete(record.handle);
      if (record.end !== replacement.end) records.push(replacement);
      updated.push(record.end === replacement.end ? record : replacement);
    }
    if (spans.size || source.emission.records.some(record =>
      record.kind === 'source-span-address' && paths.has(record.fileHandle))) return null;
    const convergence = new ResourceDefinitionConvergenceEmission(
      next, source.convergence.issues, updated, source.convergence.callableBindings,
    );
    sources.push(new ResourceRecognitionSourceResult(
      source.admission, source.moduleKey, source.observations, source.emission,
      convergence, attachments, source.unresolvedModules, { totalMilliseconds: 0, phases: [] },
    ));
  }
  if (seen.size !== changed.size) return null;
  if (before.activeConsumers && !verifyActiveConsumers(before.activeConsumers, project, sources, current)) return null;
  // Finish all body and cross-role checks before touching a single
  // executable carrier. Slots carry identity, never historical closures.
  if (before.callableBindings.readBindings().length) {
    const bindings = callableContexts(project, current);
    for (const [index, source] of sources.entries()) {
      const owner = source.convergence;
      if (!owner.callableBindings.readBindings().length) continue;
      const fresh = bindings(source);
      if (!fresh) return null;
      sources[index] = new ResourceRecognitionSourceResult(
        source.admission, source.moduleKey, source.observations, source.emission,
        new ResourceDefinitionConvergenceEmission(owner.definitions, owner.issues, owner.records, fresh),
        source.definitionSourceAttachments, source.unresolvedModules, source.profile,
      );
    }
  }
  const resources = new ResourceRecognitionProjectResult(
    project, sources, { totalMilliseconds: performance.now() - started, phases: [] },
    before.frameworkObservations, packages, before.conventionRules, before.viteRemaps, before.canRenew, before.activeConsumers,
  );
  return { resources, records, definitions };
}

/** Only lexical metadata and the new evaluator environments supply these
 * targets. No registration discovery or template admission occurs here. */
function callableContexts(project: ProjectBootFrame, current: FreshResourceEvaluation) {
  const index = new ResourceRecognitionContextIndex();
  for (const source of current.evaluation.readEvaluatedSources()) {
    index.add(new ResourceRecognitionContext(
      source.sourceFile, source.moduleKey, source.admission.addressHandle, project.projectKey, source.evaluation,
      current.typeSystem.forSourceFile(source.sourceFile.fileName), project.rootDir, project.sourceFiles, [], index,
    ));
  }
  const converger = new ResourceDefinitionConverger(current.store,
    new AuthoredSourceTextCache('', project.inputGeneration.host), current.publication);
  return (source: ResourceRecognitionSourceResult) => {
    const context = index.readModuleContext(source.moduleKey);
    if (!context || context.sourceFileAddressHandle !== source.admission.addressHandle) return null;
    const result: StaticCallableExecutionBinding[] = [];
    for (const definition of source.convergence.definitions) {
      if (!(definition instanceof CustomElementDefinition)
        || (!definition.processContentSlot && !definition.capture.predicateSlot)) continue;
      const attachment = source.definitionSourceAttachments.get(definition);
      const header = source.emission.definitions.find(item => item.productHandle === attachment?.headerProductHandle);
      const observation = header && source.observations[header.observationIndex];
      if (!header || !observation) return null;
      const fresh = converger.readCurrentBindings(context, observation, header, definition);
      if (!fresh) return null;
      result.push(...fresh);
    }
    const prior = source.convergence.callableBindings.readBindings();
    if (result.length !== prior.length || result.some(({ slot, target }, i) =>
      slot.key !== prior[i]!.slot.key || target.value.declaration !== prior[i]!.target.value.declaration
      || target.receiver?.kind !== prior[i]!.target.receiver?.kind || target.openSeams.length)) return null;
    return new StaticCallableExecutionBindings(result);
  };
}

function renewBody(prior: CustomElementTemplateDefinition, previous: string, text: string, vite: boolean) {
  const role = prior.moduleRole;
  if (prior.kind !== CustomElementTemplateKind.Markup
    || (role !== CustomElementTemplateModuleRole.TemplateValue && role !== CustomElementTemplateModuleRole.DefinitionModule)
    || prior.authoredSourceRevision !== sourceTextContentRevision(previous)) return null;
  for (const value of [previous, text]) {
    // Vite may add a new observation where no earlier URL existed. An
    // unchanged old site may also move. Decline asset-bearing markup;
    // metadata imports (including indirect template assets) are checked below.
    if (/\bas-custom-element\b/iu.test(value)
      || (vite && /au-vite-ignore|\b(?:src|srcset|href|imagesrcset|data|content|poster)\s*=/iu.test(value))) return null;
  }
  const old = readHtmlTemplateMetadata(previous);
  const current = readHtmlTemplateMetadata(text);
  if (old.markup !== prior.markup || old.hasSlot !== current.hasSlot
    || old.firstDefinitionDeclaration || current.firstDefinitionDeclaration
    || old.imports.length !== current.imports.length
    || old.imports.some((entry, index) => {
      const other = current.imports[index]!;
      return entry.specifier !== other.specifier || entry.aliases.size !== other.aliases.size
        || [...entry.aliases].some(([name, value]) => other.aliases.get(name) !== value)
        || entry.sourceStart !== other.sourceStart || entry.sourceEnd !== other.sourceEnd
        || previous.slice(entry.sourceStart, entry.sourceEnd) !== text.slice(other.sourceStart, other.sourceEnd);
    })) return null;
  return new CustomElementTemplateDefinition(
    CustomElementTemplateKind.Markup, role, current.markup, prior.addressHandle,
    current.sourceMap, sourceTextContentRevision(text),
  );
}

function withTemplate(d: CustomElementDefinition, template: CustomElementTemplateDefinition) {
  const c = d.contributions[0]!;
  const contribution = new CustomElementDefinitionContribution(
    c.contributionKind, c.target, c.name, c.aliases, c.key, c.capture, template, c.instructions, c.dependencies,
    c.injectable, c.needsCompile, c.surrogates, c.bindables, c.containerless, c.shadowOptions, c.hasSlots,
    c.enhance, c.watches, c.strict, c.processContent, c.fieldProvenance, c.processContentSlot,
  );
  return new CustomElementDefinition(
    d.productHandle, d.identityHandle, d.sourceAddressHandle, d.target, d.name, d.aliases, d.key, d.capture, template,
    d.instructions, d.dependencies, d.injectable, d.needsCompile, d.surrogates, d.bindables, d.containerless,
    d.shadowOptions, d.hasSlots, d.enhance, d.watches, d.strict, d.processContent, [contribution],
    d.fieldProvenance, d.nameSourceAddressHandle, d.processContentSlot,
  );
}

function reattach(a: ResourceDefinitionSourceAttachment, revision: string, template: ResourceDefinitionAuthoredSourceSpan | null) {
  return new ResourceDefinitionSourceAttachment(
    a.projectKey, revision, a.definitionProductHandle, a.definitionIdentityHandle,
    a.headerProductHandle, a.headerIdentityHandle, a.headerProvenanceHandle, a.carrierSourceAddressHandle,
    a.carrierKind, a.owningModuleKey, a.owningSourceFileAddressHandle, a.carrier, a.definitionExpression,
    a.targetModuleKey, a.targetIdentityHandle, a.targetSourceAddressHandle, a.targetDeclarationSourceAddressHandle,
    a.target, a.targetDeclaration, template, a.templateModuleRole, a.recognitionOpenReasons, a.nameInputSourcePaths,
  );
}
