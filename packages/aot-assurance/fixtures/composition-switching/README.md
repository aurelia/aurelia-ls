# Finite named composition

The component expression can produce only two local resource names. Both arms
must be compiled even when the application starts in draft mode. The same
`id.bind` belongs to the quote host but to the invoice view model. Each card
also owns a different `card-marker` definition with the same registered name.

[`composition-browser.mjs`](../../test/composition-browser.mjs) exercises
projected input and events, model-only activation, switching both ways, and
changes while hidden. It dispatches events on disconnected nodes and changes
one byte of the served invoice marker, not the original decorator string.
Temporary copies replace one arm with an unresolved name or a writable
view-model property; both must be refused before rendering.

This is not a general composition claim. See Aurelia's dynamic composition
guide and the switching and attribute-transfer tests in
`packages/__tests__/src/3-runtime-html/au-compose.spec.ts`.
