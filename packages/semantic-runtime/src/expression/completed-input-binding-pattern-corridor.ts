import { hasTokenFlag, TokenFlags, TokenType, type Token } from './expression-scanner.js';
import {
  ArrayBindingPattern,
  BindingIdentifier,
  BindingPatternHole,
  Identifier,
  ObjectBindingPattern,
  ObjectBindingPatternProperty,
} from './ast.js';
import type {
  BindingPattern,
  IsAssign,
  IsPrimary,
} from './ast.js';
import {
  ExpressionCompanionFrameKind,
  ExpressionExpectedContinuationClass,
  ExpressionFrontierKind,
  MatchedDelimiterKind,
} from './parse-result-algebra.js';
import type { CompletedInputCompanionBuilder } from './completed-input-companion-builder.js';
import { CompletedInputParserState } from './completed-input-parser-state.js';
import {
  isParseCompanionFailure,
  isParseFailure,
  type ParseOutcome,
} from './parse-failure.js';
import { ExpressionFrameworkErrorCode } from './framework-error-code.js';
import { frameworkRuleEnabled } from '../framework/versions.js';
import { unwrapExpressionAstNodeParens } from './parse-result-inspection.js';

type ParsedBindingPattern = ParseOutcome<BindingPattern>;
type ParsedBindingIdentifier = ParseOutcome<BindingIdentifier>;
type ParsedArrayBindingPatternStep = ParseOutcome<ArrayBindingPatternStep>;
type ParsedObjectBindingPatternStep = ParseOutcome<ObjectBindingPatternStep>;

const enum ArrayBindingPatternStep {
  Continue = 'continue',
  Closed = 'closed',
}

const enum ObjectBindingPatternStep {
  Continue = 'continue',
  Closed = 'closed',
}

export interface CompletedInputBindingPatternCorridorDependencies {
  readonly state: CompletedInputParserState;
  readonly companionBuilder: Pick<
    CompletedInputCompanionBuilder,
    | 'widenFailureToFrame'
    | 'missingBindingDeclarationFailure'
    | 'missingClosingDelimiterFailure'
  >;
  readonly parsePrimaryExpr: () => ParseOutcome<IsPrimary>;
  readonly parseAssignExpr: () => ParseOutcome<IsAssign>;
  readonly bindingIdentifierFromToken: (token: Token) => ParsedBindingIdentifier;
}

/**
 * Binding-pattern grammar for iterator declarations.
 *
 * Iterator headers own the `declaration of iterable; tail` law, but array/object
 * binding patterns are reusable ECMAScript grammar. Keep destructuring recovery
 * here so `CompletedInputIteratorCorridor` does not become a second expression
 * parser as iterator features grow.
 */
export class CompletedInputBindingPatternCorridor {
  private readonly state: CompletedInputParserState;
  private readonly companionBuilder: CompletedInputBindingPatternCorridorDependencies['companionBuilder'];

  constructor(private readonly deps: CompletedInputBindingPatternCorridorDependencies) {
    this.state = deps.state;
    this.companionBuilder = deps.companionBuilder;
  }

  parseLhsBinding(): ParsedBindingPattern {
    const t = this.state.peekToken();
    switch (t.type) {
      case TokenType.Identifier:
        return this.parseBindingIdentifier();
      case TokenType.OpenBracket:
        return this.parseArrayBindingPattern();
      case TokenType.OpenBrace:
        return this.parseObjectBindingPattern();
      default:
        return this.state.failures.error(
          'Invalid repeat.for left-hand side; expected identifier, array pattern, or object pattern',
          t,
        );
    }
  }

  private parseBindingIdentifier(): ParsedBindingIdentifier {
    const t = this.state.peekToken();
    if (t.type !== TokenType.Identifier) {
      return this.state.failures.error('Expected identifier', t);
    }

    this.state.nextToken();
    return this.deps.bindingIdentifierFromToken(t);
  }

  private parseArrayBindingPattern(): ParseOutcome<ArrayBindingPattern> {
    const open = this.state.nextToken();
    this.state.delimiters.push(MatchedDelimiterKind.Bracket, open);
    const start = open.start;
    // The RC parser searches the entire input (including the RHS) for whitespace
    // around "of". Without it the declaration uses array literal grammar, and
    // Repeat sees an ArrayBindingPattern, not an ArrayDestructuring assignment.
    const unspacedOf = this.state.iteratorMarker > open.end ? undefined
      : frameworkRuleEnabled(this.state.frameworkRules, 'repeat-array-adjacent-of', false)
        ? 'array-destructuring' : 'array-binding';

    const elements: BindingPattern[] = [];
    const rest: BindingPattern | null = null;

    while (true) {
      const t = this.state.peekToken();

      if (t.type === TokenType.CloseBracket) {
        this.state.nextToken();
        this.state.delimiters.pop(MatchedDelimiterKind.Bracket);
        break;
      }

      if (t.type === TokenType.EOF) {
        return this.state.failures.frontierOnlyFailure(
          "Expected binding pattern element, ',' or ']' in array pattern",
          t,
          ExpressionFrontierKind.AmbiguousClosure,
          [
            ExpressionExpectedContinuationClass.BindingDeclaration,
            ExpressionExpectedContinuationClass.Comma,
            ExpressionExpectedContinuationClass.CloseBracket,
          ],
          ExpressionCompanionFrameKind.IteratorDeclaration,
          this.state.span(start, this.state.consumedEnd || open.end),
          this.state.prefixRefs.optional(this.state.prefixRefs.arrayBindingPattern(start, elements, rest)),
        );
      }

      if (t.type === TokenType.Comma) {
        this.state.nextToken();
        elements.push(new BindingPatternHole(this.state.spanFromToken(t)));
        continue;
      }

      let element: BindingPattern;
      if (unspacedOf === 'array-binding') {
        const expression = this.deps.parseAssignExpr();
        if (isParseFailure(expression)) return expression;
        element = bindingTarget(expression);
      } else if (t.type !== TokenType.Identifier) {
        return this.state.failures.error(
          'Array repeat declarations support identifiers and holes only',
          t,
          ExpressionFrameworkErrorCode.ParseUnexpectedTokenDestructuring,
        );
      } else {
        const identifier = this.parseBindingIdentifier();
        if (isParseFailure(identifier)) return identifier;
        element = identifier;
      }
      elements.push(element);

      const step = this.parseArrayBindingSeparator(start, elements, rest, element);
      if (isParseFailure(step)) {
        return step;
      }
      if (step === ArrayBindingPatternStep.Closed) {
        break;
      }
    }

    return new ArrayBindingPattern(
      this.state.span(start, this.state.consumedEnd),
      elements,
      rest,
      unspacedOf,
    );
  }

  private parseArrayBindingSeparator(
    start: number,
    elements: readonly BindingPattern[],
    rest: BindingPattern | null,
    element: BindingPattern,
  ): ParsedArrayBindingPatternStep {
    const sep = this.state.peekToken();
    if (sep.type === TokenType.Comma) {
      this.state.nextToken();
      const maybeClose = this.state.peekToken();
      if (maybeClose.type === TokenType.CloseBracket) {
        this.closeArrayBindingPattern();
        return ArrayBindingPatternStep.Closed;
      }
      return ArrayBindingPatternStep.Continue;
    }

    if (sep.type === TokenType.CloseBracket) {
      this.closeArrayBindingPattern();
      return ArrayBindingPatternStep.Closed;
    }

    if (sep.type === TokenType.EOF || sep.type === TokenType.KeywordOf) {
      return this.companionBuilder.missingClosingDelimiterFailure(
        "Expected ',' or ']' in array binding pattern",
        sep,
        ExpressionCompanionFrameKind.IteratorDeclaration,
        ExpressionExpectedContinuationClass.CloseBracket,
        this.state.span(start, this.state.localEnd(element)),
        this.state.prefixRefs.optional(this.state.prefixRefs.arrayBindingPattern(start, elements, rest)),
      );
    }

    return this.state.failures.error(
      "Expected ',' or ']' in array binding pattern",
      sep,
      ExpressionFrameworkErrorCode.ParseUnexpectedTokenDestructuring,
    );
  }

  private closeArrayBindingPattern(): void {
    this.state.nextToken();
    this.state.delimiters.pop(MatchedDelimiterKind.Bracket);
  }

  private parseObjectBindingPattern(): ParseOutcome<ObjectBindingPattern> {
    const open = this.state.nextToken();
    this.state.delimiters.push(MatchedDelimiterKind.Brace, open);
    const start = open.start;

    const properties: ObjectBindingPatternProperty[] = [];
    const rest: BindingPattern | null = null;

    while (true) {
      const t = this.state.peekToken();
      if (t.type === TokenType.EOF) {
        return this.state.failures.frontierOnlyFailure(
          "Expected object binding pattern key or '}'",
          t,
          ExpressionFrontierKind.AmbiguousClosure,
          [
            ExpressionExpectedContinuationClass.ObjectLiteralKey,
            ExpressionExpectedContinuationClass.CloseBrace,
          ],
          ExpressionCompanionFrameKind.IteratorDeclaration,
          this.state.span(start, this.state.consumedEnd || open.end),
          this.state.prefixRefs.optional(this.state.prefixRefs.objectBindingPattern(start, properties, rest)),
        );
      }
      if (t.type === TokenType.CloseBrace) {
        this.state.nextToken();
        this.state.delimiters.pop(MatchedDelimiterKind.Brace);
        break;
      }

      if (t.type === TokenType.Ellipsis) {
        return this.state.failures.error(
          'Object binding pattern rest is not supported',
          t,
          ExpressionFrameworkErrorCode.ParseInvalidIdentifierObjectLiteralKey,
        );
      }

      const property = this.parseObjectBindingProperty(start, properties, rest);
      if (isParseFailure(property)) {
        return property;
      }
      properties.push(property);
      const step = this.parseObjectBindingSeparator(start, properties, rest, property.value);
      if (isParseFailure(step)) {
        return step;
      }
      if (step === ObjectBindingPatternStep.Closed) {
        break;
      }
    }

    return new ObjectBindingPattern(
      this.state.span(start, this.state.consumedEnd),
      properties,
      rest,
    );
  }

  private parseObjectBindingProperty(
    start: number,
    properties: readonly ObjectBindingPatternProperty[],
    rest: BindingPattern | null,
  ): ParseOutcome<ObjectBindingPatternProperty> {
    const keyTok = this.state.peekToken();
    if (!this.isObjectBindingKeyToken(keyTok)) {
      return this.state.failures.error(
        'Invalid object binding pattern key; expected identifier, string, or number',
        keyTok,
      );
    }
    const checkpoint = this.state.createCheckpoint(keyTok.start);
    this.state.nextToken();
    const key: string | number = keyTok.type === TokenType.NumericLiteral
      ? (keyTok.value as number)
      : String(keyTok.value);

    // Native parseObjectLiteralExpression reads an assignment expression for an alias,
    // a primary for shorthand. Only a depth-zero AccessScope can become a row local;
    // a legal but unprojectable expression retains its span, not a fictional local/read.
    const colon = this.state.peekToken();
    const shorthand = colon.type !== TokenType.Colon;
    if (shorthand) {
      // Shorthand uses primary precedence, which does not resolve globals.
      // {Math} declares Math, while {id: Math} is a global expression.
      if (keyTok.type === TokenType.Identifier) {
        const span = this.state.spanFromToken(keyTok);
        return new ObjectBindingPatternProperty(key, new BindingIdentifier(span, new Identifier(span, String(key))), span);
      }
      if (keyTok.type === TokenType.StringLiteral || keyTok.type === TokenType.NumericLiteral) {
        return this.state.failures.error(
          'Object binding pattern literal keys require an alias',
          colon,
          ExpressionFrameworkErrorCode.ParseMissingExpectedToken,
        );
      }
      this.state.restoreCheckpoint(checkpoint);
    } else {
      this.state.nextToken();
    }
    const value = shorthand ? this.deps.parsePrimaryExpr() : this.deps.parseAssignExpr();
    if (!isParseFailure(value)) {
      return new ObjectBindingPatternProperty(key, bindingTarget(value), this.state.span(keyTok.start, keyTok.end));
    }
    const prefix = this.state.prefixRefs.optional(this.state.prefixRefs.objectBindingPattern(start, properties, rest));
    if (isParseCompanionFailure(value)) {
      return this.companionBuilder.widenFailureToFrame(
        value,
        ExpressionCompanionFrameKind.IteratorDeclaration,
        this.state.span(start, this.state.failurePreservedEnd(value)),
        prefix,
      );
    }
    if (shorthand) return value;
    return this.companionBuilder.missingBindingDeclarationFailure(
      value, colon, this.state.span(start, colon.end), prefix,
    );
  }

  private parseObjectBindingSeparator(
    start: number,
    properties: readonly ObjectBindingPatternProperty[],
    rest: BindingPattern | null,
    valuePattern: BindingPattern,
  ): ParsedObjectBindingPatternStep {
    const sep = this.state.peekToken();
    if (sep.type === TokenType.Comma) {
      this.state.nextToken();
      const maybeClose = this.state.peekToken();
      if (maybeClose.type === TokenType.CloseBrace) {
        this.closeObjectBindingPattern();
        return ObjectBindingPatternStep.Closed;
      }
      return ObjectBindingPatternStep.Continue;
    }

    if (sep.type === TokenType.CloseBrace) {
      this.closeObjectBindingPattern();
      return ObjectBindingPatternStep.Closed;
    }

    if (sep.type === TokenType.EOF || sep.type === TokenType.KeywordOf) {
      return this.companionBuilder.missingClosingDelimiterFailure(
        "Expected ',' or '}' in object binding pattern",
        sep,
        ExpressionCompanionFrameKind.IteratorDeclaration,
        ExpressionExpectedContinuationClass.CloseBrace,
        this.state.span(start, this.state.localEnd(valuePattern)),
        this.state.prefixRefs.optional(this.state.prefixRefs.objectBindingPattern(start, properties, rest)),
      );
    }

    return this.state.failures.error(
      "Expected ',' or '}' in object binding pattern",
      sep,
      ExpressionFrameworkErrorCode.ParseMissingExpectedToken,
    );
  }

  private closeObjectBindingPattern(): void {
    this.state.nextToken();
    this.state.delimiters.pop(MatchedDelimiterKind.Brace);
  }

  private isObjectBindingKeyToken(token: Token): boolean {
    return hasTokenFlag(token.type, TokenFlags.IdentifierName)
      || token.type === TokenType.StringLiteral
      || token.type === TokenType.NumericLiteral;
  }
}

function bindingTarget(value: IsAssign): BindingPattern {
  const target = unwrapExpressionAstNodeParens(value);
  return target.$kind === 'AccessScope' && target.ancestor === 0
    ? new BindingIdentifier(target.span, target.name)
    : new BindingPatternHole(value.span);
}
