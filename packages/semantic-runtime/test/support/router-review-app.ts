import { cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const links = [
  '<a load="reports">link</a>',
  '<a load="route: reports">id</a>',
  '<a load="archive">archive</a>',
  '<au-viewport></au-viewport>',
].join('\n');

export const parameterLinks = [
  '<a load="items/42@main">item</a>',
  '<a href="items/42@main">address</a>',
  '<a load="items/42">plain</a>',
  '<au-viewport name="main"></au-viewport>',
].join('\n');

export const declarations = `import { route, RouterConfiguration } from '@aurelia/router';
import { Aurelia, StandardConfiguration, customAttribute, customElement } from '@aurelia/runtime-html';
import template from './app.html';
@customElement({name:'archive-route',template:'Archive'}) export class Archive {}
@customElement({name:'report-route',template:'Report'}) export class Report {}
@customElement({name:'item-route',template:'Item'}) export class Item {}
@route({routes:[
  {id:'reports',path:'archive',component:Archive},
  {id:'report-list',path:'reports',component:Report},
  {id:'item',path:'items/:id',component:Item}
]})
@customElement({name:'router-app', template}) export class App {}
new Aurelia().register(StandardConfiguration,RouterConfiguration).app({host:document.body, component:App}).start();
`;

export const renamed = declarations.replace("id:'reports'", "id:'records'");
export const chained = declarations
  .replace('@route(', "@customElement({name:'further-route',template:'Further'}) export class Further {}\n@route(")
  .replace('routes:[', "routes:[{id:'archive',path:'more',component:Further},");

export function routerReviewApp(resolution: 'declarations' | 'installed' = 'declarations') {
  // Imperative receiver proof requires a physical runtime, not a declaration alias.
  const root = mkdtempSync(resolution === 'installed'
    ? fileURLToPath(new URL('../../.tmp-router-review-', import.meta.url))
    : path.join(tmpdir(), 'router-review-'));
  const save = (file: string, value: string) => writeFileSync(path.join(root, file), value);
  const dependency = fileURLToPath(new URL('../../node_modules/@aurelia/', import.meta.url)).replaceAll('\\', '/');
  save('tsconfig.json', JSON.stringify({
    compilerOptions: {
      target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', types: [], strict: true, skipLibCheck: true,
      paths: resolution === 'installed' ? undefined : { '@aurelia/*': [dependency + '*/dist/types/index.d.ts'] },
    },
  }));
  save('typings.d.ts', "declare module '*.html' { const value:string; export default value; }");
  save('app.ts', declarations);
  save('app.html', links);
  return { root, save, dispose: () => rmSync(root, { recursive: true, force: true }) };
}

/** Give an isolated temporary app the real router entry and service identities
 * without overriding any advertised versions or using declaration aliases. */
export function linkedRouterReviewApp() {
  const app = routerReviewApp();
  const packages = path.join(app.root, 'node_modules/@aurelia');
  mkdirSync(packages, { recursive: true });
  for (const name of ['router', 'runtime-html', 'kernel']) {
    symlinkSync(realpathSync(path.resolve(import.meta.dirname, '../../node_modules/@aurelia', name)), path.join(packages, name), 'junction');
  }
  app.save('tsconfig.json', JSON.stringify({
    compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', types: [], strict: true, skipLibCheck: true },
  }));
  return app;
}

/** Only this private router is writable. Keep peer imports on the same
 * physical instances and never patch workspace or submodule declarations. */
export function copiedRouterReviewApp() {
  const app = routerReviewApp();
  const installed = realpathSync(path.resolve(import.meta.dirname, '../../node_modules/@aurelia/router'));
  const router = path.join(app.root, 'node_modules/@aurelia/router');
  mkdirSync(router, { recursive: true });
  for (const file of ['package.json', 'dist']) {
    cpSync(path.join(installed, file), path.join(router, file), { recursive: true });
  }
  const resolve = createRequire(path.join(installed, 'package.json')).resolve;
  for (const name of ['runtime-html', 'kernel', 'route-recognizer', 'metadata', 'runtime', 'platform', 'platform-browser']) {
    const specifier = '@aurelia/' + name;
    const base = resolve.paths(specifier)?.find(dir => existsSync(path.join(dir, specifier, 'package.json')));
    if (!base) throw new Error('Missing router peer ' + specifier);
    symlinkSync(realpathSync(path.join(base, specifier)), path.join(app.root, 'node_modules', specifier), 'junction');
  }
  app.save('tsconfig.json', JSON.stringify({
    compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', types: [], strict: true, skipLibCheck: true },
  }));
  return { ...app, router };
}
