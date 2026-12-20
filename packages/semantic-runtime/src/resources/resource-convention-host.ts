import path from 'node:path';
import ts from 'typescript';

import { readPropertyName, unwrapExpression } from '../evaluation/ts-syntax.js';
import type { StaticProjectEvaluationGeneration } from '../evaluation/project-evaluation.js';
import type { ResourceConventionToolingEvaluationContext } from './resource-convention-transform-admission.js';
import { frameworkRules } from '../framework/release-rules.js';
import { serviceImport } from '../framework/service-provider.js';
import type { SemanticFrameworkObservation, SemanticFrameworkPackage, SemanticFrameworkSelection } from '../framework/versions.js';
import { SourceFileRole } from '../kernel/address.js';
import { checkerValueImportName } from '../type-system/checker-node-helpers.js';
import type { TypeSystemProject } from '../type-system/project.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';

const conventions = '@aurelia/plugin-conventions';
const defaultHost = 'preprocess uses the default Node file checks when no third argument is supplied.';
const requiredHost = 'preprocess requires a file host. Without it, probing for a paired file can throw.';
const nodeHost = new Set([conventions + '/node']);
const apiFiles = new Map([
  ['preprocess', 'preprocess'],
  ['preprocessResource', 'preprocess-resource'],
  ['preprocessHtmlTemplate', 'preprocess-html-template'],
  ['preprocessOptions', 'options'],
]);

/** A Vite preset can use its own copy of this package. The contract of a
 * direct call belongs to the API actually imported by the caller instead. */
export function collectPreprocessHostSites(
  typeSystem: TypeSystemProject,
  selection: SemanticFrameworkSelection,
  tooling: StaticProjectEvaluationGeneration<ResourceConventionToolingEvaluationContext>,
): SemanticFrameworkObservation[] {
  const edges = selection.packages.filter(edge => edge.role === 'other' && edge.kind === 'value'
    && (edge.name === conventions || edge.specifier === conventions));
  if (!edges.length) return [];
  const rows: SemanticFrameworkObservation[] = [];
  const { project } = typeSystem;
  for (const source of project.sourceFiles) {
    if (source.role !== SourceFileRole.AppSource && source.role !== SourceFileRole.ToolingConfig) continue;
    const filePath = path.resolve(project.rootDir, source.path);
    const importer = canonicalTypeSystemPath(filePath);
    const local = edges.filter(edge => canonicalTypeSystemPath(edge.importer) === importer);
    if (!local.length) continue;
    const owner = typeSystem.forSourceFile(filePath);
    const file = owner.readProgramSourceFileByProjectPath(source.path);
    if (file?.isDeclarationFile) continue;
    const specifiers = new Set(local.map(edge => edge.specifier));
    const byEdge = new Map<SemanticFrameworkPackage, ReturnType<typeof frameworkRules>>();

    function selected(edge: SemanticFrameworkPackage, id: string) {
      const rule = selection.rules.find(row => row.id === id);
      if (rule?.basis !== 'installed' || rule.state !== 'unknown') return rule;
      // A separate release in another project island must not erase a
      // reading of this exact edge. Never promote it to an app-wide fact.
      if (!byEdge.has(edge)) byEdge.set(edge, frameworkRules('installed', [edge]));
      return byEdge.get(edge)?.find(row => row.id === id);
    }

    if (!file) {
      // A tsconfig scoped to src/ can intentionally exclude its bundler config.
      // Do not add it to the app Program to get a checker. The admitted tooling
      // file still proves a top-level named import and direct two-argument call.
      if (source.role !== SourceFileRole.ToolingConfig) continue;
      const config = tooling.readBaseline().readEvaluatedSources().find(item =>
        item.admission.role === SourceFileRole.ToolingConfig && canonicalTypeSystemPath(item.sourceFile.fileName) === importer)?.sourceFile;
      const edge = local.find(row => row.specifier === conventions && row.name === conventions);
      const rule = edge && selected(edge, 'conventions-file-host');
      if (!config || !edge || !rule) continue;
      for (const callee of directConfigCalls(config)) {
        // This is the runtime file-host contract, not a declaration claim.
        const open = rule.state === 'unknown';
        rows.push({
          rule: rule.id, filePath, start: callee.getStart(config), end: callee.end,
          state: open ? 'unknown' : 'known', value: open ? 'unknown' : rule.state,
          message: open ? 'Check the conventions implementation loaded by the config and its file-host signature.'
            : rule.state === 'enabled' ? requiredHost : defaultHost,
        });
      }
      continue;
    }

    function provider(call: ts.CallExpression) {
      const api = checkerValueImportName(call.expression, owner.checker, specifiers);
      const stem = api && apiFiles.get(api);
      if (!api || !stem) return null;
      const module = serviceImport(call.expression, owner.checker)?.moduleSpecifier;
      if (!module || !ts.isStringLiteralLike(module)) return null;
      const candidates = local.filter(edge => edge.specifier === module.text);
      const edge = candidates.length === 1 ? candidates[0] : null;
      if (!edge || edge.name !== conventions || !edge.manifest) return null;
      const method = owner.readProgramResolvedSignature(call)?.getDeclaration();
      if (!method || !ts.isFunctionDeclaration(method) || method.name?.text !== api) return null;
      const declared = canonicalTypeSystemPath(method.getSourceFile().fileName);
      function declares(manifest: string) {
        const root = path.dirname(manifest);
        return declared === canonicalTypeSystemPath(path.join(root, 'dist/types', stem + '.d.ts'))
          || declared === canonicalTypeSystemPath(path.join(root, 'src', stem + '.ts'));
      }
      // TS may use the first declaration tree for every package with the
      // same package ID. Retain the authored call, not the peer's signature.
      const redirected = !declares(edge.manifest);
      if (redirected && !edges.some(peer => peer.name === conventions && peer.version === edge.version
        && peer.manifest && declares(peer.manifest))) return null;
      return { api, edge, method, redirected };
    }

    function inspect(call: ts.CallExpression): void {
      const direct = provider(call);
      if (!direct || direct.api === 'preprocessOptions') return;
      const { api, edge, method, redirected } = direct;

      function emit(
        id: string, site: ts.Node, before: string, after: string, uncertain?: string,
      ): void {
        const rule = selected(edge, id);
        if (!rule) return;
        const open = uncertain ?? (rule.state === 'unknown' ? rule.explanation
          : redirected && rule.basis === 'installed' && edge.build?.state !== 'matched'
            ? 'The checker selected a different copy of plugin-conventions. Verify this importer’s implementation.'
            : null);
        const value = open == null ? rule.state : 'unknown';
        rows.push({
          rule: id, filePath, start: site.getStart(), end: site.end, value,
          state: open == null ? 'known' : 'unknown',
          message: open ?? (rule.state === 'enabled' ? after : before),
        });
      }
      const args = call.arguments;
      const site = ts.isPropertyAccessExpression(call.expression) ? call.expression.name : call.expression;
      const spread = args.some(ts.isSpreadElement);
      if (api === 'preprocess') {
        const omitted = args.length < 3;
        const viaNode = args[2] && checkerValueImportName(args[2], owner.checker, nodeHost) === 'nodeFileUnitHost';
        const third = method.parameters[2];
        const host = third?.type && ts.isTypeReferenceNode(third.type) && ts.isIdentifier(third.type.typeName)
          && third.type.typeName.text === 'IFileUnitHost' && !third.questionToken ? true
          : third && (third.questionToken || third.initializer) && method.parameters.length === 4 ? false : null;
        const rule = selected(edge, 'conventions-file-host');
        const conflict = rule?.basis === 'installed' && rule.state !== 'unknown'
          && (redirected ? edge.build?.state === 'matched' && edge.declarationIssues?.some(file =>
            file === 'dist/types/index.d.ts' || file === 'dist/types/preprocess.d.ts')
            : host !== (rule.state === 'enabled'));
        emit('conventions-file-host', site,
          omitted ? defaultHost
            : viaNode ? 'The /node subpath is unavailable. preprocess expects fileExists and readFile callbacks, not a host.'
            : 'preprocess accepts fileExists and readFile callbacks separately, not a host object.',
          omitted ? requiredHost
            : viaNode ? 'The /node subpath exports nodeFileUnitHost for the third argument of a Node preprocess call.'
            : 'preprocess requires a single host with fileExists and readFile as its third argument.',
          spread ? 'Check the arguments supplied by the spread before changing this preprocess call.'
            : conflict ? 'The resolved preprocess signature disagrees with the advertised version.' : undefined);
      } else if (api === 'preprocessHtmlTemplate'
        && (args.length < 4 || spread || owner.readProgramTypeAtLocation(args[3]!)?.flags === ts.TypeFlags.Undefined)) {
        emit('conventions-file-host', site,
          'preprocessHtmlTemplate uses Node file checks to resolve extensionless imports by default.',
          'preprocessHtmlTemplate does not probe for .ts or .js without a fourth fileExists callback.',
          spread ? 'Check whether the spread supplies a fileExists callback.' : undefined);
      }

      // Never execute a transform to discover the generated module. Describe
      // the hook contract, not the result of a particular invocation.
      if (!args[1] || spread) return;
      const input = unwrapExpression(args[1]);
      let options = input;
      if (ts.isCallExpression(input)) {
        const normalized = provider(input);
        if (!normalized || normalized.api !== 'preprocessOptions' || normalized.edge !== edge || !input.arguments[0]) return;
        options = unwrapExpression(input.arguments[0]);
      }
      if (!ts.isObjectLiteralExpression(options)) return;
      const dynamic = options.properties.some(p => ts.isSpreadAssignment(p) || ts.isComputedPropertyName(p.name));
      const names = options.properties.map(p => p.name && readPropertyName(p.name));
      const disabled = (key: string) => !dynamic && names.indexOf(key) === names.lastIndexOf(key)
        && options.properties.some((p, i) => names[i] === key && ts.isPropertyAssignment(p)
          && unwrapExpression(p.initializer).kind === ts.SyntaxKind.FalseKeyword);
      // Even without a custom getHmrCode, the standalone HTML module
      // can run CustomElement.define eagerly instead of on first register.
      if (api === 'preprocessHtmlTemplate' && ts.isCallExpression(input) && !dynamic
        && args[2] && unwrapExpression(args[2]).kind === ts.SyntaxKind.FalseKeyword
        && !names.includes('getHmrCode') && !disabled('hmr')) {
        emit('conventions-hmr-mode', args[2],
          'For an HTML-only view with hot updates, NODE_ENV controls whether CustomElement.define runs on module evaluation or waits for registration.',
          'For an HTML-only view with hot updates, isDev controls whether CustomElement.define runs on module evaluation or waits for registration. It defaults to true.');
      }
      for (const property of options.properties) {
        if (!ts.isPropertyAssignment(property) && !ts.isMethodDeclaration(property)) continue;
        const key = readPropertyName(property.name);
        if (key !== 'transformHtml' && key !== 'getHmrCode') continue;
        if (ts.isPropertyAssignment(property)
          && !owner.readProgramTypeAtLocation(property.initializer)?.getCallSignatures().length) continue;
        const open = dynamic || names.indexOf(key) !== names.lastIndexOf(key)
          ? 'Check the effective hook after option overrides.' : undefined;
        if (key === 'transformHtml' && (api === 'preprocessHtmlTemplate' || api === 'preprocess' && !disabled('enableConventions'))) {
          emit('conventions-html-hook', property.name,
            'transformHtml receives HTML only. An object result is serialized, not emitted as module code.',
            'transformHtml also receives the file unit and may return imports plus a templateExpression.', open);
        }
        const pairedView = api === 'preprocessHtmlTemplate' && args[2]
          && unwrapExpression(args[2]).kind === ts.SyntaxKind.TrueKeyword;
        if (key === 'getHmrCode' && !disabled('hmr') && !pairedView) {
          emit('conventions-hmr-mode', property.name,
            'For hot replacement, conventions check NODE_ENV before calling getHmrCode.',
            'For hot replacement, conventions check isDev. preprocessOptions defaults it to true, including production.', open);
        }
      }
    }

    function visit(node: ts.Node): void {
      if (ts.isCallExpression(node)) inspect(node);
      ts.forEachChild(node, visit);
    }
    visit(file);
  }
  return rows;
}

/** Without a config Program only claim imported ESM bindings in their own
 * module scope. No callbacks, require wrappers, namespace or inferred calls. */
function* directConfigCalls(file: ts.SourceFile): Iterable<ts.Identifier> {
  const aliases = new Set<string>();
  for (const node of file.statements) {
    if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)
      || node.moduleSpecifier.text !== conventions || node.importClause?.isTypeOnly) continue;
    const bindings = node.importClause?.namedBindings;
    if (bindings && ts.isNamedImports(bindings)) {
      for (const item of bindings.elements) {
        if (!item.isTypeOnly && (item.propertyName ?? item.name).text === 'preprocess') aliases.add(item.name.text);
      }
    }
  }
  for (const node of file.statements) {
    const expressions = ts.isExpressionStatement(node) || ts.isExportAssignment(node) ? [node.expression]
      : ts.isVariableStatement(node) ? node.declarationList.declarations.map(declaration => declaration.initializer) : [];
    for (const expression of expressions) {
      if (!expression) continue;
      const call = unwrapExpression(expression);
      if (ts.isCallExpression(call) && ts.isIdentifier(call.expression) && aliases.has(call.expression.text)
        && call.arguments.length === 2 && !call.arguments.some(ts.isSpreadElement)) yield call.expression;
    }
  }
}
