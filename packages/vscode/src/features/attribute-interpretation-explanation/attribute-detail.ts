import type { AttributeInterpretationExplanation } from "@aurelia-ls/language-server/protocol";
import type { TextDocument } from "vscode";
import { sameDocumentUri } from "../../core/uri-identity.js";
import type { VscodeApi } from "../../vscode-api.js";
import {
  compareProtocolPositions,
  isProtocolRangeLike,
  protocolRangesEqual,
  type ProtocolRangeLike,
} from "../explanation/native-explanation.js";

const excerptLimit = 120;

/** VS Code otherwise silently clamps out-of-document coordinates. */
export function readAuthoredRange(
  vscode: VscodeApi,
  document: TextDocument,
  range: ProtocolRangeLike,
): string | null {
  if (!isProtocolRangeLike(range)) return null;
  const span = new vscode.Range(
    new vscode.Position(range.start.line, range.start.character),
    new vscode.Position(range.end.line, range.end.character),
  );
  return protocolRangesEqual(document.validateRange(span), range) ? document.getText(span) : null;
}

function authoredValue(
  vscode: VscodeApi,
  document: TextDocument,
  { source, nameSource, valueSource }: AttributeInterpretationExplanation["subject"],
): string | null {
  // The subject owns one outer value. Syntax and lowering can repeat that
  // span in valueSites, or add subexpressions with no one-to-one effect map.
  if (source.state !== "available" || nameSource.state !== "available" || valueSource.state !== "available") {
    return null;
  }
  const attribute = source.location.range;
  const name = nameSource.location.range;
  const value = valueSource.location.range;
  if (!isProtocolRangeLike(attribute) || !isProtocolRangeLike(value)
    || !sameDocumentUri(vscode, source.location.uri, document.uri)
    || !sameDocumentUri(vscode, valueSource.location.uri, document.uri)
    || compareProtocolPositions(attribute.start, name.start) > 0
    || compareProtocolPositions(name.end, value.start) > 0
    || compareProtocolPositions(value.end, attribute.end) > 0) return null;

  const text = readAuthoredRange(vscode, document, value)?.trim();
  if (!text) return null;
  let excerpt = "";
  for (const character of text) {
    if (excerpt.length + character.length > excerptLimit || character === "\n" || character === "\r") return excerpt + "…";
    excerpt += character;
  }
  return excerpt;
}

export function attributeDetail(
  vscode: VscodeApi,
  document: TextDocument,
  { subject, conclusion, evidence }: AttributeInterpretationExplanation,
): string {
  const value = authoredValue(vscode, document, subject);
  const paragraphs = value == null ? [] : [`Authored value: ${value}`];
  // Only an instruction-backed conclusion licenses presenting these as
  // effects. An authored target is not necessarily the property name.
  if (conclusion.kind === "instruction-backed" && evidence.effects.length > 0) {
    paragraphs.push(evidence.effects.map(effect => effect.kind === "bind-property"
      ? `Property binding: ${effect.summary}`
      : effect.summary).join("\n"));
  } else {
    paragraphs.push(conclusion.explanation);
  }
  for (const blocker of evidence.blockers) {
    if (blocker.summary !== conclusion.explanation) paragraphs.push(blocker.summary);
  }
  return paragraphs.join("\n\n");
}
