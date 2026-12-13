import { defaultTreeAdapter, parseFragment, type DefaultTreeAdapterTypes } from 'parse5';
import { stripTemplateSourceRanges } from './template-source-text.js';
import type { TemplateSourceOffsetMap } from './custom-element-definition.js';

export class HtmlTemplateMetadataImport {
  constructor(
    readonly specifier: string,
    readonly aliases: ReadonlyMap<string, string>,
    readonly sourceStart: number,
    readonly sourceEnd: number,
  ) {}
}

export class HtmlTemplateMetadata {
  constructor(
    readonly markup: string,
    readonly sourceMap: TemplateSourceOffsetMap | null,
    readonly imports: readonly HtmlTemplateMetadataImport[],
    readonly hasSlot: boolean,
    readonly firstDefinitionDeclaration: HtmlTemplateDefinitionDeclaration | null = null,
  ) {}
}

/** A convention header contribution, not a local template's own bindable or a usage attribute. */
export interface HtmlTemplateDefinitionDeclaration {
  readonly name: 'bindable' | 'alias' | 'capture' | 'containerless' | 'use-shadow-dom';
  readonly start: number;
  readonly end: number;
}

export function readHtmlTemplateMetadata(rawMarkup: string): HtmlTemplateMetadata {
  if (!/<(?:import|require|slot)(?=[\t\n\f\r />])/i.test(rawMarkup)
    && !/(?:bindable|alias|capture|containerless|use-shadow-dom)/i.test(rawMarkup)) {
    return new HtmlTemplateMetadata(rawMarkup, null, [], false);
  }
  const root = parseFragment(rawMarkup, { sourceCodeLocationInfo: true });
  const pending = [...root.childNodes].reverse();
  const removedRanges: Array<readonly [number, number]> = [];
  const imports: HtmlTemplateMetadataImport[] = [];
  let hasSlot = false;
  let firstDefinitionDeclaration: HtmlTemplateDefinitionDeclaration | null = null;
  while (pending.length > 0) {
    const node = pending.pop()!;
    if (!defaultTreeAdapter.isElementNode(node)) continue;
    if (node.tagName === 'template' && node.attrs.some(attribute => attribute.name === 'as-custom-element')) continue;
    firstDefinitionDeclaration ??= definitionDeclaration(node);
    if (node.tagName === 'slot') hasSlot = true;
    if (node.tagName === 'import' || node.tagName === 'require') {
      const location = node.sourceCodeLocation;
      if (location?.startTag != null) {
        const { startOffset, endOffset } = location.startTag;
        removedRanges.push([startOffset, endOffset]);
        if (location.endTag != null) removedRanges.push([location.endTag.startOffset, location.endTag.endOffset]);
        const from = node.attrs.find(attribute => attribute.name === 'from')?.value;
        if (from) {
          const aliases = new Map<string, string>();
          for (const { name, value } of node.attrs) {
            if (name === 'as') aliases.set('__MAIN__', value);
            else if (name.endsWith('.as')) aliases.set(name.slice(0, -3), value);
          }
          imports.push(new HtmlTemplateMetadataImport(from, aliases, startOffset, endOffset));
        }
      }
    }
    const children = 'content' in node ? node.content.childNodes : node.childNodes;
    for (let i = children.length - 1; i >= 0; i--) pending.push(children[i]!);
  }
  const stripped = stripTemplateSourceRanges(rawMarkup, removedRanges);
  return new HtmlTemplateMetadata(stripped.markup, stripped.sourceMap, imports, hasSlot, firstDefinitionDeclaration);
}

/** plugin-conventions stripMetaData emits these as module exports, not template content. */
function definitionDeclaration(node: DefaultTreeAdapterTypes.Element): HtmlTemplateDefinitionDeclaration | null {
  const template = node.tagName === 'template';
  const location = node.sourceCodeLocation;
  if (location == null) return null;
  const attributes = template ? node.attrs : [
    { name: node.tagName, value: node.attrs.find(attribute => attribute.name === 'name')?.value ?? '' },
  ];
  for (const { name, value } of attributes) {
    if (name !== 'bindable' && name !== 'alias' && name !== 'capture'
      && name !== 'containerless' && name !== 'use-shadow-dom') continue;
    if (name === 'bindable' && !template && !value) continue;
    if ((name === 'alias' || (template && name === 'bindable')) && !value.split(',').some(entry => entry.trim())) continue;
    const site = template ? location.attrs?.[name] : location.startTag;
    if (site != null) return { name, start: site.startOffset, end: site.endOffset };
  }
  return null;
}
