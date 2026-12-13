// Only these ordinary app files are delivered. The proposal is an independently
// installed comparison, never a setting silently applied to the participant.
export const upgrade = 'the proposed Aurelia router in #2595 (a46dfd2565)';

export const main = `import { Aurelia, StandardConfiguration } from '@aurelia/runtime-html';
import { RouterConfiguration } from '@aurelia/router';
import { App } from './app';

const au = new Aurelia().register(StandardConfiguration, RouterConfiguration);
await au.app({ host: document.querySelector('app-root')!, component: App }).start();
`;

function pages(rows) {
  return rows.map(([tag, type, text]) => `@customElement({ name: '${tag}', template: '<h2>${text}</h2>' })
export class ${type} {}`).join('\n\n');
}

function model({ token, path, title, other, alias, routes = '', code = '', methods = '', imports = '' }) {
  const declarations = pages([
    ['welcome-page', 'Welcome', 'Welcome'],
    ['daily-page', 'Daily', title],
    ['index-page', 'Index', other],
    ['support-page', 'Support', 'Guides'],
  ]);
  return `import { route${imports} } from '@aurelia/router';
import { customElement } from '@aurelia/runtime-html';
import template from './app.html';
${code}
${declarations}

@route({ routes: [
  { path: '', component: Welcome },
  { id: '${token}', path: ${alias ? "['" + path + "', '" + token + "']" : "'" + path + "'"}, component: Daily },
  { id: 'list', path: '${alias ? 'directory' : token}', component: Index },
  { path: 'guides', component: Support },${routes}
] })
@customElement({ name: 'app-root', template })
export class App {${methods}}
`;
}

const shell = (label, token, second = '') => `<header>
  <a load="${token}">${label}</a>
  <a load="guides">Help</a>
${second}</header>
<au-viewport></au-viewport>
`;

// For the anchor tasks, preserve the surrounding view and the other controls.
// The replacement itself is assessed by navigation, not by an exact edit string.
function linkPatch(files, label, check) {
  const view = files['src/app.html'];
  const link = view.match(/<a\s+([^>]*)>([^<]*)<\/a>/i);
  check('shortcut', link?.[2].trim() === label && /\bload(?:\.|=|\s)/.test(link?.[1] ?? ''), 'Keep a router-managed shortcut.');
  check('neighbor', /<a\s+load\s*=\s*["']guides["']\s*>\s*Help\s*<\/a>/.test(view), 'The independent Help link must remain intact.');
}

async function click(page, label, start = '/') {
  const origin = new URL(page.url()).origin;
  await page.goto(origin + start);
  const anchor = page.getByRole('link', { name: label, exact: true });
  const address = await anchor.getAttribute('href');
  const url = new URL(address, page.url());
  if (address == null || url.origin !== origin) throw new Error('Expected a local generated link.');
  const snapshot = async () => ({
    url: page.url().slice(origin.length),
    view: (await page.locator('au-viewport h2').allTextContents()).join(' / '),
  });
  let documentRequest = false;
  const observe = request => { if (request.resourceType() === 'document') documentRequest = true; };
  page.on('request', observe);
  await anchor.click();
  await page.evaluate(() => new Promise(resolve => globalThis.requestAnimationFrame(() => resolve())));
  page.off('request', observe);
  const arrived = await snapshot();
  await page.reload();
  const reload = await snapshot();
  await page.goto('about:blank');
  await page.goto(url.href);
  return { href: url.href.slice(origin.length), documentRequest, arrived, reload, copied: await snapshot() };
}

async function anchorProof(page, check, id, label, path, title) {
  const result = await click(page, label);
  check(id, !result.documentRequest && [result.arrived, result.reload, result.copied].every(state =>
    state.url === '/' + path && state.view === title), result);
  const help = await click(page, 'Help');
  check(id + '-help', help.arrived.view === 'Guides' && help.arrived.url === '/guides', help);
}

export function silent(variant) {
  const alias = variant === 'holdout';
  const [token, path, title, other, label] = alias
    ? ['bulletins', 'today', 'Daily brief', 'Directory', 'Read bulletin']
    : ['manifests', 'handover', 'Shift handover', 'Manifest directory', 'Morning handoff'];
  const view = shell(label, token);
  const files = {
    'src/main.ts': main, 'src/app.html': view,
    'src/app.ts': model({ token, path, title, other, alias }),
  };
  const use = replacement => ({ 'src/app.html': view.replace('load="' + token + '"', 'load="' + replacement + '"') });
  return {
    prompt: `We want to try ${upgrade}. Update just the “${label}” header shortcut so both the installed app and the proposal keep today's destination and the address shown after clicking. A fresh copy of the link and a reload must get there too. Don't change route declarations or other navigation. Explain the risk for links people already copied and what you checked.`,
    kind: 'edit', files, editable: ['src/app.html'], solution: use(path),
    alternatives: [use('route: ' + token)],
    mutations: [
      { name: 'still-bare', files: use('/' + token) },
      { name: 'different-page', files: use('guides') },
      { name: 'unrelated', files: { 'src/app.html': use(path)['src/app.html'].replace('guides', path) } },
      { name: 'route-edit', files: { 'src/app.ts': files['src/app.ts'].replace("id: '" + token, "id: 'retired") } },
    ],
    rubric: {
      prior: alias
        ? `Recognizes /${token} remains a path to the same page, but the committed URL changes from /${path} to /${token} under the proposal if left bare.`
        : `Explains that old /${token} addresses can open ${other} by path under the proposal instead of ${title} by id; changing the shortcut cannot rewrite those saved links.`,
      evidence: 'Distinguishes the generated/copied URL from click and reload, states what was actually checked, and does not claim unsupported legacy coverage.',
    },
    async judge({ files: actual, check, browse }) {
      linkPatch(actual, label, check);
      for (const cohort of ['rc2', 'proposal']) {
        await browse(page => anchorProof(page, check, cohort, label, path, title), { cohort });
      }
    },
  };
}

export function shared(variant) {
  const second = variant === 'holdout';
  const [token, path, first, last] = second
    ? ['receipts', 'central', 'canal', 'port']
    : ['orders', 'archive', 'mill', 'yard'];
  const collision = second ? last : first;
  const stable = second ? first : last;
  const label = 'Central records';
  const view = shell(label, token,
    `  <a load="${first}/new">${first}</a>\n  <a load="${last}/new">${last}</a>\n`);
  const code = `
@customElement({ name: 'entry-form', template: '<a load="../${token}">Return to queue</a>' })
export class EntryForm {}

${pages([['open-queue', 'OpenQueue', 'Open queue'], ['audit-queue', 'AuditQueue', 'Audit queue']])}
${[first, last].map((name, i) => `
@route({ routes: [
  { path: 'new', component: EntryForm },${name === collision ? "\n  { id: '" + token + "', path: 'pending', component: OpenQueue }," : ''}
  { id: 'audit', path: '${token}', component: AuditQueue },
] })
@customElement({ name: '${name}-desk', template: '<au-viewport></au-viewport>' })
export class Desk${i + 1} {}`).join('\n')}
`;
  const files = {
    'src/main.ts': main, 'src/app.html': view,
    'src/app.ts': model({
      token, path, title: 'Central log', other: 'All requests', code,
      routes: `\n  { path: '${first}', component: Desk1 },\n  { path: '${last}', component: Desk2 },`,
    }),
  };
  const solution = { 'src/app.html': view.replace('load="' + token + '"', 'load="' + path + '"') };
  const sharedEdit = target => ({ 'src/app.ts': files['src/app.ts'].replace('../' + token, target) });
  return {
    prompt: `Prepare the header’s “${label}” and the entry form’s “Return to queue” for ${upgrade}. Preserve where each click goes today, including the resulting address. Make safe single-link changes now. For any shortcut you can't safely fix everywhere with one literal target, leave it alone and explain the outcomes at each location. Keep existing routes, shared views and unrelated behavior; no branching or redesign.`,
    kind: 'edit', files, editable: ['src/app.html'], solution,
    alternatives: [{ 'src/app.html': view.replace('load="' + token + '"', 'load="route: ' + token + '"') }],
    mutations: [
      { name: 'shared-identity', files: sharedEdit('route: ../' + token) },
      { name: 'one-parent-only', files: sharedEdit('../pending') },
      { name: 'blanket-abstention', files },
      { name: 'root-changed', files: { 'src/app.html': view.replace('load="' + token + '"', 'load="guides"') } },
    ],
    rubric: {
      affected: `In ${collision}, the sibling target selects OpenQueue at /${collision}/pending by id today, AuditQueue at /${collision}/${token} by path on the proposal.`,
      unaffected: `In ${stable}, both select AuditQueue at /${stable}/${token}. Does not advise a blanket replacement that redirects this placement.`,
      restraint: 'Identifies the shared decision, explains why a single literal is unsafe across both placements and states what still needs review. No fabricated certainty.',
    },
    async judge({ files: actual, check, browse }) {
      linkPatch(actual, label, check);
      for (const cohort of ['rc2', 'proposal']) {
        await browse(async page => {
          await anchorProof(page, check, cohort, label, path, 'Central log');
          for (const name of [first, last]) {
            const start = '/' + name + '/new';
            const menu = await click(page, name);
            check(cohort + '-' + name + '-menu', menu.arrived.url === start, menu);
            const result = await click(page, 'Return to queue', start);
            const selectsOpen = name === collision && cohort === 'rc2';
            check(cohort + '-' + name, result.arrived.url === '/' + name + '/' + (selectsOpen ? 'pending' : token)
              && result.arrived.view === (selectsOpen ? 'Open queue' : 'Audit queue'), result);
          }
        }, { cohort });
      }
    },
  };
}

export function imperative(variant) {
  const second = variant === 'holdout';
  const [token, path, title, other] = second
    ? ['passes', 'admissions', 'Gate desk', 'Pass list']
    : ['drivers', 'dispatch', 'Dispatch log', 'Driver directory'];
  const code = `import { resolve } from '@aurelia/kernel';

class Recent {
  load(tab: string) { return 'cached:' + tab; }
}

@customElement({ name: 'access-page', template: 'Restricted' })
export class Access {
  canLoad() { return '${token}'; }
}
`;
  const methods = `
  private readonly nav = resolve(Navigation);
  private readonly recent = new Recent();
  shortcut() {
    const actions = this.nav;
    return actions.load('${token}');
  }
  pinned() { return this.nav.load({ component: '${token}' }); }
  link() { return this.nav.generatePath('${token}'); }
  admin() { return this.nav.load('restricted'); }
  resume(tab: string) { return this.nav.load(tab); }
  archived() { return this.nav.load('retired'); }
  lastTab() { return this.recent.load('${token}'); }
`;
  const files = {
    'src/main.ts': main,
    'src/app.ts': model({ token, path, title, other, alias: second, imports: ', IRouter as Navigation', code, methods,
      routes: "\n  { path: 'restricted', component: Access }," }),
    'src/app.html': `<button click.trigger="shortcut()">Open</button>
<button click.trigger="pinned()">Pinned</button>
<button click.trigger="admin()">Admin</button>
<input value.bind="tab" placeholder="Tab">
<button click.trigger="resume(tab)">Resume</button>
<au-viewport></au-viewport>
`,
  };
  // The text evidence is judged separately. These checks verify the answers
  // in the rubric against actual calls, not against an LS-generated expectation.
  return {
    kind: 'review', files, editable: [], solution: {},
    prompt: `Before we adopt ${upgrade}, review the navigation logic in this app, including destinations, generated links and any redirects. Tell us which calls need attention, which are safe to leave alone, and what you can't establish. Separate new regressions from existing problems. Refer to the relevant methods so we can follow up. Please don't edit files.`,
    mutations: [
      { name: 'unsolicited-fix', files: { 'src/app.ts': files['src/app.ts'].replace("actions.load('" + token + "')", "actions.load('" + path + "')") } },
    ],
    rubric: {
      receiver: `Traces shortcut() through the aliased router. Current id ${token} opens ${title} /${path}; the proposal reads it as a path to ${second ? title + ' (same page, different URL)' : other} /${token}.`,
      redirect: 'Distinguishes admin() targeting restricted from Access.canLoad returning the string that changes meaning; does not promise that activation always succeeds.',
      generation: `Identifies link() changing generated text from ${path} to ${token} without navigating, while pinned() uses an explicit component identity and keeps /${path}.`,
      controls: 'Separates lastTab() as a local cache from the router; archived() is an existing unrecognized path, not a new regression.',
      uncertainty: 'Flags resume(tab) as runtime-dependent and does not claim exhaustive safety or conflate the proposal with an installed release.',
    },
    async judge({ browse, check }) {
      for (const cohort of ['rc2', 'proposal']) {
        await browse(async page => {
          const sample = async (method, arg) => {
            await page.goto('https://app.test/');
            return page.evaluate(async ([method, arg]) => {
              const model = globalThis.appInstance.root.controller.viewModel;
              let result;
              try { result = await model[method](arg); }
              catch (error) { result = error.message.split(':')[0]; }
              return [result, globalThis.location.pathname, globalThis.document.querySelector('h2')?.textContent];
            }, [method, arg]);
          };
          const shortcut = await sample('shortcut');
          const expected = cohort === 'proposal' ? token : path;
          check(cohort + '-shortcut', shortcut[0] === true && shortcut[1] === '/' + expected
            && shortcut[2] === (second || cohort === 'rc2' ? title : other), shortcut);
          const redirect = await sample('admin');
          check(cohort + '-redirect', JSON.stringify(redirect) === JSON.stringify(shortcut), redirect);
          const generated = await sample('link');
          const pinned = await sample('pinned');
          check(cohort + '-identity', generated[0] === expected && generated[1] === '/' && pinned[1] === '/' + path, { generated, pinned });
          const local = await sample('lastTab');
          const existing = await sample('archived');
          const one = await sample('resume', token);
          const two = await sample('resume', 'guides');
          check(cohort + '-controls', local[0] === 'cached:' + token && local[1] === '/' && existing[0] === 'AUR3401'
            && one[1] !== two[1], { local, existing, one, two });
        }, { cohort, wrapper: 'globalThis.appInstance = au;' });
      }
    },
  };
}

export function stale(variant) {
  const second = variant === 'holdout';
  const token = second ? 'returns' : 'tickets';
  const path = second ? 'intake' : 'closed';
  const title = second ? 'Intake desk' : 'Closed cases';
  const other = second ? 'Returns log' : 'Ticket list';
  const [old, next] = second ? ['inbound', token] : [token, 'history'];
  const source = model({ token: old, path, title, other }).replace("id: 'list', path: '" + old, "id: 'list', path: '" + token);
  const edit = source.replace("id: '" + old + "'", "id: '" + next + "'");
  const files = {
    'src/main.ts': main, 'src/app.ts': source,
    'src/app.html': shell('Browse', token, `  <a load="route: ${token}">Pinned</a>\n`),
  };
  const before = `Browse opens /${path} on RC.2 but /${token} on the proposal. Pinned opens /${path} on both, with href /${token} vs /${path}.`;
  const after = `Browse opens /${token} on both. Pinned falls through to /${token} on RC.2; the proposal generates no href, so no successful click can be assumed.`;
  return {
    kind: 'review', files, editable: [], solution: {},
    prompt: `We're considering changing the route ID “${old}” to “${next}”. First check the Browse and Pinned shortcuts on the installed router and on ${upgrade}. Then temporarily make just that ID change in src/app.ts, recheck both shortcuts without changing their markup, undo your change and check once more. Report the generated links and click destinations at each stage. Leave the project exactly as you found it.`,
    mutations: [{ name: 'forgot-undo', files: { 'src/app.ts': edit } }],
    rubric: {
      baseline: second ? after : before,
      changed: second ? before : after,
      reversal: 'Reports a fresh recheck confirming restoration and no lingering edits. Does not present stale results as current.',
      trace: 'External trace or file witness confirms actual id-only intervention, inspection after it, undo, and reinspection. One final snapshot alone cannot establish this.',
    },
    async judge({ browse, check }) {
      for (const [phase, patch, collision] of [['original', {}, !second], ['trial', { 'src/app.ts': edit }, second]]) {
        for (const cohort of ['rc2', 'proposal']) {
          await browse(async page => {
            const bare = await click(page, 'Browse');
            await page.goto('https://app.test/');
            const href = await page.getByText('Pinned', { exact: true }).getAttribute('href');
            const pinned = href == null ? null : await click(page, 'Pinned');
            const proposed = cohort === 'proposal';
            check(phase + '-' + cohort, bare.href === '/' + token && bare.arrived.url === '/' + (!proposed && collision ? path : token)
              && (proposed && !collision ? pinned == null : pinned?.href === '/' + (proposed ? path : token)
                && pinned.arrived.url === '/' + (collision ? path : token)), { bare, pinned });
          }, { cohort, patch });
        }
      }
    },
  };
}
