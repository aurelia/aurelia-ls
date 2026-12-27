import { realpathSync } from "node:fs";
import path from "node:path";
import type { TextDocument } from "vscode-languageserver-textdocument";
import type { Position } from "vscode-languageserver/node";
import {
  maybeImperativeNavigationTarget,
  SemanticRuntimeProjectInputAuthority,
  SemanticRuntimeProjectInputCurrentnessMode,
  SemanticRuntimeProjectInputReadKind,
  type SemanticRuntimeProjectInputCurrentnessPolicy,
  type SemanticRuntimeProjectInputReadDescriptor,
  type SemanticRuntimeSourceTextOverlay,
} from "@aurelia-ls/semantic-runtime";
import { isHostPathAtOrUnder, type WorkspaceDocumentUris } from "../utils/document-uri.js";
import { isAnalyzedSourceDocumentUri, isTemplateDocument } from "../utils/document-kind.js";
import type { SemanticRuntimeLspOpenDocumentMetadata } from "./semantic-runtime-session.js";

export interface OpenTextDocumentStore {
  get(uri: string): TextDocument | undefined;
  all(): readonly TextDocument[];
  onDidOpen(listener: OpenTextDocumentListener): unknown;
  onDidChangeContent(listener: OpenTextDocumentListener): unknown;
  onDidClose(listener: OpenTextDocumentListener): unknown;
}

export type OpenTextDocumentListener = (
  event: { readonly document: TextDocument },
) => void;

interface IndexedOpenDocument {
  readonly document: TextDocument;
  readonly identity: object;
  existence?: ReturnType<typeof SemanticRuntimeProjectInputAuthority.fileExistenceGrant>;
  readonly canonicalKey: string;
  readonly directLeaf: string | null;
  /** Pin the link at open: a later junction replacement must not move this buffer's edits. */
  readonly physical: PhysicalSource | null;
  readonly sequence: number;
}

interface PhysicalSource {
  readonly key: string;
  readonly leaf: string;
  readonly fileName: string;
  /** null pins a locator for direct reads only; it may never project into another root. */
  readonly workspacePath: string | null;
  readonly resolvedPath: string;
  readonly linked: boolean;
  /** Other spellings actually read while this editor owns the physical input. */
  readonly readers: Set<string>;
}

export interface SynchronizedSourceInputs {
  readonly paths: readonly string[];
  readonly competingAlias: boolean;
}

export type PresentationIssue = "conflicting-presentation" | "retargeted-presentation";

/** Reading the selected buffer, addressing a particular version and
 * authorizing a rewrite have different requirements. This describes the
 * editor side only: project ownership belongs to the managed operation. */
interface OpenPresentation {
  readonly editor: SemanticRuntimeLspOpenDocumentMetadata;
  readonly issue: PresentationIssue | null;
  readonly shared: boolean;
  readonly conflicts: readonly string[];
}

interface EditBlocker {
  /** Project membership must be checked at this source, not at the editor. */
  readonly sourceUri: string;
  readonly editorUri: string;
  readonly reason: "retargeted" | "duplicate";
}

/** Handlers never acquire live text through presentation metadata. */
export type EditorPresentations = Pick<OpenDocumentSourceTextOverlay,
  "metadata" | "inspect" | "capture" | "mayBeNavigationTarget" | "editBlockers" | "synchronizedInputs" | "watchedInputs">;

interface CanonicalOpenDocumentBucket {
  readonly aliases: Map<string, IndexedOpenDocument>;
  current: IndexedOpenDocument;
}

function countLeaf(counts: Map<string, number>, leaf: string, delta: 1 | -1): void {
  const count = (counts.get(leaf) ?? 0) + delta;
  if (count === 0) counts.delete(leaf);
  else counts.set(leaf, count);
}

export class OpenDocumentSourceTextOverlay implements
  SemanticRuntimeSourceTextOverlay,
  SemanticRuntimeProjectInputCurrentnessPolicy
{
  private readonly documentsByUri = new Map<string, IndexedOpenDocument>();
  private readonly documentsByCanonicalKey = new Map<string, CanonicalOpenDocumentBucket>();
  // An unsaved or excluded document may have no physical pin; a linked
  // editor can have a different physical leaf. Neither index grants text.
  private readonly directLeafCounts = new Map<string, number>();
  private readonly physicalDocuments = new Map<string, Set<IndexedOpenDocument>>();
  private readonly physicalLeafCounts = new Map<string, number>();
  // didClose reaches lifecycle after it reaches the overlay. Retain the old pin for the
  // closing event, without keeping the document (or its lookup history) alive.
  private readonly pins = new WeakMap<TextDocument, PhysicalSource>();
  private sequence = 0;

  constructor(
    private readonly documents: OpenTextDocumentStore,
    private readonly documentUris: WorkspaceDocumentUris,
  ) {
    // TextDocuments owns open/change/close truth. Keep one canonical index in
    // lockstep with that event stream so project dependency misses stay O(1).
    // The guards retain compatibility with measurement-only stores compiled as
    // JavaScript; the production TextDocuments contract provides every event.
    this.documents.onDidOpen?.(({ document }) => this.synchronize(document));
    this.documents.onDidChangeContent?.(({ document }) => this.synchronize(document));
    this.documents.onDidClose?.(({ document }) => this.close(document.uri));
    this.reindexOpenDocuments();
  }

  /** Reproject the bounded open set after the workspace URI space changes. */
  reindexOpenDocuments(): void {
    const previous = new Map(this.documentsByUri);
    for (const indexed of previous.values()) revokeExistence(indexed);
    this.documentsByUri.clear();
    this.documentsByCanonicalKey.clear();
    this.directLeafCounts.clear();
    this.physicalDocuments.clear();
    this.physicalLeafCounts.clear();
    for (const document of this.documents.all()) {
      this.synchronize(document, previous.get(document.uri)?.physical ?? undefined);
    }
  }

  /** Resolve synchronized text by canonical document identity without a store scan. */
  openDocument(uri: string): TextDocument | null {
    if (this.documentUris.workspaceHostPath(uri) == null) return null;

    const direct = this.documents.get(uri);
    if (direct != null) {
      if (this.documentsByUri.get(direct.uri)?.document !== direct) {
        this.synchronize(direct);
      }
    }

    // A miss is not cached and cannot prove that an equivalent presentation URI
    // is closed. Open/change/close events alone transfer canonical authority.
    const current = this.documentsByCanonicalKey.get(this.documentUris.key(uri))?.current.document;
    return current != null && this.documentUris.workspaceHostPath(current.uri) != null
      ? current
      : null;
  }

  /** Cheap negative gate for script hovers. An editor can rule out a
   * syntactic position before we acquire an app, never prove a receiver.
   * If there is no editor, defer to the operation-owned document. */
  mayBeNavigationTarget(uri: string, position: Position): boolean {
    const file = this.documentUris.authoredHostPath(uri);
    if (!file) return false;
    const editor = this.openDocument(uri);
    return !editor || maybeImperativeNavigationTarget(file, editor.getText(), editor.offsetAt(position));
  }

  metadata(uri: string): SemanticRuntimeLspOpenDocumentMetadata | null {
    const document = this.openDocument(uri);
    if (!document) return null;
    return { uri: document.uri, languageId: document.languageId, version: document.version };
  }

  /** Filter only a previously requested diagnostic cohort. Pass no text or
   * metadata to the runtime; even a same-version reopen has a new identity. */
  activeTemplateIdentity(fileName: string): object | null {
    const document = this.openDocumentForFileName(fileName);
    if (!document || !isTemplateDocument(document) || this.retargeted(document)) return null;
    const input = this.documentsByUri.get(document.uri);
    return input && !this.isShared(input) ? input.identity : null;
  }

  inspect(uri: string): OpenPresentation | null {
    const editor = this.metadata(uri);
    if (!editor) return null;
    const { current, aliases } = this.documentsByCanonicalKey.get(this.documentUris.key(uri))!;
    const selected = current.document;
    const conflicts: string[] = [];
    const selectedMoved = this.retargeted(selected);
    let requestedMoved = selectedMoved;
    for (const { document } of aliases.values()) {
      if (document === selected) continue;
      const moved = this.retargeted(document);
      if (document.uri === uri) requestedMoved = moved;
      if (moved !== selectedMoved || document.languageId !== selected.languageId
        || document.getText() !== selected.getText()) conflicts.push(document.uri);
    }
    // An unversioned read can name the winner, an agreeing buffer or a
    // normalized spelling. Identical text does not restore a moved pin.
    const issue = requestedMoved ? "retargeted-presentation"
      : conflicts.length && (conflicts.includes(uri) || !aliases.has(uri)) ? "conflicting-presentation"
      : null;
    return { editor, issue, shared: this.isShared(current), conflicts };
  }

  /** Configuration can resolve after close/reopen at the very same version.
   * Each indexed entry denotes one synchronization, even when TextDocuments
   * mutates the same TextDocument instance. Track both request and winner. */
  capture(uri: string) {
    const key = this.documentUris.key(uri);
    const requested = this.documentsByUri.get(uri);
    const selected = this.documentsByCanonicalKey.get(key)?.current;
    return {
      version: requested?.document.version,
      isCurrent: () => this.documentsByUri.get(uri) === requested
        && this.documentsByCanonicalKey.get(key)?.current === selected,
    };
  }

  private isShared(input: IndexedOpenDocument): boolean {
    return this.documentsByCanonicalKey.get(input.canonicalKey)!.aliases.size > 1
      || (input.physical != null && (this.physicalDocuments.get(input.physical.key)?.size ?? 0) > 1);
  }

  readFile(fileName: string): string | undefined {
    const direct = this.openDocumentForFileName(fileName);
    if (direct) return this.retargeted(direct) ? undefined : direct.getText();
    const alternatives = this.linkedPresentations(fileName);
    // Two independently opened aliases need not even have the same text. Never
    // pick one by synchronization order for a third, otherwise closed location.
    if (alternatives?.size !== 1) return undefined;
    return alternatives.values().next().value!.document.getText();
  }

  /** Undefined for a direct input, null for ambiguity or retargeting, otherwise the single live alias. */
  linkedPresentationUri(fileName: string): string | null | undefined {
    const direct = this.documentsByCanonicalKey.get(this.documentUris.key(fileName))?.current;
    if (direct) return this.retargeted(direct.document) ? null : undefined;
    const candidates = this.linkedPresentations(fileName);
    if (!candidates) return undefined;
    return candidates.size === 1 ? candidates.values().next().value!.document.uri : null;
  }

  /**
   * A latest buffer suffices for a read, not a rewrite. A second presentation
   * can hide the only template use even when the plan has no edits there.
   * Report locators only; the current operation decides project membership.
   */
  editBlockers(): readonly EditBlocker[] {
    const blocked = new Map<string, EditBlocker>();
    for (const input of this.documentsByUri.values()) {
      const { document } = input;
      const moved = this.retargeted(document);
      if (!moved && !this.isShared(input)) continue;
      const file = this.documentUris.authoredHostPath(document.uri);
      if (!file) continue;
      // The editor can live outside the project that read the draft. A
      // displaced buffer has exactly the same footprint as a synchronized
      // edit: its locator, original target and observed alternate readers.
      for (const candidate of this.synchronizedInputs(document, file).paths) {
        const source = this.documentUris.authoredHostPath(candidate);
        if (!source) continue;
        const key = this.documentUris.key(source);
        if (!moved && blocked.has(key)) continue;
        blocked.set(key, {
          sourceUri: this.documentUris.uriForHostPath(source), editorUri: document.uri,
          reason: moved ? "retargeted" : "duplicate",
        });
      }
    }
    return [...blocked.values()];
  }

  /** Closed files use normal dependency checks. For an open file, ordinary
   * saves are covered by synchronization. A watched link can move or return
   * without a buffer event, including for configuration inputs. */
  watchedInputs(uri: string, fileName: string): readonly string[] | null {
    const document = this.openDocument(uri);
    if (!document) return null;
    return this.pins.get(document)?.linked ? this.synchronizedInputs(document, fileName).paths : [];
  }

  /** A root alias can change the prefix, never the workspace-relative path.
   * Even a physical editor outside that URI space can veto a negative proof;
   * this grants no text or push authority to another workspace. */
  isClosedWatchTarget(fileName: string, resolvedPath: string): boolean {
    const source = workspacePhysicalSource(this.documentUris, fileName, resolvedPath);
    return source?.workspacePath != null && this.documentUris.sameDocument(source.workspacePath, fileName)
      && this.openDocumentForFileName(fileName) == null
      && !this.documentsByCanonicalKey.has(source.key) && !this.physicalDocuments.has(source.key);
  }

  /** Invalidate the editor path, its pinned target and known dependent spellings together. */
  synchronizedInputs(document: TextDocument, fileName: string): SynchronizedSourceInputs {
    const pin = this.pins.get(document);
    if (pin?.workspacePath == null) return { paths: [fileName], competingAlias: false };
    const key = this.documentUris.key(fileName);
    const paths = new Map([[key, fileName]]);
    for (const candidate of [pin.workspacePath, pin.resolvedPath, ...pin.readers]) {
      if (candidate === fileName) continue;
      const identity = this.documentUris.key(candidate);
      if (!paths.has(identity)) paths.set(identity, candidate);
    }
    const open = this.physicalDocuments.get(pin.key);
    const competingAlias = open != null && [...open].some(other => other.canonicalKey !== key);
    return { paths: [...paths.values()], competingAlias };
  }

  private linkedPresentations(fileName: string): ReadonlySet<IndexedOpenDocument> | undefined {
    // Directory links preserve the leaf name. Only a plausible open dependency can
    // trigger a realpath probe; existence checks and ordinary misses remain lexical.
    if (!this.physicalLeafCounts.has(path.basename(fileName).toLowerCase())) return undefined;
    // A nested project in a junction-backed workspace can resolve a sibling to
    // its actual path outside the lexical root. Its original presentation still
    // has to prove it is part of this workspace before we can use its text.
    let candidates = this.physicalDocuments.get(this.documentUris.key(fileName));
    if (!candidates) {
      const physical = workspacePhysicalSource(this.documentUris, fileName);
      if (physical?.workspacePath == null) return undefined;
      candidates = this.physicalDocuments.get(physical.key);
    }
    if (candidates?.size === 1) {
      const pin = candidates.values().next().value!.physical!;
      const current = workspacePhysicalSource(this.documentUris, pin.fileName);
      if (current?.workspacePath == null || current.key !== pin.key) return undefined;
    }
    if (candidates) {
      for (const candidate of candidates) candidate.physical!.readers.add(fileName);
    }
    return candidates;
  }

  fileExists(fileName: string): boolean | undefined {
    const direct = this.openDocumentForFileName(fileName);
    return direct && !this.retargeted(direct) ? true : undefined;
  }

  authorityForRead(descriptor: SemanticRuntimeProjectInputReadDescriptor) {
    if (
      descriptor.kind !== SemanticRuntimeProjectInputReadKind.FileContent
      && descriptor.kind !== SemanticRuntimeProjectInputReadKind.FileExistence
    ) {
      return null;
    }
    // preserveSymlinks or a paths mapping can make the locator itself the checker's
    // identity. A junction can move without a document event even for a direct hit.
    const direct = this.openDocumentForFileName(descriptor.fileName);
    if (direct == null || this.pins.get(direct)?.linked || !isAnalyzedSourceDocumentUri(descriptor.fileName)) return null;
    const mode = SemanticRuntimeProjectInputCurrentnessMode.PushObserved;
    if (descriptor.kind === SemanticRuntimeProjectInputReadKind.FileExistence && !isTemplateDocument(direct)) {
      const indexed = this.documentsByUri.get(direct.uri);
      if (indexed?.document === direct && indexed.physical?.workspacePath != null && !this.isShared(indexed)) {
        // A silent link replacement cannot inherit a previously direct grant.
        const source = workspacePhysicalSource(this.documentUris, descriptor.fileName);
        if (source?.key === indexed.physical.key && !source.linked) {
          indexed.existence ??= SemanticRuntimeProjectInputAuthority.fileExistenceGrant();
          return indexed.existence.currentness;
        }
        revokeExistence(indexed);
      }
    }
    return { mode } as const;
  }

  /** Revalidate a pinned link without changing which file the draft belongs to. */
  linkState(document: TextDocument): "original" | "changed" | null {
    const pin = this.pins.get(document);
    if (!pin?.linked) return null;
    return workspacePhysicalSource(this.documentUris, pin.fileName)?.key === pin.key ? "original" : "changed";
  }

  private retargeted(document: TextDocument): boolean {
    return this.linkState(document) === "changed";
  }

  private openDocumentForFileName(fileName: string): TextDocument | null {
    // Most dependency probes have no editor. Only the event-backed index
    // can prove a direct miss; a hit still needs the live workspace checks.
    // readFile separately checks physical aliases, including moved links.
    if (this.documents.onDidOpen != null) {
      if (this.documentsByCanonicalKey.size === 0) return null;
      // Avoid normalizing the entire path for ordinary dependency misses.
      // Both separators occur in host paths. Leave terminal dot segments
      // and nonstandard spellings to the existing projection rules.
      const leaf = path.win32.basename(fileName);
      if (path.isAbsolute(fileName) && /^[\w.-]*\w$/u.test(leaf)
        && !this.directLeafCounts.has(leaf.toLowerCase())) return null;
      const key = this.documentUris.hostFileLookupKey(fileName);
      if (key != null && !this.documentsByCanonicalKey.has(key)) return null;
    }
    const uri = this.documentUris.uriForHostPath(fileName);
    return this.openDocument(uri);
  }

  private synchronize(document: TextDocument, pin?: PhysicalSource): void {
    const previous = this.documentsByUri.get(document.uri);
    const fileName = this.documentUris.authoredHostPath(document.uri);
    const physical = fileName == null ? null : previous != null ? previous.physical
      : pin ?? workspacePhysicalSource(this.documentUris, fileName);
    this.close(document.uri);
    const canonicalKey = this.documentUris.key(document.uri);
    const hostPath = fileName ?? this.documentUris.hostPath(document.uri);
    const indexed: IndexedOpenDocument = {
      document,
      identity: {},
      canonicalKey,
      directLeaf: hostPath == null ? null : path.win32.basename(hostPath).toLowerCase(),
      physical,
      sequence: ++this.sequence,
    };
    this.documentsByUri.set(document.uri, indexed);
    if (indexed.directLeaf != null) countLeaf(this.directLeafCounts, indexed.directLeaf, 1);
    if (physical) this.pins.set(document, physical);
    else this.pins.delete(document);
    if (physical?.workspacePath != null) {
      let linked = this.physicalDocuments.get(physical.key);
      if (linked == null) this.physicalDocuments.set(physical.key, linked = new Set());
      for (const alias of linked) revokeExistence(alias);
      linked.add(indexed);
      countLeaf(this.physicalLeafCounts, physical.leaf, 1);
    }

    const bucket = this.documentsByCanonicalKey.get(canonicalKey);
    if (bucket == null) {
      this.documentsByCanonicalKey.set(canonicalKey, {
        aliases: new Map([[document.uri, indexed]]),
        current: indexed,
      });
      return;
    }
    for (const alias of bucket.aliases.values()) revokeExistence(alias);
    bucket.aliases.set(document.uri, indexed);
    bucket.current = indexed;
  }

  private close(uri: string): void {
    const indexed = this.documentsByUri.get(uri);
    if (indexed == null) return;
    revokeExistence(indexed);
    this.documentsByUri.delete(uri);
    if (indexed.directLeaf != null) countLeaf(this.directLeafCounts, indexed.directLeaf, -1);
    const physical = indexed.physical;
    if (physical?.workspacePath != null) {
      const linked = this.physicalDocuments.get(physical.key)!;
      linked.delete(indexed);
      if (linked.size === 0) this.physicalDocuments.delete(physical.key);
      countLeaf(this.physicalLeafCounts, physical.leaf, -1);
    }
    const bucket = this.documentsByCanonicalKey.get(indexed.canonicalKey);
    if (bucket == null) return;
    bucket.aliases.delete(uri);
    if (bucket.aliases.size === 0) {
      this.documentsByCanonicalKey.delete(indexed.canonicalKey);
      return;
    }
    if (bucket.current === indexed) {
      bucket.current = latestOpenDocument(bucket.aliases.values());
    }
  }
}

/** Rebase a physical package inside a junction-backed workspace into its original URI space. */
function workspacePhysicalSource(
  uris: WorkspaceDocumentUris,
  fileName: string,
  resolvedPath?: string,
): PhysicalSource | null {
  const root = uris.workspaceRoot;
  if (root == null || !uris.ownsDocument(fileName)) return null;
  try {
    const real = resolvedPath ?? realpathSync.native(fileName);
    const physicalRoot = realpathSync.native(root);
    const rebased = isHostPathAtOrUnder(real, physicalRoot)
      ? path.join(root, path.relative(physicalRoot, real)) : null;
    const workspacePath = rebased != null && uris.ownsDocument(rebased) ? rebased : null;
    return {
      fileName, key: uris.key(real), leaf: path.basename(real).toLowerCase(), workspacePath,
      resolvedPath: real, linked: !uris.sameDocument(fileName, real), readers: new Set(),
    };
  } catch {
    return null;
  }
}

/** File watchers may report a dependency through its package locator instead of the checker's identity. */
export function linkedWorkspaceTarget(uris: WorkspaceDocumentUris, fileName: string): string | null {
  const target = workspacePhysicalSource(uris, fileName)?.workspacePath;
  return target != null && !uris.sameDocument(target, fileName) ? target : null;
}

function revokeExistence(indexed: IndexedOpenDocument): void {
  indexed.existence?.revoke();
  indexed.existence = undefined;
}

function latestOpenDocument(
  documents: Iterable<IndexedOpenDocument>,
): IndexedOpenDocument {
  let latest: IndexedOpenDocument | null = null;
  for (const document of documents) {
    if (latest == null || document.sequence > latest.sequence) {
      latest = document;
    }
  }
  if (latest == null) {
    throw new Error("Cannot select a current document from an empty alias bucket.");
  }
  return latest;
}
