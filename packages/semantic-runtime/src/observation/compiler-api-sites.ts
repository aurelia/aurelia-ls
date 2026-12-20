import path from 'node:path';
import ts from 'typescript';

import type { SemanticFrameworkObservation, SemanticFrameworkSelection } from '../framework/versions.js';
import { SourceFileRole } from '../kernel/address.js';
import { checkerPropertySymbol } from '../type-system/checker-node-helpers.js';
import type { TypeSystemProject } from '../type-system/project.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';
import { declarationOwners } from './rc-declaration-owner.js';

const compiled = 'ICompiledElementComponentDefinition';

function reference(type: ts.TypeNode | undefined): string | undefined {
  return type && ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) ? type.typeName.text : undefined;
}

// Inspect the explicit intersection member. The base definition already had
// optional, flat surrogates, even when the compiled alias added a dimension.
function flatHostRow(alias: ts.TypeAliasDeclaration): boolean | undefined {
  if (!ts.isIntersectionTypeNode(alias.type)) return;
  const body = alias.type.types.find(ts.isTypeLiteralNode);
  const host = body?.members.find(member => member.name && ts.isIdentifier(member.name) && member.name.text === 'surrogates');
  if (!host || !ts.isPropertySignature(host) || host.questionToken || !host.type) return;
  const type = host.type;
  if (ts.isTypeOperatorNode(type) && type.operator === ts.SyntaxKind.ReadonlyKeyword
    && ts.isArrayTypeNode(type.type) && reference(type.type.elementType) === 'IInstruction') return true;
  if (ts.isArrayTypeNode(type) && ts.isArrayTypeNode(type.elementType)
    && reference(type.elementType.elementType) === 'IInstruction') return false;
}

/** #2620 changes two declarations, not the format produced at runtime.
 * Follow the selected member (including an inherited method), not the name
 * of the receiver or a similarly named method supplied by a subclass. */
export function collectCompilerApiSites(
  typeSystem: TypeSystemProject,
  selection: SemanticFrameworkSelection,
): SemanticFrameworkObservation[] {
  const rule = 'compiler-result-types';
  const interfaces = declarationOwners(selection, '@aurelia/template-compiler', 'interfaces-template-compiler');
  const concrete = declarationOwners(selection, '@aurelia/template-compiler', 'template-compiler');
  const predicates = new Set<string>();
  const byVersion = new Map<string, Set<string>>();
  for (const edge of selection.packages) {
    if (edge.name !== '@aurelia/template-compiler' || !edge.manifest) continue;
    const root = path.dirname(edge.manifest);
    if (edge.version != null) {
      const copies = byVersion.get(edge.version) ?? new Set<string>();
      copies.add(canonicalTypeSystemPath(root));
      byVersion.set(edge.version, copies);
    }
    if (edge.kind !== 'value') continue;
    predicates.add(canonicalTypeSystemPath(path.join(root, 'dist/types/instructions.d.ts')));
    predicates.add(canonicalTypeSystemPath(path.join(root, 'src/instructions.ts')));
  }
  if (!interfaces.size && !concrete.size && !predicates.size) return [];
  // Two copies with the same package ID can share a single checker symbol.
  // Its declaration cannot clear a project conflict for the other consumer.
  const ambiguous = new Set([...byVersion.values()].flatMap(roots => roots.size > 1 ? [...roots] : []));
  const projectRule = selection.rules.find(row => row.id === rule);
  const rows: SemanticFrameworkObservation[] = [];
  for (const source of typeSystem.project.sourceFiles) {
    if (source.role !== SourceFileRole.AppSource) continue;
    const filePath = path.resolve(typeSystem.project.rootDir, source.path);
    const owner = typeSystem.forSourceFile(filePath);
    const file = owner.readProgramSourceFileByProjectPath(source.path);
    if (!file || file.isDeclarationFile) continue;
    const imports = new Set<string>();
    for (const statement of file.statements) {
      if (!ts.isImportDeclaration(statement)) continue;
      const clause = statement.importClause;
      if (clause?.name) imports.add(clause.name.text);
      const bindings = clause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) for (const binding of bindings.elements) imports.add(binding.name.text);
    }

    function inspect(key: ts.Node, symbol: ts.Symbol | null): void {
      if (symbol?.declarations?.length !== 1) return;
      const declaration = symbol.declarations[0]!;
      const alias = ts.isTypeAliasDeclaration(declaration);
      if (alias) {
        if (declaration.name.text !== compiled) return;
      } else if (!(ts.isMethodSignature(declaration) || ts.isMethodDeclaration(declaration))
        || !ts.isIdentifier(declaration.name) || declaration.name.text !== 'compile'
        || !(ts.isInterfaceDeclaration(declaration.parent) && declaration.parent.name.text === 'ITemplateCompiler'
          || ts.isClassDeclaration(declaration.parent) && declaration.parent.name?.text === 'TemplateCompiler')) return;
      const owners = ts.isMethodDeclaration(declaration) ? concrete : interfaces;
      const file = canonicalTypeSystemPath(declaration.getSourceFile().fileName);
      const read = owners.get(file);
      if (!read) return;
      const root = path.posix.dirname(path.posix.dirname(file));
      const selected = ambiguous.has(root.endsWith('/dist') ? path.posix.dirname(root) : root)
        ? projectRule : read(rule);
      const result = reference(declaration.type);
      const corrected = alias ? flatHostRow(declaration)
        : result === 'IElementComponentDefinition' ? true : result === compiled ? false : undefined;
      const known = selected != null && selected.state !== 'unknown'
        && (selected.basis === 'explicit' || corrected === (selected.state === 'enabled'));
      rows.push({
        rule, filePath, start: key.getStart(), end: key.end,
        state: known ? 'known' : 'unknown', value: known ? selected.state : 'unknown',
        message: !known ? 'Cannot verify the installed template compiler result declaration. Check the resolved types.'
          : alias ? selected.state === 'enabled'
            ? 'Compiled surrogates are typed as one read-only instruction row. Target instructions remain grouped.'
            : 'The compiled definition adds a nested surrogates type even though host instructions are flat at runtime.'
          : selected.state === 'enabled'
            ? 'compile() returns IElementComponentDefinition. Check for instruction arrays before using them.'
            : 'compile() declares ICompiledElementComponentDefinition even when the compiler can return the input unchanged.',
      });
    }

    function visit(node: ts.Node): void {
      if (predicates.size && ts.isCallExpression(node)) {
        const declaration = owner.readProgramResolvedSignature(node)?.getDeclaration();
        if (declaration && ts.isFunctionDeclaration(declaration) && declaration.name?.text === 'isInstruction'
          && predicates.has(canonicalTypeSystemPath(declaration.getSourceFile().fileName))) {
          rows.push(instructionTest(node, filePath, selection));
        }
      }
      if (ts.isPropertyAccessExpression(node) && node.name.text === 'compile') {
        inspect(node.name, owner.readProgramSymbolAtLocation(node.name));
      } else if (ts.isTypeQueryNode(node) && ts.isQualifiedName(node.exprName) && node.exprName.right.text === 'compile') {
        inspect(node.exprName.right, owner.readProgramSymbolAtLocation(node.exprName.right));
      } else if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)
        && node.argumentExpression.text === 'compile') {
        const receiver = owner.readProgramTypeAtLocation(node.expression);
        if (receiver) {
          inspect(node.argumentExpression, checkerPropertySymbol(owner.checker, owner.checker.getNonNullableType(receiver), 'compile'));
        }
      } else if (ts.isIndexedAccessTypeNode(node) && ts.isLiteralTypeNode(node.indexType)
        && ts.isStringLiteralLike(node.indexType.literal) && node.indexType.literal.text === 'compile') {
        const receiver = owner.readProgramTypeFromTypeNode(node.objectType);
        if (receiver) inspect(node.indexType.literal, checkerPropertySymbol(owner.checker, receiver, 'compile'));
      } else if (ts.isTypeReferenceNode(node) || ts.isImportTypeNode(node)) {
        const name = ts.isTypeReferenceNode(node) ? node.typeName : node.qualifier;
        if (name && (ts.isImportTypeNode(node) || ts.isQualifiedName(name) || imports.has(name.text))) {
          const key = ts.isQualifiedName(name) ? name.right : name;
          inspect(key, owner.readProgramAliasedSymbolAtLocation(key));
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(file);
  }
  return rows;
}

/** A numeric tag can pass isInstruction without a registered renderer.
 * Only determine a particular return value for a closed literal input. */
function instructionTest(call: ts.CallExpression, filePath: string, selection: SemanticFrameworkSelection): SemanticFrameworkObservation {
  const rule = 'plugin-instructions';
  const state = selection.rules.find(row => row.id === rule)?.state;
  const target = call.expression;
  const at = ts.isPropertyAccessExpression(target) ? target.name : target;
  const site = { rule, filePath, start: at.getStart(), end: at.end };
  if (!state || state === 'unknown') return {
    ...site, state: 'unknown', value: 'unknown', message: 'Cannot verify the template compiler implementing isInstruction.',
  };
  const current = state === 'enabled';
  const argument = call.arguments[0];
  if (argument?.kind === ts.SyntaxKind.NullKeyword) return {
    ...site, state: 'known', value: current ? 'false' : 'throws',
    message: current ? 'isInstruction(null) returns false.' : 'isInstruction(null) throws when reading type.',
  };
  if (argument && ts.isObjectLiteralExpression(argument) && argument.properties.every(
    field => ts.isPropertyAssignment(field) && (ts.isIdentifier(field.name) || ts.isStringLiteral(field.name)),
  )) {
    const field = argument.properties.findLast(field =>
      field.name && (ts.isIdentifier(field.name) || ts.isStringLiteral(field.name)) && field.name.text === 'type');
    if (field && ts.isPropertyAssignment(field)) {
      const tag = field.initializer;
      if (ts.isNumericLiteral(tag) || ts.isStringLiteral(tag)) {
        const accepted = ts.isNumericLiteral(tag) && (current || Number(tag.text) < 100);
        return { ...site, state: 'known', value: String(accepted),
          message: `isInstruction returns ${String(accepted)} for this tag; it does not check renderer registration.` };
      }
    }
  }
  return {
    ...site, state: 'known', value: state,
    message: current ? 'isInstruction checks only for a numeric type. Nullish inputs return false.'
      : 'isInstruction requires a numeric type from 0 to below 100. Nullish inputs throw.',
  };
}
