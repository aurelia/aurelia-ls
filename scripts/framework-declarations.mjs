// The root declaration can be byte-identical while a re-exported contract
// changes. Pin the leaves used by the language service, not every TS file.
const leaves = new Map([
  ['@aurelia/compat-v1', ['compat-event', 'compat-computed-from']],
  ['@aurelia/dialog', ['dialog-interfaces']],
  ['@aurelia/i18n', ['t/translation-renderer']],
  ['@aurelia/plugin-conventions', ['preprocess', 'options', 'node']],
  ['@aurelia/runtime', ['computed-decorators', 'observable', 'observer-locator', 'object-property-info']],
  ['@aurelia/runtime-html', ['resources/template-controllers/portal', 'templating/controller', 'watch', 'resources/custom-elements/au-compose']],
  ['@aurelia/state', ['state-templating']],
  ['@aurelia/template-compiler', ['interfaces-template-compiler', 'template-compiler']],
  ['@aurelia/ui-virtualization', ['iterate-binding', 'virtual-repeat']],
  ['@aurelia/validation', ['rule-provider']],
]);

export function declarationFiles(name) {
  const stems = leaves.get(name);
  return stems ? ['index', ...stems].map(stem => 'dist/types/' + stem + '.d.ts') : [];
}
