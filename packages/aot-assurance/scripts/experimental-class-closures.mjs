// Private packaging experiment, never a production plugin. Only these RC.2 class initializers are
// considered removable with their owners. Assumes ordinary intrinsics and no private cache inspection.
import { hash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import ts from 'typescript';

const html = '@aurelia/runtime-html';
const compiler = '@aurelia/template-compiler';
const entries = {
  [html]: '9fac331a0cedfe167035f7a6b41cdf564704d25421ea5a9c8795510c683cb310',
  [compiler]: 'dbdbb282410c4ae7d3a30b45ff32e21a440a769b125ce8e7de6ded7a4b88b81e',
  '@aurelia/expression-parser': '5d9589bd3696384f28ef93cc6087c1f0975fe04bcac46df93e9bede65b91a1e9',
  '@aurelia/kernel': '6e5a9925ce2b2b1efbbbee43607d67e83aae7b4e6e93938081006df5c1728b23',
  '@aurelia/metadata': '006cfa4d2921686811f5629c3def3525877680706869bd6ce603ec4f43e15b5a',
  '@aurelia/runtime': 'ee9d1f96e3b2e7d22276f09a9b6f1a8661261d70cf8484ae91271f079f2fc998',
  '@aurelia/platform': 'a0977b6e16cc42832073bb94f4067feeaa586f08e2a5c9c5716426bdcd139a87',
  '@aurelia/platform-browser': '54e3af710b988edcdf6be37de8f728eac94813fddde469296695c2954b9984e2',
  aurelia: '0abe65b6419293e0ad24c6cb4fdae88e8b21cc277a8d8562d397435a5d9d4bd6',
};
const maps = {
  [html]: '917db6f3a3367f3af8e58c6f0652f96b9258a1c3ae75cd87448752264c8cf7c0',
  [compiler]: '77a7a7cd5547f460685a9dd5d191a894e75c23aa60770dbf776a831108eebc9e',
};
const recipes = {
  switch: ['Case', 'DefaultCase'],
  bindings: ['AttributeBinding', 'InterpolationPartBinding', 'ContentBinding', 'LetBinding', 'PropertyBinding',
    'RefBinding', 'ListenerBinding', 'SpreadValueBinding', 'RepeatObjectBindingPatternBinding'],
  promises: ['PromiseAttributePattern', 'FulfilledAttributePattern', 'RejectedAttributePattern'],
  patterns: ['DotSeparatedAttributePattern', 'RefAttributePattern', 'EventAttributePattern',
    'ColonPrefixedBindAttributePattern', 'AtPrefixedTriggerAttributePattern'],
};
const profiles = { all: Object.keys(recipes), syntax: ['promises', 'patterns'], classes: ['switch', 'bindings'], identity: [] };
const digest = value => hash('sha256', value);
// Compare the whole physical path case-sensitively except for Windows drive-letter spelling.
const normalize = id => id.replaceAll('\\', '/').replace(/^[a-z]:\//, drive => drive.toUpperCase());
function requireProof(condition, reason) {
  if (!condition) throw new Error('RC.2 class closure refused: ' + reason);
}

function groupClasses(MagicString, code, id, names) {
  const { statements } = ts.createSourceFile(id, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const output = new MagicString(code);
  for (const name of names) {
    if (name === 'DefaultCase') continue;
    const i = statements.findIndex(node => ts.isClassDeclaration(node) && node.name?.text === name);
    requireProof(i >= 0, 'missing ' + name);
    const setup = statements[i + 1];
    let last = setup;
    let binding = name;
    let result = name;
    if (name === 'Case') {
      // DefaultCase inherits Case's bindable metadata. Keep both definitions and both adjacent
      // initializers in order even if only one class is imported. No effects cross other statements.
      last = statements[i + 3];
      requireProof(statements[i + 2].name?.text === 'DefaultCase' && setup.getText().includes('}, Case);')
        && last.getText().includes('}, DefaultCase);'), 'nonadjacent case initialization');
      binding = '$caseTypes';
      result = '{ Case, DefaultCase }';
    } else if (recipes.bindings.includes(name)) {
      requireProof(setup.getText().startsWith(name + '.mix = Ti('), 'mixer ' + name);
      if (name === 'AttributeBinding' || name === 'SpreadValueBinding') last = statements[i + 2]; // private cache
    } else {
      const temp = setup.getText().match(/^([\w$]+) = Symbol\.metadata;$/)?.[1];
      last = statements[i + 2];
      requireProof(temp && last.getText().startsWith(name + '[' + temp + '] = {'), 'metadata ' + name);
      output.prependLeft(setup.getStart(), 'const '); // these pinned temporaries have no other readers
    }
    output.prependLeft(statements[i].getStart(), `const ${binding} = /*@__PURE__*/ (() => {\n`);
    output.appendLeft(last.getEnd(), `\nreturn ${result};\n})();` + (name === 'Case'
      ? recipes.switch.map(key => `\nconst ${key} = /*@__PURE__*/ (() => $caseTypes.${key})();`).join('') : ''));
  }
  return { code: output.toString(), map: output.generateMap({ file: id, source: id, includeContent: true, hires: true }) };
}

export function classClosurePlugin({ base, profile, policy, evidence }) {
  requireProof(typeof profile === 'string', 'unknown profile');
  const groups = Object.hasOwn(profiles, profile) ? profiles[profile] : [profile];
  requireProof(groups.every(key => Object.hasOwn(recipes, key)), 'unknown profile');
  const alias = {};
  const targets = new Map();
  for (const [pkg, expected] of Object.entries(entries)) {
    const root = resolve(base, 'node_modules', pkg);
    const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
    const file = normalize(resolve(root, 'dist/esm/index.mjs'));
    requireProof(manifest.name === pkg && manifest.version === '2.0.0-rc.2' && manifest.module === 'dist/esm/index.mjs'
      && normalize(realpathSync(file)) === file && digest(readFileSync(file)) === expected, 'package ' + pkg);
    alias[pkg] = file;
    const names = groups.filter(group => (group === 'patterns' ? compiler : html) === pkg).flatMap(group => recipes[group]);
    if (names.length) {
      requireProof(digest(readFileSync(file + '.map')) === maps[pkg], 'map ' + pkg);
      targets.set(file, { pkg, names });
    }
  }
  // Use the installed compiler's declared dependency, not a hoisted bundler implementation detail.
  const MagicString = createRequire(resolve(base, 'node_modules/@aurelia-ls/aot/package.json'))('magic-string');
  const receipts = [];
  const verified = new Map();
  let started = false;
  function admit() {
    const proof = evidence();
    if (profile !== 'identity' && policy === 'package-jit-smoke' && proof == null) return; // independent package test
    const cfg = proof?.runtimeConfiguration;
    requireProof(policy === 'strict-reduced' && proof?.compilation.mode === 'strict'
      && proof.compilation.fallbackScope === 'none' && proof.compilation.preserved.length === 0
      && cfg.mode === 'require-replaceable' && cfg.occurrences.length && cfg.occurrences.every(o => o.disposition === 'replaced')
      && cfg.modules.length === 1 && cfg.modules[0].registrations.resources.kind === 'exact-leaves'
      && cfg.modules[0].registrations.renderers.kind === 'exact-leaves', 'mixed or open demand');
  }
  const plugin = {
    name: 'experiment:rc2-class-closures', enforce: 'pre', apply: 'build',
    configResolved({ mode, build }) {
      requireProof(mode === 'production' && !build.ssr && !build.watch && build.sourcemap === 'hidden', 'expected a one-shot hidden-map client');
    },
    buildStart() { requireProof(!started, 'reused session'); started = true; },
    transform(code, id) {
      const file = normalize(id);
      const name = Object.keys(alias).find(pkg => alias[pkg] === file);
      if (name) {
        requireProof(digest(code) === entries[name], 'transform digest ' + name);
        verified.set(file, entries[name]);
      }
      else requireProof(!/\/node_modules\/(?:aurelia|@aurelia\/[^/]+)\/dist\/(?:esm|cjs)\/index(?:\.dev)?\.[cm]js(?:[?#].*)?$/.test(file),
        'foreign framework entry ' + file);
      const target = targets.get(file);
      if (!target) return;
      admit();
      const { pkg, names } = target;
      requireProof(!receipts.some(r => r.pkg === pkg), 'duplicate ' + pkg);
      const result = groupClasses(MagicString, code, file, names);
      receipts.push({ pkg, id: file, before: entries[pkg], after: digest(result.code), originalMap: maps[pkg],
        map: digest(result.map.toString()), classes: names });
      return result;
    },
    generateBundle(_options, bundle) {
      admit();
      const chunks = Object.values(bundle).filter(item => item.type === 'chunk');
      requireProof(chunks.length === 1 && receipts.length === targets.size && receipts.every(r =>
        Object.entries(chunks[0].modules).some(([id, mod]) => normalize(id) === r.id && mod.renderedLength > 0)),
      'incomplete or split application');
    },
  };
  return { plugin, receipts, alias, verified };
}
