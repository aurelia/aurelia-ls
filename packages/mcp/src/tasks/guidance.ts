import { searchAureliaPatternMenuItems } from '@aurelia-ls/patterns';
import { z } from 'zod/v4';
import {
  defineAureliaOperation as operation, docsFetch, docsSearch, patternExample, projectAureliaMcpToolResult,
} from '../tools.js';
import { docsFetchInputSchema, docsSearchInputSchema } from '../tool-schemas.js';

const names = { docsSearch: 'aurelia_find_guidance', docsFetch: 'aurelia_read_guidance' };

export function guidanceTasks() {
  return [
    operation(names.docsSearch, 'Search Aurelia guidance',
      'Find offline framework documentation and curated coding examples. Return selectors for aurelia_read_guidance.',
      docsSearchInputSchema, input => {
        const { value, ...response } = docsSearch({ ...input, page: { ...input.page, size: input.page?.size ?? 4 } }, names);
        const patterns = input.page?.cursor || input.documentPathPrefix ? [] : searchAureliaPatternMenuItems(input.query);
        const text = [value.displayText, ...patterns.map(row => `Pattern ${row.title}: patternId=${row.patternId}`)].join('\n');
        const { query, source, items, page, nextCall } = value;
        return projectAureliaMcpToolResult({
          ...response, tool: names.docsSearch, value: { query, source, items, page, nextCall, patterns },
        }, text);
      }),
    operation(names.docsFetch, 'Read documentation or example code',
      'Read one offline docs page, section or multi-file Pattern returned by aurelia_find_guidance.',
      {
        patternId: z.string().min(1).optional().describe('Read a Pattern by ID instead of a document.'),
        documentPath: z.string().min(1).optional().describe('Exact documentPath from aurelia_find_guidance.'),
        sectionAnchor: docsFetchInputSchema.sectionAnchor.describe('Exact sectionAnchor returned by aurelia_find_guidance.'),
        maxChars: docsFetchInputSchema.maxChars,
      },
      input => {
        if (input.patternId != null) {
          if (input.documentPath != null || input.sectionAnchor != null || input.maxChars != null) {
            throw new Error('Supply only patternId or the document selectors.');
          }
          const { value, ...response } = patternExample({ patternId: input.patternId }, names.docsSearch);
          return projectAureliaMcpToolResult({
            ...response, tool: names.docsFetch, value: {
              ...value, support: { refs: value.support.refs, followUp: [{ tool: 'aurelia_check', reason: 'Check the adapted project after saving.' }] },
            },
          });
        }
        if (input.documentPath == null) throw new Error('Supply a patternId or documentPath from aurelia_find_guidance.');
        return projectAureliaMcpToolResult({ ...docsFetch({ ...input, documentPath: input.documentPath }, names.docsSearch), tool: names.docsFetch });
      }),
  ];
}
