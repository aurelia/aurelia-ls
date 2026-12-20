import path from 'node:path';
import ts from 'typescript';

import type { ProjectBootFrame } from '../boot/frames.js';
import { sourceFileAddressHostPath } from '../boot/source-ownership.js';
import { closedStaticValueMemberValue, readStaticValueProperty } from '../evaluation/property-access.js';
import type { StaticProjectEvaluationResult } from '../evaluation/project-evaluation.js';
import { EvaluationUndefined, EvaluationValueKind, type EvaluationValue } from '../evaluation/values.js';
import type { SemanticFrameworkObservation } from '../framework/versions.js';
import { SourceFileRole } from '../kernel/address.js';
import { sourceFileAddressForAddress } from '../kernel/source-address.js';
import type { KernelStoreReadView } from '../kernel/store.js';
import { templateAssetObservations } from './vite-template-assets.js';
import { camelCase } from '../strings.js';
import { commandTemplatePair, isExportedClass, readResourceNameConvention } from './resource-convention.js';
import { CustomElementTemplateModuleRole } from './custom-element-definition.js';
import { ResourceCarrierKind, ResourceDefinitionKind } from './resource-kind.js';
import type { ResourceRecognitionSourceResult } from './resource-recognition-project-pass.js';
import {
  viteCommandPlacement, viteDecoratorFilter, type ConventionPluginEvaluation, type ResourceConventionTransformAdmissionIndex, type SelectedVitePreset,
} from './resource-convention-transform-admission.js';

type Emit = (rule: string, node: ts.Node, value: string | null, message: string,
  placement?: SemanticFrameworkObservation['placement']) => void;

function option(plugin: ConventionPluginEvaluation, name: string) {
  const value = plugin.argument;
  return value.kind === EvaluationValueKind.Undefined ? EvaluationUndefined
    : value.kind === EvaluationValueKind.Object
      ? closedStaticValueMemberValue(readStaticValueProperty(value, name, value.node)) : null;
}

function site(plugin: ConventionPluginEvaluation, key: string): ts.Node {
  const value = plugin.argument;
  return value.kind === EvaluationValueKind.Object ? value.properties.get(key)?.node ?? plugin.call : plugin.call;
}

function flag(value: EvaluationValue | null): boolean | null | undefined {
  return value?.kind === EvaluationValueKind.Undefined ? undefined
    : value?.kind === EvaluationValueKind.Boolean ? value.value : null;
}

/** The plugin decides its default from 'oxc' in Vite's *resolved* configuration.
 * A TypeScript dependency, a decorator in a file or the convention filter is not that evidence. */
export function viteDecoratorRequest(plugin: ConventionPluginEvaluation) {
  const pre = flag(option(plugin, 'pre'));
  const transform = flag(option(plugin, 'transformStandardDecorators'));
  return { pre, transform, source: site(plugin, pre === false ? 'pre' : 'transformStandardDecorators') };
}

export function viteHtmlRequest(plugin: ConventionPluginEvaluation, config: SelectedVitePreset['config']) {
  const mode = closedStaticValueMemberValue(readStaticValueProperty(config, 'mode', config.node));
  const production = mode?.kind === EvaluationValueKind.Undefined ? undefined
    : mode?.kind === EvaluationValueKind.String ? mode.value === 'production' : null;
  const hook = option(plugin, 'transformHtmlImportSpecifier');
  const custom = hook?.kind !== EvaluationValueKind.Undefined
    || (plugin.argument.kind === EvaluationValueKind.Object && plugin.argument.properties.has('transformHtmlImportSpecifier'));
  return { production, custom, modeSite: config.properties.get('mode')?.node ?? plugin.call };
}

/** Describe the official preset's hooks at the selected invocation, not the
 * bundler's eventual output or the behavior of another plugin further down the chain. */
export function viteVersionObservations(
  project: ProjectBootFrame,
  store: KernelStoreReadView,
  transforms: ResourceConventionTransformAdmissionIndex,
  evaluation: StaticProjectEvaluationResult,
  sources: readonly ResourceRecognitionSourceResult[],
): SemanticFrameworkObservation[] {
  const rows: SemanticFrameworkObservation[] = [];
  if (transforms.vite.length === 0 || !transforms.rules.length) return rows;
  const projectRoot = project.rootDir;
  const enabled = (id: string) => {
    const state = transforms.rules.find(rule => rule.id === id)?.state;
    return state === 'enabled' ? true : state === 'disabled' ? false : null;
  };
  const emit: Emit = (rule, node, value, message, placement) => {
    const file = node.getSourceFile();
    rows.push({
      rule, filePath: path.resolve(projectRoot, file.fileName), start: node.getStart(file), end: node.end,
      state: value == null ? 'unknown' : 'known', value: value ?? 'unknown', message, ...(placement ? { placement } : {}),
    });
  };

  const paired = sources.filter(conventionEmitsDecorator).map(source => path.resolve(projectRoot, source.admission.path)).sort();
  for (const preset of transforms.vite) {
    const { plugin, config, command, scriptFilter } = preset;
    const phase = command == null ? 'Vite' : 'Vite ' + command;
    const { production, custom, modeSite } = viteHtmlRequest(plugin, config);
    // The alias hook runs before configResolved. Its fallback to env.mode
    // and the scope of the requested development imports are separate facts.
    const dev = option(plugin, 'useDev');
    const useDev = dev?.kind === EvaluationValueKind.Null ? undefined : flag(dev);
    const devRule = 'vite-dev-resolution';
    const scoped = enabled(devRule);
    const devSite = site(plugin, 'useDev');
    const omitted = production === undefined && useDev === undefined;
    const byEnvironment = enabled('vite-environment-mode');
    const active = useDev === undefined ? production === null ? null : !production : useDev;
    const devLabel = omitted ? phase + ' with mode omitted' : phase;
    if (omitted && command !== 'serve') {
      emit('vite-environment-mode', modeSite, byEnvironment == null ? null : byEnvironment ? 'environment' : 'config-only',
        byEnvironment == null ? 'Check whether the alias hook reads the Vite invocation mode.'
          : byEnvironment ? 'With mode omitted the plugin uses Vite’s invocation mode. A default production build no longer requests development imports; --mode staging still does.'
            : 'With mode omitted the plugin requests development imports even in a default production build.');
    }
    if (active == null || scoped == null) {
      emit(devRule, devSite, null, devLabel + ': cannot establish how this plugin resolves development imports.');
    } else if (!active) {
      emit(devRule, devSite, 'inactive', devLabel + ': this plugin does not request development imports.');
    } else {
      const label = omitted ? devLabel + ', when development imports are selected' : devLabel;
      emit(devRule, devSite, scoped ? 'aurelia-only' : 'global-condition', scoped
        ? label + ': requests /development for bare Aurelia imports without changing global conditions.'
        : label + ': requests the development export condition for all packages.');
    }

    const { pre, transform, source } = viteDecoratorRequest(plugin);
    const rule = 'vite-standard-decorators';
    const supported = enabled(rule);
    if (pre === false || transform !== undefined) {
      if (supported == null) {
        emit(rule, source, null, phase + ': the plugin version does not establish a decorator transform.');
      } else if (!supported) {
        emit(rule, source, 'unsupported', phase + ': this plugin has no standard decorator pass and ignores transformStandardDecorators.');
      } else if (transform === false) {
        emit(rule, source, 'disabled', phase + ': explicitly disables the built-in standard decorator transform.');
      } else if (transform == null || pre === null) {
        emit(rule, source, null, phase + ': check pre and transformStandardDecorators. With Vite 8 the built-in transform defaults to enabled and requires pre.');
      } else if (pre === false) {
        emit(rule, source, 'reject', phase + ': pre: false conflicts with transformStandardDecorators: true. The plugin rejects this configuration.');
      } else {
        emit(rule, source, 'enabled', phase + ': enables a pre-Oxc standard decorator transform with separate source filters.');
      }
    }
    if (plugin.argument.kind === EvaluationValueKind.Object) {
      for (const key of ['standardDecoratorInclude', 'standardDecoratorExclude']) {
        const filter = plugin.argument.properties.get(key);
        if (filter?.node == null) continue;
        emit(rule, filter.node, supported == null ? null : supported ? 'separate-filter' : 'unsupported',
          supported == null ? phase + ': cannot establish support for ' + key + '.'
            : supported ? phase + ': recognizes ' + key + ' separately from convention filters when decorator transformation runs.'
              : phase + ': this plugin ignores ' + key + '.');
      }
    }

    // A rejected configResolved preempts transformation. A user-supplied
    // hook replaces the preset's callback. Never execute it to infer a path.
    const mayReject = supported !== false && (pre === false || pre === null) && transform !== false;
    if (preset.conventions && scriptFilter != null && !mayReject) {
      if (paired.length > 0) {
        observeConventionDecorators(project, paired, plugin, phase, transform, enabled('vite-convention-decorators'), emit);
        observeHotUpdates(preset, paired[0]!, enabled('vite-hmr-controllers'), enabled('vite-hmr-command'), emit);
      }
      if (process.platform === 'win32' && /^[a-z]:/i.test(projectRoot)) {
        const witness = driveCaseWitness(projectRoot, scriptFilter, paired, sources, plugin);
        if (witness != null) {
          const normalize = enabled('vite-drive-casing');
          const label = phase + ': if the Vite ID for ' + path.basename(witness.file) + ' differs only in drive case, ';
          emit('vite-drive-casing', site(plugin, witness.included ? 'include' : 'exclude'),
            normalize == null ? null : normalize ? 'normalize' : 'case-sensitive',
            label + (normalize == null ? 'filter matching is unverified.'
              : normalize ? 'the plugin restores the working-directory drive case before filtering.'
                : witness.included ? 'the file can miss the transform.' : 'the file can bypass exclusion.'));
        }
      }
    }
    const byCommand = enabled('vite-command-html');
    // Without an explicit mode, the default CLI build and serve agree on both releases.
    if (production !== undefined && (command == null || production !== (command === 'build'))) {
      const build = command == null ? production !== true : command === 'build';
      const label = build ? 'Vite build' : 'Vite serve';
      const virtual = mayReject || custom || byCommand == null || production == null ? null : byCommand ? build : production;
      emit('vite-command-html', modeSite, virtual == null ? null : virtual ? 'virtual' : 'html',
        virtual == null ? label + ': cannot establish the HTML specifier hook. Check custom settings and command-line mode.'
          : label + ': the preset hook ' + (virtual ? 'requests .$au.ts modules' : 'preserves .html paths')
            + (byCommand ? ' by command.' : ' by mode.'));
    }
    if (scriptFilter == null) continue;
    const explicit = enabled('vite-explicit-html');
    const rewrite = mayReject || custom || explicit == null || byCommand == null || production === null
      ? null : explicit && (byCommand || production !== false);
    const templates = new Set<string>();
    observeDefaultImports(projectRoot, evaluation, scriptFilter, rewrite, command === 'serve' ? null : emit, templates, preset.conventions);
    if (!preset.conventions) {
      // The script hook still calls preprocessResource. With both import
      // insertion paths disabled, accepted suffix classes can gain a decorator
      // without its helper. Do not treat this as resource registration.
      if (!mayReject && flag(option(plugin, 'enableConventions')) === false && flag(option(plugin, 'hmr')) === false) {
        observeDisabledScriptExports(projectRoot, evaluation, scriptFilter, enabled('conventions-export'), emit, preset);
      }
      continue;
    }
    if (command && !mayReject) {
      for (const { sourceFile, admission } of evaluation.readEvaluatedSources()) {
        if (admission.role !== SourceFileRole.AppSource || sourceFile.isDeclarationFile
          || !/\.[jt]sx?$/.test(sourceFile.fileName) || !scriptFilter(sourceFile.fileName)
          || transforms.evidenceHandlesForSource(admission).length) continue;
        const pair = commandTemplatePair(project, sourceFile);
        if (pair) templates.add(path.resolve(projectRoot, pair.path));
      }
    }
    // The convention owner's *actual* paired definition selects the file.
    // In particular a sibling HTML file is not proof of a template import.
    for (const source of sources) {
      if (source.admission.role !== SourceFileRole.AppSource
        || !scriptFilter(path.resolve(projectRoot, source.admission.path))) continue;
      for (const definition of source.convergence.definitions) {
        if (definition.type !== ResourceDefinitionKind.CustomElement
          || definition.template?.moduleRole !== CustomElementTemplateModuleRole.DefinitionModule) continue;
        const address = sourceFileAddressForAddress(store, definition.template.addressHandle);
        if (address != null) templates.add(sourceFileAddressHostPath(project.workspaceRootDir, address));
      }
    }
    rows.push(...templateAssetObservations(project, templates, preset, enabled('vite-template-assets'),
      option(plugin, 'templateAssets'), mayReject || custom || option(plugin, 'transformHtml')?.kind !== EvaluationValueKind.Undefined));
  }
  return rows;
}

/** Require both a recognized implicit class and its converged paired definition.
 * A matching filename alone says nothing about a generated decorator. */
function conventionEmitsDecorator(source: ResourceRecognitionSourceResult): boolean {
  if (source.admission.role !== SourceFileRole.AppSource) return false;
  return source.observations.some(observation => {
    const node = observation.sourceNode;
    if (observation.carrierKind !== ResourceCarrierKind.Convention
      || observation.definition?.type !== ResourceDefinitionKind.CustomElement
      || !ts.isClassDeclaration(node) || node.name == null || !ts.isSourceFile(node.parent)
      || !isExportedClass(node)) return false;
    const name = node.name.text;
    return source.convergence.definitions.some(definition =>
      definition.type === ResourceDefinitionKind.CustomElement && definition.target.localName === name
      && definition.template?.moduleRole === CustomElementTemplateModuleRole.DefinitionModule);
  });
}

/** One policy site per preset. Keep a witness on each side of the
 * decorator filter: a covered component does not prove that all are covered. */
function observeConventionDecorators(
  project: ProjectBootFrame, paired: readonly string[], plugin: ConventionPluginEvaluation, phase: string,
  transform: boolean | null | undefined, pass: boolean | null, emit: Emit,
) {
  const filter = viteDecoratorFilter(project.rootDir, option(plugin, 'standardDecoratorInclude'), option(plugin, 'standardDecoratorExclude'));
  const examples = new Map<string, { file: string; included: boolean | null; legacy: string[] }>();
  for (const file of paired) {
    const included = filter?.(file) ?? null;
    const compiler = project.compilerOptions.configurationForFile(file)?.options;
    const legacy = included && compiler
      ? (['experimentalDecorators', 'emitDecoratorMetadata'] as const).filter(key => compiler[key] === true)
      : [];
    const key = [included, ...legacy].join(':');
    if (!examples.has(key)) examples.set(key, { file, included, legacy });
  }
  const rule = 'vite-convention-decorators';
  for (const { file, included, legacy } of examples.values()) {
    const label = phase + ': conventions generate @customElement for ' + path.basename(file) + '. ';
    if (pass == null || transform === null || included == null) {
      emit(rule, plugin.call, null, label + 'Check which compiler and decorator filters handle this emitted code.');
    } else if (!pass || transform === false || !included) {
      emit(rule, plugin.call, 'no-pass', label + 'No built-in decorator pass covers this file. On Vite 8, check for a replacement transform before Oxc.');
    } else if (legacy.length) {
      emit(rule, plugin.call, transform ? 'legacy-conflict' : 'oxc-legacy-conflict', label
        + (transform ? 'The enabled standard decorator pass' : 'With the Vite 8 Oxc default, the standard decorator pass')
        + ' rejects this module if it uses the selected TypeScript project with ' + legacy.join(' and ') + '.'
        + ' Check the actual project and decorator pipeline.');
    } else {
      emit(rule, plugin.call, transform ? 'explicit' : 'oxc-default', label
        + (transform ? 'Explicitly enables standard decorator transformation.' : 'With Vite 8 Oxc, the standard decorator pass defaults on.'));
    }
  }
}

function observeHotUpdates(
  { plugin, config, command }: SelectedVitePreset, file: string, keep: boolean | null, byCommand: boolean | null, emit: Emit,
): void {
  const rule = 'vite-hmr-controllers';
  const hmr = flag(option(plugin, 'hmr'));
  if (hmr === null || option(plugin, 'getHmrCode')?.kind !== EvaluationValueKind.Undefined
    || (plugin.argument.kind === EvaluationValueKind.Object && plugin.argument.properties.has('getHmrCode'))) return;
  // Generated code and the live transport are independent. In particular
  // server.hmr does not decide whether preprocess() includes the hook.
  const hook = site(plugin, 'hmr');
  const phase = command == null ? 'Vite' : 'Vite ' + command;
  const selection = byCommand == null ? null : hmr === false ? 'disabled' : byCommand ? 'command' : 'environment';
  emit('vite-hmr-command', hook, selection, phase + ': ' + (
    selection == null ? 'check which setting controls hot-update code generation.'
      : hmr === false ? 'the preset disables hot-update code generation.'
        : byCommand ? 'the plugin generates hot-update code for serve, not build, regardless of NODE_ENV.'
          : 'the plugin generates hot-update code unless NODE_ENV is production, independently of the Vite command.'
  ));
  if (command === 'build') return;
  if (hmr === false) {
    emit(rule, hook, keep == null ? null : 'disabled', 'Vite serve: the preset requests no Aurelia hot-update hook.');
    return;
  }
  const server = closedStaticValueMemberValue(readStaticValueProperty(config, 'server', config.node));
  if (server?.kind === EvaluationValueKind.Object) {
    const watch = closedStaticValueMemberValue(readStaticValueProperty(server, 'watch', server.node));
    const hot = closedStaticValueMemberValue(readStaticValueProperty(server, 'hmr', server.node));
    if (watch == null || watch.kind === EvaluationValueKind.Null) return;
    if (flag(hot) === false) {
      const source = server.properties.get('hmr')?.node;
      if (source != null) emit(rule, source, keep == null ? null : 'disabled', 'Vite serve: server.hmr explicitly disables hot updates.');
      return;
    }
    if (hot?.kind !== EvaluationValueKind.Object && flag(hot) === null) return;
  } else if (server?.kind !== EvaluationValueKind.Undefined) return;
  const label = 'Vite serve: if hot updates run for ' + path.basename(file) + ', ';
  emit(rule, hook, keep == null ? null : keep ? 'retain' : 'drop',
    label + (keep == null ? 'controller retention is unverified.'
      : keep ? 'the hook retains existing controllers for another update.'
        : 'the hook can lose controllers after the first update, risking a draft reset on the second.'));
}

/** Compare the actual filter on two spellings of a real script. This is
 * not evidence that a different spelling was delivered to Vite. */
function driveCaseWitness(
  root: string, filter: NonNullable<SelectedVitePreset['scriptFilter']>, paired: readonly string[],
  sources: readonly ResourceRecognitionSourceResult[], plugin: ConventionPluginEvaluation,
) {
  const drive = root[0]!;
  const alternate = drive === drive.toLowerCase() ? drive.toUpperCase() : drive.toLowerCase();
  const test = (file: string) => {
    if (file.slice(0, 2).toLowerCase() !== root.slice(0, 2).toLowerCase()) return null;
    const included = filter(drive + file.slice(1));
    return included === filter(alternate + file.slice(1)) ? null : { file, included };
  };
  for (const file of paired) {
    const witness = test(file);
    if (witness) return witness;
  }
  // An excluded file cannot supply a paired definition. Still check a
  // configured exclusion against concrete script IDs independently.
  if (option(plugin, 'exclude')?.kind !== EvaluationValueKind.Undefined) {
    for (const { admission } of sources) {
      if (admission.role !== SourceFileRole.AppSource || !/\.[jt]sx?$/.test(admission.path)) continue;
      const witness = test(path.resolve(root, admission.path));
      if (witness && !witness.included) return witness;
    }
  }
  return null;
}

function observeDisabledScriptExports(
  projectRoot: string,
  evaluation: StaticProjectEvaluationResult,
  filter: NonNullable<SelectedVitePreset['scriptFilter']>,
  acceptsExportList: boolean | null,
  emit: Emit,
  preset: SelectedVitePreset,
) {
  const placement = viteCommandPlacement(projectRoot, preset);
  for (const { sourceFile, admission } of evaluation.readEvaluatedSources()) {
    if (admission.role !== SourceFileRole.AppSource || sourceFile.isDeclarationFile
      || !/\.[jt]sx?$/.test(sourceFile.fileName) || !filter(path.resolve(projectRoot, admission.path))) continue;
    for (const node of sourceFile.statements) {
      if (!ts.isClassDeclaration(node) || !node.name || ts.getDecorators(node)?.length
        || ts.getModifiers(node)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword || m.kind === ts.SyntaxKind.DeclareKeyword)
        || !isExportedClass(node)) continue;
      const name = readResourceNameConvention(node.name.text);
      if (!name || name.resourceKind === ResourceDefinitionKind.CustomElement) continue;
      const decorator = '@' + camelCase(name.resourceKind);
      emit('conventions-export', node.name, acceptsExportList == null ? null : acceptsExportList ? 'bare-decorator' : 'undecorated',
        acceptsExportList == null ? 'Check whether the script transform decorates this separately exported class.'
          : acceptsExportList
            ? 'The script transform can insert ' + decorator + ' without importing it when conventions and HMR are both disabled. Check module evaluation.'
            : 'With conventions disabled, the script transform does not add a decorator for this separate export.', placement);
    }
  }
}

function observeDefaultImports(
  projectRoot: string,
  evaluation: StaticProjectEvaluationResult,
  filter: NonNullable<SelectedVitePreset['scriptFilter']>,
  rewrite: boolean | null,
  emit: Emit | null,
  templates: Set<string>,
  conventions: boolean,
): void {
  for (const { sourceFile, admission } of evaluation.readEvaluatedSources()) {
    if (admission.role !== SourceFileRole.AppSource || sourceFile.isDeclarationFile
      || !/\.[jt]sx?$/.test(sourceFile.fileName) || !filter(path.resolve(projectRoot, admission.path))) continue;
    for (const statement of sourceFile.statements) {
      if (!ts.isImportDeclaration(statement) || statement.importClause?.name == null || statement.importClause.isTypeOnly) continue;
      const specifier = statement.moduleSpecifier;
      if (!ts.isStringLiteral(specifier) || !specifier.text.endsWith('.html')) continue;
      // The transform replaces the first literal occurrence in the import.
      // An escape, comment or another string may defeat that textual replacement.
      // ensureTokenStart skips only whitespace, not the leading comment trivia
      // skipped by TS getStart(). The preprocessor rewrites the first occurrence.
      const exact = statement.getFullText(sourceFile).indexOf(specifier.text)
        === specifier.getStart(sourceFile) + 1 - statement.pos;
      if (exact && /^\.\.?\//u.test(specifier.text) && !/[?#]/u.test(specifier.text)) {
        templates.add(path.resolve(path.dirname(sourceFile.fileName), specifier.text));
      }
      const result = exact ? rewrite : null;
      emit?.('vite-explicit-html', specifier, result == null ? null : result ? 'virtual' : 'html',
        result == null ? 'Vite build: cannot verify this HTML transform. Check preset compatibility and custom hooks.'
          : result ? 'Vite build: the preprocessor rewrites this default .html import to a .$au.ts module.'
            + (conventions ? '' : ' With conventions disabled the HTML preprocessor supplies no code for this virtual load. Check whether another plugin handles it.')
            : 'Vite build: the preprocessor keeps this default .html import unchanged.');
    }
  }
}
