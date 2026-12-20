import { decodeHTML } from 'entities/decode';
import type ts from 'typescript';
import type { ConfigurationRecognitionProjectResult } from '../configuration/configuration-recognition-project-pass.js';
import { normalizeConfigurationSourceFileName } from '../configuration/source-file-names.js';
import { StaticEvaluationExpressionReader } from '../evaluation/expression-reader.js';
import type { EvaluatedProjectSource } from '../evaluation/project-evaluation.js';
import {
  EvaluationValueKind,
  type EvaluationValue,
} from '../evaluation/values.js';
import type { AddressHandle } from '../kernel/handles.js';
import { AuthoredSourceTextCache } from '../kernel/authored-source-text.js';
import {
  KernelPublicationPlan,
  publishProductDetails,
  type KernelPublicationContext,
} from '../kernel/publication.js';
import {
  KernelStoreBatch,
  type KernelStore,
} from '../kernel/store.js';
import { FrameworkRegistrationKind } from '../registration/registration-reference.js';
import {
  type ConfigurationOptionContributionObservation,
  type ConfigurationSequenceObservation,
} from '../configuration/configuration-observation.js';
import type { I18nTranslationKey } from './model.js';
import { I18nProductDetails } from './product-details.js';
import {
  i18nTranslationKeyProductEmission,
  type I18nTranslationKeyProductSeed,
} from './translation-key-product-records.js';

interface TranslationKeyPath {
  readonly key: string;
  readonly sourceNode: ts.Node;
  readonly staticMarkup: boolean;
  readonly escapedParameters: readonly string[];
}

/** Translation-key catalog materialized from static I18nConfiguration init resources. */
export class I18nTranslationCatalogProjectResult {
  private readonly textCandidates = new Map<string, I18nTranslationKey[]>();

  constructor(
    readonly configuration: ConfigurationRecognitionProjectResult,
    readonly translationKeys: readonly I18nTranslationKey[],
  ) {
    if (!translationKeys.some(key => key.staticMarkup || key.escapedParameters.length) || !singleAdmittedResources(configuration)) return;
    for (const entry of translationKeys) {
      if ((!entry.staticMarkup && !entry.escapedParameters.length) || entry.namespace !== 'translation' || !entry.locale) continue;
      const entries = this.textCandidates.get(entry.key);
      if (entries == null) this.textCandidates.set(entry.key, [entry]);
      else entries.push(entry);
    }
  }

  readTranslationKeys(): readonly I18nTranslationKey[] {
    return this.translationKeys;
  }

  /** Candidate catalog entries only; i18next owns locale selection, fallback and postprocessing. */
  readMarkupLocales(key: string, parameters?: readonly (string | number)[]): readonly string[] {
    const entries = this.textCandidates.get(key) ?? [];
    return entries.filter(entry => parameters
      ? entry.escapedParameters.some(name => parameters.includes(name))
      : entry.staticMarkup).map(entry => entry.locale!);
  }

  get hasMarkupCandidates(): boolean { return this.textCandidates.size !== 0; }
}

// Unlike completion, a behavior review cannot borrow keys from another app or an unused customization.
function singleAdmittedResources(configuration: ConfigurationRecognitionProjectResult): boolean {
  if (configuration.readConfiguration().appRoots.length !== 1) return false;
  const steps = configuration.readObservations().flatMap(sequence => sequence.steps);
  const registrations = steps.flatMap(step => step.executionOrdinal == null ? [] : step.registrationAdmissions)
    .filter(row => row.registeredValue?.frameworkKind === FrameworkRegistrationKind.I18nConfiguration);
  if (registrations.length !== 1) return false;
  const contributions = steps.flatMap(step => step.optionContributions
    .filter(option => option.configurationKind === FrameworkRegistrationKind.I18nConfiguration
      && option.optionPath[0] === 'initOptions')
    .map(() => step));
  return contributions.length === 1 && contributions[0]!.executionOrdinal != null
    && registrations[0]!.registeredValue?.node === contributions[0]!.sourceNode;
}

/** Read static i18n resource object values into translation-key products for analysis. */
export class I18nTranslationCatalogMaterializationProjectPass {
  materializeAndEmit(
    store: KernelStore,
    configuration: ConfigurationRecognitionProjectResult,
    publication: KernelPublicationContext,
  ): I18nTranslationCatalogProjectResult {
    const sourceTextCache = new AuthoredSourceTextCache('', configuration.project.inputGeneration.host);
    const seeds = uniqueTranslationKeySeeds(readTranslationKeySeeds(configuration));
    const emissions = seeds.map((seed, index) =>
      i18nTranslationKeyProductEmission(store, configuration.project.projectKey, seed, index, sourceTextCache)
    );
    const records = emissions.flatMap((emission) => emission.records);
    publication.publish(new KernelPublicationPlan(
      new KernelStoreBatch(records, `i18n-translation-catalog:${configuration.project.projectKey}`),
      publishProductDetails(
        I18nProductDetails.TranslationKey,
        emissions.map((emission) => emission.key),
      ),
    ));
    return new I18nTranslationCatalogProjectResult(
      configuration,
      emissions.map((emission) => emission.key),
    );
  }
}

function readTranslationKeySeeds(
  configuration: ConfigurationRecognitionProjectResult,
): readonly I18nTranslationKeyProductSeed[] {
  const sourceFileAddressHandles = sourceFileAddressHandlesByFileName(configuration);
  const evaluatedSources = evaluatedSourcesByAdmission(configuration);
  const seeds = configuration.sources.flatMap((source) =>
    translationKeySeedsForSource(source, evaluatedSources)
  );

  return seeds.map((seed) => ({
    ...seed,
    sourceFileAddressHandle: sourceFileAddressHandles.get(normalizeConfigurationSourceFileName(seed.sourceFile.fileName))
      ?? seed.sourceFileAddressHandle,
  }));
}

function translationKeySeedsForSource(
  source: ConfigurationRecognitionProjectResult['sources'][number],
  evaluatedSources: ReadonlyMap<AddressHandle, EvaluatedProjectSource>,
): readonly I18nTranslationKeyProductSeed[] {
  const evaluated = evaluatedSources.get(source.admission.addressHandle);
  if (evaluated == null) {
    return [];
  }
  const reader = new StaticEvaluationExpressionReader(
    evaluated.evaluation.environment,
    evaluated.moduleKey,
    evaluated.evaluation.policy,
    evaluated.evaluation.runtimeHost,
  );
  return optionContributions(source.observations).flatMap((contribution) =>
    translationKeySeedsForOptionContribution(source, evaluated, reader, contribution)
  );
}

function translationKeySeedsForOptionContribution(
  source: ConfigurationRecognitionProjectResult['sources'][number],
  evaluated: EvaluatedProjectSource,
  reader: StaticEvaluationExpressionReader,
  contribution: ConfigurationOptionContributionObservation,
): readonly I18nTranslationKeyProductSeed[] {
  if (contribution.configurationKind !== FrameworkRegistrationKind.I18nConfiguration) {
    return [];
  }
  const valueExpression = contribution.value.node;
  if (valueExpression == null) {
    return [];
  }
  const value = reader.evaluateExpression(valueExpression).value;
  return value == null
    ? []
    : translationKeySeedsForContribution(
      value,
      contribution.optionPath,
      evaluated.sourceFile,
      source.admission.addressHandle,
      contribution.value.node ?? contribution.sourceNode,
    );
}

function evaluatedSourcesByAdmission(
  configuration: ConfigurationRecognitionProjectResult,
): ReadonlyMap<AddressHandle, EvaluatedProjectSource> {
  const sources = new Map<AddressHandle, EvaluatedProjectSource>();
  for (const source of configuration.evaluation.sources) {
    if (source.sourceFile == null || source.evaluation == null) {
      continue;
    }
    sources.set(source.admission.addressHandle, source as EvaluatedProjectSource);
  }
  return sources;
}

function optionContributions(
  observations: readonly ConfigurationSequenceObservation[],
): readonly ConfigurationOptionContributionObservation[] {
  return observations.flatMap((sequence) =>
    sequence.steps.flatMap((step) => step.optionContributions)
  );
}

function translationKeySeedsForContribution(
  value: EvaluationValue,
  optionPath: readonly string[],
  sourceFile: ts.SourceFile,
  sourceFileAddressHandle: AddressHandle,
  sourceNode: ts.Node,
): readonly I18nTranslationKeyProductSeed[] {
  if (optionPath[0] !== 'initOptions') {
    return [];
  }
  if (optionPath.length === 1) {
    const resources = objectPropertyValue(value, 'resources');
    // Namespace, key separators, plugins etc. can all change what these strings mean.
    const simpleOptions = value.kind === EvaluationValueKind.Object && !value.mayHaveUnknownProperties
      && [...value.properties.keys()].every(name => ['resources', 'lng', 'fallbackLng', 'debug'].includes(name));
    return resources == null
      ? []
      : translationKeySeedsFromResources(resources, [], sourceFile, sourceFileAddressHandle, sourceNode, simpleOptions);
  }
  if (optionPath[1] !== 'resources') {
    return [];
  }
  return translationKeySeedsFromResources(
    value,
    optionPath.slice(2),
    sourceFile,
    sourceFileAddressHandle,
    sourceNode,
    optionPath.length === 2,
  );
}

function translationKeySeedsFromResources(
  value: EvaluationValue,
  resourcePath: readonly string[],
  sourceFile: ts.SourceFile,
  sourceFileAddressHandle: AddressHandle,
  sourceNode: ts.Node,
  reviewMarkup: boolean,
): readonly I18nTranslationKeyProductSeed[] {
  if (resourcePath.length >= 2) {
    return translationKeySeedsFromNamespace(
      value,
      resourcePath[0] ?? null,
      resourcePath[1] ?? null,
      resourcePath.slice(2),
      sourceFile,
      sourceFileAddressHandle,
      sourceNode,
      reviewMarkup,
    );
  }
  if (value.kind !== EvaluationValueKind.Object) {
    return [];
  }
  if (resourcePath.length === 1) {
    return [...value.properties.entries()].flatMap(([namespace, property]) =>
      translationKeySeedsFromNamespace(
        property.value,
        resourcePath[0] ?? null,
        namespace,
        [],
        sourceFile,
        sourceFileAddressHandle,
        sourceNode,
        reviewMarkup && !value.mayHaveUnknownProperties,
      )
    );
  }
  return [...value.properties.entries()].flatMap(([locale, property]) =>
    translationKeySeedsFromResources(
      property.value,
      [locale],
      sourceFile,
      sourceFileAddressHandle,
      sourceNode,
      reviewMarkup && !value.mayHaveUnknownProperties,
    )
  );
}

function translationKeySeedsFromNamespace(
  value: EvaluationValue,
  locale: string | null,
  namespace: string | null,
  keyPrefix: readonly string[],
  sourceFile: ts.SourceFile,
  sourceFileAddressHandle: AddressHandle,
  sourceNode: ts.Node,
  reviewMarkup: boolean,
): readonly I18nTranslationKeyProductSeed[] {
  return translationKeyPaths(value, keyPrefix, sourceNode).map((path) => ({
    key: path.key,
    locale,
    namespace,
    staticMarkup: reviewMarkup && path.staticMarkup,
    escapedParameters: reviewMarkup ? path.escapedParameters : [],
    sourceFile: path.sourceNode.getSourceFile() ?? sourceFile,
    sourceFileAddressHandle,
    sourceNode: path.sourceNode,
  }));
}

function translationKeyPaths(
  value: EvaluationValue,
  prefix: readonly string[] = [],
  sourceNode: ts.Node | null = null,
): readonly TranslationKeyPath[] {
  if (value.kind !== EvaluationValueKind.Object) {
    return prefix.length === 0 || sourceNode == null
      ? []
      : [{
          key: prefix.join('.'), sourceNode,
          // Only simple escaped names. Nested translations, formatting and
          // deliberately unescaped {{- name}} have different contracts.
          escapedParameters: value.kind === EvaluationValueKind.String && !value.value.includes('$t(')
            ? Array.from(value.value.matchAll(/\{\{\s*([a-z_$][\w$]*)\s*\}\}/giu), match => match[1]!) : [],
          staticMarkup: value.kind === EvaluationValueKind.String
            && !value.value.includes('{{') && !value.value.includes('$t(')
            && (/<!--[\s\S]*?-->/u.test(value.value) || /<[a-z][a-z0-9-]*(?:\s[^<>]*)?\/?>/iu.test(value.value)
              // RC text passes through a div's innerHTML. A literal ampersand
              // is not enough: only a recognized character reference decodes.
              || (value.value.includes('&') && decodeHTML(value.value) !== value.value)),
        }];
  }
  if (value.mayHaveUnknownProperties) {
    const node = value.node ?? sourceNode;
    return prefix.length === 0 || node == null
      ? []
      : [{ key: prefix.join('.'), sourceNode: node, staticMarkup: false, escapedParameters: [] }];
  }
  return [...value.properties.entries()].flatMap(([name, property]) =>
    translationKeyPaths(property.value, [...prefix, name], property.node)
  );
}

function objectPropertyValue(
  value: EvaluationValue,
  propertyName: string,
): EvaluationValue | null {
  return value.kind === EvaluationValueKind.Object
    ? value.properties.get(propertyName)?.value ?? null
    : null;
}

function uniqueTranslationKeySeeds(
  seeds: readonly I18nTranslationKeyProductSeed[],
): readonly I18nTranslationKeyProductSeed[] {
  const unique = new Map<string, I18nTranslationKeyProductSeed>();
  for (const seed of seeds) {
    const key = `${seed.locale ?? ''}\0${seed.namespace ?? ''}\0${seed.key}`;
    const first = unique.get(key);
    // Preserve completion provenance, but do not assume which duplicate (e.g. nested vs dotted) would win.
    unique.set(key, first == null ? seed : { ...first, staticMarkup: false, escapedParameters: [] });
  }
  return [...unique.values()].sort((left, right) =>
    (left.locale ?? '').localeCompare(right.locale ?? '')
    || (left.namespace ?? '').localeCompare(right.namespace ?? '')
    || left.key.localeCompare(right.key)
  );
}

function sourceFileAddressHandlesByFileName(
  configuration: ConfigurationRecognitionProjectResult,
): ReadonlyMap<string, AddressHandle> {
  const handles = new Map<string, AddressHandle>();
  for (const source of configuration.evaluation.sources) {
    if (source.sourceFile == null) {
      continue;
    }
    handles.set(normalizeConfigurationSourceFileName(source.sourceFile.fileName), source.admission.addressHandle);
  }
  return handles;
}
