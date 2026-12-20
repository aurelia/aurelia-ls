import {
  KernelStoreBatch,
  type KernelStore,
} from '../kernel/store.js';
import {
  KernelPublicationPlan,
  publishProductDetails,
  type KernelPublicationContext,
} from '../kernel/publication.js';
import { localKeyPart } from '../kernel/local-key.js';
import type { ProjectBootFrame } from '../boot/frames.js';
import type { SemanticFrameworkSelection } from '../framework/versions.js';
import type { TypeSystemProject } from '../type-system/project.js';
import {
  RuntimeObservationFrameworkErrorCode,
} from './framework-error-code.js';
import {
  ObservationIssueKind,
  ObservationIssuePhase,
} from './observation-issue.js';
import {
  ObservationIssuePublication,
  ObservationIssuePublisher,
} from './observation-issue-publication.js';
import {
  ObservationProductDetails,
} from './product-details.js';
import {
  readInvalidAstTrackDecoratorSites,
  type AstTrackDecoratorSite,
} from './ast-track-decorator-recognition.js';
import {
  ObservationSourceIssueProjectResult,
} from './observation-source-issues.js';
import { sourceSpanAddressForSite } from '../kernel/source-address.js';

/** Materializes source-backed diagnostics for @astTrack decorators on non-method targets. */
export class AstTrackDecoratorIssueMaterializer {
  private readonly publisher: ObservationIssuePublisher;

  constructor(
    readonly store: KernelStore,
    readonly publication: KernelPublicationContext,
  ) {
    this.publisher = new ObservationIssuePublisher(store);
  }

  materialize(
    project: ProjectBootFrame,
    typeSystem: TypeSystemProject,
    framework?: SemanticFrameworkSelection,
  ): ObservationSourceIssueProjectResult {
    // A missing decorator export cannot also reject a field with AUR0117.
    const available = framework?.rules.find(rule => rule.id === 'computed-method')?.state !== 'disabled';
    const publications = (available ? readInvalidAstTrackDecoratorSites(project, typeSystem, framework) : [])
      .map((site, index) => this.publicationForSite(project, site, index));

    const records = publications.flatMap((publication) => publication.records);
    this.publication.publish(new KernelPublicationPlan(
      new KernelStoreBatch(records, 'ast-track-decorator-issues'),
      publishProductDetails(
        ObservationProductDetails.Issue,
        publications.map((publication) => publication.issue),
      ),
    ));

    return new ObservationSourceIssueProjectResult(
      publications.map((publication) => publication.issue),
      records,
    );
  }

  private publicationForSite(
    project: ProjectBootFrame,
    site: AstTrackDecoratorSite,
    index: number,
  ): ObservationIssuePublication {
    const local = astTrackDecoratorIssueLocalKey(project, site, index);
    const source = sourceSpanAddressForSite(this.store, local, site);
    const publication = this.publisher.publish(
      local,
      project.projectKey,
      ObservationIssuePhase.AstTrackDecorator,
      ObservationIssueKind.InvalidAstTrackDecoratorUsage,
      astTrackDecoratorIssueMessage(site),
      site.reachesMethodCheck ? RuntimeObservationFrameworkErrorCode.InvalidAstTrackDecoratorUsage : null,
      source.handle,
    );
    return new ObservationIssuePublication(publication.issue, [
      ...source.records,
      ...publication.records,
    ]);
  }
}

function astTrackDecoratorIssueMessage(
  site: AstTrackDecoratorSite,
): string {
  const target = site.targetName == null
    ? site.targetKind
    : `${site.targetKind} "${site.targetName}"`;
  return `Aurelia @${site.decoratorName} can only be applied to methods; found ${target}.`;
}

function astTrackDecoratorIssueLocalKey(
  project: ProjectBootFrame,
  site: AstTrackDecoratorSite,
  index: number,
): string {
  return [
    'ast-track-decorator-issue',
    ObservationIssueKind.InvalidAstTrackDecoratorUsage,
    localKeyPart(project.projectKey),
    localKeyPart(site.sourcePath),
    site.start,
    site.end,
    index,
  ].join(':');
}
