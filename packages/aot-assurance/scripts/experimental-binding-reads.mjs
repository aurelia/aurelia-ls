// Isolated RC.2 experiment. NOT a Vite preset or an alternative controller, observer or scheduler.
// The caller owns an immutable, private application with the stock rendering services.
// The class-closure guard checks the installed graph and the actual transformed inputs first.
import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { classClosurePlugin } from './experimental-class-closures.mjs';
import { narrowNodeLocator, coupleObserverClasses } from './experimental-node-observation.mjs';
import { countCallsPlugin } from './repeat-read-counts.mjs';

const digest = value => hash('sha256', value);
const html = '@aurelia/runtime-html';
const hit = (enabled, key) => enabled ? 'globalThis.__repeatHit(' + JSON.stringify(key) + ');' : '';
const emit = (text, id) => ({
  code: text.toString(), map: text.generateMap({ file: id, source: id, includeContent: true, hires: true }),
});

// A framework operation owns one scope name and (optionally) one member, not the original
// structural tree plus an attached evaluator. A cold structural reader revokes the fast path
// for the entire shared operation. Private state survives freezing the instruction itself.
function readOperation(creationOnly, counts) {
  const shape = 'if (to !== void 0) { this.mode = 2; this.to = to; this.type = 12; } else this.type = 30;';
  if (creationOnly) return 'export class $Read { constructor(from,to){ this.from = from; ' + shape + ' } }';
  return [
    'import { Scope as $Scope } from "@aurelia/runtime";',
    'const $context = $Scope.getContext;',
    'export class $Read {',
    '  #scope; #member; #ast;',
    '  static owns(value) { return value !== null && typeof value === "object" && #scope in value; }',
    '  constructor(scope, member, to) {',
    '    this.#scope = scope; this.#member = member;',
    '    Object.defineProperty(this, "from", $from);',
    '    ' + shape,
    '  }',
    '  get from() {',
    '    if (!this.#ast) {',
    '      ' + hit(counts, 'reify'),
    '      const scope = { $kind: "AccessScope", name: this.#scope, ancestor: 0 };',
    '      this.#ast = this.#member === null ? scope : {',
    '        $kind: "AccessMember", name: this.#member, object: scope, optional: false, accessGlobal: false',
    '      };',
    '    }',
    '    return this.#ast;',
    '  }',
    '  read(s,b,c) {',
    // Delegate *before* touching any source. In particular no replay of a side-effecting
    // getter to reconstruct a strict-null error. The real framework owns that diagnostic.
    '    if (this.#ast || b.strict || b.boundFn) {',
    '      ' + hit(counts, 'fallback'),
    '      return Ht(this.from, s, b, c);',
    '    }',
    '    ' + hit(counts, 'direct'),
    '    const name = this.#scope, ctx = $context(s, name, 0);',
    '    if (c) c.observe(ctx, name);',
    '    const value = ctx[name], member = this.#member;',
    '    if (member === null) return value;',
    '    if (value == null) return;',
    '    if (c) c.observe(value, member);',
    '    return value[member];',
    '  }',
    '}',
    'const $from = { enumerable: true, get: Object.getOwnPropertyDescriptor($Read.prototype, "from").get };',
  ].join('\n');
}

// Small proposed seam: the normal bindings can read a compiled source. Preserve actual
// mode, current scope, update scheduling, target accessor, value handling and observer cleanup.
function bindingHost(MagicString, code, id, { cell, counts, properties }) {
  const out = new MagicString(code);
  const creationOnly = cell === 'creation';
  for (const kind of properties ? ['ContentBinding', 'PropertyBinding'] : ['ContentBinding']) {
    const property = kind === 'PropertyBinding';
    const renderer = 'renderer(class ' + (property ? 'Property' : 'Text') + 'BindingRenderer {';
    const start = code.indexOf(renderer);
    const ensure = 'ensureExpression(n, i.from, Oe)';
    const at = code.indexOf(ensure, start);
    assert.ok(start >= 0 && at > start && at < code.indexOf('}, null);', start), 'changed renderer ' + kind);
    const selected = creationOnly ? 'i.from' : 'i';
    const prepared = cell === 'read' ? ensure.replace('i.from', selected) : selected;
    const valid = (creationOnly ? 'i instanceof $Read' : '$Read.owns(i)') + (property ? ' && i.mode === 2' : '');
    out.overwrite(at, at + ensure.length, '(' + valid + ' ? ' + prepared + ' : ' + ensure + ')');
    if (creationOnly) continue;
    const cls = 'class ' + kind + ' {';
    const begin = code.indexOf(cls);
    const end = code.indexOf('\n' + kind + '.mix =', begin);
    assert.ok(begin > 0 && end > begin, 'changed binding ' + kind);
    const body = code.slice(begin, end);
    out.appendLeft(begin + cls.length, [
      '', '    #input;',
      '    get ast() { return $Read.owns(this.#input) ? this.#input.from : this.#input; }',
      '    set ast(value) { this.#input = value; }',
    ].join('\n'));
    const reads = [...body.matchAll(/Ht\(this\.ast, this\.s, this, ((?:\(this\.mode & ve\) > 0|n) \? this : null)\)/gu)];
    assert.equal(reads.length, property ? 2 : 3, 'changed reads ' + kind);
    for (const match of reads) {
      const offset = begin + match.index;
      const fallback = match[0].replace('this.ast', 'this.#input');
      out.overwrite(offset, offset + match[0].length,
        '($Read.owns(this.#input) ? this.#input.read(this.s, this, ' + match[1] + ') : ' + fallback + ')');
    }
    const hooks = [...body.matchAll(/(?:jt|Wt)\(this\.ast, (?:t|this\.s), this\);/gu)];
    assert.equal(hooks.length, 2, 'changed bind/unbind ' + kind);
    for (const match of hooks) out.prependLeft(begin + match.index, 'if (!$Read.owns(this.#input)) ');
  }
  out.append('\n' + readOperation(creationOnly, counts) + '\n');
  return emit(out, id);
}

function bindPayload(MagicString, code, id, artifact, options, report) {
  assert.equal(artifact.digest, 'sha256:' + digest(code + '\0' + JSON.stringify(artifact.map)), 'stale binding artifact');
  const output = new MagicString(code);
  let end = 0;
  let changed = false;
  for (const site of artifact.bindingReads) {
    const { read, targetProperty: to } = site;
    if (read.target === 'element-property' && !options.properties) continue;
    if (read.scope.ancestor !== 0 || read.scope.optionalAncestor != null || read.scope.name === '$host' || read.member?.optional) continue;
    assert.ok(end <= site.start && site.start < site.end && site.end <= code.length, 'invalid instruction range');
    end = site.end;
    // Validate the already-proved range, never discover candidates by parsing the JS.
    const wire = JSON.parse(code.slice(site.start, site.end));
    const from = read.member === null ? read.scope : {
      $kind: 'AccessMember', object: read.scope, name: read.member.name, accessGlobal: false, optional: false,
    };
    assert.deepEqual(wire, read.target === 'text' ? { type: 30, from } : { type: 12, from, to, mode: 2 });
    const args = options.cell === 'creation' ? [wire.from] : [read.scope.name, read.member?.name ?? null];
    if (to !== null) args.push(to);
    output.overwrite(site.start, site.end, 'new $Read(' + args.map(arg => JSON.stringify(arg)).join(',') + ')');
    report.sites.push({ role: read.target, to, source: read.source, input: artifact.digest, range: [site.start, site.end] });
    changed = true;
  }
  if (!changed) return null;
  output.prepend('import { $Read } from "@aurelia/runtime-html";\n');
  return emit(output, id);
}

/** Only for the audited one-shot laboratory clients, never an inferred application guarantee. */
export function experimentalBindings({ base, evidence, cell, properties, counts = false, grouped = false, closedNodes = false }) {
  assert.ok(['ordinary', 'creation', 'read', 'both'].includes(cell));
  assert.ok(!counts || !grouped, 'diagnostics and package rewrites are separate runs');
  const host = classClosurePlugin({ base, profile: grouped ? 'all' : 'identity', policy: 'strict-reduced', evidence });
  const MagicString = createRequire(resolve(base, 'node_modules/@aurelia-ls/aot/package.json'))('magic-string');
  const report = { cell, properties, counts, grouped, closedNodes, sites: [], modules: [], closures: host.receipts };
  const options = { cell, properties, counts };
  const counters = counts ? countCallsPlugin() : null;
  const hostFile = host.alias[html];
  const canon = value => value.replaceAll('\\', '/').replace(/^[a-z]:\//u, drive => drive.toUpperCase());
  let bound = false;
  function transformed(id, code, result) {
    if (result) report.modules.push({ id, before: digest(code), after: digest(result.code) });
    return result;
  }
  const plugin = {
    name: 'experiment:rc2-binding-reads', apply: 'build', enforce: 'pre',
    transform(code, id) {
      if (canon(id) === hostFile) {
        const expected = host.receipts.find(row => row.pkg === html)?.after ?? host.verified.get(hostFile);
        assert.equal(digest(code), expected, 'unverified or changed binding host');
        assert(!bound, 'multiple binding hosts');
        bound = true;
        const instrumented = counters?.transform(code, id);
        if (cell === 'ordinary') return instrumented;
        return transformed(id, code, bindingHost(MagicString, instrumented?.code ?? code, id, options));
      }
      if (counters && canon(id) === host.alias['@aurelia/runtime']) return counters.transform(code, id);
      if (closedNodes && id.startsWith('\0aurelia-aot:virtual:aurelia-aot/configuration/')) {
        const { targets, ...result } = narrowNodeLocator(code, evidence());
        report.targets = targets;
        return transformed(id, code, result);
      }
      if (cell !== 'ordinary' && id.startsWith('aurelia-aot:virtual:aurelia-aot/payload/')) {
        const artifact = evidence().artifacts.find(row => id === 'aurelia-aot:' + row.payloadSpecifier);
        assert.ok(artifact, 'absent carrier evidence');
        return transformed(id, code, bindPayload(MagicString, code, id, artifact, options, report));
      }
      return null;
    },
    buildEnd(error) { counters?.buildEnd(error); },
    generateBundle(_opts, bundle) {
      assert(bound && (cell === 'ordinary' || report.sites.length), 'no matching host or binding sites');
      if (closedNodes) assert.ok(report.targets, 'unused closed locator');
      const [chunk] = Object.values(bundle).filter(file => file.type === 'chunk');
      for (const row of report.modules) assert.ok(chunk.modules[row.id]?.renderedLength, 'unconsumed ' + row.id);
    },
  };
  const plugins = [host.plugin, plugin];
  if (closedNodes && grouped) plugins.push({
    name: 'experiment:couple-node-classes', apply: 'build', enforce: 'pre',
    transform(code, id) {
      if (canon(id) === hostFile) return transformed(id, code, coupleObserverClasses(code, id));
      return null;
    },
  });
  return { plugins, report };
}
