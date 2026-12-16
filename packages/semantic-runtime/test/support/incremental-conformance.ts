import path from 'node:path';

import type { SemanticRuntimeSourceTextOverlay } from '../../src/kernel/project-input.js';

// Keep this test input independent of the runtime under test. Only the conformance harness needs to load it.
/** Mutable in-memory project source used by production-runtime replacement tests. */
export class MutableProjectSourceOverlay implements SemanticRuntimeSourceTextOverlay {
  private readonly valuesByFileName: Map<string, string | null>;
  private failedFileName: string | null = null;

  constructor(values: ReadonlyMap<string, string | null> = new Map()) {
    this.valuesByFileName = new Map(values);
  }

  write(fileName: string, sourceText: string): void {
    this.valuesByFileName.set(path.resolve(fileName), sourceText);
  }

  remove(fileName: string): void {
    this.valuesByFileName.set(path.resolve(fileName), null);
  }

  fail(fileName: string): void {
    this.failedFileName = path.resolve(fileName);
  }

  resume(): void {
    this.failedFileName = null;
  }

  clone(): MutableProjectSourceOverlay {
    const clone = new MutableProjectSourceOverlay(this.valuesByFileName);
    clone.failedFileName = this.failedFileName;
    return clone;
  }

  readFile(fileName: string): string | undefined {
    const resolved = path.resolve(fileName);
    if (resolved === this.failedFileName) {
      throw new Error('Injected project-source failure.');
    }
    return this.valuesByFileName.get(resolved) ?? undefined;
  }

  fileExists(fileName: string): boolean | undefined {
    const value = this.valuesByFileName.get(path.resolve(fileName));
    return value === undefined ? undefined : value !== null;
  }
}
