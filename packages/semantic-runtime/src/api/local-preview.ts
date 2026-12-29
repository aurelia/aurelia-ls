// A candidate source declaration is not a resource resolution. The editor
// can use this while the application question is outstanding. No kernel
// handle, diagnostic, edit or navigation authority is issued on this path.
import path from 'node:path';
import ts from 'typescript';
import { readImportedExportName, readSourceImportBindings, resolveValueAlias, type SourceImportBindings } from '../evaluation/import-bindings.js';
import { hasStaticModifier, readEffectiveObjectProperty, unwrapExpression } from '../evaluation/ts-syntax.js';
import { bindableAttributeNameForProperty } from '../resources/bindable-attribute.js';
import { BrowserTemplateDraftNodeKind, type BrowserTemplateNodeDraft } from '../template/browser-template-draft.js';
import { parseBrowserTemplateFragmentDraft } from '../template/browser-template-parser.js';
import {
  localChecker, localScripts, localTemplateOwner, previewLocalMember,
  type LocalMemberPreview, type LocalPreviewRequest,
} from './local-template-member.js';

export type { LocalPreviewRequest, Snapshot } from './local-template-member.js';

interface Site {
  readonly tag: string;
  readonly attribute?: string;
  readonly start: number;
  readonly end: number;
}

export interface LocalDeclaration extends Site {
  readonly kind: 'element' | 'attribute' | 'bindable';
  readonly owner: string;
  readonly property?: string;
  readonly type?: string;
  readonly declaration: { readonly path: string; readonly start: number; readonly end: number };
}

const modules = new Set(['aurelia', '@aurelia/runtime-html']);
const decorators = new Set(['customElement', 'customAttribute', 'bindable']);

function declarationSite(draft: ReturnType<typeof parseBrowserTemplateFragmentDraft>, offset: number): Site | null {
  const html = draft.markup;
  const hits: Site[] = [];
  function visit(nodes: readonly BrowserTemplateNodeDraft[]) {
    for (const node of nodes) {
      if (node.nodeKind !== BrowserTemplateDraftNodeKind.Element || node.namespaceUri !== 'http://www.w3.org/1999/xhtml') continue;
      const tag = node.tagName;
      if (tag === 'script' || tag === 'style' || node.attributes.some(a =>
        a.name === 'as-element' || a.name === 'as-custom-element')) continue;
      for (const loc of [node.startTagSourceLocation, node.endTagSourceLocation]) {
        if (!loc) continue;
        const start = loc.startOffset + (loc === node.startTagSourceLocation ? 1 : 2);
        const end = start + tag.length;
        if (offset >= start && offset < end && html.slice(start, end).toLowerCase() === tag) {
          hits.push({ tag, start, end });
        }
      }
      for (const attr of node.attributes) {
        const start = attr.sourceLocation?.startOffset;
        if (start == null) continue;
        const name = /^([a-z][\w-]*)(?:\.(?:bind|to-view|from-view|two-way|one-time))?$/.exec(attr.name)?.[1];
        if (!name || offset < start || offset >= start + name.length) continue;
        if (html.slice(start, start + attr.name.length).toLowerCase() !== attr.name) continue;
        hits.push({ tag, attribute: name, start, end: start + name.length });
      }
      visit(node.templateContent?.children ?? node.children);
    }
  }
  visit(draft.fragment.children);
  return hits.length === 1 ? hits[0]! : null;
}

function literal(expr: ts.Expression | null | undefined) {
  const v = expr && unwrapExpression(expr);
  return v && ts.isStringLiteralLike(v) ? v.text : undefined;
}

function annotations(node: ts.ClassDeclaration | ts.ClassElement, imports: SourceImportBindings) {
  if (!ts.canHaveDecorators(node)) return [];
  return (ts.getDecorators(node) ?? []).map(({ expression }) => {
    const call = ts.isCallExpression(expression) ? expression : undefined;
    const name = readImportedExportName(call?.expression ?? expression, imports, decorators);
    return { name, argument: call?.arguments[0] };
  });
}

function bindables(node: ts.ClassDeclaration, imports: SourceImportBindings, attr: string) {
  return node.members.filter(member => {
    if ((!ts.isPropertyDeclaration(member) && !ts.isGetAccessorDeclaration(member))
      || !ts.isIdentifier(member.name) || hasStaticModifier(member)) return false;
    const name = member.name.text;
    return annotations(member, imports).some(a => {
      if (a.name !== 'bindable') return false;
      if (!a.argument) return bindableAttributeNameForProperty(name) === attr;
      if (!ts.isObjectLiteralExpression(a.argument)) return false;
      const alias = readEffectiveObjectProperty(a.argument, 'attribute');
      return (alias === undefined ? bindableAttributeNameForProperty(name) : literal(alias)) === attr;
    });
  });
}

interface Match { owner: ts.ClassDeclaration; candidate: LocalDeclaration }

function declarations(file: ts.SourceFile, site: Site): Match[] {
  const matches: Match[] = [];
  const imports = readSourceImportBindings(file, modules, decorators);
  for (const owner of file.statements) {
    if (!ts.isClassDeclaration(owner) || !owner.name) continue;
    const name = owner.name.text;
    const span = (token: ts.Node) => ({ path: path.normalize(file.fileName), start: token.getStart(file), end: token.end });
    for (const annotation of annotations(owner, imports)) {
      const arg = annotation.argument;
      if (!arg) continue;
      const declared = literal(ts.isObjectLiteralExpression(arg) ? readEffectiveObjectProperty(arg, 'name') : arg);
      if (!declared) continue;
      if (annotation.name === 'customAttribute' && site.attribute === declared) {
        matches.push({ owner, candidate: { ...site, kind: 'attribute', owner: name, declaration: span(owner.name) } });
      }
      if (annotation.name === 'customElement' && site.tag === declared) {
        matches.push({ owner, candidate: { ...site, kind: 'element', owner: name, declaration: span(owner.name) } });
      }
    }
  }
  return matches;
}

// Two neighbouring scripts often declare the same name. Don't choose
// the first file. A literal dependencies entry on the paired class is
// independent source evidence, including across transparent re-exports.
function chooseOwner(
  request: LocalPreviewRequest, matches: readonly Match[], files: ReadonlyMap<string, ts.SourceFile>,
): Match | null {
  if (matches.length <= 1) return matches[0] ?? null;
  const owner = localTemplateOwner(files.values(), path.normalize(request.template.path));
  if (owner?.basis !== 'explicit') return null;
  const root = owner.node.getSourceFile();
  const options = annotations(owner.node, readSourceImportBindings(root, modules, decorators))
    .find(a => a.name === 'customElement')?.argument;
  if (!options || !ts.isObjectLiteralExpression(options)) return null;
  const deps = readEffectiveObjectProperty(options, 'dependencies');
  if (!deps || !ts.isArrayLiteralExpression(deps) || !deps.elements.every(ts.isIdentifier)) return null;
  const checker = localChecker(files, root, request.scripts);
  if (!checker) return null;
  const declared = new Set<ts.Declaration>();
  for (const entry of deps.elements) {
    const symbol = checker.getSymbolAtLocation(entry);
    if (!symbol) return null;
    // A type-only import or re-export cannot select a runtime dependency.
    const target = resolveValueAlias(checker, symbol);
    if (target?.valueDeclaration) declared.add(target.valueDeclaration);
  }
  const direct = matches.filter(m => declared.has(m.owner));
  return direct.length === 1 ? direct[0]! : null;
}

function candidateFor(request: LocalPreviewRequest, site: Site): LocalDeclaration | null {
  const files = localScripts(request.scripts);
  if (!files) return null;
  const matches = [...files.values()].flatMap(file => declarations(file, site));
  // Select the tag before asking about its bindables. An attribute on an
  // unrelated class must never make that class win on the very same tag.
  const element = chooseOwner(request, matches.filter(m => m.candidate.kind === 'element'), files);
  const attributes = matches.filter(m => m.candidate.kind === 'attribute');
  if (!element || !site.attribute) return (element ?? chooseOwner(request, attributes, files))?.candidate ?? null;
  const file = element.owner.getSourceFile();
  const fields = bindables(element.owner, readSourceImportBindings(file, modules, decorators), site.attribute);
  if (!fields.length) return chooseOwner(request, attributes, files)?.candidate ?? null;
  const field = fields[0];
  if (attributes.length || fields.length !== 1 || !field || !field.name || !ts.isIdentifier(field.name)) return null;
  const type = ts.isPropertyDeclaration(field) || ts.isGetAccessorDeclaration(field)
    ? field.type?.getText(file) : undefined;
  return {
    ...site, kind: 'bindable', owner: element.candidate.owner, property: field.name.text,
    type: ts.isPropertyDeclaration(field) && field.questionToken && type ? type + ' | undefined' : type,
    declaration: { path: path.normalize(file.fileName), start: field.name.getStart(file), end: field.name.end },
  };
}

export function previewLocalDeclaration(request: LocalPreviewRequest): LocalDeclaration | LocalMemberPreview | null {
  if (!Number.isSafeInteger(request.offset) || request.offset < 0 || request.offset >= request.template.text.length) return null;
  const draft = parseBrowserTemplateFragmentDraft(request.template.text);
  if (draft.issues.length) return null;
  const site = declarationSite(draft, request.offset);
  return site ? candidateFor(request, site) : previewLocalMember(request, draft);
}
