import path from 'node:path';

import type { SemanticSourceReference } from '@aurelia-ls/semantic-runtime';
import type { TemplateCompilerCompiledHandoffScopeRead } from '@aurelia-ls/semantic-runtime/browser-template';
import { SourceMap, type SourceMapSegment } from 'magic-string';

import type { AotRawSourceMap, AotTemplateModuleEmissionRequest } from './template-module-emitter.js';

/** UTF-16 range of one emitted instruction literal, before bundling, paired with its actual compiler read. */
export interface AotGeneratedBindingRead {
  readonly start: number;
  readonly end: number;
  readonly read: TemplateCompilerCompiledHandoffScopeRead;
  readonly targetProperty: string | null;
}

/** Plain strings are generated scaffolding. Keep operation boundaries through nested literals. */
export type TemplateCode =
  | string
  | {
      readonly code: string;
      readonly source: SemanticSourceReference | null;
      readonly binding?: Pick<AotGeneratedBindingRead, 'read' | 'targetProperty'>;
    }
  | readonly TemplateCode[];

export function joinTemplateCode(parts: readonly TemplateCode[], separator: string): TemplateCode {
  const result: TemplateCode[] = [];
  for (const part of parts) {
    if (result.length !== 0) result.push(separator);
    result.push(part);
  }
  return result;
}

export function createAotRawSourceMap(
  request: AotTemplateModuleEmissionRequest,
  generatedFileSuffix: string,
  mappings: SourceMapSegment[][] = [[[0]]],
): AotRawSourceMap {
  const fields = {
    file: `${request.sourcePath}${generatedFileSuffix}`,
    sources: [request.sourcePath],
    sourcesContent: [request.sourceText],
    names: [],
  };
  return { version: 3, ...fields, mappings: new SourceMap({ ...fields, mappings }).mappings };
}

/** Materialize code and its single-source map in the same pass, without searching generated text. */
export function emitTemplateModule(
  lines: readonly TemplateCode[],
  request: AotTemplateModuleEmissionRequest,
  suffix: string,
): { code: string; map: AotRawSourceMap; bindingReads: readonly AotGeneratedBindingRead[] } {
  const starts = [0];
  for (const match of request.sourceText.matchAll(/\r\n|[\r\n\u2028\u2029]/gu)) {
    starts.push(match.index + match[0].length);
  }
  const sourcePath = path.resolve(request.sourcePath);
  const chunks: string[] = [];
  const bindingReads: AotGeneratedBindingRead[] = [];
  let offset = 0;
  let column = 0;
  let line: SourceMapSegment[] = [[0]];
  const mappings = [line];

  function write(part: TemplateCode): void {
    if (typeof part !== 'string' && !('code' in part)) {
      for (const child of part) write(child);
      return;
    }
    const text = typeof part === 'string' ? part : part.code;
    const source = typeof part === 'string' ? null : part.source;
    // The handoff has already projected parser spans through inline escapes and HTML decoding.
    // A generated address may have an authored anchor but that is not an exact operation span.
    if (source?.kind === 'source-span-address' && source.path != null
      && source.start != null && source.end != null && source.start >= 0
      && source.start < source.end && source.end <= request.sourceText.length
      && path.resolve(request.projectRoot, source.path) === sourcePath) {
      let low = 0;
      let high = starts.length;
      while (low + 1 < high) {
        const mid = (low + high) >>> 1;
        if (starts[mid]! <= source.start) low = mid;
        else high = mid;
      }
      if (line.at(-1)?.[0] === column) line.pop();
      line.push([column, 0, low, source.start - starts[low]!]);
      if (typeof part !== 'string' && part.binding != null) {
        bindingReads.push({ start: offset, end: offset + text.length, ...part.binding });
      }
    }
    chunks.push(text);
    offset += text.length;
    let start = 0;
    for (const match of text.matchAll(/\r\n|[\r\n\u2028\u2029]/gu)) {
      // Explicit unmapped segments survive line folding in Vite; empty lines can inherit
      // the previous operation after minification. Multiline helper bodies have no source.
      line = [[0]];
      mappings.push(line);
      start = match.index + match[0].length;
      column = 0;
    }
    column += text.length - start;
    if (line.at(-1)!.length !== 1) line.push([column]);
  }

  write(joinTemplateCode(lines, '\n'));
  return { code: chunks.join(''), map: createAotRawSourceMap(request, suffix, mappings), bindingReads };
}
