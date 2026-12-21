// An app, not an oracle. Consumers supply the actual framework installation;
// the same locations can drive an editor, a saved-file query and a browser.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const profile = ['/account/profile'];
const members = ['/users/members'];
const branches = ['/north/dispatch', '/south/dispatch'];

export function navigationFixture({ language = 'ts', version = '2.0.0-rc.2', profile: frameworkProfile } = {}) {
  assert.ok(['ts', 'js'].includes(language));
  const local = version !== '2.0.0-rc.0'; // RC.0 doesn't export IContextRouter.
  const files = {};
  const cases = [];
  const json = data => JSON.stringify(data, null, 2) + '\n';
  const module = name => 'src/' + name + '.' + language;
  const html = name => 'src/' + name + '.html';
  files['package.json'] = json({ name: 'branch-portal', private: true, type: 'module', dependencies: {
    '@aurelia/kernel': version, '@aurelia/router': version, '@aurelia/runtime-html': version,
  } });
  files['tsconfig.json'] = json({ compilerOptions: {
    module: 'ESNext', moduleResolution: 'Bundler', target: 'ES2022', allowJs: language === 'js',
    strict: true, skipLibCheck: true, noEmit: true, types: [],
  }, include: ['src'] });
  if (frameworkProfile) files['aurelia.project.json'] = json({ version: 2, frameworkProfile });
  if (language === 'ts') files['src/html.d.ts'] = "declare module '*.html' { const text: string; export default text; }\n";
  files['index.html'] = `<!doctype html>
<html lang="en"><head><base href="/"><title>Branch portal</title></head>
<body><main id="app"></main><script type="module" src="/` + module('main') + '"></script></body></html>\n';
  files[module('main')] = `import { Aurelia, StandardConfiguration } from '@aurelia/runtime-html';
import { RouterConfiguration } from '@aurelia/router';
import { App } from './app';

const host = document.getElementById('app');
if (!host) throw new Error('Missing application host');
await new Aurelia().register(StandardConfiguration, RouterConfiguration).app({ host, component: App }).start();
`;

  const router = `import { resolve } from '@aurelia/kernel';
import { IRouter, IRouteContext, ` + (local ? 'IContextRouter, ' : '') + `route } from '@aurelia/router';
import { customElement } from '@aurelia/runtime-html';
`;
  const inject = `  router = resolve(IRouter);
  context = resolve(IRouteContext);
` + (local ? '  local = resolve(IContextRouter);\n' : '');
  const onlyLocal = code => local ? code : '';
  files[module('app')] = `import { route } from '@aurelia/router';
import { customElement } from '@aurelia/runtime-html';
import { Account } from './account';
import { Users } from './users';
import { North, South } from './branches';
import template from './app.html';

@customElement({ name: 'company-security', template: '<h2 data-page="CompanySecurity">Company security</h2>' })
export class CompanySecurity {}

@route({ routes: [
  { path: 'account', component: Account },
  { path: 'users', component: Users },
  { path: 'north', component: North },
  { path: 'south', component: South },
  { path: 'security', component: CompanySecurity },
] })
@customElement({ name: 'branch-portal', template })
export class App {}
`;
  files[html('app')] = `<h1 data-page="App">Branch portal</h1>
<nav><a id="root-security" load="security">Company policy</a></nav>
<au-viewport></au-viewport>
`;
  files[module('account')] = router + `import account from './account.html';
import profile from './profile.html';

@customElement({ name: 'account-security', template: '<h2 data-page="Security">Sign-in methods</h2>' })
export class Security {}

class Preferences {
  load(section` + (language === 'ts' ? ': string' : '') + `) { return section; }
}

@customElement({ name: 'account-profile', template: profile })
export class Profile {
` + inject + `  preferences = new Preferences();
  destination = '../security';

` + onlyLocal(`  signIn() { return this.local.load('security'); }
  sibling() { return this.local.load('../security'); }
  byId() { return this.local.load({ route: 'account-security' }); }
`) + `  policy() { return this.router.load('security'); }
  parent() { return this.router.load('../security', { context: this.context }); }
  choose() { return this.router.load(this.destination, { context: this.context }); }
  tab() { return this.preferences.load('security'); }
}

@route({ routes: [
  { path: 'profile', component: Profile },
  { id: 'account-security', path: 'security', component: Security },
] })
@customElement({ name: 'account-layout', template: account })
export class Account {
` + inject + onlyLocal(`  signIn() { return this.local.load('security'); }
  byType() { return this.local.load(Security); }
`) + `  parent() { return this.router.load('security', { context: this.context }); }
}
`;
  files[html('account')] = `<h2 data-page="Account">Account</h2>
<a id="layout-profile" load="profile">Profile</a>
<a id="layout-security" load="security">Sign-in methods</a>
` + onlyLocal(`<button id="layout-local" click.trigger="signIn()">Account security</button>
<button id="layout-component" click.trigger="byType()">Choose a sign-in method</button>
`) + `<button id="layout-override" click.trigger="parent()">Manage account access</button>
<au-viewport></au-viewport>
`;
  files[html('profile')] = `<h2 data-page="Profile">Profile</h2>
<a id="profile-bare" load="security">Check access</a>
<a id="profile-sibling" load="../security">Sign-in methods</a>
<a id="profile-id" load="route: account-security">My security</a>
<a id="profile-absolute" load="/security">Company policy</a>
` + onlyLocal(`<button id="profile-local" click.trigger="signIn()">Review sign-in</button>
<button id="profile-relative" click.trigger="sibling()">Update sign-in</button>
<button id="profile-object" click.trigger="byId()">Select sign-in method</button>
`) + `<button id="profile-root" click.trigger="policy()">View policy</button>
<button id="profile-override" click.trigger="parent()">Manage access</button>
<button id="profile-dynamic" click.trigger="choose()">Continue</button>
<button id="profile-tab" click.trigger="tab()">Load preference</button>
`;
  files[module('users')] = router + `import users from './users.html';
import members from './members.html';

@customElement({ name: 'user-members', template: members })
export class Members {
` + inject + onlyLocal(`  admins() { return this.local.load('admins'); }
`) + `  unknown() { return this.router.load('/missing'); }
}

@customElement({ name: 'user-admins', template: '<h2 data-page="Admins">Administrators</h2>' })
export class Admins {}

@route({ routes: [
  { path: 'members', component: Members },
  { id: 'admins', path: 'admins', component: Admins },
] })
@customElement({ name: 'user-layout', template: users })
export class Users {}
`;
  files[html('users')] = `<h2 data-page="Users">Users</h2>
<a id="layout-admins" load="admins">Administrators</a>
<au-viewport></au-viewport>
`;
  files[html('members')] = `<h2 data-page="Members">Members</h2>
<a id="members-bare" load="admins">Review admins</a>
<a id="members-dot" load="./admins">Local admins</a>
<a id="members-parent" load="../admins">Other admins</a>
<a id="members-id" load="route: admins">Admin directory</a>
` + onlyLocal(`<button id="members-local" click.trigger="admins()">Show administrators</button>
`) + `<button id="members-missing" click.trigger="unknown()">Missing page</button>
`;
  files[module('branches')] = router + `import template from './dispatch.html';

@customElement({ name: 'dispatch-page', template })
export class Dispatch {
` + inject + onlyLocal(`  review() { return this.local.load('../reports'); }
`) + `}

@customElement({ name: 'north-reports', template: '<h2 data-page="NorthReports">North reports</h2>' })
export class NorthReports {}
@customElement({ name: 'south-reports', template: '<h2 data-page="SouthReports">South reports</h2>' })
export class SouthReports {}

@route({ routes: [
  { path: 'dispatch', component: Dispatch },
  { path: 'reports', component: NorthReports },
] })
@customElement({ name: 'north-layout', template: '<h2 data-page="North">North</h2><au-viewport></au-viewport>' })
export class North {}

@route({ routes: [
  { path: 'dispatch', component: Dispatch },
  { path: 'reports', component: SouthReports },
] })
@customElement({ name: 'south-layout', template: '<h2 data-page="South">South</h2><au-viewport></au-viewport>' })
export class South {}
`;
  files[html('dispatch')] = `<h2 data-page="Dispatch">Dispatch</h2>
<a id="dispatch-link"
   load="../reports">Branch reports</a>
` + onlyLocal(`<button id="dispatch-call" click.trigger="review()">Review deliveries</button>
`);

  function add(id, file, start, token, visits, kind) {
    const end = start + token.length;
    const prefix = files[file].slice(0, start + 1).split('\n');
    const position = { line: prefix.length - 1, character: prefix.at(-1).length };
    cases.push({ id, file, token, start, end, position, visits: [...visits], selector: '#' + id, kind });
  }
  for (const [view, script, owner, visits] of [
    ['app', 'app', 'App', profile], ['account', 'account', 'Account', profile],
    ['profile', 'account', 'Profile', profile], ['users', 'users', 'Users', members],
    ['members', 'users', 'Members', members], ['dispatch', 'branches', 'Dispatch', branches],
  ]) {
    const source = files[html(view)];
    for (const match of source.matchAll(/id="([^"]+)"\s+load="(?:route: )?([^"]+)"/g)) {
      add(match[1], html(view), match.index + match[0].lastIndexOf(match[2]), match[2], visits, 'link');
    }
    const file = module(script);
    const code = files[file];
    const start = code.indexOf('export class ' + owner + ' {');
    assert.ok(start >= 0);
    for (const [, id, method] of source.matchAll(/id="([^"]+)" click.trigger="(\w+)\(\)"/g)) {
      const body = code.indexOf(method + '() { return ', start);
      assert.ok(body >= start && body < code.indexOf('\n}', start), method);
      const call = code.slice(body, code.indexOf(';', body));
      const token = call.match(/\.load\((?:\{ route: )?'?([^',}) ]+)/)[1];
      const selected = token.replace(/^this\./, '');
      add(id, file, body + call.lastIndexOf(selected), selected, visits, id === 'profile-tab' ? 'negative' : 'call');
    }
  }

  const base = realpathSync.native(tmpdir());
  assert.notEqual(base, path.parse(base).root);
  const root = mkdtempSync(path.join(base, 'branch-portal-'));
  const dispose = () => rmSync(root, { force: true, recursive: true });
  try {
    mkdirSync(path.join(root, 'src'));
    for (const [file, contents] of Object.entries(files)) writeFileSync(path.join(root, file), contents, { flag: 'wx' });
    return { root, dispose, files, cases };
  } catch (error) { dispose(); throw error; }
}
