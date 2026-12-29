import {
  readFileSync,
  readdirSync,
} from 'node:fs';
import path from 'node:path';

import ts from 'typescript';

import {
  ComputationReadValidationScope,
  type ComputationRead,
  type ComputationReadValidation,
} from './computation-lifecycle.js';
import {
  GenerationCurrentnessClock,
  requireGenerationCurrentness,
  type GenerationAuthority,
  type GenerationCurrentnessWitness,
} from './generation-authority.js';
import { directoryInputView, diskDirectoryExists, diskFileExists, diskRealpath } from './directory-evidence.js';
import { decodeSourceText, sourceTextContentRevision } from './source-text.js';

/** Optional non-filesystem source values layered over the host filesystem, such as open editor documents. */
export interface SemanticRuntimeSourceTextOverlay {
  /** Return complete source text, or `undefined` when this overlay has no value for the path. */
  readFile(fileName: string): string | undefined;
  /** Return explicit overlay existence, or `undefined` when filesystem authority should decide. */
  fileExists(fileName: string): boolean | undefined;
}

/** Complete host view consumed by one captured project-input generation. */
export interface SemanticRuntimeProjectInputHost {
  /**
   * Optional live reader for a single synchronous proof. A host that can
   * answer multiple descriptors from one observation (e.g. a directory
   * listing) must still honor overlays, cancellation and all exact fallbacks.
   * Capture, rebasing and independent proofs never borrow this reader.
   */
  createValidationView?(): SemanticRuntimeProjectInputHost;
  /**
   * Optional on a validation view only. Sample one contiguous run of
   * pull-only siblings, never a cache for a subsequent host call. Check
   * policy and cancellation for every descriptor before observing the
   * directory. Null declines the entire call without running any checks.
   */
  sampleSiblingExistence?(
    directory: string,
    files: readonly string[],
    check: (index: number) => boolean,
  ): readonly boolean[] | null;
  /** A bounded run of directory tests, possibly including several parents.
   * Check in order before sampling. Decline the entire run before any check. */
  sampleDirectoryExistence?(
    directories: readonly string[],
    check: (index: number) => boolean,
  ): readonly boolean[] | null;
  /** Resolve one contiguous sibling run under the same ordered checks.
   * Leave unresolved, linked and ambiguous names to the ordinary resolver. */
  sampleSiblingRealpath?(
    directory: string,
    files: readonly string[],
    check: (index: number) => boolean,
  ): readonly string[] | null;
  /** A separate opt-in for fresh listings during one synchronous discovery
   * walk. Never return an earlier validation or another walk's view. */
  createDiscoveryView?(): SemanticRuntimeProjectInputHost;
  readFile(fileName: string): string | undefined;
  /** Effective file after overlays. A directory is not a module candidate. */
  fileExists(fileName: string): boolean;
  readDirectory(directoryName: string): readonly string[];
  directoryExists(directoryName: string): boolean;
  realpath(fileName: string): string;
  matchFiles(
    rootDir: string,
    extensions?: readonly string[],
    excludes?: readonly string[],
    includes?: readonly string[],
    depth?: number,
  ): readonly string[];
}

/** Uncaptured Node host used for boot topology and as the live source behind a runtime input authority. */
export class NodeSemanticRuntimeProjectInputHost implements SemanticRuntimeProjectInputHost {
  constructor(
    private readonly sourceTextOverlay: SemanticRuntimeSourceTextOverlay | null = null,
    private readonly beforeHostOperation: (() => void) | null = null,
  ) {}

  /** @internal Explicit opt-in only. A custom file system may override any
   * host method; inheriting this class must not opt it into disk listings. */
  protected directoryView(
    use: 'discovery' | 'validation',
    prototype: SemanticRuntimeProjectInputHost = NodeSemanticRuntimeProjectInputHost.prototype,
    observeExistence: (file: string, found: boolean) => boolean = (_file, found) => found,
    observeRealpath: (file: string, target: string) => string = (_file, target) => target,
  ): SemanticRuntimeProjectInputHost {
    return directoryInputView(this, use, this.sourceTextOverlay, this.beforeHostOperation, prototype,
      observeExistence, observeRealpath);
  }

  readFile(fileName: string): string | undefined {
    this.beforeHostOperation?.();
    const overlayExists = this.sourceTextOverlay?.fileExists(fileName);
    if (overlayExists === false) {
      return undefined;
    }
    const overlayText = this.sourceTextOverlay?.readFile(fileName);
    if (overlayText !== undefined) {
      return overlayText;
    }
    if (overlayExists === true) {
      return undefined;
    }
    try {
      return decodeSourceText(readFileSync(fileName));
    } catch {
      return undefined;
    }
  }

  fileExists(fileName: string): boolean {
    this.beforeHostOperation?.();
    const overlayExists = this.sourceTextOverlay?.fileExists(fileName);
    return overlayExists ?? diskFileExists(fileName);
  }

  readDirectory(directoryName: string): readonly string[] {
    this.beforeHostOperation?.();
    try {
      return readdirSync(directoryName).sort((left, right) => left.localeCompare(right));
    } catch {
      return [];
    }
  }

  directoryExists(directoryName: string): boolean {
    this.beforeHostOperation?.();
    return diskDirectoryExists(directoryName);
  }

  realpath(fileName: string): string {
    this.beforeHostOperation?.();
    return diskRealpath(fileName);
  }

  matchFiles(
    rootDir: string,
    extensions: readonly string[] = [],
    excludes: readonly string[] = [],
    includes: readonly string[] = [],
    depth?: number,
  ): readonly string[] {
    this.beforeHostOperation?.();
    // sys.readDirectory can do a whole recursive search between two
    // cancellation checks. On the pinned Node compiler, run that same
    // matcher and poll before it resolves each directory, including links.
    // These hooks are not public API; fall back to the ordinary call on
    // other compilers. Never catch a cancellation or publish a partial glob.
    if (this.beforeHostOperation && ts.version.startsWith('6.0.')) {
      type Entries = (directory: string) => unknown;
      type Match = (
        root: string, extensions: readonly string[], excludes: readonly string[], includes: readonly string[],
        caseSensitive: boolean, cwd: string, depth: number | undefined, entries: Entries, realpath: (path: string) => string,
      ) => string[];
      const { matchFiles } = ts as typeof ts & { matchFiles?: Match };
      const system = ts.sys as ts.System & { getAccessibleFileSystemEntries?: Entries };
      if (typeof matchFiles === 'function' && typeof system.getAccessibleFileSystemEntries === 'function'
        && typeof system.realpath === 'function') {
        const realpath = system.realpath.bind(system);
        return matchFiles(rootDir, extensions, excludes, includes, system.useCaseSensitiveFileNames,
          process.cwd(), depth, system.getAccessibleFileSystemEntries.bind(system), directory => {
            this.beforeHostOperation?.();
            return realpath(directory);
          });
      }
    }
    return ts.sys.readDirectory(rootDir, extensions, excludes, includes, depth);
  }
}

// Only the built-in disk owner and explicitly participating hosts can lend
// a listing. Never reuse a discovery view for another walk or a validation.
class DiskProjectInputHost extends NodeSemanticRuntimeProjectInputHost {
  createDiscoveryView(): SemanticRuntimeProjectInputHost {
    return this.directoryView('discovery');
  }

  createValidationView(): SemanticRuntimeProjectInputHost {
    return this.directoryView('validation');
  }
}

export const nodeSemanticRuntimeProjectInputHost = new DiskProjectInputHost();

/** Stable boot-level project identity used to capture a source/config generation. */
export interface SemanticRuntimeProjectInputScope {
  readonly projectKey: string;
  readonly rootDir: string;
}

/** Stable workspace-level identity used to capture project/source discovery before project keys exist. */
export interface SemanticRuntimeWorkspaceInputScope {
  readonly workspaceInputKey: string;
  readonly rootDir: string;
}

export const enum SemanticRuntimeProjectInputReadKind {
  /** Complete file text, including a negative read when the file is absent or unreadable. */
  FileContent = 'file-content',
  /** Effective file existence after applying the admitted source overlay. */
  FileExistence = 'file-existence',
  /** Immediate directory entry membership. */
  DirectoryEntries = 'directory-entries',
  /** Directory existence. */
  DirectoryExistence = 'directory-existence',
  /** Canonical host path for an existing path. */
  Realpath = 'realpath',
  /** Recursive host file match used by configuration parsing. */
  MatchedFiles = 'matched-files',
}

export interface SemanticRuntimeProjectInputFileContentReadDescriptor {
  readonly kind: SemanticRuntimeProjectInputReadKind.FileContent;
  readonly fileName: string;
}

export interface SemanticRuntimeProjectInputFileExistenceReadDescriptor {
  readonly kind: SemanticRuntimeProjectInputReadKind.FileExistence;
  readonly fileName: string;
}

export interface SemanticRuntimeProjectInputDirectoryEntriesReadDescriptor {
  readonly kind: SemanticRuntimeProjectInputReadKind.DirectoryEntries;
  readonly directoryName: string;
}

export interface SemanticRuntimeProjectInputDirectoryExistenceReadDescriptor {
  readonly kind: SemanticRuntimeProjectInputReadKind.DirectoryExistence;
  readonly directoryName: string;
}

export interface SemanticRuntimeProjectInputRealpathReadDescriptor {
  readonly kind: SemanticRuntimeProjectInputReadKind.Realpath;
  readonly fileName: string;
}

export interface SemanticRuntimeProjectInputMatchedFilesReadDescriptor {
  readonly kind: SemanticRuntimeProjectInputReadKind.MatchedFiles;
  readonly rootDir: string;
  readonly extensions: readonly string[];
  readonly excludes: readonly string[];
  readonly includes: readonly string[];
  readonly depth: number | null;
}

/** Complete, immutable host request classified by project-input currentness policy. */
export type SemanticRuntimeProjectInputReadDescriptor =
  | SemanticRuntimeProjectInputFileContentReadDescriptor
  | SemanticRuntimeProjectInputFileExistenceReadDescriptor
  | SemanticRuntimeProjectInputDirectoryEntriesReadDescriptor
  | SemanticRuntimeProjectInputDirectoryExistenceReadDescriptor
  | SemanticRuntimeProjectInputRealpathReadDescriptor
  | SemanticRuntimeProjectInputMatchedFilesReadDescriptor;

export const enum SemanticRuntimeProjectInputCurrentnessMode {
  /** Mutable host input is reread and compared exactly on every independent currentness proof. */
  PullValidated = 'pull-validated',
  /** The host guarantees that every mutation affecting this exact request revokes the event generation. */
  PushObserved = 'push-observed',
  /** The exact request is immutable for the lifetime of one explicitly identified session snapshot. */
  SessionSnapshot = 'session-snapshot',
}

export interface SemanticRuntimeProjectInputPullValidatedCurrentness {
  readonly mode: SemanticRuntimeProjectInputCurrentnessMode.PullValidated;
}

export interface SemanticRuntimeProjectInputPushObservedCurrentness {
  readonly mode: SemanticRuntimeProjectInputCurrentnessMode.PushObserved;
}

export interface SemanticRuntimeProjectInputSessionSnapshotCurrentness {
  readonly mode: SemanticRuntimeProjectInputCurrentnessMode.SessionSnapshot;
  readonly snapshotIdentity: string;
}

/** Closed authority attached to one exact project-input read. */
export type SemanticRuntimeProjectInputReadCurrentness =
  | SemanticRuntimeProjectInputPullValidatedCurrentness
  | SemanticRuntimeProjectInputPushObservedCurrentness
  | SemanticRuntimeProjectInputSessionSnapshotCurrentness;

/**
 * Host-supplied evidence for reads that can safely avoid the pull-validated default.
 *
 * Classification must remain deterministic for one event generation. A mode or snapshot-identity transition must be
 * synchronized with `advance()` so no capture or validation can observe it before revocation; same-generation
 * validation deliberately does not re-enter host policy. A snapshot identity names immutable input output, not merely
 * the mutable session that happens to expose it.
 */
export interface SemanticRuntimeProjectInputCurrentnessPolicy {
  readonly authorityForRead: (
    descriptor: SemanticRuntimeProjectInputReadDescriptor,
  ) => SemanticRuntimeProjectInputReadCurrentness | null | undefined;
}

/** Semantic impact carried by one explicit host-input event. */
export const enum SemanticRuntimeProjectInputChangeKind {
  /**
   * Content at one exact file path may have changed, or currentness transferred between an overlay and its host.
   * File identity, directory entries, matched files, project roots, and authored-source membership did not change.
   */
  FileValue = 'file-value',
  /**
   * A create/delete or topology-bearing configuration value may have changed workspace/source membership.
   * This remains deliberately broad until a host can prove narrower directory-membership consequences.
   */
  StructuralMembership = 'structural-membership',
}

/** One owner-declared project-input change, normalized into the host identity space used by captured reads. */
export class SemanticRuntimeProjectInputChange {
  readonly path: string;
  readonly pathKey: string;

  constructor(
    readonly kind: SemanticRuntimeProjectInputChangeKind,
    fileName: string,
  ) {
    this.path = resolveProjectInputPath(fileName);
    this.pathKey = projectInputPathKey(this.path);
    Object.freeze(this);
  }
}

type ProjectInputReadValue = string | boolean | readonly string[] | undefined;

const PULL_VALIDATED_CURRENTNESS: SemanticRuntimeProjectInputPullValidatedCurrentness = Object.freeze({
  mode: SemanticRuntimeProjectInputCurrentnessMode.PullValidated,
});
const PUSH_OBSERVED_CURRENTNESS: SemanticRuntimeProjectInputPushObservedCurrentness = Object.freeze({
  mode: SemanticRuntimeProjectInputCurrentnessMode.PushObserved,
});

// A grant is the exact push classification issued to one owner. It contains
// no editor reference or callback. A revoked grant can never become current.
const existenceGrants = new WeakMap<SemanticRuntimeProjectInputPushObservedCurrentness, boolean>();

// A checker rebind must recapture missing leaves in the new generation.
// Those exact pulls can also be the first observation in the synchronous
// acquisition proof. No generation, publication or answer inherits approval.
// An independent proof can observe a different value during rebase.
// This is only a reason to pull again: the value may have reverted.
// Only a newly-created read can ever make a first handoff.
const contradicted = new WeakSet<SemanticRuntimeProjectInputRead>();
const recaptures = new WeakMap<ComputationReadValidationScope, {
  readonly target: SemanticRuntimeProjectInputGeneration;
  readonly sampled: Set<SemanticRuntimeProjectInputRead>;
} | null>();

/** @internal Used only while acquiring a checker for an unissued app candidate. */
export function acquireWithRebaseProof<T>(
  target: SemanticRuntimeProjectInputGeneration,
  proof: ComputationReadValidationScope,
  acquire: () => T,
): T {
  if (recaptures.has(proof)) {
    // Reentrant acquisition does not own the first caller's samples.
    // End the shortcut for both callers; ordinary validation remains.
    recaptures.set(proof, null);
    return acquire();
  }
  recaptures.set(proof, { target, sampled: new Set() });
  try {
    return acquire();
  } finally {
    recaptures.delete(proof);
  }
}

// Never a validity result. These physical samples belong only to one
// immediate sequence, not even to other checks in the same scope.
const samples = new WeakMap<object, {
  readonly start: number;
  readonly reads: readonly SemanticRuntimeProjectInputRead[];
  readonly answers: readonly boolean[] | readonly string[] | null;
}>();

/** Exact positive or negative host read retained by one project-input generation. */
export class SemanticRuntimeProjectInputRead implements ComputationRead {
  readonly domain = 'project-input';
  readonly observedRevision: string;
  readonly kind: SemanticRuntimeProjectInputReadKind;

  constructor(
    private readonly authority: SemanticRuntimeProjectInputAuthority,
    readonly descriptor: SemanticRuntimeProjectInputReadDescriptor,
    readonly readKey: string,
    private readonly readCurrent: (scope?: ComputationReadValidationScope) => ProjectInputReadValue,
    readonly value: ProjectInputReadValue,
    readonly currentnessAuthority: SemanticRuntimeProjectInputReadCurrentness,
    private readonly currentnessWitness: GenerationCurrentnessWitness,
    private readonly observedEventSequence: number,
    /** Shared lane/root, without retaining its generation. Absent for operation-only observations. */
    private readonly capturedOwner?: string,
  ) {
    this.kind = descriptor.kind;
    this.observedRevision = projectInputValueRevision(value);
  }

  validate(scope?: ComputationReadValidationScope): ComputationReadValidation {
    if (!this.currentnessWitness.isCurrent()) return this.revoked();
    if (scope && recaptures.get(scope)?.sampled.delete(this) && !contradicted.has(this)
      && this.authority.currentEventSequence === this.observedEventSequence) {
      return { isCurrent: true, currentRevision: this.observedRevision, changedFacets: [] };
    }
    const sample = scope && this.adjacentSample(scope);
    const result = sample === undefined ? this.compareValue(this.currentnessAuthority, scope) : this.compareCurrent(sample);
    // A pull can synchronously publish an event while returning identical bytes.
    return this.currentnessWitness.isCurrent() ? result : this.revoked();
  }

  /**
   * Source-world receipts may survive retirement of the originating generation. Reclassify the exact descriptor
   * and compare only its observation. Unlike rebasing, this does not carry forward a mutable push capability.
   */
  validateObservedValue(scope?: ComputationReadValidationScope): ComputationReadValidation {
    const sequence = this.authority.currentEventSequence;
    const currentness = this.authority.currentnessForRead(this.descriptor);
    if (currentness.mode === SemanticRuntimeProjectInputCurrentnessMode.PushObserved
      && this.currentnessAuthority.mode === SemanticRuntimeProjectInputCurrentnessMode.PushObserved
      && this.authority.mayHaveChanged(this.descriptor, this.observedEventSequence)) return this.revoked();
    const result = this.compareValue(currentness, scope);
    return this.authority.currentEventSequence !== sequence && this.authority.mayHaveChanged(this.descriptor, sequence)
      ? this.revoked()
      : result;
  }

  private revoked(): ComputationReadValidation {
    return {
      isCurrent: false, currentRevision: `event:${this.authority.currentEventSequence}`, changedFacets: [this.kind],
    };
  }

  /** Only a negative shortcut for reusing a completed operation. Try one notified
   * value before the whole proof. A notification alone cannot decide a miss,
   * and even identical text must still pass every ordinary check. */
  static changedNotifiedText(reads: readonly SemanticRuntimeProjectInputRead[]): boolean {
    for (const read of reads) {
      if (read.kind === SemanticRuntimeProjectInputReadKind.FileContent
        && read.observedEventSequence !== read.authority.currentEventSequence
        && read.authority.mayHaveChanged(read.descriptor, read.observedEventSequence)) {
        const sequence = read.authority.currentEventSequence;
        if (!read.validateObservedValue().isCurrent) return true;
        // The extra pull precedes receipt.validate(). Preserve its fence even
        // if a reentrant notification leaves identical bytes at another input.
        return sequence !== read.authority.currentEventSequence
          && reads.some(other => read.authority.mayHaveChanged(other.descriptor, sequence));
      }
    }
    return false;
  }

  /** @internal Validate a sealed receipt in order. Only adjacent
   * existence or realpath pulls can share a physical observation. The caller
   * retains the enclosing event fence and every distinct read key. */
  static validateOrdered(
    reads: readonly SemanticRuntimeProjectInputRead[],
    changed: (read: SemanticRuntimeProjectInputRead, facets: readonly string[]) => void,
    use: 'answer' | 'source-world' = 'answer',
  ): void {
    const scope = new ComputationReadValidationScope();
    for (let i = 0; i < reads.length;) {
      // Discovery already has directory listings for the ordinary file
      // checks. Do not ask for a second listing for file alternatives.
      const first = reads[i]!;
      const run = use === 'source-world' && first.kind !== SemanticRuntimeProjectInputReadKind.DirectoryExistence
        ? null : first.sampleRun(scope, offset => reads[i + offset], true);
      if (run?.answers != null) {
        for (const found of run.answers) {
          const item = reads[i++]!;
          if (item.value !== found) {
            contradicted.add(item);
            changed(item, [item.kind]);
          }
        }
      } else {
        // Even if a host declines, scan each run only once.
        const end = i + (run?.reads.length ?? 1);
        while (i < end) {
          const item = reads[i++]!;
          const validation = item.validateObservedValue(scope);
          if (!validation.isCurrent) changed(item, validation.changedFacets);
        }
      }
    }
  }

  private adjacentSample(scope: ComputationReadValidationScope): boolean | string | undefined {
    if (this.kind !== SemanticRuntimeProjectInputReadKind.FileExistence
      && this.kind !== SemanticRuntimeProjectInputReadKind.DirectoryExistence
      && this.kind !== SemanticRuntimeProjectInputReadKind.Realpath) return undefined;
    if (!this.authority.currentValidationView(scope)) return undefined;
    const sequence = scope.sequenceFor(this, SemanticRuntimeProjectInputRead.prototype);
    if (!sequence) return undefined;
    const { token, index } = sequence;
    const previous = samples.get(token);
    if (previous?.reads[index - previous.start] === this) return previous.answers?.[index - previous.start];
    const run = this.sampleRun(scope, offset => {
      const read = sequence.following(offset);
      return read instanceof SemanticRuntimeProjectInputRead
        && read.currentnessWitness === this.currentnessWitness
        && !recaptures.get(scope)?.sampled.has(read) ? read : undefined;
    }, false);
    if (!run) return undefined;
    samples.set(token, { start: index, ...run });
    return run.answers?.[0];
  }

  private sampleRun(
    scope: ComputationReadValidationScope,
    following: (offset: number) => SemanticRuntimeProjectInputRead | undefined,
    receipt: boolean,
  ) {
    const kind = this.descriptor.kind;
    const file = kind === SemanticRuntimeProjectInputReadKind.FileExistence;
    const folder = kind === SemanticRuntimeProjectInputReadKind.DirectoryExistence;
    if ((!file && !folder && kind !== SemanticRuntimeProjectInputReadKind.Realpath)
      || this.currentnessAuthority.mode !== SemanticRuntimeProjectInputCurrentnessMode.PullValidated) return null;
    const view = this.authority.currentValidationView(scope);
    if (!view || (file ? !view.sampleSiblingExistence
      : folder ? !view.sampleDirectoryExistence : !view.sampleSiblingRealpath)) return null;
    const first = descriptorPath(this.descriptor);
    const directory = path.dirname(first);
    const paths = [first];
    // Keep cancellation responsive even when every lookup must fall back
    // to the scalar host after the last checkpoint of this run.
    const reads: SemanticRuntimeProjectInputRead[] = [this];
    for (let index = 1; index < 128; index++) {
      const read = following(index);
      if (!read || read.kind !== kind || read.authority !== this.authority
        || read.currentnessAuthority.mode !== SemanticRuntimeProjectInputCurrentnessMode.PullValidated
        || (!folder && path.dirname(descriptorPath(read.descriptor)) !== directory)) break;
      paths.push(descriptorPath(read.descriptor));
      reads.push(read);
    }
    // Small groups seldom repay a typed listing, especially on Windows.
    if (paths.length < 10) return { reads, answers: null };
    let checked = 0;
    const check = (index: number) => {
      if (index !== checked || index >= paths.length) throw new Error('Out-of-order project-input observation.');
      checked++;
      if (!receipt) return this.currentnessWitness.isCurrent();
      const read = reads[index]!;
      const current = this.authority.currentnessForRead(read.descriptor);
      return current.mode === SemanticRuntimeProjectInputCurrentnessMode.PullValidated;
    };
    const sample = () => file
      ? view.sampleSiblingExistence!(directory, paths, check)
      : folder ? view.sampleDirectoryExistence!(paths, check)
      : view.sampleSiblingRealpath!(directory, paths, check);
    const answers = receipt ? sample() : scope.sampleTogether(reads, sample);
    if (answers == null ? checked !== 0 : answers.length !== paths.length || checked !== paths.length) {
      throw new Error('Incomplete project-input observation.');
    }
    return { reads, answers };
  }

  /** Once the caller has checked its required witness, pull only mutable defaults or changes of evidence. */
  private currentValue(
    currentness: SemanticRuntimeProjectInputReadCurrentness,
    scope?: ComputationReadValidationScope,
  ): ProjectInputReadValue {
    return currentness.mode !== SemanticRuntimeProjectInputCurrentnessMode.PullValidated
      && sameProjectInputReadCurrentness(this.currentnessAuthority, currentness)
      ? this.value
      : freezeProjectInputReadValue(this.readCurrent(scope));
  }

  private compareValue(
    currentness: SemanticRuntimeProjectInputReadCurrentness,
    scope?: ComputationReadValidationScope,
  ): ComputationReadValidation {
    return this.compareCurrent(this.currentValue(currentness, scope));
  }

  private compareCurrent(current: ProjectInputReadValue): ComputationReadValidation {
    const isCurrent = sameProjectInputReadValue(this.value, current);
    if (!isCurrent) contradicted.add(this);
    return {
      isCurrent,
      currentRevision: isCurrent ? this.observedRevision : projectInputValueRevision(current),
      changedFacets: isCurrent ? [] : [this.kind],
    };
  }

  tryRebaseCurrent(): SemanticRuntimeProjectInputRead | null {
    return this.validate().isCurrent ? this : null;
  }

  /**
   * @internal A retained checker can contribute the old sample after an exact
   * rebase. Keep the current, actually borrowed observation in that one case.
   * This selects evidence; it never replaces live validation.
   */
  canReplaceSupersededObservation(next: SemanticRuntimeProjectInputRead): boolean {
    return this !== next
      && this.authority === next.authority
      && this.capturedOwner != null && this.capturedOwner === next.capturedOwner
      && inputProbes.get(this.currentnessWitness)?.borrowed.has(this) === true
      && this.currentnessWitness.isCurrent() && !next.currentnessWitness.isCurrent()
      && this.readKey === next.readKey && this.observedRevision === next.observedRevision
      && descriptorPath(this.descriptor) === descriptorPath(next.descriptor)
      && sameProjectInputReadDescriptor(this.descriptor, next.descriptor)
      && sameProjectInputReadValue(this.value, next.value)
      && !this.authority.mayHaveChanged(next.descriptor, next.observedEventSequence)
      && this.sameObservationOwner(next);
  }

  private sameObservationOwner(next: SemanticRuntimeProjectInputRead): boolean {
    const current = this.currentnessAuthority;
    const previous = next.currentnessAuthority;
    if (current.mode === SemanticRuntimeProjectInputCurrentnessMode.PullValidated) {
      return previous.mode === SemanticRuntimeProjectInputCurrentnessMode.PullValidated;
    }
    // Ordinary file-value events need not affect existence. They *do*
    // prevent us from assuming an editor's old and new grants are one.
    return this.descriptor.kind === SemanticRuntimeProjectInputReadKind.FileExistence && this.value === true
      && current.mode === SemanticRuntimeProjectInputCurrentnessMode.PushObserved
      && previous.mode === SemanticRuntimeProjectInputCurrentnessMode.PushObserved
      && current === previous && existenceGrants.get(current) === true
      && !this.authority.mayHaveChanged(projectInputFileDescriptor(
        SemanticRuntimeProjectInputReadKind.FileContent, this.descriptor.fileName,
      ), next.observedEventSequence);
  }

  /** Re-capture this exact input under a specific current project generation. */
  tryRebaseForGeneration(
    currentnessWitness: GenerationCurrentnessWitness,
    eventSequence: number,
    currentnessAuthority: SemanticRuntimeProjectInputReadCurrentness,
  ): SemanticRuntimeProjectInputRead | null {
    if (!this.canAttemptRebaseForGeneration(currentnessAuthority)) {
      return null;
    }
    const currentValue = this.currentValue(currentnessAuthority);
    return sameProjectInputReadValue(this.value, currentValue)
      ? new SemanticRuntimeProjectInputRead(
          this.authority,
          this.descriptor,
          this.readKey,
          this.readCurrent,
          currentValue,
          currentnessAuthority,
          currentnessWitness,
          eventSequence,
          this.capturedOwner,
        )
      : null;
  }

  /**
   * Whether this exact read provenance permits attempting a move into a later input generation.
   *
   * A relevant event revokes a PushObserved capability even when the bytes are unchanged. In particular, a clean
   * editor close can switch the read to pull-validated disk. Rebasing the scope alone would leave the committed
   * computation's immutable read closure with the revoked push witness when the editor reopens. Require fresh
   * materialization for mutable targets. An explicit immutable snapshot still recaptures by identity and value.
   */
  canAttemptRebaseForGeneration(currentnessAuthority: SemanticRuntimeProjectInputReadCurrentness): boolean {
    return !(
      this.currentnessAuthority.mode === SemanticRuntimeProjectInputCurrentnessMode.PushObserved
      && currentnessAuthority.mode !== SemanticRuntimeProjectInputCurrentnessMode.SessionSnapshot
      && this.authority.mayHaveChanged(this.descriptor, this.observedEventSequence)
    );
  }

  /** Owning authority, exposed only for generation-coherence assertions. */
  belongsTo(authority: SemanticRuntimeProjectInputAuthority): boolean {
    return this.authority === authority;
  }
}

/** Keep presentation order but never equate distinct keys that collate together, e.g. combining accents. */
function compareReceiptReadKeys(left: string, right: string): number {
  if (left === right) return 0;
  return left.localeCompare(right) || (left < right ? -1 : 1);
}

/** Source-world and analysis receipts share an exact lookup without retaining a second membership index. */
export function orderedReceiptReads(reads: Iterable<SemanticRuntimeProjectInputRead>): SemanticRuntimeProjectInputRead[] {
  return [...reads].sort((left, right) => compareReceiptReadKeys(left.readKey, right.readKey));
}

export function hasReceiptRead(reads: readonly SemanticRuntimeProjectInputRead[], readKey: string): boolean {
  let first = 0;
  let end = reads.length;
  while (first < end) {
    const middle = first + Math.floor((end - first) / 2);
    const order = compareReceiptReadKeys(reads[middle]!.readKey, readKey);
    if (order === 0) return true;
    if (order < 0) first = middle + 1;
    else end = middle;
  }
  return false;
}

/** Stable consumer host whose captured generation may advance only after exact-read validation. */
class RebasableSemanticRuntimeProjectInputHost implements SemanticRuntimeProjectInputHost {
  constructor(private current: SemanticRuntimeProjectInputHost) {}

  rebase(current: SemanticRuntimeProjectInputHost): void {
    this.current = current;
  }

  readFile(fileName: string): string | undefined {
    return this.current.readFile(fileName);
  }

  fileExists(fileName: string): boolean {
    return this.current.fileExists(fileName);
  }

  readDirectory(directoryName: string): readonly string[] {
    return this.current.readDirectory(directoryName);
  }

  directoryExists(directoryName: string): boolean {
    return this.current.directoryExists(directoryName);
  }

  realpath(fileName: string): string {
    return this.current.realpath(fileName);
  }

  matchFiles(
    rootDir: string,
    extensions?: readonly string[],
    excludes?: readonly string[],
    includes?: readonly string[],
    depth?: number,
  ): readonly string[] {
    return this.current.matchFiles(rootDir, extensions, excludes, includes, depth);
  }
}

const textRevisionPrefix = 'value:';

type InputReadLifetime = 'generation' | 'operation';

/** Exact host reads made by one consumer while sharing one input generation's immutable values. */
export class SemanticRuntimeInputReadScope {
  private readonly readsByKey = new Map<string, SemanticRuntimeProjectInputRead>();
  private readonly rebasableHost: RebasableSemanticRuntimeProjectInputHost;
  readonly host: SemanticRuntimeProjectInputHost;

  constructor(
    private generation: SemanticRuntimeInputGeneration,
    readonly key: string,
    private readonly lifetime: InputReadLifetime = 'generation',
  ) {
    this.rebasableHost = new RebasableSemanticRuntimeProjectInputHost(
      generation.observedHost((read) => this.observe(read), lifetime),
    );
    this.host = this.rebasableHost;
  }

  readRegisteredInputs(): readonly SemanticRuntimeProjectInputRead[] {
    return [...this.readsByKey.values()].sort((left, right) => left.readKey.localeCompare(right.readKey));
  }

  /** Keep the compiler's ordinary host read (including currentness checks and
   * scope registration), then use the content identity it just observed. */
  readFileWithRevision(fileName: string): { readonly text: string; readonly revision: string } | undefined {
    const text = this.host.readFile(fileName);
    if (text === undefined) return undefined;
    const key = semanticRuntimeProjectInputFileReadKey(SemanticRuntimeProjectInputReadKind.FileContent, fileName);
    const read = this.readsByKey.get(key);
    if (read == null || read.value !== text) {
      throw new Error(`The captured host returned text without the corresponding file read for '${fileName}'.`);
    }
    return { text, revision: read.observedRevision };
  }

  /** SHA-256 (base64url) of the effective source text. Preserve the same
   * observed read, including overlays, without hashing the source again. */
  readFileContentDigest(fileName: string): string | undefined {
    return this.readFileWithRevision(fileName)?.revision.slice(textRevisionPrefix.length);
  }

  observe(read: SemanticRuntimeProjectInputRead): void {
    const existing = this.readsByKey.get(read.readKey);
    if (existing != null && existing.observedRevision !== read.observedRevision) {
      throw new Error(
        `Project-input read scope ${this.key} observed conflicting revisions for ${read.readKey}: `
        + `${existing.observedRevision} and ${read.observedRevision}.`,
      );
    }
    this.readsByKey.set(read.readKey, read);
  }

  /**
   * Rebind this consumer's stable host to an equivalent current generation after every exact read still matches.
   *
   * This advances an independently admitted semantic computation; it never makes the previous project generation
   * current again.
   */
  tryRebaseCurrent(generation: SemanticRuntimeInputGeneration): boolean {
    if (this.lifetime === 'operation') return false;
    if (generation === this.generation) {
      inputProbes.get(generation.currentnessWitness)?.reject();
      const validationScope = new ComputationReadValidationScope();
      return generation.validate(validationScope).isCurrent
        && this.readRegisteredInputs().every((read) => validationScope.validate(read).isCurrent);
    }
    const validationScope = new ComputationReadValidationScope();
    return this.tryRebaseCurrentInScope(generation, validationScope);
  }

  /** Rebase under an enclosing synchronous proof so shared target reads validate once. */
  tryRebaseCurrentInScope(
    generation: SemanticRuntimeInputGeneration,
    validationScope: ComputationReadValidationScope,
  ): boolean {
    if (this.lifetime === 'operation') return false;
    inputProbes.get(generation.currentnessWitness)?.reject();
    generation.requireCompatibleReadScopeOwner(this.generation);
    this.generation.requireReadScopeInactive(this);
    generation.requireCurrent();
    if (!generation.validate(validationScope).isCurrent) {
      return false;
    }
    const pending = recaptures.get(validationScope);
    const sampled = pending?.target === generation ? [] as SemanticRuntimeProjectInputRead[] : undefined;
    const rebasedReads: SemanticRuntimeProjectInputRead[] = [];
    for (const read of this.readRegisteredInputs()) {
      // Already captured leaves are not new observations. Neither a
      // matching path nor a matching revision is sufficient for sharing.
      const absent = sampled && !generation.hasCapturedRead(read.readKey);
      const rebased = generation.tryRebaseRead(read);
      if (rebased == null) {
        return false;
      }
      if (sampled && absent && rebased.currentnessAuthority.mode === SemanticRuntimeProjectInputCurrentnessMode.PullValidated) {
        sampled.push(rebased);
      }
      rebasedReads.push(rebased);
    }
    generation.requireCurrent();
    this.readsByKey.clear();
    for (const read of rebasedReads) {
      this.readsByKey.set(read.readKey, read);
    }
    this.generation = generation;
    this.rebasableHost.rebase(generation.observedHost((read) => this.observe(read)));
    // A later host pull can re-enter validation while a batch is still
    // being assembled. Only a completed rebase can offer observations.
    if (sampled && pending && pending === recaptures.get(validationScope)) {
      for (const read of sampled) pending.sampled.add(read);
    }
    return true;
  }

  belongsTo(generation: SemanticRuntimeInputGeneration, lifetime?: InputReadLifetime): boolean {
    return this.generation === generation && (lifetime == null || this.lifetime === lifetime);
  }
}

/** Project-owned exact-read scope retained for source compatibility with existing materializers. */
export class SemanticRuntimeProjectInputReadScope extends SemanticRuntimeInputReadScope {}

/** @internal Transfer every borrowed observation to an answer that will still validate it. */
export interface ExistingProjectInputProbe {
  requireCoveredBy(reads: readonly SemanticRuntimeProjectInputRead[]): void;
}

// Only synchronous, internal materialization participates. A nested ordinary
// acquisition takes precedence: detaching the probe also prevents its handoff.
const inputProbes = new WeakMap<GenerationCurrentnessWitness, ExistingInputBarrier>();

class ExistingInputBarrier implements ExistingProjectInputProbe {
  readonly borrowed = new Set<SemanticRuntimeProjectInputRead>();
  private miss: Error | undefined;
  private transferred = false;

  constructor(private readonly generation: SemanticRuntimeProjectInputGeneration) {}

  reject(): never {
    // A materializer might catch a failed host lookup. Poison the whole probe,
    // even if the absence of that observation never appears in its receipt.
    this.miss ??= new Error('Project input requires ordinary acquisition.');
    throw this.miss;
  }

  requireCoveredBy(reads: readonly SemanticRuntimeProjectInputRead[]): void {
    if (this.transferred) throw new Error('Existing project inputs have already been handed off.');
    // Key/revision equality alone cannot substitute a foreign witness. A
    // successful transfer is about coverage, NOT the truth of any value.
    for (const read of reads) this.borrowed.delete(read);
    if (
      this.miss != null || this.borrowed.size !== 0
      || inputProbes.get(this.generation.currentnessWitness) !== this || !this.generation.isCurrent()
    ) this.reject();
    inputProbes.delete(this.generation.currentnessWitness);
    this.transferred = true;
  }

  run<T>(read: (probe: ExistingProjectInputProbe) => T): { readonly value: T } | null {
    const witness = this.generation.currentnessWitness;
    inputProbes.set(witness, this);
    try {
      const value = read(this);
      if (value != null && typeof (value as { readonly then?: unknown }).then === 'function') {
        throw new Error('Existing project inputs cannot cross an asynchronous boundary.');
      }
      return this.transferred ? { value } : null;
    } catch (error) {
      if (!this.transferred && this.miss != null && error === this.miss) return null;
      throw error;
    } finally {
      if (inputProbes.get(witness) === this) inputProbes.delete(witness);
    }
  }
}

/** Immutable, memoized host view for one candidate project generation. */
class CapturedSemanticRuntimeProjectInputHost implements SemanticRuntimeProjectInputHost {
  constructor(
    private readonly generation: SemanticRuntimeInputGeneration,
    private readonly authority: SemanticRuntimeProjectInputAuthority,
    private readonly owner: string,
    private readonly readsByKey: Map<string, SemanticRuntimeProjectInputRead> = new Map(),
    private readonly pullValidatedReadsByKey: Map<string, SemanticRuntimeProjectInputRead> = new Map(),
    private readonly observeRead: ((read: SemanticRuntimeProjectInputRead) => void) | null = null,
    private readonly pendingFiles: string[] = [],
    private readonly operationReads: Map<string, SemanticRuntimeProjectInputRead> | null = null,
    private readonly discoveryView?: () => SemanticRuntimeProjectInputHost | undefined,
  ) {}

  withObserver(
    observeRead: (read: SemanticRuntimeProjectInputRead) => void,
    lifetime: InputReadLifetime,
    discoveryView?: () => SemanticRuntimeProjectInputHost | undefined,
  ): CapturedSemanticRuntimeProjectInputHost {
    return new CapturedSemanticRuntimeProjectInputHost(
      this.generation,
      this.authority,
      this.owner,
      this.readsByKey,
      this.pullValidatedReadsByKey,
      observeRead,
      this.pendingFiles,
      lifetime === 'operation' ? new Map() : null,
      discoveryView,
    );
  }

  readFile(fileName: string): string | undefined {
    return this.read(projectInputFileDescriptor(
      SemanticRuntimeProjectInputReadKind.FileContent,
      fileName,
    )) as string | undefined;
  }

  fileExists(fileName: string): boolean {
    return this.read(projectInputFileDescriptor(
      SemanticRuntimeProjectInputReadKind.FileExistence,
      fileName,
    )) as boolean;
  }

  readDirectory(directoryName: string): readonly string[] {
    return this.read(projectInputDirectoryDescriptor(
      SemanticRuntimeProjectInputReadKind.DirectoryEntries,
      directoryName,
    )) as readonly string[];
  }

  directoryExists(directoryName: string): boolean {
    return this.read(projectInputDirectoryDescriptor(
      SemanticRuntimeProjectInputReadKind.DirectoryExistence,
      directoryName,
    )) as boolean;
  }

  realpath(fileName: string): string {
    return this.read(projectInputFileDescriptor(
      SemanticRuntimeProjectInputReadKind.Realpath,
      fileName,
    )) as string;
  }

  matchFiles(
    rootDir: string,
    extensions: readonly string[] = [],
    excludes: readonly string[] = [],
    includes: readonly string[] = [],
    depth?: number,
  ): readonly string[] {
    return this.read(projectInputMatchedFilesDescriptor(
      rootDir,
      extensions,
      excludes,
      includes,
      depth,
    )) as readonly string[];
  }

  readAll(): readonly SemanticRuntimeProjectInputRead[] {
    return [...this.readsByKey.values()].sort((left, right) => left.readKey.localeCompare(right.readKey));
  }

  hasRead(readKey: string): boolean {
    return this.readsByKey.has(readKey) || this.pendingFiles.includes(readKey);
  }

  owns(read: SemanticRuntimeProjectInputRead): boolean {
    return this.readsByKey.get(read.readKey) === read;
  }

  /** A rejected answer suggests where to start, never which values to trust.
   * Pull this host's own observation afresh. A match proves nothing else. */
  hasChangedPull(keys: readonly string[]): boolean {
    for (const key of keys) {
      const read = this.pullValidatedReadsByKey.get(key);
      if (read) return !read.validate().isCurrent;
    }
    return false;
  }

  validatePullValidatedInScope(validationScope: ComputationReadValidationScope): readonly ComputationReadValidation[] {
    return validationScope.validateAll([...this.pullValidatedReadsByKey.values()]
      .sort((left, right) => left.readKey.localeCompare(right.readKey)));
  }

  /** Reuse one generation-owned host sample across every consumer scope rebasing the same logical read. */
  tryRebaseRead(read: SemanticRuntimeProjectInputRead): SemanticRuntimeProjectInputRead | null {
    inputProbes.get(this.generation.currentnessWitness)?.reject();
    // A linked dependency can be outside every authored root. A callback during
    // the first sample must be able to invalidate this consumer before publication.
    if (read.kind !== SemanticRuntimeProjectInputReadKind.FileContent || this.readsByKey.has(read.readKey)) {
      return this.rebaseRead(read);
    }
    this.pendingFiles.push(read.readKey);
    try {
      return this.rebaseRead(read);
    } finally {
      this.pendingFiles.pop();
    }
  }

  private rebaseRead(read: SemanticRuntimeProjectInputRead): SemanticRuntimeProjectInputRead | null {
    this.generation.requireCurrent();
    if (!read.belongsTo(this.authority)) {
      throw new Error(`Project-input read ${read.readKey} belongs to another input authority.`);
    }
    let current = this.readsByKey.get(read.readKey);
    if (current != null && !sameProjectInputReadDescriptor(current.descriptor, read.descriptor)) {
      throw new Error(`Project-input read key collision for ${read.readKey}.`);
    }
    const currentnessAuthority = current?.currentnessAuthority
      ?? this.authority.currentnessForRead(read.descriptor);
    this.generation.requireCurrent();
    if (!read.canAttemptRebaseForGeneration(currentnessAuthority)) {
      return null;
    }
    if (current == null) {
      const rebased = read.tryRebaseForGeneration(
        this.generation.currentnessWitness,
        this.authority.currentEventSequence,
        currentnessAuthority,
      );
      this.generation.requireCurrent();
      if (rebased == null) {
        return null;
      }
      current = rebased;
      this.registerRead(current);
    }
    this.generation.observeScopedRead(current);
    this.observeRead?.(current);
    return current.kind === read.kind && sameProjectInputReadValue(current.value, read.value)
      ? current
      : null;
  }

  private read(
    descriptor: SemanticRuntimeProjectInputReadDescriptor,
  ): ProjectInputReadValue {
    this.generation.requireCurrent();
    const readKey = projectInputReadKey(descriptor);
    // Borrow captured generation facts (including manifests), but keep any
    // extra review probes out of subsequent project-wide pull validation.
    let read = this.operationReads?.get(readKey) ?? this.readsByKey.get(readKey);
    if (read == null) {
      inputProbes.get(this.generation.currentnessWitness)?.reject();
      // Rebased reads retain this callback. Capture the long-lived authority and immutable descriptor, never this
      // generation-owned host or caller-owned match arrays.
      const readCurrent = projectInputValueReader(this.authority, descriptor);
      const file = descriptor.kind === SemanticRuntimeProjectInputReadKind.FileContent;
      if (file) this.pendingFiles.push(readKey);
      try {
        // Timestamp the observation before either callback. A concurrent file-value
        // notification does not retire the workspace lane, but must revoke this read.
        const sequence = this.authority.currentEventSequence;
        const currentnessAuthority = this.authority.currentnessForRead(descriptor);
        // Only the first observation may use this walk's directory facts.
        // Its retained reader still uses the live authority on every proof.
        const view = this.discoveryView != null && currentnessAuthority.mode === SemanticRuntimeProjectInputCurrentnessMode.PullValidated
          ? this.discoveryView()
          : undefined;
        const value = freezeProjectInputReadValue(view ? readProjectInputValue(view, descriptor) : readCurrent());
        read = new SemanticRuntimeProjectInputRead(
          this.authority,
          descriptor,
          readKey,
          readCurrent,
          value,
          currentnessAuthority,
          this.generation.currentnessWitness,
          sequence,
          this.operationReads == null ? this.owner : undefined,
        );
        if (this.operationReads == null) this.registerRead(read);
        else this.operationReads.set(readKey, read);
      } finally {
        if (file) this.pendingFiles.pop();
      }
    } else if (descriptorPath(descriptor) !== descriptorPath(read.descriptor)) {
      // Event keys can fold case. An alternate spelling still needs ordinary admission.
      inputProbes.get(this.generation.currentnessWitness)?.reject();
    }
    this.generation.observeScopedRead(read);
    this.observeRead?.(read);
    return read.value;
  }

  private registerRead(read: SemanticRuntimeProjectInputRead): void {
    this.readsByKey.set(read.readKey, read);
    if (read.currentnessAuthority.mode === SemanticRuntimeProjectInputCurrentnessMode.PullValidated) {
      this.pullValidatedReadsByKey.set(read.readKey, read);
    } else {
      this.pullValidatedReadsByKey.delete(read.readKey);
    }
  }
}

/** Shared implementation for project and pre-project workspace input generations. */
abstract class SemanticRuntimeInputGeneration implements GenerationAuthority {
  readonly revision: string;
  readonly currentnessGuardKey: string;
  readonly host: SemanticRuntimeProjectInputHost;
  private readonly capturedHost: CapturedSemanticRuntimeProjectInputHost;
  private readonly activeReadScopes: SemanticRuntimeInputReadScope[] = [];

  protected constructor(
    protected readonly authority: SemanticRuntimeProjectInputAuthority,
    private readonly inputLaneKey: string,
    readonly rootDir: string,
    readonly eventSequence: number,
    readonly ordinal: number,
    readonly currentnessWitness: GenerationCurrentnessWitness,
    revisionPrefix: string,
  ) {
    this.revision = `${revisionPrefix}@${eventSequence}.${ordinal}`;
    this.currentnessGuardKey = `semantic-runtime-input-generation:${inputLaneKey}`;
    this.capturedHost = new CapturedSemanticRuntimeProjectInputHost(this, authority, JSON.stringify([inputLaneKey, rootDir]));
    this.host = this.capturedHost;
  }

  protected abstract currentAuthorityRevision(): string;

  isCurrent(): boolean {
    return this.currentnessWitness.isCurrent();
  }

  requireCurrent(): void {
    requireGenerationCurrentness(this.currentnessWitness);
  }

  validate(validationScope: ComputationReadValidationScope = new ComputationReadValidationScope()): ComputationReadValidation {
    if (!this.isCurrent()) {
      return {
        isCurrent: false,
        currentRevision: this.currentAuthorityRevision(),
        changedFacets: ['generation'],
      };
    }
    // The event witness above proves every PushObserved read, and an explicit snapshot identity proves every
    // SessionSnapshot read. Only the compact default PullValidated subset performs live host I/O here.
    const invalidReads = this.capturedHost.validatePullValidatedInScope(validationScope)
      .filter((validation) => !validation.isCurrent);
    // Pull callbacks may synchronously publish an input event after an earlier read validated. Recheck the broad
    // generation witness after every callback has returned so capture() cannot hand out an already-revoked generation.
    const generationCurrent = this.isCurrent();
    const changedFacets = new Set(invalidReads.flatMap((validation) => validation.changedFacets));
    if (!generationCurrent) {
      changedFacets.add('generation');
    }
    return {
      isCurrent: generationCurrent && invalidReads.length === 0,
      currentRevision: !generationCurrent
        ? this.currentAuthorityRevision()
        : invalidReads.length === 0 ? this.revision : `${this.revision}:inputs-changed`,
      changedFacets: [...changedFacets],
    };
  }

  readRegisteredInputs(): readonly SemanticRuntimeProjectInputRead[] {
    return this.capturedHost.readAll();
  }

  /** @internal Negative shortcut for a new capture, not a validation result. */
  hasChangedPull(keys: readonly string[]): boolean {
    return this.capturedHost.hasChangedPull(keys);
  }

  hasCapturedRead(readKey: string): boolean {
    return this.capturedHost.hasRead(readKey);
  }

  /** Validate the captured values by exact read relevance, independently from computation-generation retirement. */
  validateRegisteredInputValues(): ComputationReadValidation {
    const reads = this.readRegisteredInputs();
    const eventSequence = this.authority.currentEventSequence;
    const scope = new ComputationReadValidationScope();
    const invalidReads = reads
      .map((read) => read.validateObservedValue(scope))
      .filter((validation) => !validation.isCurrent);
    const reentrantChangedFacets = this.authority.currentEventSequence === eventSequence
      ? []
      : reads
        .filter((read) => this.authority.mayHaveChanged(read.descriptor, eventSequence))
        .map((read) => read.kind);
    const changedFacets = [...new Set([
      ...invalidReads.flatMap((validation) => validation.changedFacets),
      ...reentrantChangedFacets,
    ])];
    return {
      isCurrent: changedFacets.length === 0,
      currentRevision: changedFacets.length === 0 ? this.revision : `${this.revision}:inputs-changed`,
      changedFacets,
    };
  }

  /** Create a consumer-local exact-read manifest over the generation's shared immutable host values. */
  protected createInputReadScope(key: string): SemanticRuntimeInputReadScope {
    this.requireCurrent();
    return new SemanticRuntimeInputReadScope(this, key);
  }

  /** @internal Capture the walk's ordinary exact descriptors without giving
   * other reads (even reentrant readers) access to its directory evidence. */
  readDiscovery<T>(
    scope: SemanticRuntimeInputReadScope,
    walk: (host: SemanticRuntimeProjectInputHost) => T,
  ): T {
    this.requireCurrent();
    if (!scope.belongsTo(this, 'generation')) {
      throw new Error('Discovery requires a retained scope of this generation.');
    }
    const sequence = this.authority.currentEventSequence;
    let view = this.authority.host.createDiscoveryView?.();
    if (!view) return walk(scope.host);
    try {
      return walk(this.capturedHost.withObserver(
        read => scope.observe(read),
        'generation',
        () => this.authority.currentEventSequence === sequence ? view : undefined,
      ));
    } finally {
      view = undefined;
    }
  }

  /** Captured host view for one consumer-local read scope. */
  observedHost(
    observeRead: (read: SemanticRuntimeProjectInputRead) => void,
    lifetime: InputReadLifetime = 'generation',
  ): SemanticRuntimeProjectInputHost {
    this.requireCurrent();
    return this.capturedHost.withObserver(observeRead, lifetime);
  }

  /** Capture one retained read through this generation's shared immutable host table. */
  tryRebaseRead(read: SemanticRuntimeProjectInputRead): SemanticRuntimeProjectInputRead | null {
    return this.capturedHost.tryRebaseRead(read);
  }

  /** Rebase this domain's computation reads through the current event generation; delegate every other domain. */
  rebaseComputationRead(read: ComputationRead): SemanticRuntimeProjectInputRead | null | undefined {
    return read instanceof SemanticRuntimeProjectInputRead
      ? this.tryRebaseRead(read)
      : undefined;
  }

  /** Refuse read-scope rebasing across logical lanes or independent input authorities. */
  requireCompatibleReadScopeOwner(previous: SemanticRuntimeInputGeneration): void {
    if (
      this.authority !== previous.authority
      || this.inputLaneKey !== previous.inputLaneKey
      || this.rootDir !== previous.rootDir
    ) {
      throw new Error(
        `Project-input read scope cannot rebase ${previous.revision} to unrelated generation ${this.revision}.`,
      );
    }
  }

  /** A consumer scope cannot change generations while participating in a synchronous owner scope. */
  requireReadScopeInactive(scope: SemanticRuntimeInputReadScope): void {
    if (this.activeReadScopes.includes(scope)) {
      throw new Error(`Project-input read scope ${scope.key} cannot rebase while it is active.`);
    }
  }

  /** Do not fan unproven observations out to an enclosing consumer. */
  protected hasActiveReadScope(): boolean {
    return this.activeReadScopes.length !== 0;
  }

  /** Capture every host read made synchronously by one enclosing analysis owner. */
  withReadScope<TValue>(scope: SemanticRuntimeInputReadScope, read: () => TValue): TValue {
    this.requireCurrent();
    if (!scope.belongsTo(this)) {
      throw new Error(`Project-input read scope ${scope.key} belongs to another generation.`);
    }
    this.activeReadScopes.push(scope);
    let active: SemanticRuntimeInputReadScope | undefined;
    let value: TValue;
    try {
      value = read();
      if (value != null && typeof (value as { readonly then?: unknown }).then === 'function') {
        throw new Error(`Project-input read scope ${scope.key} cannot cross an asynchronous boundary.`);
      }
    } finally {
      active = this.activeReadScopes.pop();
    }
    if (active !== scope) throw new Error(`Project-input read scope ${scope.key} closed out of order.`);
    return value;
  }

  /** Internal host callback that fans one memoized read into every active owner scope. */
  observeScopedRead(read: SemanticRuntimeProjectInputRead): void {
    const probe = inputProbes.get(this.currentnessWitness);
    if (probe != null) {
      // Include checker/overlay hits reported without a captured host call;
      // exclude pending, operation-only and other generations' observations.
      if (!this.capturedHost.owns(read)) probe.reject();
      probe.borrowed.add(read);
    }
    for (const scope of this.activeReadScopes) {
      scope.observe(read);
    }
  }
}

/** One current immutable source/config host generation for a booted project. */
export class SemanticRuntimeProjectInputGeneration extends SemanticRuntimeInputGeneration {
  constructor(
    authority: SemanticRuntimeProjectInputAuthority,
    readonly projectKey: string,
    rootDir: string,
    eventSequence: number,
    ordinal: number,
    currentnessWitness: GenerationCurrentnessWitness,
  ) {
    super(
      authority,
      `project:${projectKey}`,
      rootDir,
      eventSequence,
      ordinal,
      currentnessWitness,
      projectKey,
    );
  }

  /** Operation-only reads must travel in the answer receipt. They cannot be
   * rebased into reusable project inputs or used in lieu of live selection. */
  createReadScope(key: string, lifetime: InputReadLifetime = 'generation'): SemanticRuntimeProjectInputReadScope {
    this.requireCurrent();
    return new SemanticRuntimeProjectInputReadScope(this, key, lifetime);
  }

  protected currentAuthorityRevision(): string {
    return this.authority.currentRevision(this.projectKey);
  }

  /**
   * @internal Try synchronous, effect-free materialization without growing this
   * generation. Return null on a miss before handoff. The caller must transfer
   * to the answer receipt before its ordinary live proof and before any effects;
   * neither success here nor the generation witness proves input values.
   */
  tryReadExisting<T>(read: (probe: ExistingProjectInputProbe) => T): { readonly value: T } | null {
    if (inputProbes.delete(this.currentnessWitness) || this.hasActiveReadScope()
      || this.authority.admittedProject(this) !== this) return null;
    return new ExistingInputBarrier(this).run(read);
  }
}

/** One current immutable workspace-discovery generation before project keys exist. */
export class SemanticRuntimeWorkspaceInputGeneration extends SemanticRuntimeInputGeneration {
  constructor(
    authority: SemanticRuntimeProjectInputAuthority,
    readonly workspaceInputKey: string,
    rootDir: string,
    eventSequence: number,
    ordinal: number,
    currentnessWitness: GenerationCurrentnessWitness,
  ) {
    super(
      authority,
      `workspace:${workspaceInputKey}`,
      rootDir,
      eventSequence,
      ordinal,
      currentnessWitness,
      `workspace:${workspaceInputKey}`,
    );
  }

  createReadScope(key: string): SemanticRuntimeInputReadScope {
    return this.createInputReadScope(key);
  }

  protected currentAuthorityRevision(): string {
    return this.authority.currentWorkspaceRevision(this.workspaceInputKey);
  }
}

interface InputGenerationSlot<T extends SemanticRuntimeInputGeneration> {
  readonly generation: T;
  readonly clock: GenerationCurrentnessClock;
}

interface AdmittedInputs {
  readonly semanticWorkspaceKey: string;
  readonly projects: readonly SemanticRuntimeProjectInputScope[];
}

/** One host notification stream, including reads made directly on the host as well as managed admissions. */
class ProjectInputEvents {
  readonly owners = new Set<SemanticRuntimeProjectInputAuthority>();
  readonly currentness = new GenerationCurrentnessClock();
  readonly fileChanges = new Map<string, number>();
  lastBroadChange = 0;
  nextGenerationOrdinal = 1;
}

/** Runtime-owned authority for capturing coherent project source/config generations. */
export class SemanticRuntimeProjectInputAuthority {
  /** Uncaptured host used for workspace topology before project generations exist. */
  readonly host: SemanticRuntimeProjectInputHost;
  private readonly validationViews = new WeakMap<ComputationReadValidationScope, {
    readonly sequence: number;
    readonly view: SemanticRuntimeProjectInputHost;
  }>();
  private readonly projects = new Map<string, InputGenerationSlot<SemanticRuntimeProjectInputGeneration>>();
  private readonly workspaces = new Map<string, InputGenerationSlot<SemanticRuntimeWorkspaceInputGeneration>>();
  private events = new ProjectInputEvents();

  /**
   * Issue a host-owned grant for a single positive file-existence observation.
   * Revoke on any edit or change of ownership, including ambiguity, even if
   * bytes still match. This supplements, never replaces, ordinary events.
   */
  static fileExistenceGrant() {
    const currentness = Object.freeze({ ...PUSH_OBSERVED_CURRENTNESS });
    existenceGrants.set(currentness, true);
    return { currentness, revoke: () => { existenceGrants.set(currentness, false); } };
  }

  constructor(
    host?: SemanticRuntimeProjectInputHost,
    /** Exact-read evidence supplied by the host; every unclassified mutable read remains pull-validated. */
    readonly currentnessPolicy: SemanticRuntimeProjectInputCurrentnessPolicy | null = null,
  ) {
    // A caller-supplied policy may run code between physical observations.
    // Leave it on the scalar path unless its own host explicitly opts in.
    this.host = host ?? (currentnessPolicy == null ? nodeSemanticRuntimeProjectInputHost : new NodeSemanticRuntimeProjectInputHost());
  }

  /**
   * @internal Share host observations, never a project-key namespace. Both private and supplied hosts use
   * the same session lifetime. A broad notification revokes every owner; a drained handoff affects only us.
   */
  static forManagedSession(host?: SemanticRuntimeProjectInputAuthority) {
    const authority = new SemanticRuntimeProjectInputAuthority(host?.host, host?.currentnessPolicy);
    if (host != null) authority.events = host.events;
    return {
      authority,
      hasCapturedRead: (readKey: string) => authority.hasLocalRead(readKey),
      retain: (admitted: AdmittedInputs | null) => authority.retain(admitted),
    };
  }

  /**
   * Synchronously revoke captured generations after owner-declared changes.
   *
   * File-value events revoke projects containing the path and every consumer that sampled it as a dependency.
   * They leave unrelated projects and the workspace source-world lane current. Structural membership
   * events revoke it and conservatively affect every registered input shape. The null form remains the explicit broad
   * fallback for hosts that cannot classify an event.
   */
  advance(changes: readonly SemanticRuntimeProjectInputChange[] | null = null): number {
    const sequence = this.events.currentness.advance();
    if (changes == null || changes.some(change => change.kind === SemanticRuntimeProjectInputChangeKind.StructuralMembership)) {
      // Any older read is revoked by the broad watermark. Discard local watermarks and every capture,
      // including workspace discovery. A later admission starts with entirely new witnesses.
      this.events.lastBroadChange = sequence;
      this.events.fileChanges.clear();
      for (const owner of this.events.owners) owner.retain(null);
      return sequence;
    }
    const files = changes.map(change => {
      this.events.fileChanges.set(change.pathKey, sequence);
      return { path: change.pathKey, read: this.fileContentReadKey(change.path) };
    });
    for (const owner of this.events.owners) {
      for (const { generation, clock } of owner.projects.values()) {
        const root = projectInputPathKey(generation.rootDir);
        const prefix = root.endsWith('/') ? root : root + '/';
        if (files.some(file => file.path === root || file.path.startsWith(prefix)
          || generation.hasCapturedRead(file.read))) clock.advance();
      }
    }
    return sequence;
  }

  get currentEventSequence(): number {
    return this.events.currentness.currentOrdinal;
  }

  /** @internal Scoped to this authority, the exact proof and its event generation. */
  hostForValidation(scope: ComputationReadValidationScope): SemanticRuntimeProjectInputHost {
    if (!this.host.createValidationView) return this.host;
    const existing = this.currentValidationView(scope);
    if (existing) return existing;
    const sequence = this.currentEventSequence;
    const view = this.host.createValidationView();
    this.validationViews.set(scope, { sequence, view });
    return view;
  }

  /** @internal Never open a view early or ask a different proof to lend one. */
  currentValidationView(scope: ComputationReadValidationScope): SemanticRuntimeProjectInputHost | undefined {
    const previous = this.validationViews.get(scope);
    return previous?.sequence === this.currentEventSequence ? previous.view : undefined;
  }

  /** Number of exact file-value event watermarks not yet subsumed by a broad structural watermark. */
  readRetainedFileValueChangePathCount(): number {
    return this.events.fileChanges.size;
  }

  /** Whether an explicit event since one captured read could have changed that read's value. */
  mayHaveChanged(
    descriptor: SemanticRuntimeProjectInputReadDescriptor,
    observedEventSequence: number,
  ): boolean {
    if (this.events.lastBroadChange > observedEventSequence) {
      return true;
    }
    switch (descriptor.kind) {
      case SemanticRuntimeProjectInputReadKind.FileContent:
        return (this.events.fileChanges.get(projectInputPathKey(descriptor.fileName)) ?? 0)
          > observedEventSequence;
      case SemanticRuntimeProjectInputReadKind.FileExistence:
      case SemanticRuntimeProjectInputReadKind.Realpath:
      case SemanticRuntimeProjectInputReadKind.DirectoryEntries:
      case SemanticRuntimeProjectInputReadKind.DirectoryExistence:
      case SemanticRuntimeProjectInputReadKind.MatchedFiles:
        return false;
    }
  }

  /** Resolve and normalize the host's authority for one exact immutable read descriptor. */
  currentnessForRead(
    descriptor: SemanticRuntimeProjectInputReadDescriptor,
  ): SemanticRuntimeProjectInputReadCurrentness {
    return normalizeProjectInputReadCurrentness(
      this.currentnessPolicy?.authorityForRead(descriptor),
    );
  }

  /**
   * Canonical key for one exact source-text read without observing the host.
   *
   * Managed consumer operations use this to reuse text already consumed by a semantic answer. The key is derived by
   * the same authority that mints the read, so adapters never need to reproduce path normalization or case policy.
   */
  fileContentReadKey(fileName: string): string {
    return semanticRuntimeProjectInputFileReadKey(
      SemanticRuntimeProjectInputReadKind.FileContent,
      fileName,
    );
  }

  /** Inspect retained manifests across this host, not just its direct captures. No live reads. */
  hasCapturedFileContent(fileName: string, workspace?: AdmittedInputs): boolean {
    const key = this.fileContentReadKey(fileName);
    for (const owner of this.events.owners) {
      if (owner.hasLocalRead(key, workspace)) return true;
    }
    return false;
  }

  private hasLocalRead(key: string, workspace?: AdmittedInputs): boolean {
    if (workspace != null) {
      if (this.workspaces.get(workspace.semanticWorkspaceKey)?.generation.hasCapturedRead(key)) return true;
      return workspace.projects.some(project => {
        const generation = this.projects.get(project.projectKey)?.generation;
        return generation?.rootDir === resolveProjectInputPath(project.rootDir) && generation.hasCapturedRead(key);
      });
    }
    for (const { generation } of this.projects.values()) {
      if (generation.hasCapturedRead(key)) return true;
    }
    for (const { generation } of this.workspaces.values()) {
      if (generation.hasCapturedRead(key)) return true;
    }
    return false;
  }

  private retain(admitted: AdmittedInputs | null): void {
    const roots = admitted == null ? null : new Map(admitted.projects.map(p => [p.projectKey, resolveProjectInputPath(p.rootDir)]));
    for (const [key, { generation, clock }] of this.projects) {
      if (roots?.get(key) === generation.rootDir) continue;
      clock.advance();
      this.projects.delete(key);
    }
    for (const [key, { clock }] of this.workspaces) {
      if (key === admitted?.semanticWorkspaceKey) continue;
      clock.advance();
      this.workspaces.delete(key);
    }
    if (this.projects.size === 0 && this.workspaces.size === 0) this.events.owners.delete(this);
  }

  /**
   * Capture one generation-neutral exact source-text read for a consumer operation.
   *
   * This deliberately bypasses project and workspace captured-host tables: presentation/mapping reads belong to the
   * final operation receipt, not discovery, project configuration, computation generations, or reusable answer leases.
   * The event witness and sequence are sampled before policy and host callbacks so reentrant invalidation is always
   * conservative. Callers must memoize by `readKey` when one operation asks for the same text more than once.
   */
  captureExactFileContentRead(fileName: string): SemanticRuntimeProjectInputRead {
    const descriptor = projectInputFileDescriptor(
      SemanticRuntimeProjectInputReadKind.FileContent,
      fileName,
    );
    const readKey = projectInputReadKey(descriptor);
    const observedEventSequence = this.currentEventSequence;
    const currentnessWitness = this.events.currentness.capture(
      `project-input-operation-read:${readKey}`,
    );
    const currentnessAuthority = this.currentnessForRead(descriptor);
    const readCurrent = () => readProjectInputValue(this.host, descriptor);
    const value = freezeProjectInputReadValue(readCurrent());
    return new SemanticRuntimeProjectInputRead(
      this,
      descriptor,
      readKey,
      readCurrent,
      value,
      currentnessAuthority,
      currentnessWitness,
      observedEventSequence,
    );
  }

  /** @internal Nominal selection only. Never use as a currentness proof or to grow a generation. */
  admittedProject(scope: SemanticRuntimeProjectInputScope): SemanticRuntimeProjectInputGeneration | null {
    const generation = this.projects.get(scope.projectKey)?.generation;
    return generation?.rootDir === resolveProjectInputPath(scope.rootDir) && generation.isCurrent()
      ? generation : null;
  }

  capture(
    scope: SemanticRuntimeProjectInputScope,
    validationScope: ComputationReadValidationScope = new ComputationReadValidationScope(),
    recheck?: readonly string[],
  ): SemanticRuntimeProjectInputGeneration {
    const projectKey = scope.projectKey;
    const current = this.projects.get(projectKey)?.generation;
    if (current != null) inputProbes.delete(current.currentnessWitness);
    return this.acquire(this.projects, projectKey, scope.rootDir, 'project',
      generation => !(recheck && generation.hasChangedPull(recheck)) && generation.validate(validationScope).isCurrent,
      SemanticRuntimeProjectInputGeneration);
  }

  /** Recheck discovery by exact observation: file events need not retire the workspace lane. */
  captureWorkspace(scope: SemanticRuntimeWorkspaceInputScope): SemanticRuntimeWorkspaceInputGeneration {
    return this.acquire(this.workspaces, scope.workspaceInputKey, scope.rootDir, 'workspace',
      generation => generation.validateRegisteredInputValues().isCurrent, SemanticRuntimeWorkspaceInputGeneration);
  }

  private acquire<T extends SemanticRuntimeInputGeneration>(
    slots: Map<string, InputGenerationSlot<T>>,
    key: string,
    root: string,
    lane: 'project' | 'workspace',
    validate: (generation: T) => boolean,
    Generation: new (
      authority: SemanticRuntimeProjectInputAuthority, key: string, root: string, event: number, ordinal: number,
      witness: GenerationCurrentnessWitness,
    ) => T,
  ): T {
    const rootDir = resolveProjectInputPath(root);
    const current = slots.get(key)?.generation;
    if (current?.rootDir === rootDir && current.isCurrent() && validate(current) && current.isCurrent()) return current;

    // Validation may have synchronously changed the selection. Always revoke the actual incumbent, not a
    // previously sampled clock. Keep each witness inseparable from the one generation entitled to use it.
    slots.get(key)?.clock.advance();
    const clock = new GenerationCurrentnessClock();
    const generation = new Generation(
      this, key, rootDir, this.currentEventSequence, this.events.nextGenerationOrdinal++,
      clock.capture(`${lane}-input-generation:${key}`),
    );
    slots.set(key, { generation, clock });
    this.events.owners.add(this);
    return generation;
  }

  /** Revisions belong to this admission, not to other sessions sharing its event stream. */
  currentRevision(projectKey: string): string {
    return this.projects.get(projectKey)?.generation.revision ?? 'absent';
  }

  currentWorkspaceRevision(workspaceInputKey: string): string {
    return this.workspaces.get(workspaceInputKey)?.generation.revision ?? 'absent';
  }
}

type ProjectInputFileReadKind =
  | SemanticRuntimeProjectInputReadKind.FileContent
  | SemanticRuntimeProjectInputReadKind.FileExistence
  | SemanticRuntimeProjectInputReadKind.Realpath;

type ProjectInputDirectoryReadKind =
  | SemanticRuntimeProjectInputReadKind.DirectoryEntries
  | SemanticRuntimeProjectInputReadKind.DirectoryExistence;

function projectInputFileDescriptor(
  kind: ProjectInputFileReadKind,
  fileName: string,
): Extract<SemanticRuntimeProjectInputReadDescriptor, { readonly fileName: string }> {
  return Object.freeze({
    kind,
    fileName: resolveProjectInputPath(fileName),
  });
}

function projectInputDirectoryDescriptor(
  kind: ProjectInputDirectoryReadKind,
  directoryName: string,
): Extract<SemanticRuntimeProjectInputReadDescriptor, { readonly directoryName: string }> {
  return Object.freeze({
    kind,
    directoryName: resolveProjectInputPath(directoryName),
  });
}

function projectInputMatchedFilesDescriptor(
  rootDir: string,
  extensions: readonly string[],
  excludes: readonly string[],
  includes: readonly string[],
  depth: number | undefined,
): SemanticRuntimeProjectInputMatchedFilesReadDescriptor {
  return Object.freeze({
    kind: SemanticRuntimeProjectInputReadKind.MatchedFiles,
    rootDir: resolveProjectInputPath(rootDir),
    extensions: Object.freeze([...extensions]),
    excludes: Object.freeze([...excludes]),
    includes: Object.freeze([...includes]),
    depth: depth ?? null,
  });
}

/** Canonical machine key for an exact project-input file fact without observing the host. */
export function semanticRuntimeProjectInputFileReadKey(
  kind: SemanticRuntimeProjectInputReadKind.FileContent | SemanticRuntimeProjectInputReadKind.FileExistence,
  fileName: string,
): string {
  return projectInputReadKey(projectInputFileDescriptor(kind, fileName));
}

function descriptorPath(descriptor: SemanticRuntimeProjectInputReadDescriptor): string {
  if ('fileName' in descriptor) return descriptor.fileName;
  if ('directoryName' in descriptor) return descriptor.directoryName;
  return descriptor.rootDir;
}

function projectInputReadKey(descriptor: SemanticRuntimeProjectInputReadDescriptor): string {
  switch (descriptor.kind) {
    case SemanticRuntimeProjectInputReadKind.FileContent:
    case SemanticRuntimeProjectInputReadKind.FileExistence:
    case SemanticRuntimeProjectInputReadKind.Realpath:
      return `project-input:${descriptor.kind}:${projectInputPathKey(descriptor.fileName)}`;
    case SemanticRuntimeProjectInputReadKind.DirectoryEntries:
    case SemanticRuntimeProjectInputReadKind.DirectoryExistence:
      return `project-input:${descriptor.kind}:${projectInputPathKey(descriptor.directoryName)}`;
    case SemanticRuntimeProjectInputReadKind.MatchedFiles:
      return `project-input:${descriptor.kind}:${JSON.stringify([
        projectInputPathKey(descriptor.rootDir),
        descriptor.extensions,
        descriptor.excludes,
        descriptor.includes,
        descriptor.depth,
      ])}`;
  }
}

/**
 * Check one detached read against a fresh host, independently of its issuing
 * generation. Retain only descriptor and observedRevision, not the live read.
 * Matching a subset does not establish currentness of the entire project.
 */
export function matchesSemanticProjectInput(
  host: SemanticRuntimeProjectInputHost,
  expected: Pick<SemanticRuntimeProjectInputRead, 'descriptor' | 'observedRevision'>,
): boolean {
  return projectInputValueRevision(readProjectInputValue(host, expected.descriptor)) === expected.observedRevision;
}

function readProjectInputValue(
  host: SemanticRuntimeProjectInputHost,
  descriptor: SemanticRuntimeProjectInputReadDescriptor,
): ProjectInputReadValue {
  switch (descriptor.kind) {
    case SemanticRuntimeProjectInputReadKind.FileContent:
      return host.readFile(descriptor.fileName);
    case SemanticRuntimeProjectInputReadKind.FileExistence:
      return host.fileExists(descriptor.fileName);
    case SemanticRuntimeProjectInputReadKind.DirectoryEntries:
      return host.readDirectory(descriptor.directoryName);
    case SemanticRuntimeProjectInputReadKind.DirectoryExistence:
      return host.directoryExists(descriptor.directoryName);
    case SemanticRuntimeProjectInputReadKind.Realpath:
      return host.realpath(descriptor.fileName);
    case SemanticRuntimeProjectInputReadKind.MatchedFiles:
      return host.matchFiles(
        descriptor.rootDir,
        descriptor.extensions,
        descriptor.excludes,
        descriptor.includes,
        descriptor.depth ?? undefined,
      );
  }
}

function projectInputValueReader(
  authority: SemanticRuntimeProjectInputAuthority,
  descriptor: SemanticRuntimeProjectInputReadDescriptor,
): (scope?: ComputationReadValidationScope) => ProjectInputReadValue {
  return scope => readProjectInputValue(scope ? authority.hostForValidation(scope) : authority.host, descriptor);
}

function sameProjectInputReadDescriptor(
  left: SemanticRuntimeProjectInputReadDescriptor,
  right: SemanticRuntimeProjectInputReadDescriptor,
): boolean {
  return projectInputReadKey(left) === projectInputReadKey(right);
}

function normalizeProjectInputReadCurrentness(
  currentness: SemanticRuntimeProjectInputReadCurrentness | null | undefined,
): SemanticRuntimeProjectInputReadCurrentness {
  if (currentness == null) {
    return PULL_VALIDATED_CURRENTNESS;
  }
  switch (currentness.mode) {
    case SemanticRuntimeProjectInputCurrentnessMode.PullValidated:
      return PULL_VALIDATED_CURRENTNESS;
    case SemanticRuntimeProjectInputCurrentnessMode.PushObserved:
      return existenceGrants.has(currentness) ? currentness : PUSH_OBSERVED_CURRENTNESS;
    case SemanticRuntimeProjectInputCurrentnessMode.SessionSnapshot: {
      const snapshotIdentity = currentness.snapshotIdentity;
      if (typeof snapshotIdentity !== 'string' || snapshotIdentity.trim().length === 0) {
        throw new Error('Session-snapshot project-input currentness requires a non-empty snapshotIdentity.');
      }
      return Object.freeze({
        mode: SemanticRuntimeProjectInputCurrentnessMode.SessionSnapshot,
        snapshotIdentity,
      });
    }
    default:
      throw new Error(
        `Unknown project-input currentness mode '${String((currentness as { readonly mode?: unknown }).mode)}'.`,
      );
  }
}

function sameProjectInputReadCurrentness(
  left: SemanticRuntimeProjectInputReadCurrentness,
  right: SemanticRuntimeProjectInputReadCurrentness,
): boolean {
  if (left.mode !== right.mode) {
    return false;
  }
  if (left.mode === SemanticRuntimeProjectInputCurrentnessMode.PushObserved) {
    return left === right && existenceGrants.get(left) !== false;
  }
  return left.mode !== SemanticRuntimeProjectInputCurrentnessMode.SessionSnapshot
    || right.mode === SemanticRuntimeProjectInputCurrentnessMode.SessionSnapshot
      && left.snapshotIdentity === right.snapshotIdentity;
}

function resolveProjectInputPath(fileName: string): string {
  return path.resolve(fileName).replace(/\\/g, '/');
}

function projectInputPathKey(fileName: string): string {
  // Exact push events must address the same input as the checker and editor,
  // including on case-insensitive hosts other than Windows.
  return ts.sys.useCaseSensitiveFileNames ? fileName : fileName.toLowerCase();
}

function freezeProjectInputReadValue(value: ProjectInputReadValue): ProjectInputReadValue {
  return typeof value === 'object' && value != null ? Object.freeze([...value]) : value;
}

function sameProjectInputReadValue(left: ProjectInputReadValue, right: ProjectInputReadValue): boolean {
  if (left === right) {
    return true;
  }
  if (
    typeof left !== 'object'
    || left == null
    || typeof right !== 'object'
    || right == null
    || left.length !== right.length
  ) {
    return false;
  }
  return left.every((value, index) => value === right[index]);
}

function projectInputValueRevision(value: ProjectInputReadValue): string {
  if (value === undefined) {
    return 'absent';
  }
  if (typeof value === 'boolean') {
    return value ? 'present' : 'absent';
  }
  if (typeof value === 'string') {
    return textRevisionPrefix + sourceTextContentRevision(value);
  }
  return `list:${sourceTextContentRevision(JSON.stringify(value))}`;
}
