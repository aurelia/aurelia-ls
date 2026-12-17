// Browser-side readings only. No target label, expected results or LS imports.
import { ExpressionParser } from '@aurelia/expression-parser';
import { tasksSettled } from '@aurelia/runtime';
import { Aurelia, CustomElement, StandardConfiguration } from '@aurelia/runtime-html';
import { IRouter, Route, RouterConfiguration } from '@aurelia/router';
import { PeerHost } from './peer-host';
import { PlainCard } from './plain-card';
import { StaticCard } from './static-card';
import { InstanceCard } from './instance-card';
import { StringCard } from './string-card';

const templates = {
  reserved: '<p repeat.for="{ name: $index } of rows">${$index}</p>',
  compact: '<p repeat.for="[k,v]of pairs">${k}:${v}</p><p repeat.for="[k,v] of pairs">${k}:${v}</p>',
  bareNew: '<p>${format(new Item)}</p>',
  explicitNew: '<p>${format(new Item())}</p>',
  compose: '<au-compose tag="section" template="ok" flush-mode="async" data-control="yes"></au-compose>',
  invalid: '<au-compose tag="section" template="ok" flush-mode="invalid"></au-compose>',
  linked: '<p if.bind="step === 0">first</p><p else data-middle="ok" if.bind="step === 1">middle</p><p else>last</p>',
  simple: '<p if.bind="step === 0">first</p><p else>last</p>',
  ancestor: '<p>${$parent?.$parent.label ?? "none"}|${$parent?.format(side()) ?? "none"}</p>',
  present: '<p repeat.for="item of rows">${$parent?.format(item.name)}</p>',
  text: '<textarea>A &amp; ${message}${suffix}</textarea><title>T ${message}</title><p>${message}</p>',
  array: '<span title="${project.tags}">${project.tags}</span>',
};

class Model {
  rows = [{ name: 'inner' }];
  pairs = [['a', 1]];
  k = 'outer';
  v = 'fallback';
  step = 0;
  calls = 0;
  Item = class { toString() { return 'item'; } };
  side() { this.calls++; return 'called'; }
  format(value) { return 'root:' + value; }
  message = 'start';
  suffix = '';
  project = { tags: ['a'] };
}

async function mount(Type) {
  const au = new Aurelia().register(StandardConfiguration).app({ host: document.querySelector('main'), component: Type });
  await au.start();
  await tasksSettled();
  return au.root.controller;
}

async function conventions() {
  const cards = [PlainCard, StaticCard, InstanceCard, StringCard].filter(Type => CustomElement.isType(Type));
  const names = cards.map(Type => CustomElement.getDefinition(Type).name);
  const template = names.map(name => '<' + name + '></' + name + '>').join('') + '<peer-host></peer-host>';
  await mount(CustomElement.define({ name: 'card-list', template, dependencies: [...cards, PeerHost] }, class {}));
  const text = [...document.querySelectorAll('main span, main p')].map(el => el.textContent);
  return { names, text, title: document.title };
}

async function lazyRoute() {
  const host = document.querySelector('main');
  const Home = CustomElement.define({ name: 'home-route', template: 'home' }, class {});
  const Admin = CustomElement.define({ name: 'admin-route', template: 'admin' }, class {});
  const Shell = CustomElement.define({ name: 'lazy-shell', template: '<au-viewport></au-viewport>' }, class {});
  let calls = 0;
  const factory = () => { calls++; return Promise.resolve({ default: Admin }); };
  const steps = [];
  try {
    Route.configure({ routes: [{ path: '', component: Home }, { path: 'admin', component: factory }] }, Shell);
    const au = new Aurelia().register(StandardConfiguration, RouterConfiguration).app({ host, component: Shell });
    await au.start();
    steps.push([host.textContent, calls]);
    await au.container.get(IRouter).load('admin');
    await tasksSettled();
    steps.push([host.textContent, calls]);
    return { steps };
  } catch (error) {
    return { steps, calls, error: error.message };
  }
}

// Hide the only count binding, mutate in place, then return to the last count
// it saw before detachment. A separate show.bind remains subscribed throughout.
async function counts() {
  const template = '<output if.bind="open">${rows.length}/${prices.size}/${selected.size}</output>'
    + '<span show.bind="open">${live.length}</span>';
  const { viewModel: vm } = await mount(CustomElement.define({ name: 'order-counts', template }, class {
    open = true;
    rows = [1, 2];
    prices = new Map([[1, 10], [2, 20]]);
    selected = new Set([1, 2]);
    live = [1, 2];
  }));
  const steps = [];
  async function record() {
    await tasksSettled();
    steps.push([vm.rows.length, vm.prices.size, vm.selected.size,
      document.querySelector('main output')?.textContent ?? null, document.querySelector('main span').textContent]);
  }
  await record();
  vm.open = false;
  await record();
  vm.rows.push(3);
  vm.prices.set(3, 30);
  vm.selected.add(3);
  vm.live.push(3);
  await record();
  vm.open = true;
  await record();
  for (const id of [3, 2]) {
    vm.rows.pop();
    vm.prices.delete(id);
    vm.selected.delete(id);
    vm.live.pop();
    await record();
  }
  return steps;
}

window.probe = async name => {
  if (name === 'counts') return counts();
  if (name === 'conventions') return conventions();
  if (name === 'lazy') return lazyRoute();
  if (name === 'route') {
    const Child = CustomElement.define({ name: 'plain-child', template: 'child' }, class {});
    return Route.getConfig(Child).id ?? null;
  }
  if (name === 'parser') {
    const parser = new ExpressionParser();
    return ['$parent?.$parent.label', '$parent.$parent?.label'].map(text => {
      const { ancestor, optionalAncestor } = parser.parse(text, 'IsProperty');
      return [ancestor, optionalAncestor ?? null];
    });
  }
  const host = document.querySelector('main');
  const Type = CustomElement.define({ name: 'version-probe', template: templates[name] }, Model);
  let ctrl;
  try {
    ctrl = await mount(Type);
  } catch (error) {
    return { startError: error.message };
  }
  const vm = ctrl.viewModel;
  const steps = [];
  async function record() {
    await tasksSettled();
    if (name === 'array') {
      const span = host.querySelector('span');
      steps.push([span.textContent, span.title]);
    } else if (name === 'text') {
      steps.push([host.querySelector('textarea').value, host.querySelector('title').textContent, host.querySelector('p').textContent]);
    } else {
      steps.push(host.textContent);
    }
  }
  await record();
  if (name === 'compose' || name === 'invalid') {
    const section = host.querySelector('section');
    return [section.textContent, section.getAttribute('flush-mode'), section.getAttribute('data-control')];
  }
  if (name === 'linked' || name === 'simple') {
    for (vm.step of [1, 2, 0]) await record();
  }
  if (name === 'array') {
    vm.project.tags.push('b');
    await record();
    vm.project = { ...vm.project };
    await record();
    vm.project.tags.push('c');
    await record();
  }
  if (name === 'text') {
    vm.message = 'edit';
    vm.suffix = '!';
    await record();
    // The production controller mangles the private field. Inspect the hydrated
    // definition by shape, not a second compilation or a serialization of the DOM.
    const compiled = Object.values(ctrl).find(d => d?.name === 'version-probe' && d.needsCompile === false && Array.isArray(d.instructions));
    const ops = compiled.instructions.flat().map(op => [op.type, op.to ?? null, op.isTextContent ?? null]);
    return { steps, ops };
  }
  return { steps, calls: vm.calls };
};
