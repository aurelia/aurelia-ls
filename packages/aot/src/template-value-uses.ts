import path from 'node:path';

import type { SemanticApp } from '@aurelia-ls/semantic-runtime';
import {
  CustomElementTemplateModuleRole,
  type TemplateCompilerCompiledHandoffValue,
} from '@aurelia-ls/semantic-runtime/browser-template';
import ts from 'typescript';

import { diagnosticSiteForText } from './compilation-diagnostics.js';
import { AotArtifactError } from './template-module-emitter.js';

/**
 * The bridge's default export is a DOM template, not the HTML loader's string. Check additional
 * consumers of the exact carrier import on the owning checker before retiring that generation.
 */
export function assertTemplateValueUse(
  typeSystem: SemanticApp['emission']['typeSystem'],
  handoff: TemplateCompilerCompiledHandoffValue,
): void {
  const attachment = handoff.address.sourceAttachment;
  if (attachment?.templateModuleRole !== CustomElementTemplateModuleRole.TemplateValue
    || attachment.templateSource == null) return;
  const file = attachment.carrier.sourceFilePath;
  const owner = typeSystem.forSourceFile(file);
  const source = owner.readProgramSourceFileByHostPath(file);
  if (source == null) return;
  const imports = templateImports(source, attachment.templateSource.sourceFilePath);
  if (imports.length === 0) return;
  const { carrier } = attachment;
  const additional = independentRead(owner.checker, source, imports, carrier);
  if (additional == null) return;
  const site = diagnosticSiteForText(file, source.text, additional.getStart(source), additional.end);
  throw new AotArtifactError('AOT_ARTIFACT_UNSUPPORTED_VALUE',
    `${site.label}: '${additional.text}' also consumes the compiled template for '${handoff.resourceName}'. `
      + 'Its default export is a DOM template, not an HTML string. Use a separate ?raw import for independent text.',
    file, site);
}

function templateImports(source: ts.SourceFile, template: string): ts.Identifier[] {
  const imports: ts.Identifier[] = [];
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)
      || statement.importClause?.isTypeOnly !== false) continue;
    const specifier = statement.moduleSpecifier.text;
    if (!specifier.startsWith('.') && !path.isAbsolute(specifier)) continue;
    if (path.relative(template, path.resolve(path.dirname(source.fileName), specifier))) continue;
    const { name, namedBindings } = statement.importClause;
    if (name) imports.push(name);
    if (namedBindings && ts.isNamedImports(namedBindings)) {
      for (const element of namedBindings.elements) {
        if (!element.isTypeOnly && element.propertyName?.text === 'default') imports.push(element.name);
      }
    } else if (name && namedBindings) {
      // Only a mixed clause shares the default loader. A standalone namespace
      // import can address the same path as a separate HTML definition module.
      imports.push(namedBindings.name);
    }
  }
  return imports;
}

function candidateReferences(source: ts.SourceFile): ReadonlyMap<string, readonly ts.Identifier[]> {
  const references = new Map<string, ts.Identifier[]>();
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isTypeNode(node)) return;
    if (ts.isIdentifier(node)) {
      const entries = references.get(node.text);
      if (entries) entries.push(node);
      else references.set(node.text, [node]);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return references;
}

// Follow local names, including a template carried by a const definition
// object. Consult the checker only for candidate names, not unrelated reads.
function independentRead(
  checker: ts.TypeChecker,
  source: ts.SourceFile,
  imports: readonly ts.Identifier[],
  carrier: { readonly start: number; readonly end: number },
): ts.Identifier | undefined {
  const references = candidateReferences(source);
  const seen = new Map<ts.Identifier, Set<string | undefined>>();
  const other = new Set<ts.Identifier>();
  let templateUse = false;
  const bindings = imports.map(name => ({ name, field: ts.isNamespaceImport(name.parent) ? 'default' : undefined }));
  for (const { name, field } of bindings) {
    // Two properties of the same object can hold the same import.
    const fields = seen.get(name) ?? new Set<string | undefined>();
    if (fields.has(field)) continue;
    fields.add(field);
    seen.set(name, fields);
    const binding = checker.getSymbolAtLocation(name);
    if (!binding) continue;
    for (const ref of references.get(name.text) ?? []) {
      if (ref === name) continue;
      if (localValueSymbol(checker, ref) !== binding) continue;
      const read = outerValue(ref);
      let value = read;
      const access = read.parent;
      const inCarrier = ref.getStart(source) >= carrier.start && ref.end <= carrier.end;
      if (field && ts.isPropertyAccessExpression(access) && access.expression === value) {
        if (access.name.text !== field) continue;
        value = outerValue(access);
      } else if (field && ts.isElementAccessExpression(access) && access.expression === value
        && ts.isStringLiteralLike(access.argumentExpression)) {
        if (access.argumentExpression.text !== field) continue;
        value = outerValue(access);
      } else if (field && inCarrier && ts.isCallExpression(access) && access.arguments.includes(read)) {
        templateUse = true;
        continue;
      }
      const parent = value.parent;
      const property = ts.isShorthandPropertyAssignment(parent) || ts.isPropertyAssignment(parent) && parent.initializer === value;
      const key = property && (ts.isIdentifier(parent.name) || ts.isStringLiteral(parent.name)) ? parent.name.text : undefined;
      if (key === 'template' && inCarrier) {
        templateUse = true;
        continue;
      }
      const stored = key && ts.isObjectLiteralExpression(parent.parent) ? outerValue(parent.parent) : value;
      const declaration = stored.parent;
      if (ts.isVariableDeclaration(declaration) && declaration.initializer === stored && ts.isIdentifier(declaration.name)
        && ts.isVariableDeclarationList(declaration.parent) && (declaration.parent.flags & ts.NodeFlags.Const) !== 0) {
        const statement = declaration.parent.parent;
        if (ts.isVariableStatement(statement) && statement.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) {
          other.add(ref);
        }
        bindings.push({ name: declaration.name, field: key ?? (value === read ? field : undefined) });
        continue;
      }
      other.add(ref);
    }
  }
  // An unrecognized sole use can itself be the admitted carrier. A second
  // independent read cannot rely on its compiler-specific representation.
  return [...other][templateUse ? 0 : 1];
}

function localValueSymbol(checker: ts.TypeChecker, ref: ts.Identifier): ts.Symbol | undefined {
  const parent = ref.parent;
  if (ts.isShorthandPropertyAssignment(parent)) return checker.getShorthandAssignmentValueSymbol(parent);
  if (ts.isExportSpecifier(parent)) {
    // In `export { template }` the identifier denotes the export symbol.
    // Only the local side of a runtime export consumes this module's value.
    const declaration = parent.parent.parent;
    if (parent.isTypeOnly || declaration.isTypeOnly || declaration.moduleSpecifier
      || (parent.propertyName ?? parent.name) !== ref) return undefined;
    return checker.getExportSpecifierLocalTargetSymbol(parent);
  }
  return checker.getSymbolAtLocation(ref);
}

function outerValue(node: ts.Expression): ts.Expression {
  let parent = node.parent;
  while (ts.isParenthesizedExpression(parent) || ts.isAsExpression(parent) || ts.isTypeAssertionExpression(parent)
    || ts.isSatisfiesExpression(parent) || ts.isNonNullExpression(parent)) {
    node = parent;
    parent = node.parent;
  }
  return node;
}
