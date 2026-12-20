import { sourceFileAddressHostPath } from '../boot/source-ownership.js';
import type { SemanticFrameworkObservation } from '../framework/versions.js';
import { authoredSourceAddressForAnchorHandle } from '../kernel/source-address.js';
import type { KernelStore } from '../kernel/store.js';
import { TemplateCompilerAttributeOwnerProgressionLaneKind } from './attribute-owner-progression.js';
import { BuiltInAttributeParserExecutionHost } from './attribute-parser-execution-host.js';
import { AttributeClassificationKind, AttributePatternExecutionKind, AttributeSyntaxKind } from './attribute-syntax.js';
import { BindingCommandExecutionKind } from './binding-command-execution.js';
import { TemplateCompilerIssueKind } from './compiler-issue.js';
import { TemplateCompilerReadObservation, TemplateCompilerScopeClosureState } from './compiler-read-view.js';
import { listenerAlternative } from './event-modifier-syntax.js';
import { ListenerBindingInstruction } from './instruction-ir.js';
import type { TemplateResourceRuntimeAnalysisEmission } from './template-compilation-project-pass.js';

/** Reuse the primary winner and actual registered alternatives, including on the
 * side with no binding. This is not permission to execute a speculative handler. */
export function* listenerAlternativeSites(resource: TemplateResourceRuntimeAnalysisEmission, includeOpaque = false) {
  const { compilation } = resource;
  const world = compilation.compilerWorld;
  const host = new BuiltInAttributeParserExecutionHost(world);
  for (const site of compilation.attributeOwnerProgression.readSites()) {
    const { syntax, classification, laneKind } = site;
    if (!syntax || !classification
      || laneKind === TemplateCompilerAttributeOwnerProgressionLaneKind.LetElementOpen) continue;
    const resolver = world.bindingCommandResolver;
    const opaqueCommand = includeOpaque && syntax.command != null && resolver.hasRegistration(syntax.command)
      && resolver.get(syntax.command)?.executionKind !== BindingCommandExecutionKind.BuiltIn;
    if (!syntax.runtimeRawName.includes(':') && !opaqueCommand && !(includeOpaque && syntax.syntaxKind === AttributeSyntaxKind.Open)) continue;
    const primary = world.attributeParser.parse(syntax.runtimeRawName, syntax.rawValue, host);
    const alternative = listenerAlternative(world, primary)?.execution;
    // An exact user pattern can defeat the stock listener fallback entirely.
    // Neither that selection nor a known command name tells us which reads
    // an unmodelled build() installs. Keep this separate from version deltas.
    const opaque = opaqueCommand || (includeOpaque && primary.matchedPattern != null
      && primary.matchedPattern.executable?.executionKind !== AttributePatternExecutionKind.BuiltIn);
    if (alternative || opaque) yield { attribute: site.attribute, syntax, classification, primary: primary.execution, alternative, opaque };
  }
}

/** Contrast command selection, including attributes that have no listener binding on one side.
 * Do not turn a captured syntax, or a parser match on its own, into a dispatch prediction. */
export function collectEventModifierObservations(
  store: KernelStore,
  resource: TemplateResourceRuntimeAnalysisEmission,
  workspaceRootDir: string,
): SemanticFrameworkObservation[] {
  const rule = 'event-modifier-fallback';
  const compilation = resource.compilation;
  const world = compilation.compilerWorld;
  const selectedRule = world.frameworkRules?.find(row => row.id === rule);
  const state = selectedRule?.state;
  const resolver = world.bindingCommandResolver;
  const rows: SemanticFrameworkObservation[] = [];
  let closed: boolean | undefined;
  for (const { syntax, classification, primary, alternative } of listenerAlternativeSites(resource)) {
    if (!alternative) continue;
    const source = authoredSourceAddressForAnchorHandle(store, syntax.nameSourceAddressHandle);
    if (source?.sourceSpan == null || source.sourceFile == null) continue;
    const command = primary.command;
    const selected = syntax.command === alternative.command && syntax.target === alternative.target;
    const captured = classification.classificationKind === AttributeClassificationKind.Captured;
    closed ??= !resolver.customListenerResolution
      && !world.issues.some(issue => issue.issueKind === TemplateCompilerIssueKind.AttributePatternDuplicate)
      && !compilation.registeredReads.some(read => read instanceof TemplateCompilerReadObservation
        && read.closure.state !== TemplateCompilerScopeClosureState.Closed);
    let value = 'unknown';
    let message = 'Check the template compiler, registered commands and capture filter before relying on this listener.';
    if (closed && syntax.syntaxKind !== AttributeSyntaxKind.Open && (state === 'enabled' || state === 'disabled')) {
      // Surrogate validation follows command staging. A listener in the instruction
      // inventory is not evidence that the owner accepted this attribute.
      if (compilation.compiledTemplate.issues.some(issue =>
        issue.issueKind === TemplateCompilerIssueKind.InvalidSurrogateAttribute
        && issue.sourceAddressHandle === classification.sourceAddressHandle)) {
        value = 'AUR0702';
        message = 'AUR0702: the selected target is invalid on the template surrogate. No listener is installed.';
      } else if (selected && state === 'enabled' && syntax.command != null
        && resolver.get(syntax.command)?.executionKind === BindingCommandExecutionKind.BuiltIn) {
        const lowered = compilation.compiledTemplate.instructions.some(instruction =>
          instruction instanceof ListenerBindingInstruction && instruction.attribute.productHandle === syntax.attribute.productHandle
          && instruction.eventName === syntax.target && instruction.eventModifier === syntax.parts[2]);
        if (lowered || captured) {
          value = (captured ? 'capture:' : 'listener:') + syntax.command + ':' + syntax.target;
          message = (captured ? 'Captures listener syntax for ' : 'Compiles a listener for ') + '“' + syntax.target
            + '” (' + syntax.command + ') with modifiers “' + syntax.parts[2] + '”.'
            + (captured ? ' Check where the receiver spreads the attributes.' : '');
        }
      } else if (command != null && syntax.command === command && resolver.get(command) != null) {
        value = 'primary:' + command;
        message = 'Registered command “' + command + '” takes priority. Its implementation controls the result.';
      } else if (state === 'disabled' && command == null && syntax.syntaxKind === AttributeSyntaxKind.Plain) {
        value = 'plain';
        message = 'The name stays plain; it does not install this listener.';
      } else if (state === 'disabled' && command != null && !resolver.hasRegistration(command)
        && compilation.attributeClassification.issues.some(issue => issue.issueKind === TemplateCompilerIssueKind.UnknownBindingCommand
          && issue.sourceAddressHandle === (syntax.commandSourceAddressHandle ?? classification.sourceAddressHandle))) {
        value = 'missing:' + command;
        message = 'Requires an unavailable command “' + command + '” instead of installing this listener.';
      }
    }
    rows.push({
      rule, filePath: sourceFileAddressHostPath(workspaceRootDir, source.sourceFile),
      start: source.sourceSpan.start, end: source.sourceSpan.end,
      ...(selectedRule?.unverifiedTarget && !value.startsWith('primary:') ? { unverifiedTarget: true } : {}),
      state: value === 'unknown' ? 'unknown' : 'known', value, message,
    });
  }
  return rows;
}
