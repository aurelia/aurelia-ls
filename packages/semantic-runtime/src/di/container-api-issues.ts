import type { ProjectBootFrame } from '../boot/frames.js';
import type { AppFrameworkContexts } from '../framework/app-framework.js';
import { distinctCompilerInterfaceEntry } from '../framework/service-provider.js';
import type { SemanticFrameworkRule } from '../framework/versions.js';
import type { KernelPublicationContext } from '../kernel/publication.js';
import { localKeyPart } from '../kernel/local-key.js';
import {
  sourceSpanAddressForSite,
  type SourceSpanAddressPublication,
} from '../kernel/source-address.js';
import type {
  KernelStore,
  KernelStoreRecord,
} from '../kernel/store.js';
import type { TypeSystemProject } from '../type-system/project.js';
import {
  DiContainerApiMethodKind,
  readDiContainerApiCallSites,
  type DiContainerApiCallSite,
} from './container-api-recognition.js';
import type { ContainerResolutionFailureKind } from './container-lookup.js';
import type { DiIssue } from './di-issue.js';
import {
  type DiIssuePublication,
  DiIssuePublisher,
  publishDiIssuePublications,
  withDiIssueSourceAddressRecords,
} from './di-issue-publication.js';
import type { DiProviderActivationView } from './provider-activation.js';

export class DiContainerApiIssueMaterialization {
  constructor(
    readonly issues: readonly DiIssue[],
    readonly records: readonly KernelStoreRecord[],
  ) {}
}

/** Publishes container API failures proven by the DI-owned ordered activation view. */
export class DiContainerApiIssueMaterializer {
  private readonly publisher: DiIssuePublisher;

  constructor(
    readonly store: KernelStore,
    readonly publication: KernelPublicationContext,
  ) {
    this.publisher = new DiIssuePublisher(store);
  }

  materialize(
    project: ProjectBootFrame,
    typeSystem: TypeSystemProject,
    activation: DiProviderActivationView,
    framework?: AppFrameworkContexts,
  ): DiContainerApiIssueMaterialization {
    const rules = framework?.project.rules;
    const interfaceError = rules == null ? undefined
      : rules.find(rule => rule.id === 'di-interface-error')?.state ?? 'unknown';
    const publications = readDiContainerApiCallSites(project, typeSystem)
      .flatMap((site, index) => this.publicationsForContainerApiCall(
        project, activation, site, index, interfaceError, typeSystem, framework,
      ));
    const emission = publishDiIssuePublications(this.publication, 'di-container-api-issues', publications);
    return new DiContainerApiIssueMaterialization(emission.issues, emission.records);
  }

  private publicationsForContainerApiCall(
    project: ProjectBootFrame,
    activation: DiProviderActivationView,
    site: DiContainerApiCallSite,
    index: number,
    interfaceError: SemanticFrameworkRule['state'] | undefined,
    typeSystem: TypeSystemProject,
    framework?: AppFrameworkContexts,
  ): readonly DiIssuePublication[] {
    const failure = activation.containerApiFailure(site);
    if (failure == null) {
      if (!framework || site.methodKind !== DiContainerApiMethodKind.Get || !site.keyExpression) return [];
      const owner = typeSystem.forSourceFile(site.sourceNode.getSourceFile().fileName);
      const token = distinctCompilerInterfaceEntry(site.receiverExpression, site.keyExpression, owner, framework);
      if (!token) return [];
      const local = containerApiIssueLocalKey(project, site, index, 'distinct-interface-entry');
      const source = this.sourceAddress(local, site);
      const issue = this.publisher.publishDistinctInterfaceEntry(local, site, source.handle, token);
      return [withDiIssueSourceAddressRecords(issue, source.records)];
    }
    const local = containerApiIssueLocalKey(project, site, index, failure.failureKind);
    const source = this.sourceAddress(local, site);
    const publication = this.publisher.publishContainerResolutionFailureForContainerCall(
      local,
      site,
      failure.failureKind,
      failure.receiverDefaultResolverPolicy,
      source.handle,
      interfaceError,
    );
    return [withDiIssueSourceAddressRecords(publication, source.records)];
  }

  private sourceAddress(
    local: string,
    site: DiContainerApiCallSite,
  ): SourceSpanAddressPublication {
    return sourceSpanAddressForSite(this.store, local, site);
  }
}

function containerApiIssueLocalKey(
  project: ProjectBootFrame,
  site: DiContainerApiCallSite,
  index: number,
  failureKind: ContainerResolutionFailureKind | 'distinct-interface-entry',
): string {
  return [
    'di-container-api-issue',
    failureKind,
    localKeyPart(project.projectKey),
    localKeyPart(site.sourcePath),
    site.start,
    site.end,
    index,
  ].join(':');
}
