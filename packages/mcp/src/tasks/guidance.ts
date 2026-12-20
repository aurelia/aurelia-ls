import { searchAureliaPatternMenuItems, type PatternFollowUp } from '@aurelia-ls/patterns';
import { bindSemanticRuntimePageInput, pageSemanticRuntimeRows, type SemanticRuntimePageInput } from '@aurelia-ls/semantic-runtime';
import { z } from 'zod/v4';
import { docsSourceText } from '../docs-runtime.js';
import {
  defineAureliaOperation as operation, docsFetch, docsFetchDisplayText, docsSearch, localToolResponse,
  patternExample, projectAureliaMcpToolResult,
} from '../tools.js';
import { docsFetchInputSchema, docsSearchInputSchema } from '../tool-schemas.js';

const names = { docsSearch: 'aurelia_find_guidance', docsFetch: 'aurelia_read_guidance' };

// A Pattern rank or heading ordinal is not a docs search offset. Bind
// each continuation to its selector and the actual ordered catalog.
function catalogPage<T>(
  items: readonly T[], request: SemanticRuntimePageInput,
  selector: { view: 'patterns'; query?: string } | { view: 'outline'; documentPath: string },
) {
  const { rows, page } = pageSemanticRuntimeRows(items, bindSemanticRuntimePageInput(request, {
    queryKey: JSON.stringify(selector), epochKey: JSON.stringify(items), orderingKey: 'guidance-v1',
  }, { maxSize: 20, maxRowsJsonBytes: 5 * 1024 }));
  if (page.cursorProblem) throw new Error(`Invalid or stale cursor. Restart view=${selector.view} without a cursor.`);
  const nextCall = page.nextCursor == null ? null : {
    name: selector.view === 'patterns' ? names.docsSearch : names.docsFetch,
    arguments: { ...selector, page: { size: page.size || 8, cursor: page.nextCursor } },
  };
  return { rows, page, nextCall };
}

function patternPage(query: string | undefined, request: SemanticRuntimePageInput) {
  const matches = searchAureliaPatternMenuItems(query);
  const { rows, page, nextCall } = catalogPage(matches, request, { view: 'patterns', query });
  return {
    page, patterns: rows, nextCall,
    lines: [
      `Curated Patterns: ${rows.length} of ${matches.length}. Fetch with ${names.docsFetch}:`,
      ...rows.map(row => `${row.title}: patternId=${row.patternId}`),
      ...(nextCall ? ['Next Patterns call: ' + JSON.stringify(nextCall)] : []),
    ],
  };
}

function patternFollowUp(hints: readonly PatternFollowUp[] = []) {
  const tasks = [{ tool: 'aurelia_check', reason: 'Check the adapted project after saving.' }];
  if (hints.some(hint => hint.tool === 'aurelia_router_overview')) {
    tasks.push({ tool: 'aurelia_map', reason: 'Find the configured routes and their source. Verify navigation in the app.' });
  }
  if (hints.some(hint => hint.tool === 'aurelia_template_diagnostics' || hint.queryKind?.startsWith('binding-'))) {
    tasks.push({ tool: 'aurelia_explain', reason: 'Inspect the adapted binding in its actual template scope.' });
  }
  return tasks;
}

function outline(documentPath: string, request: SemanticRuntimePageInput) {
  const { value } = docsFetch({ documentPath, maxChars: 1000 }, names.docsSearch);
  const { title, source, availableSections, cautions } = value;
  const { rows, page, nextCall } = catalogPage(availableSections, { ...request, size: request.size ?? 8 },
    { view: 'outline', documentPath });
  const text = [
    `${title}: ${rows.length} of ${page.totalRows} headings. Fetch with ${names.docsFetch} (omit view and page).`,
    docsSourceText(source), ...cautions,
    ...rows.map(({ headingPath, sectionAnchor }) =>
      `${headingPath.join(' / ') || title}: ${JSON.stringify({ documentPath, sectionAnchor })}`),
    ...(nextCall ? ['Next call: ' + JSON.stringify(nextCall)] : []),
  ].join('\n');
  return projectAureliaMcpToolResult(localToolResponse(names.docsFetch, {
    view: 'outline', documentPath, title, source, cautions, availableSections: rows, page, nextCall,
  }), text);
}

export function guidanceTasks() {
  return [
    operation(names.docsSearch, 'Search Aurelia guidance',
      'Search offline docs and curated examples. Supply query or view=patterns. Omit documentPathPrefix for Patterns. Follow nextCall for docs, patternCall for more Patterns. Read with aurelia_read_guidance.',
      {
        ...docsSearchInputSchema,
        query: z.string().trim().min(1).optional().describe('Search text. Omit only with view=patterns for the full catalog.'),
        view: z.literal('patterns').optional().describe('Only Patterns. In this view nextCall pages the catalog.'),
      },
      input => {
        const { query, documentPathPrefix, page: request } = input;
        if (input.view === 'patterns') {
          if (documentPathPrefix != null) throw new TypeError('Omit documentPathPrefix for view=patterns.');
          const { lines, ...result } = patternPage(query, { ...request, size: request?.size ?? 8 });
          return projectAureliaMcpToolResult(localToolResponse(names.docsSearch, {
            view: input.view, query, ...result,
          }), lines.join('\n'));
        }
        if (!query) throw new TypeError('Supply query for docs and examples, or use view=patterns to browse.');
        const size = Math.min(request?.size ?? 4, 6);
        const { value, ...response } = docsSearch({ query, documentPathPrefix, page: { ...request, size } }, names);
        const { source, items, page } = value;
        const preview = request?.cursor || documentPathPrefix ? null : patternPage(query, { size: Math.min(size, 4) });
        const start = size === 0 && page.totalRows ? {
          name: names.docsSearch, arguments: { query, documentPathPrefix, page: { ...request, size: 4 } },
        } : null;
        const text = [value.displayText, ...(start ? ['Next call: ' + JSON.stringify(start)] : []),
          ...(preview?.lines ?? [])].join('\n');
        return projectAureliaMcpToolResult({
          ...response, tool: names.docsSearch, value: {
            query, source, items, page, nextCall: value.nextCall ?? start,
            patterns: preview?.patterns ?? [], patternPage: preview?.page ?? null, patternCall: preview?.nextCall ?? null,
          },
        }, text);
      }),
    operation(names.docsFetch, 'Read documentation or example code',
      'Read an offline excerpt or Pattern from aurelia_find_guidance. Supply patternId alone or documentPath. Follow outlineCall for every selectable heading.',
      {
        patternId: z.string().min(1).optional().describe('Read a Pattern by ID instead of a document.'),
        documentPath: z.string().min(1).optional().describe('Exact documentPath from aurelia_find_guidance.'),
        sectionAnchor: docsFetchInputSchema.sectionAnchor.describe('Exact sectionAnchor returned by aurelia_find_guidance.'),
        maxChars: docsFetchInputSchema.maxChars,
        view: z.literal('outline').optional().describe('List headings for documentPath instead of fetching content.'),
        page: docsSearchInputSchema.page.describe('Only for view=outline. Follow nextCall to page through headings.'),
      },
      input => {
        if (input.patternId != null) {
          if (input.documentPath != null || input.sectionAnchor != null || input.maxChars != null || input.view || input.page) {
            throw new Error('Supply only patternId or the document selectors.');
          }
          const { value, ...response } = patternExample({ patternId: input.patternId }, names.docsSearch);
          return projectAureliaMcpToolResult({
            ...response, tool: names.docsFetch, value: {
              ...value, support: { refs: value.support.refs, followUp: patternFollowUp(value.support.followUp) },
            },
          });
        }
        const { documentPath, sectionAnchor, maxChars, page, view } = input;
        if (!documentPath) throw new Error('Supply a patternId or documentPath from aurelia_find_guidance.');
        if (view === 'outline') {
          if (sectionAnchor != null || maxChars != null) throw new Error('Omit sectionAnchor and maxChars for view=outline.');
          return outline(documentPath, page ?? {});
        }
        if (page) throw new Error('Use page only with view=outline and documentPath.');
        // A character budget does not limit heading metadata. Keep the
        // excerpt and adjacent selectors small; the full outline is paged.
        const { value } = docsFetch({ documentPath, sectionAnchor, maxChars: maxChars ?? 3200 }, names.docsSearch);
        const sections = value.sections.slice(0, 5);
        const availableSectionCount = value.availableSections.length;
        const outlineCall = availableSectionCount > 5
          ? { name: names.docsFetch, arguments: { documentPath, view: 'outline' } } : null;
        const start = outlineCall ? value.availableSections.findIndex(s => s.sectionAnchor === sections.at(-1)?.sectionAnchor) : 0;
        const excerpt = {
          ...value, sections, availableSectionCount, outlineCall,
          availableSections: value.availableSections.slice(start, start + 5),
          truncated: value.truncated || sections.length < value.sections.length,
        };
        const displayText = [docsFetchDisplayText(excerpt), docsSourceText(value.source),
          ...(outlineCall ? [`Browse all ${availableSectionCount} headings: ` + JSON.stringify(outlineCall)] : []),
        ].join('\n');
        return projectAureliaMcpToolResult(localToolResponse(names.docsFetch, { ...excerpt, displayText }));
      }),
  ];
}
