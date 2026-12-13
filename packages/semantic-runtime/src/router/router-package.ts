import ts from 'typescript';
import type { RouterOptionsValueField } from './model.js';
import { readPropertyName, unwrapExpression } from '../evaluation/ts-syntax.js';
import type { TypeSystemProject } from '../type-system/project.js';

/**
 * The DI operation already established that this is RouterConfiguration. Follow the admitted value's own
 * import, not an arbitrary matching import in the app root or a checker-merged declaration. An indirect
 * factory or ambiguous binding cannot establish a package version for this root.
 */
export function installedRouterVersion(typeSystem: TypeSystemProject, valueSource: ts.Node | null): string | null {
  if (valueSource == null) return null;
  const owner = typeSystem.forSourceFile(valueSource.getSourceFile().fileName);
  const node = owner.readProgramNode(valueSource);
  if (node == null) return null;
  const binding = routerConfigurationImport(owner, node);
  if (binding == null || ts.isTypeOnlyImportOrExportDeclaration(binding)) return null;
  if (ts.isImportSpecifier(binding) && (binding.propertyName ?? binding.name).text !== 'RouterConfiguration') return null;
  const clause = ts.isNamespaceImport(binding) ? binding.parent : binding.parent.parent;
  const specifier = clause.parent.moduleSpecifier;
  if (!ts.isStringLiteralLike(specifier) || specifier.text !== '@aurelia/router') return null;
  const selected = owner.readImportPackage(specifier);
  return selected?.name === specifier.text ? selected.version : null;
}

/** A missing contribution only means "default" for an option we know was not supplied. */
export function linkOptionKeys(source: ts.Node | null): readonly RouterOptionsValueField[] | null {
  if (source == null) return null;
  if (ts.isImportSpecifier(source) || ts.isNamespaceImport(source)) return [];
  if (!ts.isCallExpression(source)) return null;
  if (source.arguments.length === 0) return [];
  const input = unwrapExpression(source.arguments[0]!);
  if (!ts.isObjectLiteralExpression(input)) return null;
  const keys: RouterOptionsValueField[] = [];
  for (const property of input.properties) {
    if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)) return null;
    const name = readPropertyName(property.name);
    if (name == null || ts.isComputedPropertyName(property.name)) return null;
    switch (name) {
      case 'basePath': case 'historyStrategy': case 'useHref': case 'useUrlFragmentHash': case 'useEagerLoading':
        if (keys.includes(name)) return null;
        keys.push(name);
    }
  }
  return keys;
}

function routerConfigurationImport(
  owner: TypeSystemProject,
  node: ts.Node,
): ts.ImportSpecifier | ts.NamespaceImport | null {
  if (ts.isImportSpecifier(node) || ts.isNamespaceImport(node)) return node;
  if (!ts.isCallExpression(node)) return null;
  const callee = unwrapExpression(node.expression);
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'customize') return null;
  const registry = unwrapExpression(callee.expression);
  const namespace = ts.isPropertyAccessExpression(registry);
  if (namespace && registry.name.text !== 'RouterConfiguration') return null;
  const local = namespace ? unwrapExpression(registry.expression) : registry;
  if (!ts.isIdentifier(local)) return null;
  const declarations = owner.readProgramSymbolAtLocation(local)?.declarations;
  if (declarations?.length !== 1) return null;
  const declaration = declarations[0]!;
  if (namespace) return ts.isNamespaceImport(declaration) ? declaration : null;
  return ts.isImportSpecifier(declaration) ? declaration : null;
}
