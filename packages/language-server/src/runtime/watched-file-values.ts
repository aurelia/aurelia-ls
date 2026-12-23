import { realpathSync, statSync } from "node:fs";
import path from "node:path";
import { canonicalTypeSystemPath, NodeSemanticRuntimeProjectInputHost } from "@aurelia-ls/semantic-runtime";
import type { WorkspaceDocumentUris } from "../utils/document-uri.js";
import type { OpenDocumentSourceTextOverlay } from "./open-document-source-text-overlay.js";

const MAX_FILES = 64;
const MAX_FILE_BYTES = 64 * 1024;

interface ObservedFile {
  readonly key: string;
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
    beforeHostOperation?: () => void,
  ) {
    super(overlay, beforeHostOperation);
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
    const found = super.fileExists(fileName);
    if (!found && this.files.size) {
      const leaf = fileLeaf(fileName);
      const previous = this.files.get(leaf);
      if (previous && previous.key === canonicalTypeSystemPath(fileName)) this.files.delete(leaf);
    }
    return found;
  }

  override realpath(fileName: string): string {
    const target = super.realpath(fileName);
    if (this.files.size && target !== fileName
      && canonicalTypeSystemPath(target) !== canonicalTypeSystemPath(fileName)) {
      this.forget([fileName, target]);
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
      if (canonicalTypeSystemPath(target) !== key) {
        this.forget([target]);
        return false;
      }
      if (this.overlay.metadata(this.uris.uriForHostPath(fileName)) != null
        || this.overlay.linkedPresentationUri(fileName) !== undefined) return false;
      const stat = statSync(fileName, { bigint: true });
      if (!stat.isFile() || stat.nlink !== 1n || stat.ino === 0n || stat.size > MAX_FILE_BYTES) return false;
      const text = readDisk(fileName);
      if (text === undefined || text.length > MAX_FILE_BYTES) return false;
      if (this.files.size === MAX_FILES) this.files.delete(this.files.keys().next().value!);
      this.files.set(leaf, { key, device: stat.dev, inode: stat.ino, text });
      return previous?.key === key && previous.device === stat.dev && previous.inode === stat.ino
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
