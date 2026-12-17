import path from 'node:path';
import ts from 'typescript';

import { closedStaticValueMemberValue, readStaticValueProperty } from '../evaluation/property-access.js';
import type { StaticProjectEvaluationResult } from '../evaluation/project-evaluation.js';
import { EvaluationUndefined, EvaluationValueKind, type EvaluationValue } from '../evaluation/values.js';
import type { SemanticFrameworkObservation } from '../framework/versions.js';
import { SourceFileRole } from '../kernel/address.js';
import type {
  ConventionPluginEvaluation, ResourceConventionTransformAdmissionIndex, SelectedVitePreset,
} from './resource-convention-transform-admission.js';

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
  projectRoot: string,
  transforms: ResourceConventionTransformAdmissionIndex,
  evaluation: StaticProjectEvaluationResult,
): SemanticFrameworkObservation[] {
  const rows: SemanticFrameworkObservation[] = [];
  if (transforms.vite.length === 0 || !transforms.rules.length) return rows;
  const enabled = (id: string) => {
    const state = transforms.rules.find(rule => rule.id === id)?.state;
    return state === 'enabled' ? true : state === 'disabled' ? false : null;
  };
  const emit = (rule: string, node: ts.Node, value: string | null, message: string) => {
    const file = node.getSourceFile();
    rows.push({
      rule, filePath: path.resolve(projectRoot, file.fileName), start: node.getStart(file), end: node.end,
      state: value == null ? 'unknown' : 'known', value: value ?? 'unknown', message,
    });
  };

  for (const { plugin, config, command, scriptFilter } of transforms.vite) {
    const phase = command == null ? 'Vite' : 'Vite ' + command;
    const { production, custom, modeSite } = viteHtmlRequest(plugin, config);
    // The alias hook sees config.mode *before* resolved build defaults.
    // With no explicit mode even a default production build can add the
    // development condition. The HTML hook below sees configResolved instead.
    const dev = option(plugin, 'useDev');
    const useDev = dev?.kind === EvaluationValueKind.Null ? undefined : flag(dev);
    const devRule = 'vite-dev-resolution';
    const scoped = enabled(devRule);
    const devSite = site(plugin, 'useDev');
    const active = useDev === undefined ? production === null ? null : !production : useDev;
    const devLabel = production === undefined && useDev === undefined ? phase + ' with mode omitted' : phase;
    if (active == null || scoped == null) {
      emit(devRule, devSite, null, devLabel + ': cannot establish how this plugin resolves development imports.');
    } else if (!active) {
      emit(devRule, devSite, 'inactive', devLabel + ': this plugin does not request development imports.');
    } else {
      emit(devRule, devSite, scoped ? 'aurelia-only' : 'global-condition', scoped
        ? devLabel + ': requests /development for bare Aurelia imports without changing global conditions.'
        : devLabel + ': requests the development export condition for all packages.');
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
    if (command === 'serve' || scriptFilter == null) continue;
    const explicit = enabled('vite-explicit-html');
    const rewrite = mayReject || custom || explicit == null || byCommand == null || production === null
      ? null : explicit && (byCommand || production !== false);
    observeDefaultImports(projectRoot, evaluation, scriptFilter, rewrite, emit);
  }
  return rows;
}

function observeDefaultImports(
  projectRoot: string,
  evaluation: StaticProjectEvaluationResult,
  filter: NonNullable<SelectedVitePreset['scriptFilter']>,
  rewrite: boolean | null,
  emit: (rule: string, node: ts.Node, value: string | null, message: string) => void,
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
      const exact = statement.getText(sourceFile).indexOf(specifier.text)
        === specifier.getStart(sourceFile) + 1 - statement.getStart(sourceFile);
      const result = exact ? rewrite : null;
      emit('vite-explicit-html', specifier, result == null ? null : result ? 'virtual' : 'html',
        result == null ? 'Vite build: cannot verify this HTML transform. Check preset compatibility and custom hooks.'
          : result ? 'Vite build: the preprocessor rewrites this default .html import to a .$au.ts module.'
            : 'Vite build: the preprocessor keeps this default .html import unchanged.');
    }
  }
}
