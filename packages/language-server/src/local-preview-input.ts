import type { Snapshot } from "@aurelia-ls/semantic-runtime/local-preview";
import path from "node:path";

export interface PreviewInput {
  readonly root: string;
  readonly template: Snapshot;
  readonly scripts: readonly Snapshot[];
  readonly offset: number;
  readonly allowConvention: boolean;
}

export interface PreviewLine {
  readonly start: number;
  readonly end: number;
  readonly summary: string;
  readonly assumption: string;
}

// Only neighbours of the current template. No package search or project scan.
export const maxTemplate = 256 * 1024;
export const maxScripts = 128;
export const maxBytes = 2 * 1024 * 1024;
export const scriptName = (name: string) => /\.[jt]sx?$/i.test(name);
export function fileKey(file: string) {
  const native = path.normalize(file);
  return process.platform === "win32" ? native.toLowerCase() : native;
}
