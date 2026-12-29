import path from 'node:path';
import ts from 'typescript';

import { localChecker, localScripts, type Snapshot } from '../type-system/local-script-checker.js';
import { parseBrowserTemplateFragmentDraft } from '../template/browser-template-parser.js';
import { BrowserTemplateDraftNodeKind, type BrowserTemplateNodeDraft } from '../template/browser-template-draft.js';
import { ExpressionParser } from '../expression/expression-parser.js';
import { ExpressionParseResultKind } from '../expression/parse-result-algebra.js';
import type { ExpressionAstNode, Identifier } from '../expression/ast.js';
import { readSourceImportBindings, readImportedExportName } from '../evaluation/import-bindings.js';

export type { Snapshot } from '../type-system/local-script-checker.js';

export interface LocalPreviewRequest {
  readonly template: Snapshot;
  /** Caller-limited local evidence only. No imports are read from disk. */
  readonly scripts: readonly Snapshot[];
  readonly offset: number;
}

export interface LocalMemberPreview {
  readonly kind: 'local-member';
  readonly owner: string;
  readonly basis: 'explicit' | 'convention';
  readonly expression: string;
  readonly name: string;
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly declaration: { readonly path: string; readonly start: number; readonly end: number };
}

interface Repeat {
  readonly alias: string;
  readonly items: readonly Identifier[];
}

function chain(node: ExpressionAstNode): readonly Identifier[] | null {
  const members: Identifier[] = [];
  while (node.$kind === 'AccessMember' && !node.optional) {
    members.push(node.name);
    node = node.object;
  }
  return node.$kind === 'AccessScope' && !node.ancestor && !node.authoredScopePath && !node.optional
    ? [node.name, ...members.reverse()] : null;
}

function readPath(html: string, offset: number, draft: ReturnType<typeof parseBrowserTemplateFragmentDraft>) {
  if (draft.issues.length) return null;
  const parser = new ExpressionParser();
  const matches: { steps: readonly Identifier[]; base: number; repeat: Repeat | null }[] = [];
  let hasLet = false;
  function consider(node: ExpressionAstNode, base: number, repeat: Repeat | null) {
    // The projected value can change type. Only the original receiver is
    // a source candidate, not the converter, its arguments or its result.
    while (node.$kind === 'BindingBehavior' || node.$kind === 'ValueConverter') node = node.expression;
    const steps = chain(node);
    if (!steps) return;
    const index = steps.findIndex(({ span }) => base + span.start <= offset && offset < base + span.end);
    if (index >= 0) matches.push({ steps: steps.slice(0, index + 1), base, repeat });
  }
  function visit(nodes: readonly BrowserTemplateNodeDraft[], parent: Repeat | null, blocked: boolean) {
    for (const node of nodes) {
      const loc = node.sourceLocation;
      if (node.nodeKind === BrowserTemplateDraftNodeKind.Text && !blocked && loc && loc.startOffset <= offset && offset < loc.endOffset) {
        const raw = html.slice(loc.startOffset, loc.endOffset);
        if (raw.replace(/\r\n?/g, '\n') !== node.text) continue;
        const parsed = parser.parseInterpolation(raw);
        if (parsed.kind === ExpressionParseResultKind.InterpolationSuccess) {
          for (const expr of parsed.ast.expressions) consider(expr, loc.startOffset, parent);
        }
      }
      if (node.nodeKind !== BrowserTemplateDraftNodeKind.Element) continue;
      if (node.tagName === 'let') hasLet = true;
      let repeat = parent;
      let stop = blocked || !loc || ['script', 'style', 'au-compose', 'textarea', 'au-slot'].includes(node.tagName);
      for (const attr of node.attributes) {
        if (attr.name === 'repeat.for') {
          const value = parser.parseIterator(attr.value);
          const items = value.kind === ExpressionParseResultKind.IteratorSuccess && chain(value.ast.iterable);
          if (repeat || !items || value.kind !== ExpressionParseResultKind.IteratorSuccess || value.ast.declaration.$kind !== 'BindingIdentifier'
            || value.trailingSplit) stop = true;
          else repeat = { alias: value.ast.declaration.name.name, items };
        }
        if (/^(with|promise|then|catch|as-custom-element|au-slot|slot|switch)(\.|$)/.test(attr.name)) stop = true;
      }
      for (const attr of node.attributes) {
        const range = attr.sourceLocation;
        if (stop || !range || offset < range.startOffset || offset >= range.endOffset
          || !/\.(?:bind|to-view|one-time|two-way|from-view)$/.test(attr.name)) continue;
        const raw = html.slice(range.startOffset, range.endOffset);
        const quote = raw.at(-1);
        const base = range.endOffset - 1 - attr.value.length;
        if ((quote !== '"' && quote !== "'") || html[base - 1] !== quote
          || html.slice(base, range.endOffset - 1) !== attr.value) continue;
        const value = parser.parsePropertyLike(attr.value);
        if (value.kind === ExpressionParseResultKind.ExpressionSuccess) consider(value.ast, base, repeat);
      }
      visit(node.templateContent?.children ?? node.children, repeat, stop);
    }
  }
  visit(draft.fragment.children, null, false);
  return hasLet || matches.length !== 1 ? null : matches[0]!;
}

const localImport = /^\.{1,2}[\\/]/;
const modules = new Set(['aurelia', '@aurelia/runtime-html']);
const decorators = new Set(['customElement']);

export function localTemplateOwner(files: Iterable<ts.SourceFile>, template: string) {
  const choices: { node: ts.ClassDeclaration; basis: 'explicit' | 'convention' }[] = [];
  for (const file of files) {
    const imports = new Set<string>();
    for (const statement of file.statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)
        || !statement.importClause?.name || statement.importClause.isTypeOnly) continue;
      const specifier = statement.moduleSpecifier.text;
      if (localImport.test(specifier) && path.resolve(path.dirname(file.fileName), specifier) === template) {
        imports.add(statement.importClause.name.text);
      }
    }
    const bindings = readSourceImportBindings(file, modules, decorators);
    for (const node of file.statements) {
      if (!ts.isClassDeclaration(node) || !node.name) continue;
      const tags = ts.getDecorators(node) ?? [];
      if (tags.length === 0 && !imports.size && node.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)
        && path.normalize(file.fileName).replace(/\.[jt]s$/, '.html') === template
        && !node.members.some(m => m.name && ts.isIdentifier(m.name) && m.name.text === '$au')) {
        choices.push({ node, basis: 'convention' });
      }
      for (const { expression } of tags) {
        if (!ts.isCallExpression(expression)
          || readImportedExportName(expression.expression, bindings, decorators) !== 'customElement') continue;
        const arg = expression.arguments[0];
        if (!arg || !ts.isObjectLiteralExpression(arg)
          || arg.properties.some(p => !p.name || !ts.isIdentifier(p.name))) continue;
        const fields = arg.properties.filter(p => p.name && ts.isIdentifier(p.name) && p.name.text === 'template');
        const field = fields.length === 1 && fields[0];
        if (!field) continue;
        const id = ts.isShorthandPropertyAssignment(field) && !field.objectAssignmentInitializer ? field.name
          : ts.isPropertyAssignment(field) && ts.isIdentifier(field.initializer) ? field.initializer : null;
        if (id && imports.has(id.text)) choices.push({ node, basis: 'explicit' });
      }
    }
    if (imports.size && !choices.some(c => c.node.getSourceFile() === file)) return null;
  }
  return choices.length === 1 ? choices[0]! : null;
}

/** Read a *candidate declaration* only. No disk IO, code execution, authority, diagnostics or edits.
 * A fresh, deliberately incomplete checker belongs only to the caller's supplied text. */
export function previewLocalMember(
  { template, scripts, offset }: LocalPreviewRequest,
  draft = parseBrowserTemplateFragmentDraft(template.text),
): LocalMemberPreview | null {
  if (!path.isAbsolute(template.path) || !template.path.endsWith('.html')) return null;
  const selection = readPath(template.text, offset, draft);
  if (!selection) return null;
  const byName = localScripts(scripts);
  if (!byName) return null;
  const owner = localTemplateOwner(byName.values(), path.normalize(template.path));
  if (!owner?.node.name) return null;
  const checker = localChecker(byName, owner.node.getSourceFile(), scripts);
  if (!checker) return null;
  const { steps, repeat, base } = selection;
  const item = repeat?.alias === steps[0]?.name ? repeat : null;
  const names = (item ? steps.slice(1) : steps).map(step => step.name);
  const collection = item?.items.map(step => step.name);
  const contextual = (name: string) => /^\$(?:this|parent|host|event|index|first|last|middle|odd|even|length|previous|context|root|current|args|item)$/.test(name);
  if (names.some(contextual) || collection?.some(contextual)) return null;
  const result = checker.member(owner.node.name, names, collection);
  if (!result) return null;
  const token = steps.at(-1)!;
  const start = base + token.span.start, end = base + token.span.end;
  if (template.text.slice(start, end) !== token.name) return null;
  const { name, type } = result;
  const file = name.getSourceFile();
  if (name.getText(file) !== token.name) return null;
  return { kind: 'local-member', owner: owner.node.name.text, basis: owner.basis, name: token.name, type, start, end,
    expression: steps.map(s => s.name).join('.'),
    declaration: { path: path.normalize(file.fileName), start: name.getStart(file), end: name.end } };
}
