# Forwarding through a composed custom element

`caption` is an input-shell bindable. The remaining attributes reach one
native input via `...$attrs`. The user edits the caller's message, and the
change event invokes the caller's method. The input title must nevertheless
use the **shell's** `format` converter, not the caller's namesake.

[`composition-browser.mjs`](../../test/composition-browser.mjs) also stages a
filter that keeps the class on the shell and repeats the interaction after
remount. A mutable predicate can move the placeholder to the shell and the
class to the input on the next mount; it must not be specialized as a fixed
partition. Two forwarding sites are a separate unsupported control.

Grounding: Aurelia's `au-compose.spec.ts` attribute forwarding cases and
`runtime-html/src/binding/spread-binding.ts` (caller scope versus receiving
resource lookup).
