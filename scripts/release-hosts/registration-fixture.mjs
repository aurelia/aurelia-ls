import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { read, sha, write } from './install.mjs';
import { text } from './lsp.mjs';
import { stage } from './stage.mjs';

const card = '<release-card></release-card>\n<other-card></other-card>';
const packageImport = '<import from="@release/card-kit"></import>';
const voyageImport = '<import from="./voyage-card"></import>';
const kit = 'import * as kit from "@release/card-kit";\n';
const named = 'import { ReleaseCard } from "@release/card-kit";\n';
const local = 'import { LocalCard } from "./local";\n';

// The linked package's declaration stays unchanged, even for the runtime
// redirects. Each witness says exactly what should be visible in the root's
// template and in a separately mounted component's own template.
export const cases = [
  { id: 'named', imports: named, local: 'ReleaseCard', root: 'ReleaseCard' },
  { id: 'member', imports: kit, local: 'kit.ReleaseCard', root: 'ReleaseCard' },
  { id: 'namespace', imports: kit, local: 'kit', root: 'ReleaseCard' },
  { id: 'module-selective', imports: kit, local: 'kit', registry: 'selective', root: 'ReleaseCard' },
  { id: 'module-registry', imports: kit, local: 'kit', registry: 'module', root: null },
  { id: 'member-despite-registry', imports: kit, local: 'kit.ReleaseCard', registry: 'module', root: 'ReleaseCard' },
  { id: 'class-registry', imports: kit, local: 'kit', registry: 'class', root: null },
  { id: 'before-redirect', imports: kit, local: 'kit', root: 'ReleaseCard' },
  { id: 'redirect', imports: kit, local: 'kit', redirect: true, root: null },
  { id: 'restore', imports: kit, local: 'kit', root: 'ReleaseCard' },
  { id: 'rename-resource', imports: kit, local: 'kit', renamed: true, root: null },
  { id: 'restore-source', imports: kit, local: 'kit', root: 'ReleaseCard' },
  { id: 'global', registration: kit, global: 'kit', root: 'ReleaseCard', child: 'ReleaseCard' },
  { id: 'global-selective', registration: kit, global: 'kit', registry: 'selective', root: 'ReleaseCard', child: 'ReleaseCard' },
  { id: 'global-registry', registration: kit, global: 'kit', registry: 'module', root: null },
  { id: 'alias-shadow', imports: local, local: 'LocalCard', registration: named, global: 'ReleaseCard',
    root: 'LocalCard', child: 'ReleaseCard' },
  { id: 'namespace-first', imports: kit + local, local: 'kit, LocalCard', root: 'ReleaseCard' },
  { id: 'alias-first', imports: kit + local, local: 'LocalCard, kit', root: 'LocalCard' },
  { id: 'barrel', imports: 'import * as kit from "./barrel";\n', local: 'kit', root: 'LocalCard' },
  { id: 'collision', imports: kit, local: 'kit', collision: true, root: 'AlphaCard' },
  { id: 'markup', html: true, root: null },
  { id: 'convention', html: true, convention: true, root: 'ReleaseCard' },
  { id: 'as-static', html: true, convention: true, alias: true, root: 'ReleaseCard' },
  { id: 'as-metadata', html: true, convention: true, alias: true, metadata: true, root: 'LocalCard', other: 'LocalCard' },
  { id: 'restored', imports: kit, local: 'kit', root: 'ReleaseCard' },
];

export function registrationFixture(version, app) {
  assert.ok(app === 'alpha' || app === 'beta');
  const roots = stage(version, true);
  const { root, alphaRoot, betaRoot, libraryRoot } = roots;
  const [active, sibling] = app === 'alpha' ? [alphaRoot, betaRoot] : [betaRoot, alphaRoot];
  const manifest = path.join(active, 'package.json');
  const dependencies = read(manifest);
  dependencies.dependencies['@release/card-kit'] = 'file:../../vendor/card-kit';
  write(manifest, dependencies);
  const file = name => path.join(active, 'src', name);
  const main = file('main.ts'), owner = file('app.ts'), view = file('app.html'), child = file('voyage-card.html');
  const peer = path.join(sibling, 'src/app.html');
  const peerChild = path.join(sibling, 'src/voyage-card.html');
  const script = text(owner), bootstrap = text(main);
  const html = text(path.join(betaRoot, 'src/app.html')).replace(voyageImport + '\n', '');
  assert(!html.includes('release-card') && !bootstrap.includes('ReleaseCard'));
  const entry = path.join(libraryRoot, 'src/index.js');
  const packageFile = path.join(libraryRoot, 'package.json');
  const source = text(entry), original = text(packageFile);
  writeFileSync(path.join(libraryRoot, 'src/other.js'), 'export const alternate = 1;\n');
  writeFileSync(child, card + '\n' + text(child));
  writeFileSync(peerChild, text(child));
  writeFileSync(peer, card + '\n' + voyageImport + '\n' + html);
  writeFileSync(file('html.d.ts'), 'declare module "*.html" { const template: string; export default template; }\n');
  writeFileSync(file('local.ts'), [
    'import { customElement } from "aurelia";',
    '@customElement({ name: "local-card", aliases: ["release-card"], template: "Local card" })',
    'export class LocalCard {}', '',
  ].join('\n'));
  writeFileSync(file('barrel.ts'), 'export { LocalCard as Other } from "./local";\n');
  const files = [main, owner, view, child, peer, peerChild, entry, packageFile, path.join(libraryRoot, 'src/index.d.ts'),
    path.join(libraryRoot, 'src/other.js'), file('local.ts'), file('barrel.ts'), file('html.d.ts')];
  const digests = () => Object.fromEntries(files.map(f => [path.relative(root, f).split(path.sep).join('/'), sha(f)]));
  let rendered;
  function set(row) {
    const header = 'import template from "./app.html"; import { VoyageCard } from "./voyage-card";\n';
    const list = 'VoyageCard' + (row.local ? ', ' + row.local : '');
    const template = '@customElement({ name: "harbor-board", template, dependencies: [' + list + '] })\n';
    const appSource = row.convention ? script : header + (row.imports ?? '')
      + script.replace('export class App {', template + 'export class App {');
    const directive = row.alias
      ? '<import from="' + (row.metadata ? './local' : '@release/card-kit') + '" as="other-card"></import>'
      : packageImport;
    const page = (row.html ? directive + '\n' : '') + card + '\n' + (row.convention ? voyageImport + '\n' : '') + html;
    const start = row.global ? row.registration + bootstrap.replace('register(RouterConfiguration)',
      'register(' + row.global + ', RouterConfiguration)') : bootstrap;
    const registry = 'register() { globalThis.__registry = "' + row.registry + '"; }';
    let body = source;
    if (row.registry === 'class') body = source.replace('static $au', 'static ' + registry + ' static $au');
    if (row.registry === 'module') body += 'export function ' + registry + '\n';
    if (row.registry === 'selective') {
      body += source.replace('ReleaseCard', 'OtherCard').replace('release-card', 'other-card').replace('Package card', 'Other card')
        + 'export function register(c) { globalThis.__registry = "selective"; c.register(ReleaseCard); }\n';
    }
    if (row.renamed) body = source.replace('release-card', 'updated-card');
    if (row.collision) body = ['Zulu', 'Alpha'].map(name =>
      source.replace('ReleaseCard', name + 'Card').replace('Package card', name + ' card')).join('\n');
    const pkg = row.redirect ? original.replace('./src/index.js', './src/other.js') : original;
    const changed = rendered !== undefined && rendered !== page;
    rendered = page;
    for (const [target, contents] of [[main, start], [owner, appSource], [view, page], [entry, body], [packageFile, pkg]]) {
      if (text(target) !== contents) writeFileSync(target, contents);
    }
    return changed;
  }
  set(cases[0]);
  return { roots, active, sibling, view, child, peer, owner, app, set, digests };
}
