import {
  CustomElementTemplateModuleRole,
  parseBrowserTemplateFragmentDraft,
  type TemplateCompilerCompiledHandoffAttribute,
  type TemplateCompilerCompiledHandoffValue,
} from '@aurelia-ls/semantic-runtime/browser-template';
import { AotArtifactError } from './template-module-emitter.js';
import { diagnosticSiteForText } from './compilation-diagnostics.js';

/** A bundler selects authored static attributes. Null removes an opt-out marker; strings remain literal. */
export type AotTemplateAssetResolver = (
  sourcePath: string,
  tagName: string,
  attributes: ReadonlyMap<string, string>,
) => readonly {
  readonly name: string;
  readonly parts: readonly (string | { readonly specifier: string })[] | null;
}[];

export interface TemplateAssetPlan {
  readonly imports: readonly string[];
  readonly values: ReadonlyMap<TemplateCompilerCompiledHandoffAttribute, string | null>;
}

/**
 * Join the bundler's HTML-input policy to the final DOM by authored span, never by URL spelling.
 * Hook-created lookalikes and inline JS strings are not inputs to the HTML loader. A consumed binding or
 * rewritten asset needs a different guarantee: don't silently emit the original, unprocessed URL.
 */
export function planTemplateAssets(
  handoff: TemplateCompilerCompiledHandoffValue,
  sourcePath: string,
  sourceText: string,
  resolve: AotTemplateAssetResolver | undefined,
): TemplateAssetPlan | undefined {
  if (resolve == null || handoff.address.sourceAttachment?.templateModuleRole === CustomElementTemplateModuleRole.InlineValue) {
    return undefined;
  }
  const resolveElement = resolve;
  const imports = new Map<string, string>();
  const values = new Map<TemplateCompilerCompiledHandoffAttribute, string | null>();
  const byStart = new Map<number, TemplateCompilerCompiledHandoffAttribute[]>();
  for (const { tree } of handoff.definitions) {
    for (const attribute of tree.attributes) {
      const start = attribute.source?.start;
      if (start == null) continue;
      const group = byStart.get(start);
      if (group == null) byStart.set(start, [attribute]);
      else group.push(attribute);
    }
  }

  const draft = parseBrowserTemplateFragmentDraft(sourceText);
  function visit(nodes: typeof draft.fragment.children): void {
    for (const node of nodes) {
      if (!('attributes' in node)) continue;
      const attributes = new Map(node.attributes.map(a => [a.prefix == null ? a.name : `${a.prefix}:${a.name}`, a]));
      const requests = resolveElement(sourcePath, node.tagName, new Map([...attributes].map(([key, attr]) => [key, attr.value])));
      for (const { name, parts } of requests) {
        const input = attributes.get(name);
        const loc = input?.sourceLocation;
        const matches = loc == null ? [] : (byStart.get(loc.startOffset) ?? []).filter(attr =>
          attr.source?.end === loc.endOffset && attr.value === input?.value
          && (attr.prefix == null ? attr.name : `${attr.prefix}:${attr.name}`) === name);
        if (matches.length === 0 || matches.some(attr => attr.observedByHook)) {
          const site = diagnosticSiteForText(sourcePath, sourceText, loc?.startOffset, loc?.endOffset);
          const reason = matches.length === 0 ? 'has no unchanged static DOM attribute'
            : 'was observed by processContent before its bundled value was available';
          throw new AotArtifactError('AOT_ARTIFACT_UNSUPPORTED_VALUE',
            `Cannot deliver template asset at ${site.label}: <${node.tagName}> ${name} ${reason}. `
              + 'Import the URL in component code and bind it instead.', sourcePath, site);
        }
        const value = parts == null ? null : parts.map(part => {
          if (typeof part === 'string') return JSON.stringify(part);
          let variable = imports.get(part.specifier);
          if (variable == null) {
            variable = `$aotAsset${imports.size}`;
            imports.set(part.specifier, variable);
          }
          return variable;
        }).join(' + ');
        for (const match of matches) values.set(match, value);
      }
      visit(node.children);
      if (node.templateContent != null) visit(node.templateContent.children);
    }
  }
  visit(draft.fragment.children);
  return {
    imports: [...imports].map(([specifier, variable]) => `import ${variable} from ${JSON.stringify(specifier)};`),
    values,
  };
}
