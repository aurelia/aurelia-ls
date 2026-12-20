import {
  TokenFlags,
  TokenType,
  hasTokenFlag,
  tokenTypeName,
  type Token,
} from './expression-scanner.js';
import {
  AccessBoundaryExpression,
  AccessGlobalExpression,
  AccessMemberExpression,
  AccessScopeExpression,
  AccessThisExpression,
  AuthoredScopePath,
  AuthoredScopePathKind,
  ArrayLiteralExpression,
  ObjectLiteralExpression,
  ParenExpression,
  PrimitiveLiteralExpression,
} from './ast.js';
import type {
  AuthoredScopeGuard,
  Identifier,
  IsAssign,
  IsPrimary,
} from './ast.js';
import {
  ClosedSubtreeRef,
  ExpressionCompanionFrameKind,
  ExpressionExpectedContinuationClass,
  ExpressionFrontierKind,
  MatchedDelimiterKind,
} from './parse-result-algebra.js';
import { isParseCompanionFailure, isParseFailure } from './parse-failure.js';
import type { ParseOutcome } from './parse-failure.js';
import { CompletedInputCompanionBuilder } from './completed-input-companion-builder.js';
import { CompletedInputParserState } from './completed-input-parser-state.js';
import { CompletedInputTemplateCorridor } from './completed-input-template-corridor.js';
import { ExpressionFrameworkErrorCode } from './framework-error-code.js';
import { frameworkRuleEnabled } from '../framework/versions.js';
import type { SourceSpan } from './source-span.js';

type ParsedPrimary = ParseOutcome<IsPrimary>;
type ParsedArrayLiteralStep = ParseOutcome<ArrayLiteralStep>;
type ParsedObjectLiteralStep = ParseOutcome<ObjectLiteralStep>;

const enum ArrayLiteralStep {
  Continue = 'continue',
  Closed = 'closed',
}

const enum ObjectLiteralStep {
  Continue = 'continue',
  Closed = 'closed',
}

interface CompletedInputPrimaryCorridorDependencies {
  readonly state: CompletedInputParserState;
  readonly companionBuilder: CompletedInputCompanionBuilder;
  readonly templateCorridor: CompletedInputTemplateCorridor;
  readonly parseAssignExpr: () => ParseOutcome<IsAssign>;
  readonly identifierFromToken: (token: Token) => Identifier;
  readonly tokenToIdentifierName: (token: Token) => string;
  readonly isIdentifierNameToken: (token: Token) => boolean;
  readonly isGlobalName: (name: string) => boolean;
}

/**
 * Completed-input primary-expression corridor.
 *
 * This corridor owns the property-like grammar that sits beneath the shared
 * precedence pipeline and above raw token/state mechanics:
 * - literal primaries
 * - identifier/global/scope-special classification
 * - parenthesized expressions
 * - array and object literals
 * - template-literal handoff
 *
 * Keeping this here lets `CompletedInputParser` stay focused on the
 * precedence/assignment/arrow pipeline instead of also remaining the owner of
 * the primary-special branches and their companion publication law.
 *
 * TODO: If later work needs collection-literal parsing or scope-special
 * classification to evolve on a meaningfully different axis, split those into
 * narrower primary subcorridors here instead of regrowing a monolithic parser
 * core.
 */
export class CompletedInputPrimaryCorridor {
  private readonly state: CompletedInputParserState;
  private readonly companionBuilder: CompletedInputCompanionBuilder;

  constructor(
    private readonly deps: CompletedInputPrimaryCorridorDependencies,
  ) {
    this.state = deps.state;
    this.companionBuilder = deps.companionBuilder;
  }

  canStartExpression(token: Token): boolean {
    return hasTokenFlag(token.type, TokenFlags.PrimaryStart);
  }

  parse(): ParsedPrimary {
    const token = this.state.peekToken();

    switch (token.type) {
      case TokenType.BooleanLiteral:
      case TokenType.NullLiteral:
      case TokenType.UndefinedLiteral:
      case TokenType.NumericLiteral:
      case TokenType.StringLiteral: {
        if (token.unterminated) {
          return this.state.failures.error(
            'Unterminated string literal',
            token,
            ExpressionFrameworkErrorCode.ParseUnterminatedString,
          );
        }
        this.state.nextToken();
        return new PrimitiveLiteralExpression(
          this.state.spanFromToken(token),
          token.value,
        );
      }

      case TokenType.Identifier:
        return this.parseIdentifierPrimary();

      case TokenType.KeywordThis:
        this.state.nextToken();
        return new AccessBoundaryExpression(
          this.state.spanFromToken(token),
        );

      case TokenType.KeywordDollarThis:
      case TokenType.KeywordDollarParent:
        return this.parseScopeSpecialPrimary();

      case TokenType.OpenBracket:
        return this.parseArrayLiteral();

      case TokenType.OpenBrace:
        return this.parseObjectLiteral();

      case TokenType.OpenParen:
        return this.parseParenthesizedExpression();

      case TokenType.Backtick:
        return this.deps.templateCorridor.parseTemplateLiteral();
    }

    if (token.type === TokenType.Ellipsis) {
      return this.state.failures.error(
        'Spread syntax is not supported in binding expressions',
        token,
        ExpressionFrameworkErrorCode.ParseNoSpread,
      );
    }

    if (token.type === TokenType.DotDot) {
      return this.state.failures.error(
        "Unexpected '..' at start of binding expression",
        token,
        ExpressionFrameworkErrorCode.ParseUnexpectedDoubleDot,
      );
    }

    if (token.type === TokenType.Unknown) {
      return this.state.failures.error(
        'Unexpected character in binding expression',
        token,
        ExpressionFrameworkErrorCode.ParseUnexpectedCharacter,
      );
    }

    let code: string = ExpressionFrameworkErrorCode.ParseInvalidStart;
    if (token.type === TokenType.EOF || (this.state.consumedEnd > 0 && token.end === this.state.source.length)) {
      code = ExpressionFrameworkErrorCode.ParseUnexpectedEnd;
    } else if (this.state.consumedEnd > 0) {
      code = ExpressionFrameworkErrorCode.ParseUnconsumedToken;
    }
    return this.state.failures.error(
      `Unexpected token ${tokenTypeName(token.type)} in primary expression`,
      token,
      code,
    );
  }

  private parseIdentifierPrimary(): ParsedPrimary {
    const token = this.state.peekToken();
    if (token.type !== TokenType.Identifier) {
      return this.state.failures.error(
        'Expected identifier',
        token,
        ExpressionFrameworkErrorCode.ParseExpectedIdentifier,
      );
    }
    this.state.nextToken();

    const name = this.deps.tokenToIdentifierName(token);
    if (name === 'import') {
      return this.state.failures.error(
        "Bare 'import' is not allowed in binding expressions",
        token,
        ExpressionFrameworkErrorCode.ParseUnexpectedKeywordImport,
      );
    }

    const identifier = this.deps.identifierFromToken(token);
    if (this.deps.isGlobalName(name)) {
      return new AccessGlobalExpression(
        this.state.spanFromToken(token),
        identifier,
      );
    }

    return new AccessScopeExpression(
      this.state.spanFromToken(token),
      identifier,
      0,
    );
  }

  /**
   * Scope specials:
   * - $this              → AccessThis(0)
   * - $parent.$parent... → AccessThis(n)
   * - $this.foo          → AccessScope("foo", 0)
   * - $parent.$parent.x  → AccessScope("x", n)
   * - After a dot, $this/$parent tokens are treated as identifier names.
   */
  private parseScopeSpecialPrimary(): ParsedPrimary {
    const first = this.state.peekToken();
    this.state.nextToken();
    const start = first.start;
    const firstQualifierSpan = this.state.spanFromToken(first);

    if (first.type === TokenType.KeywordDollarThis) {
      const authoredScopePath = new AuthoredScopePath(
        AuthoredScopePathKind.CurrentBindingContext,
        [firstQualifierSpan],
      );
      const dot = this.state.peekToken();
      if (dot.type === TokenType.Dot) {
        this.state.nextToken();
        const nameTok = this.state.peekToken();
        if (!this.deps.isIdentifierNameToken(nameTok)) {
          return this.companionBuilder.missingMemberNameFailure(
            "Expected identifier after '$this.'",
            nameTok,
            dot,
            new AccessThisExpression(
              this.state.span(start, first.end),
              this.state.scopeDepth,
              authoredScopePath,
            ),
          );
        }

        this.state.nextToken();
        return new AccessScopeExpression(
          this.state.span(start, nameTok.end),
          this.deps.identifierFromToken(nameTok),
          this.state.scopeDepth,
          authoredScopePath,
        );
      }

      return new AccessThisExpression(
        this.state.span(start, first.end),
        this.state.scopeDepth,
        authoredScopePath,
      );
    }

    const qualifierSpans: SourceSpan[] = [firstQualifierSpan];
    const guards: AuthoredScopeGuard[] = [];
    const authoredScopePath = (): AuthoredScopePath => new AuthoredScopePath(
      AuthoredScopePathKind.AncestorBindingContext,
      [...qualifierSpans],
      guards,
    );

    while (true) {
      const dot = this.state.peekToken();
      if (dot.type !== TokenType.Dot && dot.type !== TokenType.QuestionDot) {
        if (!this.isScopeSpecialAccessBoundary(dot)) {
          return this.state.failures.error(
            "Invalid member expression after '$parent'",
            dot,
            ExpressionFrameworkErrorCode.ParseInvalidMemberExpression,
          );
        }
        break;
      }
      const optional = dot.type === TokenType.QuestionDot ? this.state.createCheckpoint(dot.start) : null;
      this.state.nextToken();
      const maybeParent = this.state.peekToken();
      if (optional != null) {
        if (!this.deps.isIdentifierNameToken(maybeParent)) {
          // Keyed and call tails, and incomplete `?.`, belong to the normal left-hand-side corridor.
          this.state.restoreCheckpoint(optional);
          break;
        }
        guards.push({
          qualifierIndex: qualifierSpans.length - 1,
          span: this.state.spanFromToken(dot),
          lowered: this.state.lowersOptionalAncestor,
        });
      }
      if (maybeParent.type === TokenType.KeywordDollarParent) {
        this.state.nextToken();
        qualifierSpans.push(this.state.spanFromToken(maybeParent));
        continue;
      }

      if (!this.deps.isIdentifierNameToken(maybeParent)) {
        return this.companionBuilder.scopePathContinuationFailure(
          "Expected identifier or '$parent' after '$parent.'",
          maybeParent,
          dot,
          new AccessThisExpression(
            this.state.span(start, dot.start),
            this.state.scopeDepth + qualifierSpans.length,
            authoredScopePath(),
          ),
        );
      }

      this.state.nextToken();
      return new AccessScopeExpression(
        this.state.span(start, maybeParent.end),
        this.deps.identifierFromToken(maybeParent),
        this.state.scopeDepth + qualifierSpans.length,
        authoredScopePath(),
        guards.length > 0,
        this.state.forgivingMissingAncestor,
      );
    }

    return new AccessThisExpression(
      this.state.span(start, this.state.consumedEnd || first.end),
      this.state.scopeDepth + qualifierSpans.length,
      authoredScopePath(),
    );
  }

  private parseParenthesizedExpression(): ParsedPrimary {
    const open = this.state.nextToken();
    this.state.delimiters.push(MatchedDelimiterKind.Paren, open);
    const expr = this.deps.parseAssignExpr();
    if (isParseFailure(expr)) {
      if (isParseCompanionFailure(expr)) {
        return expr;
      }
      return this.companionBuilder.frontierOnlyFailure(
        "Expected expression or ')' after '('",
        this.state.peekToken(),
        ExpressionFrontierKind.AmbiguousClosure,
        [
          ExpressionExpectedContinuationClass.Expression,
          ExpressionExpectedContinuationClass.CloseParen,
        ],
        ExpressionCompanionFrameKind.ParenExpression,
        this.state.span(open.start, open.end),
      );
    }

    const close = this.state.peekToken();
    if (close.type !== TokenType.CloseParen) {
      return this.companionBuilder.missingClosingDelimiterFailure(
        "Expected ')' to close parenthesized expression",
        close,
        ExpressionCompanionFrameKind.ParenExpression,
        ExpressionExpectedContinuationClass.CloseParen,
        this.state.span(open.start, this.state.localEnd(expr)),
        [this.state.prefixRefs.child(expr)],
      );
    }

    this.state.nextToken();
    this.state.delimiters.pop(MatchedDelimiterKind.Paren);
    return new ParenExpression(
      this.state.span(open.start, close.end),
      expr,
    );
  }

  private parseArrayLiteral(): ParseOutcome<ArrayLiteralExpression> {
    const open = this.state.nextToken();
    this.state.delimiters.push(MatchedDelimiterKind.Bracket, open);
    const start = open.start;

    const elements: IsAssign[] = [];
    const lookahead = this.state.iteratorMarker > open.end;
    let rejected = false;
    while (true) {
      const first = lookahead ? this.state.peekToken() : null;
      const step = this.parseArrayLiteralEntry(open, start, elements);
      if (isParseFailure(step)) {
        return step;
      }
      if (first && first.type !== TokenType.CloseBracket && first.type !== TokenType.Comma
        && (first.type !== TokenType.Identifier || this.state.localEnd(elements.at(-1)!) !== first.end)) rejected = true;
      if (step === ArrayLiteralStep.Closed) break;
    }

    const span = this.state.span(start, this.state.consumedEnd);
    if (!lookahead) return new ArrayLiteralExpression(span, elements);
    const collision = rejected ? 'rejected' : 'destructuring';
    if (frameworkRuleEnabled(this.state.frameworkRules, 'array-literal-context', true)) {
      return new ArrayLiteralExpression(span, elements, collision);
    }
    if (rejected) {
      const literal = new ArrayLiteralExpression(span, elements, collision);
      return this.state.failures.frontierOnlyFailureAt(
        literal.span, 'The parser treats this array as a repeat pattern because the input contains “ of ”.', null,
        ExpressionFrontierKind.AmbiguousClosure, [ExpressionExpectedContinuationClass.BindingDeclaration],
        ExpressionCompanionFrameKind.ArrayLiteral, literal.span, this.state.delimiters.snapshot(),
        [this.state.prefixRefs.child(literal)], ExpressionFrameworkErrorCode.ParseUnexpectedTokenDestructuring,
      );
    }
    // RC parseArrayDestructuring emits AccessMember($this, name) leaves.
    // astEvaluate maps only these targets, neither searching the outer scope
    // nor emitting undefined for skipped positions. Keep the original indices
    // separately for the destructuring source keys on the compiler wire.
    const reads: AccessMemberExpression[] = [];
    const indices: number[] = [];
    elements.forEach((element, index) => {
      if (element.$kind !== 'AccessScope' && element.$kind !== 'AccessGlobal') return;
      const receiver = new AccessThisExpression(this.state.span(this.state.localStart(element), this.state.localStart(element)), 0);
      reads.push(new AccessMemberExpression(element.span, receiver, element.name, false));
      indices.push(index);
    });
    return new ArrayLiteralExpression(span, reads, collision, indices);
  }

  private parseArrayLiteralEntry(
    open: Token,
    start: number,
    elements: IsAssign[],
  ): ParsedArrayLiteralStep {
    const token = this.state.peekToken();
    if (token.type === TokenType.EOF) {
      return this.arrayLiteralOpeningFrontier(open, start, token, elements);
    }
    if (token.type === TokenType.Comma) {
      this.consumeArrayLiteralHole(token, elements);
      return ArrayLiteralStep.Continue;
    }
    if (token.type === TokenType.CloseBracket) {
      this.closeArrayLiteral();
      return ArrayLiteralStep.Closed;
    }

    const expr = this.parseArrayLiteralElement(start, elements);
    if (isParseFailure(expr)) {
      return expr;
    }
    elements.push(expr);
    return this.parseArrayLiteralSeparator(start, elements);
  }

  private parseArrayLiteralElement(
    start: number,
    elements: readonly IsAssign[],
  ): ParseOutcome<IsAssign> {
    const expr = this.deps.parseAssignExpr();
    if (!isParseFailure(expr)) {
      return expr;
    }
    if (isParseCompanionFailure(expr)) {
      return this.companionBuilder.widenFailureToFrame(
        expr,
        ExpressionCompanionFrameKind.ArrayLiteral,
        this.state.span(start, this.state.failurePreservedEnd(expr)),
        this.arrayLiteralPrefixRefs(start, elements),
      );
    }
    return expr;
  }

  private parseArrayLiteralSeparator(
    start: number,
    elements: readonly IsAssign[],
  ): ParsedArrayLiteralStep {
    const sep = this.state.peekToken();
    if (sep.type === TokenType.Comma) {
      this.state.nextToken();
      const next = this.state.peekToken();
      if (next.type === TokenType.CloseBracket) {
        this.closeArrayLiteral();
        return ArrayLiteralStep.Closed;
      }
      return ArrayLiteralStep.Continue;
    }

    if (sep.type === TokenType.CloseBracket) {
      this.closeArrayLiteral();
      return ArrayLiteralStep.Closed;
    }

    if (sep.type === TokenType.EOF) {
      return this.companionBuilder.frontierOnlyFailure(
        "Expected ',' or ']' in array literal",
        sep,
        ExpressionFrontierKind.AmbiguousClosure,
        [
          ExpressionExpectedContinuationClass.Comma,
          ExpressionExpectedContinuationClass.CloseBracket,
        ],
        ExpressionCompanionFrameKind.ArrayLiteral,
        this.state.span(start, this.state.localEnd(elements[elements.length - 1]!)),
        this.arrayLiteralPrefixRefs(start, elements),
      );
    }

    return this.state.failures.error("Expected ',' or ']' in array literal", sep);
  }

  private arrayLiteralOpeningFrontier(
    open: Token,
    start: number,
    token: Token,
    elements: readonly IsAssign[],
  ): ParsedArrayLiteralStep {
    return this.companionBuilder.frontierOnlyFailure(
      "Expected array element, ',' or ']' in array literal",
      token,
      ExpressionFrontierKind.AmbiguousClosure,
      [
        ExpressionExpectedContinuationClass.Expression,
        ExpressionExpectedContinuationClass.Comma,
        ExpressionExpectedContinuationClass.CloseBracket,
      ],
      ExpressionCompanionFrameKind.ArrayLiteral,
      this.state.span(start, this.state.consumedEnd || open.end),
      this.arrayLiteralPrefixRefs(start, elements),
    );
  }

  private consumeArrayLiteralHole(
    token: Token,
    elements: IsAssign[],
  ): void {
    this.state.nextToken();
    elements.push(
      new PrimitiveLiteralExpression(
        this.state.spanFromToken(token),
        undefined,
      ),
    );
  }

  private closeArrayLiteral(): void {
    this.state.nextToken();
    this.state.delimiters.pop(MatchedDelimiterKind.Bracket);
  }

  private arrayLiteralPrefixRefs(
    start: number,
    elements: readonly IsAssign[],
  ): readonly ClosedSubtreeRef[] {
    return this.state.prefixRefs.optional(this.state.prefixRefs.arrayLiteral(start, elements));
  }

  private parseObjectLiteral(): ParseOutcome<ObjectLiteralExpression> {
    const open = this.state.peekToken();
    this.state.nextToken();
    this.state.delimiters.push(MatchedDelimiterKind.Brace, open);
    const start = open.start;

    const keys: (number | string)[] = [];
    const keySpans: SourceSpan[] = [];
    const values: IsAssign[] = [];

    const first = this.state.peekToken();
    if (first.type === TokenType.CloseBrace) {
      this.state.nextToken();
      this.state.delimiters.pop(MatchedDelimiterKind.Brace);
      return new ObjectLiteralExpression(
        this.state.span(start, this.state.consumedEnd),
        keys,
        keySpans,
        values,
      );
    }

    while (true) {
      const step = this.parseObjectLiteralEntry(open, start, keys, keySpans, values);
      if (isParseFailure(step)) {
        return step;
      }
      if (step === ObjectLiteralStep.Closed) {
        break;
      }
    }

    return new ObjectLiteralExpression(
      this.state.span(start, this.state.consumedEnd),
      keys,
      keySpans,
      values,
    );
  }

  private parseObjectLiteralEntry(
    open: Token,
    start: number,
    keys: (number | string)[],
    keySpans: SourceSpan[],
    values: IsAssign[],
  ): ParsedObjectLiteralStep {
    const keyTok = this.state.peekToken();
    if (keyTok.type === TokenType.EOF) {
      return this.companionBuilder.frontierOnlyFailure(
        "Expected object literal key or '}'",
        keyTok,
        ExpressionFrontierKind.AmbiguousClosure,
        [
          ExpressionExpectedContinuationClass.ObjectLiteralKey,
          ExpressionExpectedContinuationClass.CloseBrace,
        ],
        ExpressionCompanionFrameKind.ObjectLiteral,
        this.state.span(start, this.state.consumedEnd || open.end),
        this.state.prefixRefs.optional(this.state.prefixRefs.objectLiteral(start, keys, keySpans, values)),
      );
    }
    if (keyTok.type === TokenType.CloseBrace) {
      this.closeObjectLiteral();
      return ObjectLiteralStep.Closed;
    }
    if (!this.isObjectLiteralKeyToken(keyTok)) {
      return this.state.failures.error(
        'Invalid object literal key; expected identifier, string, or number',
        keyTok,
        ExpressionFrameworkErrorCode.ParseInvalidIdentifierObjectLiteralKey,
      );
    }
    const checkpoint = this.state.createCheckpoint(keyTok.start);
    this.state.nextToken();

    const key = keyTok.type === TokenType.NumericLiteral
      ? keyTok.value as number
      : String(keyTok.value);
    const keySpan = this.state.spanFromToken(keyTok);
    const colon = this.state.peekToken();
    if (colon.type !== TokenType.Colon) {
      if (this.deps.isIdentifierNameToken(keyTok)) {
        this.state.restoreCheckpoint(checkpoint);
        const shorthand = this.parse();
        if (isParseFailure(shorthand)) {
          return shorthand;
        }
        keys.push(key);
        keySpans.push(keySpan);
        values.push(shorthand);
        return this.parseObjectLiteralSeparator(start, keys, keySpans, values);
      }
      return this.companionBuilder.missingObjectValueSeparatorFailure(
        "Expected ':' after object literal key",
        colon,
        keyTok,
        this.state.span(start, keyTok.end),
        this.state.prefixRefs.optional(this.state.prefixRefs.objectLiteral(start, keys, keySpans, values)),
      );
    }
    this.state.nextToken();

    const value = this.parseObjectLiteralValue(colon, start, keys, keySpans, values);
    if (isParseFailure(value)) {
      return value;
    }
    keys.push(key);
    keySpans.push(keySpan);
    values.push(value);
    return this.parseObjectLiteralSeparator(start, keys, keySpans, values);
  }

  private parseObjectLiteralValue(
    colon: Token,
    start: number,
    keys: readonly (number | string)[],
    keySpans: readonly SourceSpan[],
    values: readonly IsAssign[],
  ): ParseOutcome<IsAssign> {
    const value = this.deps.parseAssignExpr();
    if (!isParseFailure(value)) {
      return value;
    }
    const prefix = this.state.prefixRefs.optional(this.state.prefixRefs.objectLiteral(start, keys, keySpans, values));
    if (isParseCompanionFailure(value)) {
      return this.companionBuilder.widenFailureToFrame(
        value,
        ExpressionCompanionFrameKind.ObjectLiteral,
        this.state.span(start, this.state.failurePreservedEnd(value)),
        prefix,
      );
    }
    return this.companionBuilder.missingExpressionGapFailure(
      value,
      colon,
      ExpressionCompanionFrameKind.ObjectLiteral,
      this.state.span(start, colon.end),
      prefix,
    );
  }

  private parseObjectLiteralSeparator(
    start: number,
    keys: readonly (number | string)[],
    keySpans: readonly SourceSpan[],
    values: readonly IsAssign[],
  ): ParsedObjectLiteralStep {
    const sep = this.state.peekToken();
    if (sep.type === TokenType.Comma) {
      this.state.nextToken();
      const next = this.state.peekToken();
      if (next.type === TokenType.CloseBrace) {
        this.closeObjectLiteral();
        return ObjectLiteralStep.Closed;
      }
      return ObjectLiteralStep.Continue;
    }
    if (sep.type === TokenType.CloseBrace) {
      this.closeObjectLiteral();
      return ObjectLiteralStep.Closed;
    }
    if (sep.type === TokenType.EOF) {
      return this.companionBuilder.frontierOnlyFailure(
        "Expected ',' or '}' in object literal",
        sep,
        ExpressionFrontierKind.AmbiguousClosure,
        [
          ExpressionExpectedContinuationClass.Comma,
          ExpressionExpectedContinuationClass.CloseBrace,
        ],
        ExpressionCompanionFrameKind.ObjectLiteral,
        this.state.span(start, this.state.localEnd(values[values.length - 1]!)),
        this.state.prefixRefs.optional(this.state.prefixRefs.objectLiteral(start, keys, keySpans, values)),
      );
    }
    return this.state.failures.error("Expected ',' or '}' in object literal", sep);
  }

  private closeObjectLiteral(): void {
    this.state.nextToken();
    this.state.delimiters.pop(MatchedDelimiterKind.Brace);
  }

  private isObjectLiteralKeyToken(token: Token): boolean {
    return this.deps.isIdentifierNameToken(token)
      || token.type === TokenType.StringLiteral
      || token.type === TokenType.NumericLiteral;
  }

  private isScopeSpecialAccessBoundary(token: Token): boolean {
    switch (token.type) {
      case TokenType.EOF:
      case TokenType.CloseParen:
      case TokenType.CloseBracket:
      case TokenType.CloseBrace:
      case TokenType.Comma:
      case TokenType.Colon:
      case TokenType.Semicolon:
      case TokenType.Question:
      case TokenType.QuestionDot:
      case TokenType.OpenParen:
      case TokenType.OpenBracket:
      case TokenType.Backtick:
      case TokenType.DotDot:
      case TokenType.Ellipsis:
      case TokenType.Plus:
      case TokenType.Minus:
      case TokenType.Asterisk:
      case TokenType.Slash:
      case TokenType.Percent:
      case TokenType.StarStar:
      case TokenType.Ampersand:
      case TokenType.Bar:
      case TokenType.AmpersandAmpersand:
      case TokenType.BarBar:
      case TokenType.QuestionQuestion:
      case TokenType.LessThan:
      case TokenType.LessThanOrEqual:
      case TokenType.GreaterThan:
      case TokenType.GreaterThanOrEqual:
      case TokenType.Equals:
      case TokenType.PlusEquals:
      case TokenType.MinusEquals:
      case TokenType.AsteriskEquals:
      case TokenType.SlashEquals:
      case TokenType.EqualsEquals:
      case TokenType.EqualsEqualsEquals:
      case TokenType.ExclamationEquals:
      case TokenType.ExclamationEqualsEquals:
      case TokenType.PlusPlus:
      case TokenType.MinusMinus:
      case TokenType.EqualsGreaterThan:
      case TokenType.KeywordInstanceof:
      case TokenType.KeywordIn:
      case TokenType.KeywordOf:
        return true;
      default:
        return false;
    }
  }
}
