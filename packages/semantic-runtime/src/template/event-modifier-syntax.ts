import { frameworkRuleEnabled } from '../framework/versions.js';
import {
  AttributeParserMatchedPattern,
  AttributeParserParseResult,
  AttributePatternExecutionKind,
  AttributePatternExecutionResult,
  AttributePatternInterpretation,
  AttributePatternPartOccurrence,
  AttributeSyntaxKind,
} from './attribute-syntax.js';
import type { TemplateCompilerWorldEmission } from './compiler-world-materializer.js';

/**
 * #2616 adds a second match, not a new spelling of every event. Keep the primary
 * score winner. Only the stock dot patterns delegate to a command probe. Matching
 * a fallback neither runs another pattern handler nor consults a command provider.
 */
export function listenerAlternative(
  world: TemplateCompilerWorldEmission,
  primary: AttributeParserParseResult,
): AttributeParserParseResult | null {
  const { rawName, rawValue } = primary.execution;
  if (!rawName.includes(':')) return null;
  if (primary.execution.syntaxKind !== AttributeSyntaxKind.Plain
    && (primary.matchedPattern?.executable?.executionKind !== AttributePatternExecutionKind.BuiltIn
      || (primary.pattern?.pattern !== 'PART.PART' && primary.pattern?.pattern !== 'PART.PART.PART'))) return null;

  // The fallback's symbols are @.:, but its last PART is one untouched tail.
  // Shorthand keeps @order:line:changed available as a literal event name.
  const short = rawName.startsWith('@');
  const match = short
    ? /^@([^@.:]+):([^@:+.]+(?:[+.][^@:+.]+)*)$/u.exec(rawName)
    : /^([^@.:]+)\.(trigger|capture):([^:+.]+(?:[:+.][^:+.]+)*)$/u.exec(rawName);
  if (!match) return null;
  const target = match[1]!;
  const command = short ? 'trigger' : match[2]!;
  const tail = match[short ? 2 : 3]!;
  const pattern = short ? '@PART:PART' : 'PART.' + command + ':PART';
  const compiled = world.attributeParser.machine?.compiledPatterns.find(row => row.definition.pattern === pattern);
  if (compiled == null) return null;
  const executable = world.attributeParser.patternExecutables.find(row => row.productHandle === compiled.executableProductHandle);
  if (executable?.executionKind !== AttributePatternExecutionKind.BuiltIn) return null;

  // Spend the registered head's exact occurrences and extend only its final part.
  const start = rawName.length - tail.length;
  const head = compiled.match(rawName.slice(0, start + 1));
  if (head == null) return null;
  const parts = [target, command, tail];
  return new AttributeParserParseResult(
    new AttributePatternInterpretation(
      rawName, pattern, short ? [target, tail] : parts, compiled.productHandle, head.literalOccurrences,
      [...head.partOccurrences.slice(0, -1), new AttributePatternPartOccurrence(short ? 1 : 2, tail, start, rawName.length)],
    ),
    new AttributeParserMatchedPattern(compiled, executable),
    AttributePatternExecutionResult.pattern(rawName, rawValue, target, command, parts),
  );
}

/** A raw IAttributeParser call still returns its generic command. Only the
 * consuming attribute lane can choose a different command, before capture. */
export function selectListenerSyntax(
  world: TemplateCompilerWorldEmission,
  primary: AttributeParserParseResult,
  resolveCommand: boolean,
  scopeClosed: boolean,
): AttributeParserParseResult {
  if (!frameworkRuleEnabled(world.frameworkRules, 'event-modifier-fallback', false)) return primary;
  const command = primary.execution.command;
  if (command != null && !resolveCommand) return primary;
  const alternative = listenerAlternative(world, primary);
  if (!alternative) return primary;
  const resolver = world.bindingCommandResolver;
  if (!resolver.customListenerResolution) {
    if (command == null || (!resolver.hasRegistration(command) && scopeClosed)) return alternative;
    if (resolver.get(command) != null) return primary;
  }
  // An opaque lookup, blocked registration or provider error is not null.
  const { rawName, rawValue } = primary.execution;
  return new AttributeParserParseResult(
    primary.interpretation, primary.matchedPattern,
    new AttributePatternExecutionResult(AttributeSyntaxKind.Open, rawName, rawValue, rawName, null, []),
  );
}
