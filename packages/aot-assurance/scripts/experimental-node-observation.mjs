// Private, closed-world RC.2 experiment. The calling harness owns the pinned module inventory
// and the stronger contract: fixed DI/services, no programmatic lookup or custom accessors,
// no DOM receivers supplied as data, and no new templates. Static demand cannot prove those.
import { hash } from 'node:crypto';
import { createRequire } from 'node:module';
import ts from 'typescript';

const MagicString = createRequire(import.meta.resolve('@aurelia-ls/aot'))('magic-string');

function requireProof(condition, reason) {
  if (!condition) throw new Error('Closed node observation refused: ' + reason);
}

function emit(output, id) {
  return { code: output.toString(), map: output.generateMap({ source: id, includeContent: true, hires: true }) };
}

function approvedTargets(demand) {
  requireProof(demand?.reasons?.length === 0 && Array.isArray(demand.targets), 'missing or open locator evidence');
  const { state, targets } = demand;
  if (state === 'no-static-demand' && targets.length === 0) return targets;
  const has = (nodeName, property, strategy) => targets.some(t => t.namespace === 'html' && t.nodeName === nodeName
    && t.property === property && t.lookup === 'accessor' && t.strategy === strategy);
  requireProof(state === 'required' && targets.length === 2
    && has('ARTICLE', 'title', 'data-attribute-accessor')
    && has('PROGRESS', 'value', 'element-property-accessor'), 'unproven or unsupported native target set');
  return targets;
}

/** Replace exactly the consumed, explicit application registry. No late retry after binding starts. */
export function narrowNodeLocator(code, evidence) {
  const { compilation, runtimeConfiguration: cfg } = evidence ?? {};
  requireProof(compilation?.mode === 'strict' && compilation.fallbackScope === 'none' && compilation.preserved.length === 0
    && cfg?.mode === 'require-replaceable' && cfg.modules.length === 1 && cfg.occurrences.length === 1,
    'expected one strict reduced registry');
  const [registry] = cfg.modules;
  const [site] = cfg.occurrences;
  requireProof(site.disposition === 'replaced' && site.coverageState === 'closed' && site.carrierKind === 'explicit-registration-value'
    && site.moduleSpecifier === registry.moduleSpecifier && registry.digest === 'sha256:' + hash('sha256', code),
    'configuration input does not match the provider');
  requireProof(registry.spreadLookup === false && registry.expressionCount === 0
    && registry.registrations.resources.kind === 'exact-leaves' && registry.registrations.renderers.kind === 'exact-leaves',
    'dynamic or aggregate demand');
  const targets = approvedTargets(cfg.nodeObserverLocator);
  const output = new MagicString(code);
  const slot = 'const $r4 = NodeObserverLocator;';
  const offset = code.indexOf(slot);
  const kernel = 'import { Registration }';
  const runtime = 'import { DirtyChecker, ICoercionConfiguration }';
  const html = 'import { NodeObserverLocator, ';
  requireProof(offset >= 0 && code.includes(kernel) && code.includes(runtime) && code.includes(html)
    && code.match(/\bNodeObserverLocator\b/g)?.length === 2, 'changed registry shape');
  output.replace(kernel, 'import { Registration, resolve }');
  output.replace(runtime, targets.length
    ? 'import { DirtyChecker, ICoercionConfiguration, INodeObserverLocator, PropertyAccessor, AccessorType }'
    : 'import { DirtyChecker, ICoercionConfiguration, INodeObserverLocator }');
  output.replace(html, targets.length
    ? 'import { IPlatform, DataAttributeAccessor, ' : 'import { IPlatform, ');
  output.prependLeft(offset, [
    'class ClosedNodeLocator {',
    '  Node = resolve(IPlatform).Node;',
    '  handles(obj) { return obj instanceof this.Node; }',
    '  getObserver(node, key) { throw new Error("Unadmitted observation: " + node.nodeName + "." + String(key)); }',
    ...(targets.length ? [
      '  attr = new DataAttributeAccessor();',
      '  prop = new PropertyAccessor();',
      // PropertyBinding defers layout writes. A plain PropertyAccessor would write synchronously.
      '  constructor() { this.prop.type = AccessorType.Node | AccessorType.Layout; }',
    ] : []),
    '  getAccessor(node, key) {',
    ...(targets.length ? [
      '    if (node.nodeName === "ARTICLE" && key === "title") return this.attr;',
      '    if (node.nodeName === "PROGRESS" && key === "value") return this.prop;',
    ] : []),
    '    throw new Error("Unadmitted accessor: " + node.nodeName + "." + String(key));',
    '  }',
    '}',
    '',
  ].join('\n'));
  output.overwrite(offset, offset + slot.length, 'const $r4 = Registration.singleton(INodeObserverLocator, ClosedNodeLocator);');
  return { ...emit(output, registry.moduleSpecifier), targets };
}

/** A mixin mutates the class. Only the complete class + initialization can be dropped as a unit. */
export function coupleObserverClasses(code, id) {
  const { statements } = ts.createSourceFile(id, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const output = new MagicString(code);
  for (const name of ['SelectValueObserver', 'CheckedObserver', 'ValueAttributeObserver', 'StyleAttributeAccessor',
    'AttributeNSAccessor', 'DataAttributeAccessor', 'ClassAttributeAccessor']) {
    const index = statements.findIndex(node => ts.isClassDeclaration(node) && node.name?.text === name);
    const init = statements[index + 1];
    const setup = name.endsWith('Observer')
      ? `mixinNodeObserverUseConfig(${name});Gt(${name},null);`
      : `mixinNoopSubscribable(${name});`;
    requireProof(index >= 0 && init?.getText().replace(/\s/g, '') === `(()=>{${setup}})();`,
      'missing or changed adjacent initializer for ' + name);
    output.prependLeft(statements[index].getStart(), `const ${name} = /*@__PURE__*/ (() => {\n`);
    output.appendLeft(init.getEnd(), `\nreturn ${name};\n})();`);
  }
  return emit(output, id);
}
