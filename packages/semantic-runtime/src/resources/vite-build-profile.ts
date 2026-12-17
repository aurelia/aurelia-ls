import path from 'node:path';
import ts from 'typescript';

import type {
  SemanticBuildDiagnostic, SemanticBuildOptions, SemanticBuildProfile, SemanticBuildSource,
} from '../api/build-profile.js';
import type { StaticProjectEvaluationGeneration } from '../evaluation/project-evaluation.js';
import { ComputationReadValidationScope } from '../kernel/computation-lifecycle.js';
import { closedStaticValueMemberValue, readStaticValueProperty } from '../evaluation/property-access.js';
import {
  EvaluationUndefined, EvaluationValueKind, isEvaluationPrimitiveValue, readEvaluationCallability,
  type EvaluationObjectValue, type EvaluationValue,
} from '../evaluation/values.js';
import { isExactRuntimeTemplatePath } from './runtime-template-path.js';
import { viteDecoratorRequest, viteHtmlRequest } from './vite-version-observations.js';
import { viteRemapDiagnostics } from './vite-resolution.js';
import {
  ConventionPluginOptionsState,
  defaultViteConfigs,
  exportedConfigValue,
  isProjectViteRoot,
  readConventionPluginOptions,
  readToolingConfiguration,
  readVitePluginSelection,
  type ConventionPluginEvaluation,
  type ResourceConventionToolingEvaluationContext,
} from './resource-convention-transform-admission.js';

type Report = (code: string, severity: SemanticBuildDiagnostic['severity'], message: string, node: ts.Node) => void;

function member(object: EvaluationObjectValue, key: string): EvaluationValue | null {
  return closedStaticValueMemberValue(readStaticValueProperty(object, key, object.node));
}

function present(value: EvaluationValue | null): boolean | null {
  if (value == null || value.kind === EvaluationValueKind.Unknown || value.kind === EvaluationValueKind.BoundaryValue) return null;
  return value.kind !== EvaluationValueKind.Undefined && value.kind !== EvaluationValueKind.Null;
}

/** Read the selected default export and its actual plugin values, not all calls or package mentions. */
export function projectViteBuildProfile(
  generation: StaticProjectEvaluationGeneration<ResourceConventionToolingEvaluationContext>,
  command: SemanticBuildProfile['command'],
): SemanticBuildProfile {
  const { project } = generation;
  const root = project.rootDir;
  const source = (node: ts.Node): SemanticBuildSource => ({
    filePath: path.resolve(root, node.getSourceFile().fileName),
    start: node.getStart(), end: node.end,
  });
  const diagnostics: SemanticBuildDiagnostic[] = [];
  const report: Report = (code, severity, message, node) => {
    diagnostics.push({ code, severity, message, source: source(node) });
  };
  const validation = new ComputationReadValidationScope();
  const host = generation.readBaselineContext(validation);
  const baseline = generation.readBaseline(validation);
  const [selected, ...shadowed] = defaultViteConfigs(baseline.readEvaluatedSources());
  const configPath = selected == null ? null : path.resolve(root, selected.admission.path);
  function result(
    status: SemanticBuildProfile['status'],
    text: string,
    site?: ts.Node,
    plugin?: ConventionPluginEvaluation,
    options: SemanticBuildOptions | null = null,
  ): SemanticBuildProfile {
    const count = diagnostics.length;
    return {
      projectKey: project.projectKey, projectRoot: root, command, status, configPath, options,
      providerModule: plugin?.providerModuleSpecifier ?? null,
      providerImport: plugin == null ? null : source(plugin.importedAt),
      source: site == null ? null : source(site),
      diagnostics,
      summary: 'Vite ' + command + ' (static configuration, not execution): ' + text
        + (count ? ' ' + count + ' configuration diagnostic(s).' : ''),
    };
  }
  if (selected == null) return result('inactive', 'No default Vite configuration in this project root.');
  for (const other of shadowed) {
    report('VITE_CONFIG_SHADOWED', 'warning',
      'Vite selects ' + selected.admission.path + ' first. Remove the unused configuration or select it explicitly with --config.',
      other.sourceFile.statements[0] ?? other.sourceFile);
  }
  // Factories can write captured values. Interpret on a fork even when a sibling command
  // or an app has already spent the same immutable tooling generation.
  const input = exportedConfigValue(selected, project)?.kind === EvaluationValueKind.Function
    ? defaultViteConfigs(generation.forkSession(validation).readEvaluatedSources())[0]!
    : selected;
  const { calls, config } = readToolingConfiguration(input, project, host, command);
  const site = input.sourceFile.statements.find(ts.isExportAssignment) ?? input.sourceFile;
  const selectedPlugins = readVitePluginSelection(config, host);
  if (selectedPlugins.config && isProjectViteRoot(selectedPlugins.config, root)) {
    diagnostics.push(...viteRemapDiagnostics(selectedPlugins.config, root, command));
  }
  if (selectedPlugins.reason != null) {
    report('VITE_CONFIG_UNRESOLVED', 'warning', selectedPlugins.reason
      + ' Export a static configuration or check the effective plugins with Vite.', site);
    return result('unknown', 'Cannot establish the default Vite configuration.', site);
  }
  const { list, config: resolved } = selectedPlugins;
  const plugin = list.plugins[0];
  const duplicate = list.plugins[1];
  if (duplicate != null) {
    report('AOT_PROVIDER_CONFLICT', 'error',
      'Register one Aurelia preset only. aureliaAot already includes the official Aurelia Vite plugin.', duplicate.call);
    return result('conflict', 'Multiple Aurelia providers in the selected plugin list.', plugin!.call);
  }
  if (!list.closed) {
    const at = resolved.properties.get('plugins')?.node ?? site;
    report('VITE_PLUGINS_UNRESOLVED', 'warning',
      'Cannot verify the complete plugin list. Check dynamic conditions, helper imports and plugin order.', at);
    return result('unknown', 'The exported plugin list is not statically closed.', at);
  }
  if (plugin == null) {
    const call = calls[0];
    if (call) report('AURELIA_PROVIDER_INACTIVE', 'info',
      'The plugin call does not reach the exported plugins list for this command. Include its result to enable it.', call);
    return result('inactive', 'No active Aurelia provider in the exported plugins list.', call ?? site);
  }
  if (!isProjectViteRoot(resolved, root)) {
    report('VITE_ROOT_UNRESOLVED', 'warning',
      'The effective Vite root is different or unknown. Select the matching project before relying on its build options.',
      resolved.properties.get('root')?.node ?? site);
    return result('unknown', 'Cannot attribute this provider to the selected root.', plugin.call, plugin);
  }
  const convention = readConventionPluginOptions(plugin);
  const conventions = convention.state === ConventionPluginOptionsState.Open ? null
    : convention.state === ConventionPluginOptionsState.Enabled;
  if (conventions == null) report('AURELIA_CONVENTIONS_UNRESOLVED', 'warning',
    'Cannot verify convention reach. Check enableConventions and the include/exclude filters.', plugin.call);
  const note = conventions === false ? ' Conventions disabled.' : '';
  if (plugin.providerModuleSpecifier === '@aurelia/vite-plugin') {
    // This configuration-only query cannot prove the installed plugin or the
    // resolved Oxc host. Keep upgrade guidance conditional, not a build error.
    const { pre, transform, source } = viteDecoratorRequest(plugin);
    if (pre === false && transform !== false) {
      report('AURELIA_DECORATOR_ORDER', 'info',
        'The RC.2 plugin rejects pre: false when standard decorator transformation is enabled'
        + (transform === true ? ' explicitly.' : ' (the Vite 8 default).')
        + ' Check the installed plugin. Remove pre: false or supply a compatible custom transform and disable the built-in one.',
        source);
    }
    const { production, custom, modeSite } = viteHtmlRequest(plugin, resolved);
    if (!custom && production != null && production !== (command === 'build')) {
      report('AURELIA_HTML_MODE', 'info',
        'In this mode, the RC.0 and RC.1 HTML import hook differs from RC.2, which follows the Vite command.'
        + ' Check the installed plugin and verify template imports with the actual ' + command + ' invocation.',
        modeSite);
    }
    return result('jit', 'Official Aurelia JIT plugin.' + note, plugin.call, plugin, {
      conventions, compilationMode: null, runtimeConfiguration: null, compilerTarget: null,
      runtimeTemplates: null, runtimeTemplateCount: null, frameworkLinks: null,
    });
  }
  const options = readAotOptions(host, plugin, resolved, command, conventions, report);
  const mode = options.compilationMode ?? 'unresolved';
  const detail = mode === 'compatible' ? ' Unsupported hooks may preserve the whole application under JIT.'
    : mode === 'hybrid' ? ' Requests JIT for selected templates; the build must verify each selection.' : '';
  return result('aot', 'Aurelia AOT; compilationMode=' + mode
    + ', runtimeConfiguration=' + (options.runtimeConfiguration ?? 'unresolved')
    + ', compilerTarget=' + (options.compilerTarget ?? 'unresolved') + '.' + note + detail, plugin.call, plugin, options);
}

function readAotOptions(
  host: ResourceConventionToolingEvaluationContext,
  plugin: ConventionPluginEvaluation,
  config: EvaluationObjectValue,
  command: SemanticBuildProfile['command'],
  conventions: boolean | null,
  report: Report,
): SemanticBuildOptions {
  const { argument, call } = plugin;
  const object = argument.kind === EvaluationValueKind.Object ? argument : null;
  const read = (key: string) => object == null
    ? argument.kind === EvaluationValueKind.Undefined ? EvaluationUndefined : null
    : member(object, key);
  const at = (key: string) => object?.properties.get(key)?.node ?? call;
  const provider = read('provider');
  if (provider == null || !host.isSemanticArtifactProvider(provider)) {
    const custom = provider?.kind === EvaluationValueKind.Object ? provider : null;
    const openBuild = custom == null ? null : member(custom, 'openBuild');
    if (present(provider) === false || (openBuild != null && readEvaluationCallability(openBuild) === false)) {
      report('AOT_PROVIDER_REQUIRED', 'error',
        'Pass a provider implementing openBuild(), such as new SemanticAotArtifactProvider() from @aurelia-ls/aot.',
        custom?.properties.get('openBuild')?.node ?? at('provider'));
    } else {
      report('AOT_PROVIDER_UNRESOLVED', 'warning',
        'Cannot establish the artifact provider. Verify its implementation or use SemanticAotArtifactProvider from @aurelia-ls/aot.',
        at('provider'));
    }
  }
  checkReceipt(read('receipt'), at('receipt'), report);
  function option<T extends string>(key: string, choices: readonly T[]): T | null {
    const value = read(key);
    if (value?.kind === EvaluationValueKind.Undefined) return choices[0]!;
    const known = value?.kind === EvaluationValueKind.String ? choices.find(choice => choice === value.value) : null;
    if (known != null) return known;
    if (present(value) == null || value?.kind === EvaluationValueKind.BoundaryObject) {
      report('AOT_OPTION_UNRESOLVED', 'warning', 'Cannot determine ' + key + '. Verify the resolved build options.', at(key));
    } else {
      report('AOT_INVALID_OPTION', 'error', 'Set ' + key + ' to ' + choices.join(', ') + '.', at(key));
    }
    return null;
  }
  const compilationMode = option('compilationMode', ['strict', 'compatible', 'hybrid']);
  const runtimeConfiguration = option('runtimeConfiguration', ['preserve', 'replace-explicit', 'require-replaceable']);
  const compilerTarget = option('compilerTarget', ['rc2', 'post-rc2-preview']);
  const frameworkLinks = readFrameworkLinks(read('frameworkLinks'), at('frameworkLinks'), report);
  const templates = read('runtimeTemplates');
  const target = at('runtimeTemplates');
  const hybrid = compilationMode === 'hybrid';
  if (hybrid && plugin.options.value.kind === EvaluationValueKind.Object
    && present(member(plugin.options.value, 'defaultShadowOptions'))) {
    report('AOT_HYBRID_SHADOW', 'error',
      'Remove conventions.defaultShadowOptions for hybrid compilation. It can change light DOM projection across a runtime template boundary.',
      plugin.options.value.properties.get('defaultShadowOptions')?.node ?? call);
  }
  if (!hybrid && compilationMode != null && present(templates) != null && templates?.kind !== EvaluationValueKind.Undefined) {
    report('AOT_RUNTIME_TEMPLATES_MODE', 'error', 'Remove runtimeTemplates or set compilationMode to hybrid.', target);
  }
  if (hybrid && (runtimeConfiguration != null && runtimeConfiguration !== 'preserve' || frameworkLinks)) {
    report('AOT_HYBRID_CONFIGURATION', 'error',
      'Hybrid compilation requires runtimeConfiguration: "preserve" and no frameworkLinks. Runtime templates need the compiler and parser.',
      at(frameworkLinks ? 'frameworkLinks' : 'runtimeConfiguration'));
  }
  const runtimeTemplates = readTemplates(templates, hybrid, target, report);
  checkViteHost(config, command, frameworkLinks ? at('frameworkLinks') : null, call, report);
  if (plugin.options.value.kind === EvaluationValueKind.Object && present(member(plugin.options.value, 'transformHtml'))) {
    report('AOT_TRANSFORM_HTML', 'error',
      'A custom transformHtml cannot run on already compiled HTML. Supply the transformed template as source.',
      plugin.options.value.properties.get('transformHtml')?.node ?? call);
  }
  return {
    compilationMode, runtimeConfiguration, compilerTarget, conventions, frameworkLinks,
    runtimeTemplateCount: runtimeTemplates?.length ?? null,
    runtimeTemplates: runtimeTemplates?.slice(0, 8) ?? null,
  };
}

/** A callback-only receipt is a request, never evidence the callback ran. */
function checkReceipt(receipt: EvaluationValue | null, node: ts.Node, report: Report): void {
  if (receipt?.kind !== EvaluationValueKind.Object) return;
  const name = member(receipt, 'fileName');
  if (name?.kind !== EvaluationValueKind.Boolean || name.value) return;
  const callback = member(receipt, 'onReceipt');
  const callable = callback == null ? null : readEvaluationCallability(callback);
  const at = receipt.properties.get('onReceipt')?.node ?? receipt.properties.get('fileName')?.node ?? node;
  if (callable === false) {
    report('AOT_RECEIPT_CALLBACK_REQUIRED', 'error',
      'With receipt.fileName: false, provide a receipt.onReceipt callback or omit receipt.', at);
  } else if (callable == null) {
    report('AOT_RECEIPT_CALLBACK_UNRESOLVED', 'warning',
      'Verify that receipt.onReceipt is a function when receipt.fileName is false.', at);
  }
}

/** Only establish the request and its protocol. Graph and byte validation belong to the adapter. */
function readFrameworkLinks(value: EvaluationValue | null, node: ts.Node, report: Report): boolean | null {
  if (present(value) === false) return false;
  const recipe = value?.kind === EvaluationValueKind.Object ? value : null;
  const protocol = recipe == null ? null : member(recipe, 'protocol');
  if (protocol?.kind === EvaluationValueKind.Number && protocol.value === 1) return true;
  if ((value != null && isEvaluationPrimitiveValue(value)) || (protocol != null && isEvaluationPrimitiveValue(protocol))) {
    report('AOT_INVALID_OPTION', 'error',
      'Pass a frameworkLinks recipe with protocol: 1, or omit frameworkLinks. It is not a boolean switch.',
      recipe?.properties.get('protocol')?.node ?? node);
    return null;
  }
  report('AOT_LINKS_UNRESOLVED', 'warning',
    'Verify frameworkLinks. Rewriting needs an exact production package recipe.', node);
  // An opaque recipe object still requests links; the other command guards apply.
  return present(value);
}

/** Match the selected preset's Vite guard, not a general validation of Vite options. */
function checkViteHost(
  config: EvaluationObjectValue,
  command: SemanticBuildProfile['command'],
  links: ts.Node | null,
  call: ts.Node,
  report: Report,
): void {
  if (command === 'serve') {
    if (links != null) report('AOT_SERVE_LINKS', 'error', 'Disable frameworkLinks for the development server.', links);
    // Vite development needs file notifications even with HMR off. Only
    // literal null (including a resolved alias) disables the watcher.
    const server = member(config, 'server');
    const settings = server?.kind === EvaluationValueKind.Object ? server : null;
    const watch = settings == null ? null : member(settings, 'watch');
    const at = settings?.properties.get('watch')?.node ?? config.properties.get('server')?.node ?? call;
    if (watch?.kind === EvaluationValueKind.Null) {
      report('AOT_SERVE_WATCH_DISABLED', 'error',
        'Remove server.watch: null. Aurelia AOT needs Vite file watching to invalidate compiler inputs during development.', at);
    } else if (present(server) == null || server?.kind === EvaluationValueKind.BoundaryObject
      || (settings != null && present(watch) == null)) {
      report('AOT_SERVE_WATCH_UNRESOLVED', 'warning',
        'Cannot verify server.watch. Check that the development configuration does not set it to null.', at);
    }
  }
  const build = member(config, 'build');
  if (build?.kind === EvaluationValueKind.Object) {
    const ssr = member(build, 'ssr');
    if (ssr?.kind === EvaluationValueKind.String || ssr?.kind === EvaluationValueKind.Null
      || ssr?.kind === EvaluationValueKind.Boolean && ssr.value) {
      report('AOT_SSR_UNSUPPORTED', 'error',
        'Aurelia AOT supports client builds. Remove build.ssr or use a separate server configuration.',
        build.properties.get('ssr')?.node ?? call);
    }
    const watch = member(build, 'watch');
    if (command === 'build' && links != null && (watch?.kind === EvaluationValueKind.Object
      || watch?.kind === EvaluationValueKind.Boolean && watch.value)) {
      report('AOT_WATCH_LINKS', 'error', 'Disable frameworkLinks for watch builds.', links);
    }
  }
}

function readTemplates(value: EvaluationValue | null, hybrid: boolean, node: ts.Node, report: Report): string[] | null {
  if (value?.kind === EvaluationValueKind.Undefined) {
    if (hybrid) report('AOT_HYBRID_TEMPLATES', 'error', 'Specify at least one exact root-relative .html path in runtimeTemplates.', node);
    return [];
  }
  if (value?.kind !== EvaluationValueKind.Array && present(value) != null && value?.kind !== EvaluationValueKind.BoundaryObject) {
    if (hybrid) report('AOT_HYBRID_TEMPLATES', 'error', 'runtimeTemplates must be an array of exact root-relative .html paths.', node);
    return null;
  }
  if (hybrid && value?.kind === EvaluationValueKind.Array && value.hasExactElementPositions) {
    const invalid = value.elements.find(e => !e.openSeams.length && present(e.value) != null
      && e.value.kind !== EvaluationValueKind.String && e.value.kind !== EvaluationValueKind.StringPattern
      && e.value.kind !== EvaluationValueKind.BoundaryObject);
    if (invalid != null || !value.isDense) {
      report('AOT_HYBRID_TEMPLATES', 'error', 'Use an array of exact .html paths without holes or non-string entries.',
        invalid?.expression ?? node);
      return null;
    }
  }
  if (value?.kind !== EvaluationValueKind.Array || !value.isDense
    || value.elements.some(e => e.openSeams.length || e.value.kind !== EvaluationValueKind.String)) {
    report('AOT_RUNTIME_TEMPLATES_UNRESOLVED', 'warning', 'Use a static list of exact .html paths for runtimeTemplates.', node);
    return null;
  }
  const paths = value.elements.flatMap(e => e.value.kind === EvaluationValueKind.String ? [e.value.value] : []);
  if (hybrid && (paths.length === 0 || !paths.every(isExactRuntimeTemplatePath))) {
    report('AOT_HYBRID_TEMPLATES', 'error',
      'Use at least one exact root-relative .html path in runtimeTemplates, without patterns, queries or parent traversal.', node);
  } else if (hybrid) {
    const selected = new Set<string>();
    for (const [index, selector] of paths.entries()) {
      const normalized = path.posix.normalize(selector.replaceAll('\\', '/'));
      const key = process.platform === 'win32' ? normalized.toLowerCase() : normalized;
      if (selected.has(key)) {
        report('AOT_DUPLICATE_RUNTIME_TEMPLATE', 'error', 'Remove the duplicate runtimeTemplates entry for this file.',
          value.elements[index]?.expression ?? node);
        break;
      }
      selected.add(key);
    }
  }
  return paths;
}
