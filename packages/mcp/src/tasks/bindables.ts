import {
  SemanticAppQueryKind as Query,
  SemanticRuntimeAnswerResult as Result,
  SemanticRuntimeAnswerSelection as Selection,
  SemanticRuntimeAnswerCoverage as Coverage,
  bindSemanticRuntimePageInput,
  pageSemanticRuntimeRows,
  semanticSourceReferenceKey,
  type ManagedSemanticWorkspaceOperationContext as Context,
  type SemanticResourceInventoryBindableRow,
  type SemanticRuntimeAnswer,
  type SemanticRuntimePageInput,
  type SemanticRuntimeSourceCursorInput,
  type SemanticTemplateCursorInfoResult,
  type SemanticTemplateResourceAvailabilityResult,
} from '@aurelia-ls/semantic-runtime';
import { sourceLocation } from '../edit-text.js';

type Cursor = SemanticRuntimeAnswer<SemanticTemplateCursorInfoResult>;

export function bindableTarget(token: Cursor) {
  const definition = token.value.selectedDefinition;
  if (token.selection !== Selection.Exact || token.value.sharedOwnerContexts?.length
    || !definition?.targetSource?.path || definition.targetSource.start == null || definition.targetSource.end == null) return null;
  switch (definition.resourceKind) {
    case 'custom-element':
    case 'custom-attribute':
    case 'template-controller': return definition;
    default: return null;
  }
}

function row(b: SemanticResourceInventoryBindableRow) {
  const { attributeOrigin, mode, primary, valueTypeIsWeak, attributeSource } = b;
  // A page must make progress even when its first row exceeds the byte
  // budget. Don't turn a clipped name or type into a plausible contract.
  const omitted: string[] = [];
  function field(key: 'name' | 'attribute' | 'valueType') {
    const value = b[key];
    if (value == null || value.length <= 512) return value;
    omitted.push(key);
    return null;
  }
  return {
    name: field('name'), attribute: attributeOrigin === 'open' ? null : field('attribute'),
    attributeOrigin, mode, primary, valueType: field('valueType'), valueTypeIsWeak, attributeSource,
    source: b.propertySource ?? b.navigationSource, omitted,
  };
}

/** A resource can be visible through an alias even when it loses the
 * canonical name here. Follow the selected declaration, not a name search. */
export async function inspectBindables(
  context: Context, projectKey: string, cursor: SemanticRuntimeSourceCursorInput,
  token: Cursor, page?: SemanticRuntimePageInput,
): Promise<{ answer: SemanticRuntimeAnswer<unknown>; value: object; lines: string[] }> {
  function unavailable(summary: string, ambiguous = false, truncated = token.coverage === Coverage.Truncated) {
    const stale = page?.cursor != null;
    return {
      answer: {
        ...token,
        result: stale ? Result.Invalid : Result.Answered,
        selection: stale ? Selection.NotApplicable : ambiguous ? Selection.Ambiguous : Selection.Absent,
        coverage: stale ? Coverage.NotApplicable : truncated ? Coverage.Truncated : Coverage.Open,
        summary: stale ? 'The selected bindable list is no longer available. Restart without a cursor.' : summary,
      },
      value: { view: 'bindables', reason: summary },
      lines: [],
    };
  }
  const definition = bindableTarget(token);
  if (!definition) {
    return token.selection === Selection.Ambiguous || token.value.sharedOwnerContexts?.length
      ? unavailable('Multiple template owners. No single bindable list selected.', true)
      : unavailable('No source-backed component or attribute selected. Place the cursor on its name in a compiled template.');
  }
  const scope = await context.runtime.answerAppQuery({
    projectKey, kind: Query.TemplateResourceAvailability, cursor, includeTypeSurfaces: true,
    inquiryProfile: 'mcp-orientation', appRetention: 'retain-app',
  }) as SemanticRuntimeAnswer<SemanticTemplateResourceAvailabilityResult>;
  if (scope.result !== Result.Answered) return { answer: scope, value: {}, lines: [] };
  const truncated = token.coverage === Coverage.Truncated || scope.coverage === Coverage.Truncated;
  const template = scope.value.selectedTemplate;
  if (scope.selection !== Selection.Exact || !template) {
    return unavailable(scope.summary, scope.selection === Selection.Ambiguous, truncated);
  }
  const key = semanticSourceReferenceKey(definition.targetSource);
  const matches = scope.value.rows.filter(({ resource }) =>
    resource.resourceKind === definition.resourceKind && resource.name === definition.name
    && semanticSourceReferenceKey(resource.sources.implementation) === key);
  const [selected] = matches;
  if (matches.length !== 1 || !selected || selected.state !== 'available'
    || selected.resource.metadataState !== 'full-definition') {
    return unavailable('No unique, fully defined resource for this declaration in the selected template.', matches.length > 1, truncated);
  }

  const { bindables, identityKey } = selected.resource;
  const { name, matchedName, targetName, targetSource, resourceKind } = definition;
  const resource = { name, matchedName, targetName, targetSource, resourceKind,
    visibility: selected.visibilityKind, availabilitySource: selected.availabilitySource };
  const unknown = bindables.filter(b => b.attributeOrigin === 'open').length;
  const coverage = truncated ? Coverage.Truncated
    : unknown || token.coverage !== Coverage.Complete ? Coverage.Open : scope.coverage;
  const window = pageSemanticRuntimeRows(bindables.map(row), bindSemanticRuntimePageInput({
    size: page?.size ?? 8, cursor: page?.cursor,
  }, {
    queryKey: JSON.stringify([scope.analysisBasis!.semanticWorkspaceKey, projectKey, cursor, template.scopeIdentityKey, identityKey]),
    epochKey: JSON.stringify([token.analysisBasis!.revision, scope.analysisBasis!.revision]),
    orderingKey: 'task-bindables-v1',
  }, { maxSize: 20, maxRowsJsonBytes: 8 * 1024 }));
  if (window.page.cursorProblem) {
    return unavailable(window.page.cursorProblem.message);
  }
  const summary = `${matchedName ?? name ?? 'Resource'} → ${targetName ?? name ?? '?'} at ${sourceLocation(targetSource)}. `
    + `${bindables.length} declared bindable(s)${unknown ? ', ' + unknown + ' unresolved attribute name(s)' : ''}.`;
  const lines = [
    `Visible in ${template.definitionName} via ${resource.visibility} at ${sourceLocation(resource.availabilitySource)}.`,
    'Public attribute → property. Definition modes are not the effective mode of a particular use.',
    ...window.rows.map(b => {
      const attribute = b.attribute ?? (b.attributeOrigin === 'open' ? '[attribute unresolved]' : '[attribute omitted]');
      const type = b.valueType ?? (b.omitted.includes('valueType') ? '[type omitted]' : 'type unknown');
      return `${attribute} → ${b.name ?? '[property omitted]'}: ${type}`
        + `${b.valueTypeIsWeak ? ' (weak)' : ''} · ${b.mode} · ${sourceLocation(b.source)}`
        + (b.attributeSource ? ' · attribute ' + sourceLocation(b.attributeSource) : '');
    }),
  ];
  return {
    answer: { ...scope, summary, coverage, page: window.page },
    value: { view: 'bindables', resource, template, unknownAttributes: unknown, rows: window.rows },
    lines,
  };
}
