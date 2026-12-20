import path from 'node:path';
import ts from 'typescript';

import { readImportedExportName, readSourceImportBindings } from '../evaluation/import-bindings.js';
import { hasAccessorModifier, hasModifier, hasStaticModifier, unwrapExpression } from '../evaluation/ts-syntax.js';
import type { SemanticFrameworkObservation, SemanticFrameworkSelection } from '../framework/versions.js';
import { SourceFileRole } from '../kernel/address.js';
import type { TypeSystemProject } from '../type-system/project.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';
import { AURELIA_OBSERVABLE_DECORATOR_EXPORTS, AURELIA_OBSERVABLE_DECORATOR_MODULES } from './observable-decorator-recognition.js';
import { declarationOwners } from './rc-declaration-owner.js';
import { hasObservationOwner, observationImport } from './rc-observation-authority.js';

// #2548 changed when the initial value is captured. A standalone primitive
// literal cannot vary between instances, but another decorator can replace it.
function varyingField(field: ts.PropertyDeclaration): boolean {
  if (ts.isPrivateIdentifier(field.name) || hasStaticModifier(field) || hasAccessorModifier(field)
    || hasModifier(field, ts.SyntaxKind.DeclareKeyword) || hasModifier(field, ts.SyntaxKind.AbstractKeyword)) return false;
  if ((ts.getDecorators(field)?.length ?? 0) > 1) return true;
  if (!field.initializer) return false;
  const value = unwrapExpression(field.initializer);
  return !(ts.isStringLiteralLike(value) || ts.isNumericLiteral(value) || ts.isBigIntLiteral(value)
    || value.kind === ts.SyntaxKind.TrueKeyword || value.kind === ts.SyntaxKind.FalseKeyword
    || value.kind === ts.SyntaxKind.NullKeyword);
}

function reference(type: ts.TypeNode | undefined, name: string): boolean {
  return !!type && ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) && type.typeName.text === name;
}

// Read the declaration's object overload, not the recovery signature of a
// possibly ill-typed call. The string-key overload already worked on classes.
function configOverloadChanged(type: ts.Type | null, explicitArguments: boolean): boolean | undefined {
  const factory = type?.getCallSignatures().filter(s => reference(s.getDeclaration()?.parameters[0]?.type, 'IObservableDefinition'));
  if (factory?.length !== 1) return undefined;
  if (explicitArguments) {
    const count = factory[0]!.typeParameters?.length ?? 0;
    return count === 3 ? false : count === 0 ? true : undefined;
  }
  const signatures = factory[0]!.getReturnType().getCallSignatures();
  const context = (s: ts.Signature) => s.getDeclaration()?.parameters[1]?.type;
  if (signatures.length === 2
    && signatures.some(s => reference(context(s), 'ClassDecoratorContext') && s.getDeclaration()?.type?.kind === ts.SyntaxKind.VoidKeyword)
    && signatures.some(s => reference(context(s), 'ClassFieldDecoratorContext') && reference(s.getDeclaration()?.type, 'FieldInitializer'))) return true;
  if (signatures.length !== 1) return undefined;
  const input = context(signatures[0]!);
  const output = signatures[0]!.getReturnType();
  if (input && ts.isUnionTypeNode(input) && input.types.length === 2
    && input.types.some(t => reference(t, 'ClassDecoratorContext')) && input.types.some(t => reference(t, 'ClassFieldDecoratorContext'))
    && output.isUnion() && output.types.length === 2
    && output.types.some(t => (t.flags & ts.TypeFlags.Void) !== 0) && output.types.some(t => t.getCallSignatures().length > 0)) return false;
  return undefined;
}

/** Standard decorator sites. Field initialization spends the value import;
 * the object factory overload spends the checker's declaration independently. */
export function collectObservableSites(
  typeSystem: TypeSystemProject,
  selection: SemanticFrameworkSelection,
): SemanticFrameworkObservation[] {
  const rows: SemanticFrameworkObservation[] = [];
  const field = selection.rules.find(rule => rule.id === 'observable-field-instance');
  const types = selection.rules.find(rule => rule.id === 'observable-config-types');
  if (!field && !types) return rows;
  const owners = declarationOwners(selection, '@aurelia/runtime', 'observable');
  const { project } = typeSystem;
  for (const source of project.sourceFiles) {
    if (source.role !== SourceFileRole.AppSource) continue;
    const filePath = path.resolve(project.rootDir, source.path);
    if (project.compilerOptions.optionsForFile(filePath).experimentalDecorators) continue;
    const owner = typeSystem.forSourceFile(filePath);
    const file = owner.readProgramSourceFileByProjectPath(source.path);
    if (!file || file.isDeclarationFile) continue;
    const bindings = readSourceImportBindings(file, AURELIA_OBSERVABLE_DECORATOR_MODULES,
      AURELIA_OBSERVABLE_DECORATOR_EXPORTS, owner.checker);
    if (!bindings.locals.size && !bindings.namespaces.size) continue;
    const imports = new Map<ts.ImportDeclaration, boolean>();
    function inspect(decorator: ts.Decorator): void {
      const expression = unwrapExpression(decorator.expression);
      const call = ts.isCallExpression(expression) ? expression : null;
      const api = call?.expression ?? expression;
      if (readImportedExportName(api, bindings, true) !== 'observable') return;
      const options = call?.arguments[0];
      if ((call && call.arguments.length > 1) || (options && !ts.isObjectLiteralExpression(unwrapExpression(options)))) return;
      const location = { filePath, start: decorator.getStart(), end: decorator.end };
      if (field && ts.isPropertyDeclaration(decorator.parent) && varyingField(decorator.parent)) {
        const declaration = observationImport(api, owner.checker);
        if (declaration && !imports.has(declaration)) imports.set(declaration, hasObservationOwner(declaration, selection));
        const known = field.state !== 'unknown' && (field.basis === 'explicit' || (declaration && imports.get(declaration)));
        rows.push({
          ...location, rule: field.id, state: known ? 'known' : 'unknown', value: known ? field.state : 'unknown',
          message: !known ? 'Verify which @aurelia/runtime supplies this observable field decorator.'
            : field.state === 'enabled' ? 'The decorator captures the defined field value on each instance.'
              : (ts.getDecorators(decorator.parent)?.length ?? 0) > 1
                ? 'A first read or write can miss a stacked initializer’s transformation or use another instance’s initial value.'
                : 'A first read or write can use a later instance’s initial value.',
        });
      }
      const explicitArguments = call?.typeArguments?.length === 3;
      if (!types || !options || !(ts.isClassLike(decorator.parent)
        || (explicitArguments && ts.isPropertyDeclaration(decorator.parent)))) return;
      const name = ts.isPropertyAccessExpression(api) ? api.name : api;
      const symbol = owner.readProgramAliasedSymbolAtLocation(name);
      const declaration = symbol?.name === 'observable' && symbol.declarations?.length === 1 ? symbol.declarations[0] : null;
      const rule = declaration && ts.isVariableDeclaration(declaration)
        ? owners.get(canonicalTypeSystemPath(declaration.getSourceFile().fileName))?.(types.id) : undefined;
      const selected = types.basis === 'explicit' ? types : rule;
      const known = selected != null && selected.state !== 'unknown' && (selected.basis === 'explicit'
        || (symbol && configOverloadChanged(owner.readProgramTypeOfSymbolAtLocation(symbol, name), explicitArguments) === (selected.state === 'enabled')));
      rows.push({
        ...location, rule: types.id, state: known ? 'known' : 'unknown', value: known ? selected.state : 'unknown',
        message: !known ? 'Check the resolved declaration of the object-form observable decorator.'
          : explicitArguments ? selected.state === 'enabled'
            ? 'The object-form observable factory no longer accepts explicit type arguments.'
            : 'The object-form observable factory accepts three type arguments.'
          : selected.state === 'enabled' ? 'The object-form observable decorator has a separate class signature returning void.'
            : 'The object-form observable decorator can return a field initializer in the declared type. TypeScript can reject this class decorator.',
      });
    }
    function visit(node: ts.Node): void {
      if (ts.isDecorator(node)) inspect(node);
      ts.forEachChild(node, visit);
    }
    visit(file);
  }
  return rows;
}
