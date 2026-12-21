import {
  EvidenceKind,
  EvidenceRecord,
  EvidenceRole,
} from '../kernel/evidence.js';
import type {
  AddressHandle,
  ProductHandle,
  ProvenanceHandle,
} from '../kernel/handles.js';
import {
  DiProductIdentity,
} from '../kernel/identity.js';
import {
  MaterializedProduct,
} from '../kernel/materialization.js';
import {
  ProvenanceRecord,
} from '../kernel/provenance.js';
import {
  KernelStoreBatch,
  type KernelStore,
  type KernelStoreRecord,
} from '../kernel/store.js';
import {
  KernelPublicationPlan,
  publishProductDetails,
  type KernelPublicationContext,
} from '../kernel/publication.js';
import { KernelVocabulary } from '../kernel/vocabulary.js';
import type { Container } from './container.js';
import type { ContainerResourceSlot } from './container-slot.js';
import {
  DiIssue,
  type DiDependencyCycleStep,
  DiIssueKind,
  DiIssuePhase,
  DiIssueSubjectKind,
  type DiRegistryApplicationFailureKind,
} from './di-issue.js';
import { DiFrameworkErrorCode } from './framework-error-code.js';
import type { SemanticFrameworkRule } from '../framework/versions.js';
import type { DiContainerApiCallSite } from './container-api-recognition.js';
import {
  ContainerResolutionFailureKind,
  frameworkErrorCodeForContainerResolutionFailureKind,
} from './container-lookup.js';
import type { DiInjectDecoratorSite } from './inject-decorator-recognition.js';
import type { DiResolveCallSite } from './resolve-call-recognition.js';
import { DiProductDetails } from './product-details.js';

export class DiIssuePublication {
  constructor(
    readonly issue: DiIssue,
    readonly records: readonly KernelStoreRecord[],
  ) {}
}

export class DiIssuePublicationSet {
  constructor(
    readonly issues: readonly DiIssue[],
    readonly records: readonly KernelStoreRecord[],
  ) {}
}

/** Publish one coherent source-issue set through its caller-owned analysis generation. */
export function publishDiIssuePublications(
  publication: KernelPublicationContext,
  label: string,
  publications: readonly DiIssuePublication[],
): DiIssuePublicationSet {
  const issues = publications.map((candidate) => candidate.issue);
  const records = publications.flatMap((candidate) => candidate.records);
  publication.publish(new KernelPublicationPlan(
    new KernelStoreBatch(records, label),
    publishProductDetails(DiProductDetails.Issue, issues),
  ));
  return new DiIssuePublicationSet(issues, records);
}

export function withDiIssueSourceAddressRecords(
  publication: DiIssuePublication,
  sourceRecords: readonly KernelStoreRecord[],
): DiIssuePublication {
  return new DiIssuePublication(publication.issue, [
    ...sourceRecords,
    ...publication.records,
  ]);
}

/** Publishes DI/container issue products with exact framework error-code authority where possible. */
export class DiIssuePublisher {
  constructor(
    readonly store: KernelStore,
    private readonly interfaceError?: SemanticFrameworkRule['state'],
  ) {}

  publishResourceAlreadyExists(
    local: string,
    container: Container,
    resourceKey: string,
    existingSlot: ContainerResourceSlot,
    incomingResourceProductHandle: ProductHandle | null,
    sourceAddressHandle: AddressHandle | null,
  ): DiIssuePublication {
    const message = `Resource key "${resourceKey}" is already registered in this container.`;
    const source = recordsForDiIssueSource(
      this.store,
      local,
      message,
      sourceAddressHandle,
      [EvidenceRole.Diagnostic, EvidenceRole.Registration],
    );
    const productHandle = this.store.handles.product(local);
    const identityHandle = this.store.handles.identity(local);
    const issue = new DiIssue(
      productHandle,
      identityHandle,
      container.identityHandle,
      container.productHandle,
      DiIssuePhase.ResourceSlotPublication,
      DiIssueKind.ResourceAlreadyExists,
      message,
      'warning',
      DiFrameworkErrorCode.ResourceAlreadyExists,
      {
        kind: DiIssueSubjectKind.ResourceSlot,
        resourceKey,
        existingResourceSlotProductHandle: existingSlot.productHandle,
        incomingResourceProductHandle,
      },
      sourceAddressHandle,
    );
    return new DiIssuePublication(issue, [
      ...source.records,
      new DiProductIdentity(
        issue.identityHandle,
        KernelVocabulary.Di.Issue.key,
        issue.containerIdentityHandle,
        existingSlot.resourceIdentityHandle,
        issue.sourceAddressHandle,
      ),
      new MaterializedProduct(
        issue.productHandle,
        KernelVocabulary.Di.Issue.key,
        issue.identityHandle,
        issue.sourceAddressHandle,
        source.provenanceHandle,
      ),
    ]);
  }

  publishNoActiveContainerForResolve(
    local: string,
    site: DiResolveCallSite,
    sourceAddressHandle: AddressHandle | null,
  ): DiIssuePublication {
    const keyText = site.keyExpressionText ?? '(unknown key)';
    const message = `Aurelia resolve(${keyText}) runs where no current DI container is active.`;
    const source = recordsForDiIssueSource(
      this.store,
      local,
      message,
      sourceAddressHandle,
      [EvidenceRole.Diagnostic, EvidenceRole.Usage],
    );
    const productHandle = this.store.handles.product(local);
    const identityHandle = this.store.handles.identity(local);
    const issue = new DiIssue(
      productHandle,
      identityHandle,
      null,
      null,
      DiIssuePhase.ResolveCallRecognition,
      DiIssueKind.NoActiveContainerForResolve,
      message,
      'error',
      DiFrameworkErrorCode.NoActiveContainerForResolve,
      {
        kind: DiIssueSubjectKind.ResolveCall,
        keyExpressionText: site.keyExpressionText,
        argumentCount: site.argumentCount,
        nullishKeyArguments: site.nullishKeyArguments,
        enclosingClassName: site.enclosingClassName,
        enclosingMemberName: site.enclosingMemberName,
        enclosingMemberKind: site.enclosingMemberKind,
        enclosingMemberStatic: site.enclosingMemberStatic,
        executionContextKind: site.executionContextKind,
        activeContainerExpectation: site.activeContainerExpectation,
      },
      sourceAddressHandle,
    );
    return new DiIssuePublication(issue, [
      ...source.records,
      new DiProductIdentity(
        issue.identityHandle,
        KernelVocabulary.Di.Issue.key,
        issue.containerIdentityHandle,
        null,
        issue.sourceAddressHandle,
      ),
      new MaterializedProduct(
        issue.productHandle,
        KernelVocabulary.Di.Issue.key,
        issue.identityHandle,
        issue.sourceAddressHandle,
        source.provenanceHandle,
      ),
    ]);
  }

  publishNullUndefinedKeyForResolve(
    local: string,
    site: DiResolveCallSite,
    sourceAddressHandle: AddressHandle | null,
  ): DiIssuePublication {
    const firstNullish = site.nullishKeyArguments[0];
    const keyText = firstNullish?.text ?? site.keyExpressionText ?? '(unknown key)';
    const message = `Aurelia resolve(${keyText}) passes a null or undefined DI key while a current container is active.`;
    const source = recordsForDiIssueSource(
      this.store,
      local,
      message,
      sourceAddressHandle,
      [EvidenceRole.Diagnostic, EvidenceRole.Usage],
    );
    const productHandle = this.store.handles.product(local);
    const identityHandle = this.store.handles.identity(local);
    const issue = new DiIssue(
      productHandle,
      identityHandle,
      null,
      null,
      DiIssuePhase.ResolveCallRecognition,
      DiIssueKind.NullUndefinedKey,
      message,
      'error',
      DiFrameworkErrorCode.NullUndefinedKey,
      {
        kind: DiIssueSubjectKind.ResolveCall,
        keyExpressionText: site.keyExpressionText,
        argumentCount: site.argumentCount,
        nullishKeyArguments: site.nullishKeyArguments,
        enclosingClassName: site.enclosingClassName,
        enclosingMemberName: site.enclosingMemberName,
        enclosingMemberKind: site.enclosingMemberKind,
        enclosingMemberStatic: site.enclosingMemberStatic,
        executionContextKind: site.executionContextKind,
        activeContainerExpectation: site.activeContainerExpectation,
      },
      sourceAddressHandle,
    );
    return new DiIssuePublication(issue, [
      ...source.records,
      new DiProductIdentity(
        issue.identityHandle,
        KernelVocabulary.Di.Issue.key,
        issue.containerIdentityHandle,
        null,
        issue.sourceAddressHandle,
      ),
      new MaterializedProduct(
        issue.productHandle,
        KernelVocabulary.Di.Issue.key,
        issue.identityHandle,
        issue.sourceAddressHandle,
        source.provenanceHandle,
      ),
    ]);
  }

  publishInvalidInjectDecoratorUsage(
    local: string,
    site: DiInjectDecoratorSite,
    sourceAddressHandle: AddressHandle | null,
  ): DiIssuePublication {
    const targetName = site.targetName ?? '(anonymous)';
    const message = `Aurelia ${site.decoratorName} injection decorator is not supported on ${site.targetKind} target "${targetName}".`;
    const source = recordsForDiIssueSource(
      this.store,
      local,
      message,
      sourceAddressHandle,
      [EvidenceRole.Diagnostic, EvidenceRole.Usage],
    );
    const productHandle = this.store.handles.product(local);
    const identityHandle = this.store.handles.identity(local);
    const issue = new DiIssue(
      productHandle,
      identityHandle,
      null,
      null,
      DiIssuePhase.InjectDecoratorRecognition,
      DiIssueKind.InvalidInjectDecoratorUsage,
      message,
      'error',
      DiFrameworkErrorCode.InvalidInjectDecoratorUsage,
      {
        kind: DiIssueSubjectKind.InjectDecorator,
        decoratorName: site.decoratorName,
        targetKind: site.targetKind,
        targetName: site.targetName,
      },
      sourceAddressHandle,
    );
    return new DiIssuePublication(issue, [
      ...source.records,
      new DiProductIdentity(
        issue.identityHandle,
        KernelVocabulary.Di.Issue.key,
        issue.containerIdentityHandle,
        null,
        issue.sourceAddressHandle,
      ),
      new MaterializedProduct(
        issue.productHandle,
        KernelVocabulary.Di.Issue.key,
        issue.identityHandle,
        issue.sourceAddressHandle,
        source.provenanceHandle,
      ),
    ]);
  }

  publishContainerResolutionFailureForContainerCall(
    local: string,
    site: DiContainerApiCallSite,
    failureKind: ContainerResolutionFailureKind,
    receiverDefaultResolverPolicy: string | null,
    sourceAddressHandle: AddressHandle | null,
    interfaceError?: SemanticFrameworkRule['state'],
  ): DiIssuePublication {
    const keyText = site.keyExpressionText ?? '(unknown key)';
    const message = containerResolutionFailureMessage(site, failureKind, keyText);
    const missingFresh = failureKind === ContainerResolutionFailureKind.MissingFreshInterfaceProvider;
    const code = frameworkErrorCodeForContainerResolutionFailureKind(failureKind, interfaceError);
    return this.publishContainerApiCallIssue(
      local,
      site,
      sourceAddressHandle,
      receiverDefaultResolverPolicy,
      diIssueKindForContainerResolutionFailureKind(failureKind),
      code,
      missingFresh && interfaceError === 'disabled'
        ? message + ' Depending on previous fresh requests, this may throw a TypeError before AUR0017.'
        : message,
      missingFresh ? 'missing-fresh' : null,
    );
  }

  publishCyclicDependency(
    local: string,
    entryKeyExpressionText: string | null,
    entryKeyName: string,
    cycle: readonly DiDependencyCycleStep[],
    sourceAddressHandle: AddressHandle | null,
  ): DiIssuePublication {
    const cycleText = cycle.map((step) => `${step.keyName}->${step.dependencyKeyName}`).join(', ');
    const message = `Aurelia singleton resolver activation would re-enter "${entryKeyName}" before construction completes (${cycleText}).`;
    const source = recordsForDiIssueSource(
      this.store,
      local,
      message,
      sourceAddressHandle,
      [EvidenceRole.Diagnostic, EvidenceRole.Usage],
    );
    const productHandle = this.store.handles.product(local);
    const identityHandle = this.store.handles.identity(local);
    const issue = new DiIssue(
      productHandle,
      identityHandle,
      null,
      null,
      DiIssuePhase.DependencyCycleAnalysis,
      DiIssueKind.CyclicDependency,
      message,
      'error',
      DiFrameworkErrorCode.CyclicDependency,
      {
        kind: DiIssueSubjectKind.DependencyCycle,
        entryKeyExpressionText,
        entryKeyName,
        cycle,
      },
      sourceAddressHandle,
    );
    return new DiIssuePublication(issue, [
      ...source.records,
      new DiProductIdentity(
        issue.identityHandle,
        KernelVocabulary.Di.Issue.key,
        issue.containerIdentityHandle,
        null,
        issue.sourceAddressHandle,
      ),
      new MaterializedProduct(
        issue.productHandle,
        KernelVocabulary.Di.Issue.key,
        issue.identityHandle,
        issue.sourceAddressHandle,
        source.provenanceHandle,
      ),
    ]);
  }

  publishUnableAutoRegister(
    local: string,
    stepKind: string,
    admissionKind: string,
    strategy: string,
    sourceAddressHandle: AddressHandle | null,
  ): DiIssuePublication {
    const message = `Aurelia container.register(...) would recursively re-enter registration for a ${strategy} admission until the auto-registration depth guard throws.`;
    const source = recordsForDiIssueSource(
      this.store,
      local,
      message,
      sourceAddressHandle,
      [EvidenceRole.Diagnostic, EvidenceRole.Registration],
    );
    const productHandle = this.store.handles.product(local);
    const identityHandle = this.store.handles.identity(local);
    const issue = new DiIssue(
      productHandle,
      identityHandle,
      null,
      null,
      DiIssuePhase.DependencyCycleAnalysis,
      DiIssueKind.UnableAutoRegister,
      message,
      'error',
      DiFrameworkErrorCode.UnableAutoRegister,
      {
        kind: DiIssueSubjectKind.RegistrationCascade,
        stepKind,
        admissionKind,
        strategy,
        failureKind: null,
      },
      sourceAddressHandle,
    );
    return new DiIssuePublication(issue, [
      ...source.records,
      new DiProductIdentity(
        issue.identityHandle,
        KernelVocabulary.Di.Issue.key,
        issue.containerIdentityHandle,
        null,
        issue.sourceAddressHandle,
      ),
      new MaterializedProduct(
        issue.productHandle,
        KernelVocabulary.Di.Issue.key,
        issue.identityHandle,
        issue.sourceAddressHandle,
        source.provenanceHandle,
      ),
    ]);
  }

  publishRegistryApplicationFailed(
    local: string,
    container: Container,
    stepKind: string,
    admissionKind: string,
    strategy: string,
    failureKind: DiRegistryApplicationFailureKind,
    message: string,
    sourceAddressHandle: AddressHandle | null,
    resolutionFailureKind: ContainerResolutionFailureKind | null = null,
  ): DiIssuePublication {
    const source = recordsForDiIssueSource(
      this.store,
      local,
      message,
      sourceAddressHandle,
      [EvidenceRole.Diagnostic, EvidenceRole.Registration],
    );
    const productHandle = this.store.handles.product(local);
    const identityHandle = this.store.handles.identity(local);
    const issue = new DiIssue(
      productHandle,
      identityHandle,
      container.identityHandle,
      container.productHandle,
      DiIssuePhase.RegistryApplication,
      DiIssueKind.RegistryApplicationFailed,
      message,
      resolutionFailureKind === ContainerResolutionFailureKind.UnverifiedInterfaceProvider ? 'information' : 'error',
      frameworkErrorCodeForContainerResolutionFailureKind(resolutionFailureKind, this.interfaceError),
      {
        kind: DiIssueSubjectKind.RegistrationCascade,
        stepKind,
        admissionKind,
        strategy,
        failureKind,
        resolutionFailureKind,
      },
      sourceAddressHandle,
    );
    return new DiIssuePublication(issue, [
      ...source.records,
      new DiProductIdentity(
        issue.identityHandle,
        KernelVocabulary.Di.Issue.key,
        issue.containerIdentityHandle,
        null,
        issue.sourceAddressHandle,
      ),
      new MaterializedProduct(
        issue.productHandle,
        KernelVocabulary.Di.Issue.key,
        issue.identityHandle,
        issue.sourceAddressHandle,
        source.provenanceHandle,
      ),
    ]);
  }

  publishDistinctInterfaceEntry(
    local: string,
    site: DiContainerApiCallSite,
    source: AddressHandle,
    token: string,
  ): DiIssuePublication {
    return this.publishContainerApiCallIssue(
      local, site, source, null, DiIssueKind.UnverifiedInterfaceProvider, null,
      `The ${token} import and the default registration may use different JavaScript module instances. `
        + 'They can create distinct DI keys even at the same version. Check the loaded modules and any explicit provider.',
      'distinct-entry',
    );
  }

  private publishContainerApiCallIssue(
    local: string,
    site: DiContainerApiCallSite,
    sourceAddressHandle: AddressHandle | null,
    receiverDefaultResolverPolicy: string | null,
    issueKind: DiIssueKind,
    frameworkErrorCode: DiFrameworkErrorCode | null,
    message: string,
    providerIssue: 'missing-fresh' | 'distinct-entry' | null,
  ): DiIssuePublication {
    const source = recordsForDiIssueSource(
      this.store,
      local,
      message,
      sourceAddressHandle,
      [EvidenceRole.Diagnostic, EvidenceRole.Usage],
    );
    const productHandle = this.store.handles.product(local);
    const identityHandle = this.store.handles.identity(local);
    const issue = new DiIssue(
      productHandle,
      identityHandle,
      null,
      null,
      DiIssuePhase.ContainerApiRecognition,
      issueKind,
      message,
      issueKind === DiIssueKind.UnverifiedInterfaceProvider ? 'information' : 'error',
      frameworkErrorCode,
      {
        kind: DiIssueSubjectKind.ContainerApiCall,
        ...(providerIssue === 'missing-fresh' ? { missingFreshProvider: true } : {}),
        ...(providerIssue === 'distinct-entry' ? { distinctEntry: true } : {}),
        methodKind: site.methodKind,
        keyExpressionText: site.keyExpressionText,
        keyWrapperKind: site.keyWrapperKind,
        wrappedKeyName: site.wrappedKeyName,
        keyKind: site.keyKind,
        keyIdentityKind: site.keyIdentityKind,
        autoRegister: site.autoRegister,
        receiverDefaultResolverPolicy,
        receiverFreshCreateContainer: site.receiverFreshCreateContainer,
        nullishKeyArguments: site.nullishKeyArguments,
        receiverText: site.receiverText,
      },
      sourceAddressHandle,
    );
    return new DiIssuePublication(issue, [
      ...source.records,
      new DiProductIdentity(
        issue.identityHandle,
        KernelVocabulary.Di.Issue.key,
        issue.containerIdentityHandle,
        null,
        issue.sourceAddressHandle,
      ),
      new MaterializedProduct(
        issue.productHandle,
        KernelVocabulary.Di.Issue.key,
        issue.identityHandle,
        issue.sourceAddressHandle,
        source.provenanceHandle,
      ),
    ]);
  }
}

function diIssueKindForContainerResolutionFailureKind(
  failureKind: ContainerResolutionFailureKind,
): DiIssueKind {
  switch (failureKind) {
    case ContainerResolutionFailureKind.NoneResolverFound:
      return DiIssueKind.NoneResolverFound;
    case ContainerResolutionFailureKind.UnableJitNonConstructor:
      return DiIssueKind.UnableJitNonConstructor;
    case ContainerResolutionFailureKind.NoJitIntrinsicType:
      return DiIssueKind.NoJitIntrinsicType;
    case ContainerResolutionFailureKind.NoJitInterface:
      return DiIssueKind.NoJitInterface;
    case ContainerResolutionFailureKind.UnverifiedInterfaceProvider:
      return DiIssueKind.UnverifiedInterfaceProvider;
    case ContainerResolutionFailureKind.NoConstructNativeFunction:
      return DiIssueKind.NoConstructNativeFunction;
    case ContainerResolutionFailureKind.NullUndefinedKey:
      return DiIssueKind.NullUndefinedKey;
    case ContainerResolutionFailureKind.NullResolverFromRegister:
      return DiIssueKind.NullResolverFromRegister;
    case ContainerResolutionFailureKind.InvalidNewInstanceOnInterface:
    case ContainerResolutionFailureKind.MissingFreshInterfaceProvider:
      return DiIssueKind.InvalidNewInstanceOnInterface;
  }
}

function containerResolutionFailureMessage(
  site: DiContainerApiCallSite,
  failureKind: ContainerResolutionFailureKind,
  keyText: string,
): string {
  const call = `Aurelia container.${site.methodKind}(${keyText})`;
  switch (failureKind) {
    case ContainerResolutionFailureKind.NoneResolverFound:
      return `${call} would enter DefaultResolver.none for a missing DI key.`;
    case ContainerResolutionFailureKind.UnableJitNonConstructor:
      return `${call} would enter JIT or factory lookup with a non-constructable key.`;
    case ContainerResolutionFailureKind.NoJitIntrinsicType:
      return `${call} cannot JIT-register an intrinsic type.`;
    case ContainerResolutionFailureKind.NoJitInterface:
      return `${call} cannot JIT-register an Aurelia interface without a default resolver.`;
    case ContainerResolutionFailureKind.UnverifiedInterfaceProvider:
      return `Check the imports supplying ${call}. The resolved packages do not establish which implementation handles this interface.`;
    case ContainerResolutionFailureKind.NoConstructNativeFunction:
      return `${call} cannot construct a native function.`;
    case ContainerResolutionFailureKind.NullUndefinedKey:
      return `${call} passes a null or undefined DI key.`;
    case ContainerResolutionFailureKind.NullResolverFromRegister:
      return `${call} would call a registry register(...) method that produces neither a resolver nor a same-key registration.`;
    case ContainerResolutionFailureKind.InvalidNewInstanceOnInterface:
    case ContainerResolutionFailureKind.MissingFreshInterfaceProvider:
      return `${call} cannot create a new instance for an interface key without a constructable provider.`;
  }
}

function recordsForDiIssueSource(
  store: KernelStore,
  local: string,
  summary: string,
  addressHandle: AddressHandle | null,
  roles: readonly EvidenceRole[],
): {
  readonly records: readonly KernelStoreRecord[];
  readonly provenanceHandle: ProvenanceHandle;
} {
  const evidenceHandle = store.handles.evidence(`${local}:evidence`);
  const provenanceHandle = store.handles.provenance(`${local}:provenance`);
  return {
    records: [
      new EvidenceRecord(
        evidenceHandle,
        EvidenceKind.SemanticObservation,
        roles,
        summary,
        addressHandle,
      ),
      new ProvenanceRecord(
        provenanceHandle,
        [evidenceHandle],
      ),
    ],
    provenanceHandle,
  };
}
