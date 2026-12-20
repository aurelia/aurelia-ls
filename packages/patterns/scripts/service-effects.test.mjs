// Execute the trusted, checked-in catalog sources. The only installation read
// is the prepared framework checkout or an explicitly supplied test fixture.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import { getAureliaPatternExample } from '../out/index.js';

const root = path.resolve(process.env.AURELIA_FRAMEWORK_ROOT ?? path.join(import.meta.dirname, '../../../aurelia'));
const framework = createRequire(path.join(root, 'package.json'));
const { DI, Registration, PLATFORM } = framework('aurelia');
const { IPlatform, StandardConfiguration } = framework('@aurelia/runtime-html');
const { IFetchFn, IHttpClient } = framework('@aurelia/fetch-client');

function example(id) {
  const sources = getAureliaPatternExample(id).source.files;
  const modules = new Map();
  function load(specifier) {
    if (!specifier.startsWith('./')) return framework(specifier);
    if (modules.has(specifier)) return modules.get(specifier);
    const file = sources.find(item => './' + item.path === specifier + '.ts');
    assert.ok(file, id + ' is missing ' + specifier);
    const { outputText } = ts.transpileModule(file.contents, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
    });
    const exports = {};
    modules.set(specifier, exports);
    compileFunction(outputText, ['exports', 'require'], { filename: file.path })(exports, load);
    return exports;
  }
  return load;
}

function app(t) {
  const container = DI.createContainer().register(Registration.instance(IPlatform, PLATFORM));
  t.after(() => container.dispose());
  return container;
}

test('revisiting a component reuses data, not a consumed body or mutable view state', async t => {
  let now = 100;
  t.mock.method(Date, 'now', () => now);
  const load = example('service.fetch-cache-policy');
  const { CachedProjects } = load('./cached-projects');
  const { ICachedProjectsService } = load('./cached-projects-service');
  const requests = [];
  let fail = false;
  function site() {
    const container = app(t).register(Registration.instance(IFetchFn, async request => {
      requests.push(new URL(request.url).searchParams.get('state'));
      if (fail) return new Response(null, { status: 503 });
      return Response.json([{ id: 'release', name: 'Release ' + requests.length, updatedAt: '2026-01-01' }]);
    }));
    container.get(IHttpClient).configure(config => config.withBaseUrl('https://patterns.test'));
    return container;
  }
  const firstSite = site();
  const first = firstSite.invoke(CachedProjects);
  const second = firstSite.invoke(CachedProjects);
  function check(vm, name) {
    assert.equal(vm.errorMessage, '');
    assert.equal(vm.isLoading, false);
    assert.equal(vm.projects[0]?.name, name);
  }
  await Promise.all([first.binding(), second.binding()]);
  check(first, 'Release 1');
  first.projects[0].name = 'Draft';
  check(second, 'Release 1');
  const again = firstSite.invoke(CachedProjects);
  await again.binding();
  check(again, 'Release 1');
  const service = firstSite.get(ICachedProjectsService);
  assert.equal((await service.listProjects('archived'))[0].name, 'Release 2');
  assert.equal((await service.listProjects())[0].name, 'Release 1');
  assert.deepEqual(requests, ['active', 'archived']);
  const other = site().invoke(CachedProjects);
  await other.binding();
  check(other, 'Release 3');

  now += 60_000;
  fail = true;
  await first.binding();
  assert.match(first.errorMessage, /503/);
  assert.equal(first.isLoading, false);
  fail = false;
  await first.binding();
  check(first, 'Release 5');
  assert.equal(requests.length, 5);
});

test('obsolete search, shortening and detach cannot publish, even during JSON consumption', async t => {
  const { CancellableProjectSearch } = example('service.fetch-cancellation')('./cancellable-project-search');
  const calls = [];
  const page = app(t).register(Registration.instance(IHttpClient, {
    get(_url, { signal }) {
      const result = Promise.withResolvers();
      calls.push({ signal, ...result });
      return result.promise;
    }
  })).invoke(CancellableProjectSearch);
  const old = page.search('old');
  const body = Promise.withResolvers();
  const parsing = Promise.withResolvers();
  calls[0].resolve({ ok: true, json() { parsing.resolve(); return body.promise; } });
  await parsing.promise;
  const newer = page.search('new');
  assert.ok(calls[0].signal.aborted);
  calls[1].resolve(Response.json([{ name: 'new' }]));
  await newer;
  body.resolve([{ name: 'old' }]);
  await old;
  assert.equal(page.results[0].name, 'new');
  const failure = page.search('fail');
  const latest = page.search('latest');
  calls[2].reject(new Error('late'));
  await failure;
  assert.equal(page.errorMessage, '');
  assert.equal(page.isLoading, true);
  await page.search(' x ');
  assert.ok(calls[3].signal.aborted);
  calls[3].resolve(Response.json([{ name: 'late' }]));
  await latest;
  assert.deepEqual(page.results, []);
  const gone = page.search('leaving');
  page.detaching();
  assert.equal(page.isLoading, false);
  assert.ok(calls[4].signal.aborted);
  calls[4].reject(new DOMException('Aborted', 'AbortError'));
  await gone;
  assert.equal(page.errorMessage, '');
  const active = page.search('active');
  calls[5].resolve(new Response(null, { status: 503 }));
  await active;
  assert.ok(page.errorMessage);
  await page.search('');
  assert.equal(page.errorMessage, '');
});

test('server collection ignores an older page that finishes last', async t => {
  const load = example('collection.server-query');
  const { UserSearchPage } = load('./user-search-page');
  const { IUserSearchService } = load('./user-search-service');
  const { IRouteContext, IRouter, ICurrentRoute } = framework('@aurelia/router');
  const calls = [];
  const page = app(t).register(
    Registration.instance(IRouteContext, { getRouteParameters: () => ({}) }),
    Registration.instance(IRouter, {}), Registration.instance(ICurrentRoute, {}),
    Registration.instance(IUserSearchService, {
      search(_query, signal) {
        const result = Promise.withResolvers();
        calls.push({ signal, ...result });
        return result.promise;
      }
    })
  ).invoke(UserSearchPage);
  const first = page.loading();
  const second = page.loading();
  assert.ok(calls[0].signal.aborted);
  calls[1].resolve({ rows: ['new'], total: 1 });
  await second;
  calls[0].resolve({ rows: ['old'], total: 2 });
  await first;
  assert.deepEqual(page.rows, ['new']);
  assert.equal(page.total, 1);
  assert.equal(page.isLoading, false);
});

for (const [id, file, component, submit, pending] of [
  ['form.validation-submit', './signup-form', 'SignupForm', 'submit', 'isSubmitting'],
  ['form.server-validation-errors', './profile-form', 'ProfileForm', 'save', 'isSaving']
]) {
  test(id + ': claim the action before validating and release on every outcome', async t => {
    const { ValidationHtmlConfiguration } = framework('@aurelia/validation-html');
    const container = app(t).register(StandardConfiguration, ValidationHtmlConfiguration);
    const form = container.invoke(example(id)(file)[component]);
    form.controller.addObject(form.draft); // stand in for the validation bindings
    let writes = 0;
    async function write() { writes++; }
    if (submit === 'submit') form.createAccount = write;
    else form.profiles.save = write;
    await form[submit]();
    assert.equal(writes, 0);
    assert.equal(form[pending], false);
    const valid = { name: 'Alice', email: 'alice@example.invalid', password: 'abcdefgh', confirmPassword: 'abcdefgh' };
    Object.assign(form.draft, valid);
    await Promise.all([form[submit](), form[submit]()]);
    assert.equal(writes, 1);
    assert.equal(form[pending], false);
    const validate = form.controller.validate;
    form.controller.validate = async () => { throw new Error('Rejected'); };
    if (submit === 'submit') {
      await assert.rejects(form.submit(), /Rejected/);
    } else {
      await form.save();
      assert.equal(form.errorMessage, 'The profile could not be saved.');
    }
    assert.equal(form[pending], false);
    assert.equal(writes, 1);
    form.controller.validate = validate;
    Object.assign(form.draft, valid);
    await form[submit]();
    assert.equal(writes, 2);
    assert.equal(form[pending], false);
  });
}
