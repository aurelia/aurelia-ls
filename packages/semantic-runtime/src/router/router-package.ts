import ts from 'typescript';
import type { SemanticFrameworkPackage } from '../framework/versions.js';
import type { ProjectPackageEdge } from '../project-analysis/project-module-resolution.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';
import type { RouterOptionsValueField } from './model.js';
import { readPropertyName, unwrapExpression } from '../evaluation/ts-syntax.js';
import type { TypeSystemProject } from '../type-system/project.js';

/**
 * The DI operation already established that this is RouterConfiguration. Follow the admitted value's own
 * import, not an arbitrary matching import in the app root or a checker-merged declaration. An indirect
 * factory or ambiguous binding cannot establish a package version for this root.
 */
export function registeredRouterEdge(typeSystem: TypeSystemProject, valueSource: ts.Node | null): ProjectPackageEdge | null {
  if (valueSource == null) return null;
  const owner = typeSystem.forSourceFile(valueSource.getSourceFile().fileName);
  const node = owner.readProgramNode(valueSource);
  if (node == null) return null;
  const binding = routerConfigurationImport(owner, node);
  if (binding == null || ts.isTypeOnlyImportOrExportDeclaration(binding)) return null;
  if (ts.isImportSpecifier(binding) && (binding.propertyName ?? binding.name).text !== 'RouterConfiguration') return null;
  const clause = ts.isNamespaceImport(binding) ? binding.parent : binding.parent.parent;
  const specifier = clause.parent.moduleSpecifier;
  if (!ts.isStringLiteralLike(specifier)) return null;
  const selected = owner.readImportPackageEdge(specifier);
  return selected.opening == null && selected.name === '@aurelia/router' ? selected : null;
}

/**
 * Registration requires the same runtime services as the app's selected
 * StandardConfiguration. Two copies of runtime-html can supply different DI
 * keys even at equal semver. A registration proof must not borrow a sibling
 * app's package or a router import used only for a decorator.
 */
export function routerRegistrationProblem(
  edge: ProjectPackageEdge | null,
  packages: readonly SemanticFrameworkPackage[] | undefined,
): string | null {
  const importer = edge?.runtimeFile ?? edge?.resolvedFile;
  if (packages == null || importer == null || edge == null) return null;
  const key = canonicalTypeSystemPath(importer);
  const dependencies = packages.filter(row => row.role === 'router' && row.kind === 'dependency'
    && canonicalTypeSystemPath(row.importer) === key && (edge.runtimeFile != null || row.mode === edge.mode));
  const runtime = '@aurelia/runtime-html';
  const app = packages.filter(row => row.role === 'compiler' && row.name === runtime);
  const peers = dependencies.filter(row => row.specifier === runtime);
  const unresolved = (row: SemanticFrameworkPackage) =>
    row.manifest == null || row.status === 'mismatch' || row.status === 'unknown' || row.status === 'missing';
  if (app.length === 0 || peers.length === 0 || app.some(unresolved)
    || peers.some(row => row.name !== runtime || unresolved(row))) {
    return 'Cannot verify the runtime-html package shared by the router and this app. Check the installed dependencies.';
  }
  const owners = new Set([...app, ...peers].flatMap(row => row.manifest == null ? [] : [canonicalTypeSystemPath(row.manifest)]));
  if (owners.size !== 1) {
    return 'Router and app resolve different @aurelia/runtime-html instances. Align the installation and recheck startup before comparing links.';
  }
  // RC.0's recognizer returns one result; later routers expect a chain.
  const recognizers = dependencies.filter(row => row.specifier === '@aurelia/route-recognizer');
  if (recognizers.length === 0 || recognizers.some(row => row.name !== row.specifier
    || unresolved(row) || row.version == null || row.version !== edge.version)) {
    return 'Missing or incompatible @aurelia/route-recognizer at the router importer. Align the installed router dependencies.';
  }
  return null;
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
