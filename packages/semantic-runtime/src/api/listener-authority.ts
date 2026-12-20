import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import { ExpressionParser } from '../expression/expression-parser.js';
import { ExpressionParseResultInspector, stableExpressionRoots, visitExpressionAstNodes } from '../expression/parse-result-inspection.js';
import { SourceSpan } from '../expression/source-span.js';
import { bestBindingScopeForOffset, memberOwnerEvaluationContextForCursorExpression } from '../inquiry/template-completion.js';
import { decodedSubspanSite, sourceSpanAddressForAddress } from '../kernel/source-address.js';
import type { KernelStore } from '../kernel/store.js';
import { AttributeSyntaxKind } from '../template/attribute-syntax.js';
import { listenerAlternativeSites } from '../template/event-modifier-observations.js';
import { HydrateElementInstruction } from '../template/instruction-ir.js';
import { uncertainLetLookup, uncertainLetTargets } from '../template/let-target-authority.js';
import { LetBindingScopeEffect, LetBindingTargetContext } from '../template/runtime-binding.js';
import type { TemplateResourceRuntimeAnalysisEmission } from '../template/template-compilation-project-pass.js';
import { CheckerExpressionAccessTargetResolutionKind, literalPropertyKeyForExpression } from '../type-system/expression-access-target.js';
import type { CheckerExpressionAccessTargetExpression } from '../type-system/expression-type-evaluator.js';
import type { SemanticRuntimeSourceCursorInput } from './contracts.js';
import {
  describeAddress, semanticExactSourceReference, semanticSourceReferenceContainsFileOffset,
  sourceReferenceForParserSpan, type SemanticSourceReference,
} from './source-reference.js';

interface PossibleListenerRead {
  readonly name: string;
  readonly source: SemanticSourceReference | null;
  readonly attribute: string;
  readonly definitionName: string;
  readonly mayOwn: (owns: (source: SemanticSourceReference | null) => boolean) => boolean;
}

export function listenerRiskMessage(read: PossibleListenerRead): string {
  return 'Cannot verify whether “' + read.attribute + '” binds “' + read.name
    + '”. Check the loaded template compiler, dev and build entries, and registered commands before renaming.';
}

/** A plain attribute has no binding or access use. When another compiler
 * could install a listener, ask the expression parser about that one value.
 * Never publish these hypothetical uses as bindings or verified references. */
function* possibleReads(
  store: KernelStore, resource: TemplateResourceRuntimeAnalysisEmission,
  filter?: { oldName: string; spelling?: string; retain?: true },
): Iterable<PossibleListenerRead> {
  const world = resource.compilation.compilerWorld;
  const rule = world.frameworkRules?.find(row => row.id === 'event-modifier-fallback');
  const resolver = world.bindingCommandResolver;
  const verified = rule && rule.state !== 'unknown' && !rule.unverifiedTarget && !resolver.customListenerResolution;
  for (const { attribute, syntax, primary, classification, opaque } of listenerAlternativeSites(resource, true)) {
    if (!opaque && verified && syntax.syntaxKind !== AttributeSyntaxKind.Open
      && !(filter?.retain && rule.state === 'disabled')) continue;
    if (!opaque && !resolver.customListenerResolution && primary.command && resolver.get(primary.command)) continue;
    // A computed key can close to the spelling without containing it.
    if (filter?.spelling && !syntax.rawValue.includes(filter.spelling) && !syntax.rawValue.includes('\\')
      && !syntax.rawValue.includes('[')) continue;
    const parser = new ExpressionParser(world.frameworkRules);
    const parsed = parser.parse(syntax.rawValue, 'IsFunction');
    const address = sourceSpanAddressForAddress(store, attribute.valueAddressHandle);
    const carrier = semanticExactSourceReference(describeAddress(store, attribute.valueAddressHandle));
    for (const { name, span, access } of accessTokens(parsed)) {
      if (filter?.spelling && filter.spelling !== name) continue;
      const site = address && decodedSubspanSite(address, span.start, span.end);
      const source = site && carrier?.path
        ? sourceReferenceForParserSpan(carrier.path, new SourceSpan(site.start, site.end), 'listener-candidate', carrier)
        : null;
      yield {
        name, source, attribute: syntax.rawName, definitionName: resource.compilation.definition.name,
        mayOwn(owns) {
          // An open receiver can veto an actual same-name edit. It is not
          // enough to take over an arbitrary native rename at preparation.
          const uncertain = !filter?.retain || filter.oldName === name;
          if (!site || !access) return uncertain;
          // For a new name, ask where the original name would bind on this
          // very receiver. No source change or hypothetical edit is published.
          const replacement = filter && filter.oldName !== name
            ? access.$kind === 'AccessKeyed' ? JSON.stringify(filter.oldName) : filter.oldName : null;
          const probe = replacement == null ? parsed : parser.parse(
            syntax.rawValue.slice(0, span.start) + replacement + syntax.rawValue.slice(span.end), 'IsFunction');
          const occurrence = probe === parsed ? access
            : accessTokens(probe).find(row => row.span.start === span.start && row.name === filter?.oldName)?.access;
          if (!occurrence || !ExpressionParseResultInspector.hasCanonicalAst(probe)) return uncertain;
          const { scopes, runtimeRendering } = resource.runtimeAnalysis;
          // A child element covers the very same range as its usage. Arguments
          // and captured attributes belong to the caller, *before* hydration.
          const hydration = resource.compilation.compiledTemplate.instructions.find(instruction =>
            instruction instanceof HydrateElementInstruction
            && instruction.node.productHandle === classification.ownerNode.productHandle);
          const owners = hydration == null ? [] : scopes.instructionScopes
            .filter(row => row.instructionProductHandle === hydration.productHandle).map(row => row.scope);
          if (!owners.length) {
            if (hydration) return true;
            owners.push(bestBindingScopeForOffset(store, resource, site.start, site.sourceFileAddressHandle) ?? scopes.rootScope);
          }
          const evaluator = resource.runtimeAnalysis.expressionWorld.freshInquiryGeneration().evaluator(world.resourceScope);
          return owners.some(owner => {
            let scope = owner;
            // A listener can see a later <let> write to this same context.
            for (const derived of scopes.derivedScopes) {
              if (derived.predecessor !== scope) continue;
              if (derived.scopeCreators.some(creator => runtimeRendering.scopeEffects.some(effect =>
                effect instanceof LetBindingScopeEffect && effect.productHandle === creator.productHandle
                && effect.targetContext === LetBindingTargetContext.OverrideContext))) scope = derived;
            }
            if ((occurrence.$kind === 'CallScope' || occurrence.$kind === 'AccessScope')
              && uncertainLetLookup(uncertainLetTargets(store, resource), scope, occurrence.name.name, occurrence.ancestor)) return uncertain;
            const context = memberOwnerEvaluationContextForCursorExpression({
              kind: 'listener-candidate', expression: probe.ast, syntax,
              bindingScope: scope, sourceAddressHandle: attribute.valueAddressHandle,
            });
            const result = context && evaluator.resolveAccessTarget(context, occurrence);
            if (result == null || result.kind === CheckerExpressionAccessTargetResolutionKind.Open
              || result.kind === CheckerExpressionAccessTargetResolutionKind.IndexSignature) return uncertain;
            return result.targets.some(target => owns(describeAddress(store, target.declarationSourceAddressHandle)));
          });
        },
      };
    }
  }
}

function accessTokens(parsed: ReturnType<ExpressionParser['parse']>) {
  const tokens: { name: string; span: SourceSpan; access?: CheckerExpressionAccessTargetExpression }[] = [];
  const canonical = ExpressionParseResultInspector.hasCanonicalAst(parsed);
  for (const root of stableExpressionRoots(parsed)) {
    visitExpressionAstNodes(root, node => {
      if (node.$kind === 'AccessKeyed') {
        const name = literalPropertyKeyForExpression(node.key);
        if (name != null) tokens.push({ name, span: node.key.span, access: canonical ? node : undefined });
      } else if (node.$kind === 'AccessScope' || node.$kind === 'CallScope'
        || node.$kind === 'AccessMember' || node.$kind === 'CallMember') {
        tokens.push({ name: node.name.name, span: node.name.span, access: canonical ? node : undefined });
      }
    });
  }
  return tokens;
}

/** A native rename widget selects its provider before the destination is
 * known. Recheck the same receiver on submit, even when today's verified
 * compiler leaves a dotted listener dormant. This is not a template read. */
export function conditionalListenerReceiver(
  store: KernelStore, emission: AureliaAppWorldProjectEmission, oldName: string,
  owns: (source: SemanticSourceReference | null) => boolean,
): boolean {
  for (const resource of [...emission.templates.resources, ...emission.templates.authoringResources]) {
    for (const read of possibleReads(store, resource, { oldName, retain: true })) {
      if (read.mayOwn(owns)) return true;
    }
  }
  return false;
}

export function uncertainListenerAtCursor(
  store: KernelStore, emission: AureliaAppWorldProjectEmission, cursor: SemanticRuntimeSourceCursorInput,
): PossibleListenerRead | null {
  for (const resource of [...emission.templates.resources, ...emission.templates.authoringResources]) {
    for (const read of possibleReads(store, resource)) {
      if (semanticSourceReferenceContainsFileOffset(read.source, cursor.filePath, cursor.offset)) return read;
    }
  }
  return null;
}

/** Limit direct names to the candidate component's binding contexts. Without
 * an instruction an explicit receiver chain can remain open. Check even
 * with no other references, before handing a script-only rename back to TS. */
export function uncertainListenerMember(
  store: KernelStore, emission: AureliaAppWorldProjectEmission, oldName: string, spelling: string,
  owns: (source: SemanticSourceReference | null) => boolean, edits: (source: SemanticSourceReference | null) => boolean,
): PossibleListenerRead | null {
  for (const resource of [...emission.templates.resources, ...emission.templates.authoringResources]) {
    for (const read of possibleReads(store, resource, { oldName, spelling })) {
      if (edits(read.source) || read.mayOwn(owns)) return read;
    }
  }
  return null;
}
