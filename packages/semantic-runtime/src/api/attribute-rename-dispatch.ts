import type { KernelStore } from '../kernel/store.js';
import { AU_SLOT_PROJECTION_ATTRIBUTE_NAME } from '../template/au-slot-compiler-semantics.js';
import { BuiltInAttributeParserExecutionHost } from '../template/attribute-parser-execution-host.js';
import { AttributeSyntaxKind, type AttributeSyntax } from '../template/attribute-syntax.js';
import type { TemplateCompilerWorldEmission } from '../template/compiler-world-materializer.js';
import type { HtmlElementAttributeOwner } from '../template/html-ir.js';
import { runtimeAttributeName } from '../template/runtime-dom-name.js';
import { isTemplateSpecialAttributeName } from '../template/special-attribute-source.js';
import { describeAddress, semanticExactSourceReference } from './source-reference.js';

/** Reinterpret the entire attribute at an edited use. A rename to `ref`
 * changes a bare input into a reference, but `ref.bind` still binds input. */
export function attributeRenameDispatchConflict(
  store: KernelStore,
  world: TemplateCompilerWorldEmission,
  owner: HtmlElementAttributeOwner | 'multi-binding' | undefined,
  syntax: AttributeSyntax,
  destination: string,
): string | null {
  const target = semanticExactSourceReference(describeAddress(store, syntax.targetSourceAddressHandle));
  const name = semanticExactSourceReference(describeAddress(store, syntax.nameSourceAddressHandle));
  const where = target?.label ?? syntax.rawName;
  const offset = name?.start != null && target?.start != null ? target.start - name.start : -1;
  const raw = syntax.runtimeRawName;
  if (!owner || offset < 0 || raw.slice(offset, offset + syntax.target.length) !== syntax.target) {
    return `Cannot verify how the compiler would read '${destination}' at ${where}.`;
  }
  // Inline names are parsed from the attribute value. They enter the same
  // pattern parser, but never pass through DOM naming or element controls.
  let proposed = raw.slice(0, offset) + destination + raw.slice(offset + syntax.target.length);
  if (owner !== 'multi-binding') {
    proposed = runtimeAttributeName(proposed, owner.namespace);
    if (isTemplateSpecialAttributeName(proposed) || proposed === AU_SLOT_PROJECTION_ATTRIBUTE_NAME
      || (proposed === 'as-custom-element' && owner.tagName.toLowerCase() === 'template')) {
      return `The template compiler consumes '${proposed}' before ordinary binding at ${where}.`;
    }
  }
  const { execution } = world.attributeParser.parse(
    proposed, syntax.rawValue, new BuiltInAttributeParserExecutionHost(world),
  );
  if (execution.syntaxKind === AttributeSyntaxKind.Open
    || execution.target !== destination || execution.command !== syntax.command) {
    return `The attribute pattern for '${proposed}' at ${where} may change the binding target or command.`;
  }
  return null;
}
