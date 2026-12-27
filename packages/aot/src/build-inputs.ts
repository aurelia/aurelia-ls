import { createHash } from 'node:crypto';
import path from 'node:path';

import {
  canonicalTypeSystemPath,
  matchesSemanticProjectInput,
  NodeSemanticRuntimeProjectInputHost,
  SemanticRuntimeProjectInputReadKind as Read,
  type SemanticApp,
  type SemanticRuntimeProjectInputReadDescriptor,
} from '@aurelia-ls/semantic-runtime';
import { AotSourceTransformError } from './source-transform.js';

type Project = SemanticApp['project'];
type FileRead = Extract<SemanticRuntimeProjectInputReadDescriptor, { readonly fileName: string }>;

interface Fact {
  readonly descriptor: FileRead | Extract<SemanticRuntimeProjectInputReadDescriptor, { kind: Read.DirectoryExistence }>;
  readonly readKey: string;
  readonly observedRevision: string;
  readonly scope: 'compiler' | 'project' | 'resolution';
  readonly compare: 'exact' | 'text' | 'negative-probe';
}

/** Only this short-lived selection can read through the live generation.
 * The session receives the detached facts, never the project or a validator. */
export function selectBuildInputs(project: Project) {
  const selected = new Set<string>();
  return {
    capture(file: string): string {
      const text = project.inputGeneration.host.readFile(file);
      if (text == null) {
        throw new AotSourceTransformError('AOT_SOURCE_STALE', `Cannot capture AOT build input '${file}'.`, file);
      }
      selected.add(canonicalTypeSystemPath(file));
      return text;
    },
    detach: () => new BuildInputs(project, selected),
  };
}

/** One policy for deciding which SR reads the delivery host needs.
 * Watch builds include project dependencies as well as all compiler facts.
 * One-shot output and source transforms need the selected operands, including
 * source-shipped packages, but not every script or TypeScript library. */
export class BuildInputs {
  readonly #sources = new Map<string, string>();
  readonly #facts: Fact[] = [];
  readonly watchFiles: readonly string[];

  constructor(project: Project, selected: ReadonlySet<string> = new Set()) {
    const authored = new Set(project.sourceFiles.map(source => canonicalTypeSystemPath(path.resolve(project.rootDir, source.path))));
    const configuration = new Set(project.compilerOptions.readRegisteredInputs().map(read => read.readKey));
    const files = new Set<string>();
    const reads = project.inputGeneration.readRegisteredInputs();
    // Linked-source fallback requires an unoccupied declaration output.
    // Keep that two-part probe, not ordinary TS declaration search misses.
    const declarationLocators = new Set<string>();
    for (const { descriptor } of reads) {
      if (descriptor.kind === Read.DirectoryExistence && /\.d\.[cm]?ts$/iu.test(descriptor.directoryName)) {
        declarationLocators.add(canonicalTypeSystemPath(descriptor.directoryName));
      }
    }
    const fileMisses = new Map<string, Pick<Fact, 'scope' | 'compare'>>();
    for (const { descriptor, readKey, observedRevision, value } of reads) {
      let scope: Fact['scope'] = 'resolution';
      let compare: Fact['compare'] = 'exact';
      switch (descriptor.kind) {
        case Read.Realpath:
          // A package can move without modifying the old physical entry.
          if (typeof value === 'string' && selected.has(canonicalTypeSystemPath(value))
            && canonicalTypeSystemPath(descriptor.fileName) !== canonicalTypeSystemPath(value)
            && canonicalTypeSystemPath(descriptor.fileName).includes('/node_modules/')) files.add(descriptor.fileName);
          break;
        case Read.FileContent:
        case Read.FileExistence: {
          const file = canonicalTypeSystemPath(descriptor.fileName);
          const installed = file.includes('/node_modules/');
          const operand = descriptor.kind === Read.FileContent && selected.has(file);
          if (operand && typeof value === 'string') this.#sources.set(file, value);
          const miss = descriptor.kind === Read.FileExistence && value === false;
          const resolution = file.endsWith('/package.json') || (miss && declarationLocators.has(file))
            || (installed && descriptor.kind === Read.FileExistence && /\.[cm]?js$/u.test(file));
          // Discovery probes every entry. Only admitted files, local negative
          // reads and actual configuration dependencies need subscriptions.
          const watched = operand || configuration.has(readKey) || (!installed && (
            value === true ? authored.has(file)
              : typeof value === 'string' || project.authoredSources.contains(descriptor.fileName)
          ));
          if (watched) files.add(descriptor.fileName);
          if (resolution) {
            // An optimizer cache can replace a missing package directory with
            // new child misses. Ignore those for reuse, but keep a watched
            // local or config manifest as a dependency in its own right.
            if (!watched && (value == null || value === false)) compare = 'negative-probe';
          } else {
            if (!watched) continue;
            scope = operand ? 'compiler' : 'project';
            if (typeof value === 'string') compare = 'text';
          }
          if (miss) fileMisses.set(file, { scope, compare });
          break;
        }
        default: continue;
      }
      this.#facts.push({ descriptor, readKey, observedRevision, scope, compare });
    }
    // SR can test both file and directory presence at one locator. A
    // directory there can block fallback even though no file supplies text.
    // Pair only retained misses, not every directory probed by discovery.
    for (const { descriptor, readKey, observedRevision, value } of reads) {
      if (descriptor.kind !== Read.DirectoryExistence) continue;
      const directory = canonicalTypeSystemPath(descriptor.directoryName);
      const miss = fileMisses.get(directory);
      const packageSearch = value === false && directory.split('/').includes('node_modules');
      if (!miss && !packageSearch) continue;
      const scope = packageSearch ? 'resolution' : miss!.scope;
      const compare = value === true ? 'exact' : miss?.compare ?? 'negative-probe';
      this.#facts.push({ descriptor, readKey, observedRevision, scope, compare });
    }
    if (this.#sources.size !== selected.size) {
      const missing = [...selected].find(file => !this.#sources.has(file))!;
      throw new AotSourceTransformError('AOT_SOURCE_STALE', `Missing read for AOT build input '${missing}'.`, missing);
    }
    this.watchFiles = Object.freeze([...files].sort());
  }

  source(file: string): string | undefined {
    return this.#sources.get(canonicalTypeSystemPath(file));
  }

  changed(scope: 'compiler' | 'project'): string | undefined {
    const host = new NodeSemanticRuntimeProjectInputHost();
    for (const fact of this.#facts) {
      if (scope === 'compiler' && fact.scope === 'project') continue;
      if (matchesSemanticProjectInput(host, fact)) continue;
      const { descriptor } = fact;
      return 'fileName' in descriptor ? descriptor.fileName : descriptor.directoryName;
    }
    return undefined;
  }

  /** Shared by the hot-template proof and detached session comparison.
   * Except exactly one present file's text, even the negative local reads
   * and the distinction between presence and readable contents must agree. */
  revisionExceptTextOf(file: string): string {
    const key = canonicalTypeSystemPath(file);
    const hash = createHash('sha256');
    for (const { descriptor, readKey, observedRevision, compare, scope } of this.#facts) {
      if (compare === 'negative-probe') continue;
      const except = compare === 'text' && descriptor.kind === Read.FileContent
        && canonicalTypeSystemPath(descriptor.fileName) === key;
      hash.update(JSON.stringify([readKey, scope, except ? null : observedRevision]));
    }
    return hash.digest('hex');
  }
}
