import { existsSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { canonicalTypeSystemPath, NodeSemanticRuntimeProjectInputHost, type SemanticRuntimeProjectInputHost } from "@aurelia-ls/semantic-runtime";
import { DirectoryEvidence } from "./directory-evidence.js";
import type { WorkspaceDocumentUris } from "../utils/document-uri.js";
import type { OpenDocumentSourceTextOverlay } from "./open-document-source-text-overlay.js";

const MAX_FILES = 64;
const MAX_FILE_BYTES = 64 * 1024;

interface ObservedFile {
  readonly key: string;
  readonly physicalKey: string;
  readonly device: bigint;
  readonly inode: bigint;
  readonly text: string;
}

/**
 * The first watcher event must invalidate. An identical later write can
 * reuse that invalidation only if no intervening semantic read saw another
 * value. A watcher-only cache would lose A → B (pulled) → A (notified).
 *
 * No cold scan, per-read history, or change to pull validation. Only
 * direct, closed files can qualify. Keep at most one witness per leaf:
 * directory links preserve the leaf, so a contradictory pull through an
 * alternate spelling can conservatively disarm the witness without a
 * realpath probe on each host read. A leaf match can never establish equality.
 */
export class WatchedFileValues extends NodeSemanticRuntimeProjectInputHost {
  private readonly files = new Map<string, ObservedFile>();

  constructor(
    private readonly uris: WorkspaceDocumentUris,
    private readonly overlay: OpenDocumentSourceTextOverlay,
    private readonly checkpoint?: () => void,
  ) {
    super(overlay, checkpoint);
  }

  // Discovery and each validation get their own synchronous view, including
  // separate views for admission and delivery of the very first answer.
  createDiscoveryView(): SemanticRuntimeProjectInputHost {
    return this.directoryView("discovery");
  }

  createValidationView(): SemanticRuntimeProjectInputHost {
    return this.directoryView("validation");
  }

  private directoryView(use: "discovery" | "validation"): SemanticRuntimeProjectInputHost {
    const directories = new DirectoryEvidence();
    const scalar = (file: string) => {
      const found = directories.fileExists(file);
      if (found === undefined) return this.fileExists(file);
      this.checkpoint?.();
      return this.observeExistence(file, this.overlay.fileExists(file) ?? found);
    };
    const view: SemanticRuntimeProjectInputHost = {
      readDirectory: directory => {
        this.checkpoint?.();
        return directories.read(directory) ?? this.readDirectory(directory);
      },
      directoryExists: directory => {
        if (!directories.isOrdinaryFile(directory)) return this.directoryExists(directory);
        this.checkpoint?.();
        return false;
      },
      fileExists: scalar,
      readFile: file => this.readFile(file),
      realpath: file => this.realpath(file),
      matchFiles: (...args) => this.matchFiles(...args),
    };
    if (use === "discovery") return view;
    view.sampleSiblingExistence = (directory, files, check) => {
      if (scalar !== view.fileExists || this.fileExists !== WatchedFileValues.prototype.fileExists) return null;
      // No app callbacks after the start of this one physical sample.
      // A late change at even the last checkpoint precedes the listing.
      let eligible = true;
      for (let index = 0; index < files.length; index++) {
        if (!check(index)) eligible = false;
        this.checkpoint?.();
      }
      const overlays = files.map(file => this.overlay.fileExists(file));
      const evidence = eligible && overlays.every(value => value === undefined)
        ? DirectoryEvidence.siblings(directory, files.length) : undefined;
      return files.map((file, i) => this.observeExistence(
        file, overlays[i] ?? evidence?.fileExists(file) ?? existsSync(file),
      ));
    };
    return view;
  }

  override readFile(fileName: string): string | undefined {
    const text = super.readFile(fileName);
    if (this.files.size) {
      const leaf = fileLeaf(fileName);
      const previous = this.files.get(leaf);
      if (previous && previous.text !== text) this.files.delete(leaf);
    }
    return text;
  }

  override fileExists(fileName: string): boolean {
    return this.observeExistence(fileName, super.fileExists(fileName));
  }

  private observeExistence(fileName: string, found: boolean): boolean {
    if (!found && this.files.size) {
      const leaf = fileLeaf(fileName);
      const previous = this.files.get(leaf);
      if (previous) {
        const key = canonicalTypeSystemPath(fileName);
        if (previous.key === key || previous.physicalKey === key) this.files.delete(leaf);
      }
    }
    return found;
  }

  override realpath(fileName: string): string {
    const target = super.realpath(fileName);
    if (this.files.size) {
      const previous = this.files.get(fileLeaf(fileName));
      if (previous || target !== fileName) {
        const key = canonicalTypeSystemPath(fileName);
        const expected = previous?.key === key ? previous.physicalKey : key;
        if (canonicalTypeSystemPath(target) !== expected) this.forget([fileName, target]);
      }
    }
    return target;
  }

  /** Called once per distinct, consumed Changed input. A miss always
   * continues through the normal invalidation and refresh path. */
  isRepeatedWrite(fileName: string, readDisk: (fileName: string) => string | undefined): boolean {
    const leaf = fileLeaf(fileName);
    const previous = this.files.get(leaf);
    this.files.delete(leaf);
    const key = canonicalTypeSystemPath(fileName);
    try {
      if (!this.uris.ownsDocument(fileName)) return false;
      const target = realpathSync.native(fileName);
      if (!this.overlay.isClosedWatchTarget(fileName, target)) {
        this.forget([target]);
        return false;
      }
      const physicalKey = canonicalTypeSystemPath(target);
      const stat = statSync(fileName, { bigint: true });
      if (!stat.isFile() || stat.nlink !== 1n || stat.ino === 0n || stat.size > MAX_FILE_BYTES) return false;
      const text = readDisk(fileName);
      if (text === undefined || text.length > MAX_FILE_BYTES) return false;
      // Re-resolve the locator after reading. An atomic replace can retain
      // the real path but not the inode; a root move can do the opposite.
      if (physicalKey !== key && canonicalTypeSystemPath(realpathSync.native(fileName)) !== physicalKey) return false;
      const after = statSync(fileName, { bigint: true });
      if (after.dev !== stat.dev || after.ino !== stat.ino || after.nlink !== 1n
        || after.size !== stat.size || after.ctimeNs !== stat.ctimeNs || after.mtimeNs !== stat.mtimeNs) return false;
      if (this.files.size === MAX_FILES) this.files.delete(this.files.keys().next().value!);
      this.files.set(leaf, { key, physicalKey, device: stat.dev, inode: stat.ino, text });
      return previous?.key === key && previous.physicalKey === physicalKey
        && previous.device === stat.dev && previous.inode === stat.ino
        && previous.text === text;
    } catch {
      return false;
    }
  }

  forget(fileNames: readonly string[]): void {
    for (const fileName of fileNames) this.files.delete(fileLeaf(fileName));
  }

  clear(): void {
    this.files.clear();
  }
}

function fileLeaf(fileName: string): string {
  return path.basename(fileName).toLowerCase();
}
