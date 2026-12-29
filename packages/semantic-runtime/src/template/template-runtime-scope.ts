import path from 'node:path';
import ts from 'typescript';
import { classAndCallSites } from '../evaluation/ts-syntax.js';
import type { ProjectBootFrame } from '../boot/frames.js';
import { sourceFileAddressHostPath } from '../boot/source-ownership.js';
import { SourceFileRole, SourceLanguage } from '../kernel/address.js';
import type { AddressHandle, IdentityHandle, ProductHandle } from '../kernel/handles.js';
import type { ProductDetailReadView } from '../kernel/product-details.js';
import type { KernelStoreReadView } from '../kernel/store.js';
import { sourceFileAddressForAddress } from '../kernel/source-address.js';
import type { ResourceDefinitionIndex } from '../resources/resource-definition-index.js';
import type { CustomElementDefinition } from '../resources/custom-element-definition.js';
import type { RouteConfigContextMaterializationProjectResult } from '../router/route-context-materialization.js';
import { routeConfigContextsByComponentDefinition } from '../router/route-topology-index.js';
import type { TypeSystemProject } from '../type-system/project.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';
import { HydrateElementInstruction } from './instruction-ir.js';
import { isRuntimeAuComposeInstruction } from './runtime-composition-compiler-demand.js';
import type {
  TemplateCompilationFrontDoorEmission,
  TemplateResourceCompilationEmission,
} from './template-compilation-project-pass.js';

type Family = IdentityHandle | ProductHandle;

/** A script pull names the script, not an HTML file guessed from its path.
 * Narrow only when the complete compiler ties every relevant definition to
 * one external template. Retain the ordinary co-owner and incoming-writer
 * closure of that template. Inline, uncertain and competing owners widen. */
export function templateForScriptDiagnostic(
  store: KernelStoreReadView,
  project: ProjectBootFrame,
  frontDoor: TemplateCompilationFrontDoorEmission,
  typeSystem: TypeSystemProject,
  file: string,
  definitions: ResourceDefinitionIndex | null,
): string | null {
  if (!definitions || !path.isAbsolute(file) || frontDoor.authoringCompilations.length
    || frontDoor.plan.cohortPlan.budgetOmittedTemplateSources.length) return null;
  const resolved = project.sourceOwnership.resolveWorkspacePath(file);
  if (resolved.kind !== 'resolved' || resolved.source.admission.role !== SourceFileRole.AppSource
    || (resolved.source.admission.language !== SourceLanguage.TypeScript
      && resolved.source.admission.language !== SourceLanguage.JavaScript)) return null;
  const key = resolved.source.canonicalHostPath;
  const address = (handle: AddressHandle | null) => {
    const location = sourceFileAddressForAddress(store, handle);
    return location && sourceFileAddressHostPath(project.workspaceRootDir, location);
  };
  const here = (handle: AddressHandle | null) => {
    const location = address(handle);
    return location != null && canonicalTypeSystemPath(location) === key;
  };
  // The source-service capability join also matches classes by local name.
  const source = typeSystem.readProgramSourceFileByProjectPath(resolved.source.admission.path);
  if (!source) return null;
  const classes = new Set<string>();
  for (const node of classAndCallSites(source)) {
    if (ts.isClassDeclaration(node) && node.name) classes.add(node.name.text);
  }
  const owners = new Set<ProductHandle>();
  let selected: string | null = null;
  for (const compilation of frontDoor.appCompilations) {
    const template = address(compilation.unit.templateSource.sourceAddressHandle);
    if (!template || canonicalTypeSystemPath(template) === key) return null;
    const { target, sourceAddressHandle } = compilation.definition;
    if (!here(target.declarationSourceAddressHandle)) {
      if (here(sourceAddressHandle) || here(target.addressHandle)
        || (target.localName != null && classes.has(target.localName))) return null;
      continue;
    }
    if (selected != null && selected !== template) return null;
    if (!compilation.definition.productHandle) return null;
    owners.add(compilation.definition.productHandle);
    selected = template;
  }
  if (!selected || !selected.endsWith('.html')) return null;
  // Other views can activate a custom attribute or a template-less element
  // and report issues in this script, even without binding its properties.
  // Also check inherited bindables: their declaration can live elsewhere
  // than the resource activated by the unselected view.
  for (const { definition } of definitions.entries) {
    if (definition.productHandle && owners.has(definition.productHandle)) continue;
    const { target } = definition;
    if (here(definition.sourceAddressHandle) || here(target.addressHandle) || here(target.declarationSourceAddressHandle)
      || target.localName != null && classes.has(target.localName)) return null;
    if ('bindables' in definition && definition.bindables.some(bindable => here(bindable.sourceAddressHandle)
      || here(bindable.propertyTarget?.declarationSourceAddressHandle ?? null))) return null;
  }
  const owner = project.sourceOwnership.resolveWorkspacePath(selected);
  return owner.kind === 'resolved' && owner.source.admission.role === SourceFileRole.Template
    && owner.source.admission.language === SourceLanguage.Html ? owner.source.hostPath : null;
}


export interface TemplateRuntimeDemand {
  readonly project: ProjectBootFrame;
  readonly files: readonly string[];
  readonly previousDiagnostics?: readonly string[];
  readonly routeContexts: RouteConfigContextMaterializationProjectResult;
}

/** An intentionally partial runtime, never an abbreviated compiler or checker input set.
 * Only files are requested; other occupants supply evidence, not extra authorizations. */
export interface TemplateRuntimeScope {
  readonly files: readonly string[];
  /** Requested files represented in the supplemental standalone world. */
  readonly authoringFiles: readonly string[];
  readonly families: readonly Family[];
  readonly contexts: readonly ProductHandle[];
  readonly compilations: readonly string[];
  /** Complete mounted compiler schedule before runtime pruning, not proof of runtime analysis. */
  readonly compilerOrder: readonly TemplateResourceCompilationEmission[];
  /** Compact ownership still requires the complete app's first-match order. */
  readonly ownershipDefinitions: readonly CustomElementDefinition[];
}

/**
 * Use the actual scheduler's graph, not a second approximation by tag name.
 * A family includes every recursive local template and every app-root cohort
 * of that owner. Reverse reachability therefore includes complete cycles,
 * unbound alternatives and writers from other templates or contexts.
 */
export class TemplateRuntimeClosure {
  private readonly incoming = new Map<Family, Set<Family>>();

  private depend(owner: Family, writer: Family): void {
    if (owner === writer) return;
    const writers = this.incoming.get(owner) ?? new Set<Family>();
    writers.add(writer);
    this.incoming.set(owner, writers);
  }

  observeCohort(
    byKey: ReadonlyMap<string, TemplateResourceCompilationEmission>,
    outgoing: ReadonlyMap<string, ReadonlySet<string>>,
  ): void {
    for (const [source, targets] of outgoing) {
      const writer = byKey.get(source)!.familyOwnerHandle;
      for (const target of targets) {
        this.depend(byKey.get(target)!.familyOwnerHandle, writer);
      }
    }
  }

  /** A miss here widens to the ordinary full runtime, never an empty answer. */
  select(
    demand: TemplateRuntimeDemand,
    publication: KernelStoreReadView & ProductDetailReadView,
    frontDoor: TemplateCompilationFrontDoorEmission,
    ordered: readonly TemplateResourceCompilationEmission[],
    typeSystem: TypeSystemProject,
    resourceDefinitions: ResourceDefinitionIndex | null,
  ): TemplateRuntimeScope | null {
    const { project } = demand;
    // Keep occupancy in HTML identity space. Script demand cannot authorize
    // another script by coincidence, nor mark it as a requested template.
    const files: string[] = [];
    for (const source of demand.files) {
      const file = source.endsWith('.html') ? source
        : templateForScriptDiagnostic(publication, project, frontDoor, typeSystem, source, resourceDefinitions);
      if (file == null) return null;
      files.push(file);
    }
    if (!files.length || project.sourceDiscovery?.truncated
      || frontDoor.plan.cohortPlan.budgetOmittedTemplateSources.length
      || ordered.length !== frontDoor.appCompilations.length) return null;
    const requested = new Set<string>();
    for (const file of files) {
      if (!path.isAbsolute(file)) return null;
      const resolved = project.sourceOwnership.resolveWorkspacePath(file);
      if (resolved.kind !== 'resolved' || resolved.source.admission.role !== SourceFileRole.Template
        || resolved.source.admission.language !== SourceLanguage.Html) return null;
      requested.add(resolved.source.canonicalHostPath);
    }

    const remaining = new Set(requested);
    const occupants = new Set(files);
    const prior = new Map<string, string>();
    // Only the fresh app schedule may admit a still-open prior diagnostic.
    // A deleted or no-longer-mounted source imposes no requirement, and a
    // standalone template never joins a different compiler selection here.
    if (!frontDoor.authoringCompilations.length && demand.previousDiagnostics) {
      for (const file of demand.previousDiagnostics) {
        const resolved = project.sourceOwnership.resolveWorkspacePath(file);
        if (resolved.kind === 'resolved' && resolved.source.hostPath === file
          && resolved.source.admission.role === SourceFileRole.Template
          && resolved.source.admission.language === SourceLanguage.Html) {
          prior.set(resolved.source.canonicalHostPath, file);
        }
      }
    }
    const families = new Set<Family>();
    const routed = routeConfigContextsByComponentDefinition(demand.routeContexts);
    const standalone = new Set(frontDoor.authoringCompilations);
    const standaloneFiles = new Map<Family, string>();
    const owners = new Map<IdentityHandle, Family>();
    const union = requested.size > 1;
    // Keep every selected authoring row. The main app may have several mounted
    // owners of the very same source, or several contexts for the same owner.
    for (const compilation of [...ordered, ...frontDoor.authoringCompilations]) {
      const source = sourceFileAddressForAddress(publication, compilation.unit.templateSource.sourceAddressHandle);
      if (source == null) return null;
      const file = canonicalTypeSystemPath(sourceFileAddressHostPath(project.workspaceRootDir, source));
      if (standalone.has(compilation)) {
        if (!requested.has(file)) return null;
        const peer = standaloneFiles.get(compilation.familyOwnerHandle);
        if (peer != null && peer !== file) return null;
        standaloneFiles.set(compilation.familyOwnerHandle, file);
      }
      const refresh = prior.get(file);
      if (refresh != null) occupants.add(refresh);
      if (requested.has(file) || refresh != null) {
        families.add(compilation.familyOwnerHandle);
        remaining.delete(file);
      }
      const target = compilation.definition.target;
      // Runtime hosting and routing also join by view-model identity, not
      // just the compiler's definition product. Keep all aliases together.
      if (target.identityHandle != null) {
        const peer = owners.get(target.identityHandle);
        if (peer != null) {
          this.depend(compilation.familyOwnerHandle, peer);
          this.depend(peer, compilation.familyOwnerHandle);
        } else {
          owners.set(target.identityHandle, compilation.familyOwnerHandle);
        }
      }
      // Post-template route construction depends on the active tables and
      // their viewport owners even when they don't write to the requested view.
      if (target.identityHandle != null && routed.has(target.identityHandle)) {
        families.add(compilation.familyOwnerHandle);
      }
      // A built-in composition host may introduce a second route placement
      // without a direct edge to the selected component (including open
      // bindings). Preserve the host and its own predecessor evidence.
      if (compilation.compiledTemplate.instructions.some(instruction =>
        instruction instanceof HydrateElementInstruction && isRuntimeAuComposeInstruction(publication, instruction))) {
        families.add(compilation.familyOwnerHandle);
      }
      // A generated overlay is an external module importing its component.
      // Do not remove a potential path by which the checker gains a source.
      const declaration = sourceFileAddressForAddress(publication, target.declarationSourceAddressHandle);
      if (!declaration || !typeSystem.readProgramSourceFileForAddress(declaration)) {
        if (union && standalone.has(compilation)) return null;
        families.add(compilation.familyOwnerHandle);
      }
    }
    if (remaining.size) return null;
    // Two dormant views in one standalone world can specialize each other.
    // That would not be true for either ordinary single-file inquiry. The
    // caller must discard an uncertified union before publishing it.
    if (union) {
      for (const [family, file] of standaloneFiles) {
        for (const writer of this.incoming.get(family) ?? []) {
          if (standaloneFiles.get(writer) !== file) return null;
        }
      }
    }
    // Set iteration visits newly added predecessors until a fixed point.
    for (const family of families) {
      for (const writer of this.incoming.get(family) ?? []) families.add(writer);
    }
    const selected = ordered.filter(row => families.has(row.familyOwnerHandle));
    if (selected.length === ordered.length && !frontDoor.authoringCompilations.length) return null;
    const all = [...selected, ...frontDoor.authoringCompilations];
    const authoring = new Set(standaloneFiles.values());
    return Object.freeze({
      files: Object.freeze([...occupants].sort()),
      authoringFiles: Object.freeze(files.filter(file => authoring.has(canonicalTypeSystemPath(file)))),
      families: Object.freeze([...families]),
      contexts: Object.freeze([...new Set(all.map(row => row.analysisContextProductHandle))]),
      compilations: Object.freeze(all.map(row => row.localKey)),
      compilerOrder: Object.freeze([...ordered]),
      ownershipDefinitions: Object.freeze(ordered.map(row => row.definition)),
    });
  }
}
