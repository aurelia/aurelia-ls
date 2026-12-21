import ts from 'typescript';
import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import {
  isFrameworkPreviewRequest, selectRouterTarget, type SemanticFrameworkPackage, type SemanticFrameworkProfile,
} from '../framework/versions.js';
import type { ProjectPackageEdge } from '../project-analysis/project-module-resolution.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';
import { NavigationImports } from './imperative-imports.js';
import type { RouterOptionsModel, RouterOptionsValueField } from './model.js';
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
  const imports = new NavigationImports(owner);
  if (!ts.isCallExpression(node)) return imports.registry(node);
  const callee = unwrapExpression(node.expression);
  return ts.isPropertyAccessExpression(callee) && callee.name.text === 'customize'
    ? imports.registry(callee.expression) : null;
}

export function registeredRouterForOptions(app: Pick<AureliaAppWorldProjectEmission, 'appWorld' | 'typeSystem'>, options: RouterOptionsModel) {
  const operation = app.appWorld.diWorld.registrationOperations.find(row =>
    row.productHandle === options.registrationProductHandle);
  const source = operation == null ? null
    : app.appWorld.configuration.evaluationBindings.runtimeValueSourceNodeForProduct(operation.admission.productHandle);
  return registeredRouterEdge(app.typeSystem, source);
}

/** Match the exact registered edge and the implementation dependencies
 * resolved from it. Never borrow a sibling registration or decorator import. */
function registrationEdges(
  edge: ProjectPackageEdge | null,
  packages: readonly SemanticFrameworkPackage[] | undefined,
) {
  const importer = edge?.runtimeFile ?? edge?.resolvedFile;
  const key = importer == null ? null : canonicalTypeSystemPath(importer);
  const dependencies = key == null || !packages ? [] : packages.filter(row => row.role === 'router' && row.kind === 'dependency'
    && canonicalTypeSystemPath(row.importer) === key && (edge?.runtimeFile != null || row.mode === edge?.mode));
  const owner = edge == null || !key ? undefined : packages?.find(row =>
    row.role === 'router' && row.kind === 'value' && row.specifier === edge.specifier
    && row.mode === edge.mode && row.manifest === edge.manifest && row.runtimeFile === edge.runtimeFile
    && canonicalTypeSystemPath(row.importer) === canonicalTypeSystemPath(edge.importer));
  return { owner, dependencies, importer };
}

/** The selected JS can justify a scoped comparison. Authorizing an edit is
 * stronger: a build resolving another condition could reverse the very
 * destination that the edit purports to preserve. Only explicit edit proofs
 * probe these additional files. */
export function routerEditEntryProblem(
  app: AureliaAppWorldProjectEmission, options: RouterOptionsModel,
  inspect: (row: SemanticFrameworkPackage) => SemanticFrameworkPackage,
): string | null {
  const edge = registeredRouterForOptions(app, options);
  const root = app.appWorld.configuration.appRoots.find(row => row.productHandle === options.appRoot.productHandle);
  const packages = root && app.appWorld.framework?.packagesByRoot.get(root);
  const { owner, dependencies } = registrationEdges(edge, packages);
  if (!owner && edge?.runtimeFile) return 'Cannot verify the implementation used by this router registration.';
  for (const row of [owner, ...dependencies]) {
    if (!row) continue;
    if (row.viteAliasRisk) {
      return 'Cannot rule out a Vite alias for ' + row.specifier
        + '. Verify the modules used by this router registration before changing this site.';
    }
    const issues = inspect(row).build?.variantIssues;
    if (issues?.length) {
      return `Cannot prove the same navigation across builds: ${row.specifier} has different or missing entries (${issues.join(', ')}). `
        + 'Verify the files selected in development and production before changing this site.';
    }
  }
  return null;
}

/** Registration requires the same runtime services as the app's selected
 * StandardConfiguration. Two copies of runtime-html can supply different DI
 * keys even at equal semver. */
export function routerRegistration(
  edge: ProjectPackageEdge | null,
  packages: readonly SemanticFrameworkPackage[] | undefined,
  profile: SemanticFrameworkProfile,
) {
  const { owner, dependencies, importer } = registrationEdges(edge, packages);
  const conflict = edge != null && packages != null && importer != null ? routerServiceProblem(edge, packages, dependencies) : null;
  // PR tarballs can retain the published version. The request contradicts
  // automatic release selection, but identifies neither a pin nor a running build.
  const preview = profile === 'installed' && (isFrameworkPreviewRequest(edge?.requested)
    || dependencies.some(row => row.previewRequest));
  const redirected = profile === 'installed' && [owner, ...dependencies].find(row => row?.viteRemap);
  const changed = profile === 'installed' && [owner, ...dependencies].find(row =>
    row?.build?.state === 'unrecognized' || row?.build?.state === 'conflict');
  const version = edge?.version ?? null;
  return {
    installedRouterVersion: version,
    activeProfile: version == null || preview || changed || redirected ? null : selectRouterTarget(version, profile),
    registrationProblem: conflict ?? (redirected
      ? 'Vite can redirect ' + redirected.specifier + '. Verify the router loaded by the application.'
      : changed
      ? 'Cannot verify the registered router: ' + changed.specifier + '. ' + changed.build!.reason
      : preview
      ? 'Router registration uses a preview request. The package version does not prove released behavior. Verify the build before selecting a matching frameworkProfile.'
      : null),
  };
}

function routerServiceProblem(
  edge: ProjectPackageEdge,
  packages: readonly SemanticFrameworkPackage[],
  dependencies: readonly SemanticFrameworkPackage[],
): string | null {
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
  if (ts.isImportSpecifier(source) || ts.isNamespaceImport(source) || ts.isExportSpecifier(source)
    || (ts.isExportDeclaration(source) && source.exportClause == null && !source.isTypeOnly)) return [];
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
