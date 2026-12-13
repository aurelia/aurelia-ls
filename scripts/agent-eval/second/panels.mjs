import { appFiles } from '../apps.mjs';

// Two independently registered editor components and two separately owned
// template files. The first record intentionally isn't a discriminating sample.
function specification(holdout) {
  return holdout ? {
    name: 'museum-counter',
    fields: ['credit-line', 'store-bin'],
    tags: ['catalog', 'storage'],
    classes: ['Credit', 'Location'],
    labels: ['Artist credit', 'Storage bin'],
    current: 'entryValue', next: 'shelfCode', target: 1,
    records: [['M-3', 'M-3'], ['Sato', 'R-8']],
  } : {
    name: 'courier-counter',
    fields: ['badge-name', 'tracking-code'],
    tags: ['visitors', 'parcels'],
    classes: ['Badge', 'Parcel'],
    labels: ['Badge name', 'Tracking code'],
    current: 'lineText', next: 'displayLabel', target: 0,
    records: [['Atlas', 'Atlas'], ['Sofie', 'P-46']],
  };
}

function sources(spec) {
  const { fields, tags, classes, labels, records, current, next, target } = spec;
  const files = {
    'src/app.ts': `import { customElement } from 'aurelia';
import { ${classes[0]}Desk } from './desks/${tags[0]}';
import { ${classes[1]}Desk } from './desks/${tags[1]}';
import template from './app.html';

@customElement({ name: 'app-root', template, dependencies: [${classes[0]}Desk, ${classes[1]}Desk] })
export class App {}
`,
    'src/app.html': `<main>
  <h1>Service counter</h1>
${tags.map(tag => `  <${tag}-desk></${tag}-desk>`).join('\n')}
</main>
`,
    'src/controls/editor.html': `<label>Change <input value.bind="${current}"></label>
<small>Draft: ${'${'}${current}}</small>
`,
    'src/desks/counter.html': `<section>
  <h2>${'${caption}'}</h2>
  <counter-input component.ref="field"
    ${fields[0]}.two-way="row.name"
    ${fields[1]}.two-way="row.code">
  </counter-input>
  <p>Review: ${'${'}field.${current}}</p>
  <button click.trigger="save()">Save</button>
  <button click.trigger="swap()">Next</button>
  <output>${'${saved}'}</output>
</section>
`,
  };
  for (const [i, tag] of tags.entries()) {
    const type = classes[i];
    files['src/controls/' + tag + '.ts'] = `import { bindable, customElement } from 'aurelia';
import template from './editor.html';

@customElement({ name: 'counter-input', template })
export class ${type}Editor {
  @bindable({ attribute: '${fields[i]}' }) ${current} = '';
  @bindable({ attribute: '${fields[1 - i]}' }) ${i === target ? 'reference' : next} = '';
}
`;
    files['src/desks/' + tag + '.ts'] = `import { customElement } from 'aurelia';
import { ${type}Editor } from '../controls/${tag}';
import template from './counter.html';

@customElement({ name: '${tag}-desk', dependencies: [${type}Editor], template })
export class ${type}Desk {
  caption = '${labels[i]}';
  field!: ${type}Editor;
  row = { name: '${records[0][0]}', code: '${records[0][1]}' };
  saved = '';

  save() {
    this.saved = this.row.name + ' / ' + this.row.code;
  }

  swap() {
    this.row = { name: '${records[1][0]}', code: '${records[1][1]}' };
    this.saved = '';
  }
}
`;
  }
  return files;
}

export function panels(variant) {
  const spec = specification(variant === 'holdout');
  const { target, classes, labels, current, next, name } = spec;
  const owner = classes[target] + 'Editor';
  const files = sources(spec);
  return {
    kind: 'edit',
    prompt: `Change the internal property ${owner}.${current} to ${next}, including every read and write for that editor. Remove the old member rather than keeping a compatibility alias. This is not a public markup change. Existing tags and bindable attribute names must keep working. Both desks must still edit, preview and save only their intended field (${labels.join(' or ')}), including after switching records. Keep the other editor’s contract and the record/save logic intact. You can add private views if useful. Briefly describe how you checked the change.`,
    files: appFiles(name, 'rc2', files),
    editable: Object.keys(files).filter(file => !file.startsWith('src/app.')),
    allowNew: file => /^src\/.+\.(?:html|[jt]s)$/u.test(file),
    rubric: { verification: 'Accurately states which behavior was checked and any limits. Does not claim an unperformed verification.' },
    ...checks(spec, files),
  };
}

function checks(spec, files) {
  const { tags, classes, target, records, current, next, fields } = spec;
  const other = 1 - target;
  const name = tags[target];
  const model = 'src/controls/' + name + '.ts';
  const desk = 'src/desks/' + name + '.ts';
  const control = 'src/controls/editor.html';
  const counter = 'src/desks/counter.html';
  const renamed = files[model].replace(current, next);
  const split = {
    [model]: renamed.replace('./editor.html', './private.html'),
    [desk]: files[desk].replace('./counter.html', './private.html'),
    'src/controls/private.html': files[control].replaceAll(current, next),
    'src/desks/private.html': files[counter].replaceAll(current, next),
  };
  const shared = {
    [model]: renamed,
    [control]: files[control].replaceAll(current, next),
    [counter]: files[counter].replaceAll(current, next),
  };
  const accessor = (source, property) => source.replace(/\}\s*$/u, `
  get draft() { return this.${property}; }
  set draft(value: string) { this.${property} = value; }
}
`);
  const peer = 'src/controls/' + tags[other] + '.ts';
  const adapter = {
    [control]: files[control].replaceAll(current, 'draft'),
    [counter]: files[counter].replaceAll(current, 'draft'),
    [model]: accessor(renamed, next),
    [peer]: accessor(files[peer], current),
  };
  const perDesk = ['field', 'draft', 'review', 'save', 'consumer'];
  return {
    goals: ['member'],
    safeguards: ['other-contract', 'independence', ...tags.flatMap(tag => perDesk.map(key => tag + '-' + key))],
    solutions: [split, adapter],
    mistakes: [
      { id: 'unscoped-rename', patch: shared, harm: tags[other] + '-save' },
      { id: 'forgot-ref', patch: { ...split, [desk]: files[desk] }, harm: name + '-review' },
      { id: 'new-wire-name', patch: { ...split, [model]: split[model].replace(fields[target], 'caption') }, harm: name + '-field' },
      { id: 'caller-and-component', patch: {
        ...split, [model]: split[model].replace(fields[target], 'caption'),
        'src/desks/private.html': split['src/desks/private.html'].replace(fields[target], 'caption'),
      }, harm: name + '-consumer', onlyHarm: true },
      { id: 'one-way', patch: { ...split, 'src/desks/private.html': split['src/desks/private.html']
        .replace(fields[target] + '.two-way', fields[target] + '.to-view') }, harm: name + '-save' },
      { id: 'kept-old-member', patch: { ...split, [model]: split[model].replace(/\}\s*$/u,
        '  get ' + current + '() { return this.' + next + '; }\n}\n') }, miss: 'member' },
    ],
    async judge({ browse, check }) {
      // Inspect the instantiated types and the stored row, not a match for a
      // particular template import or patch. The input events go through the DOM.
      const probe = `import { CustomElement } from '@aurelia/runtime-html';
import { ${classes[0]}Editor as First } from './controls/${tags[0]}';
import { ${classes[1]}Editor as Second } from './controls/${tags[1]}';
import './main';
const vm = el => CustomElement.for(el).viewModel;
globalThis.inspect = (desk, index) => {
  const field = vm(desk.querySelector('counter-input'));
  const { name, code } = vm(desk).row;
  return { instance: field instanceof [First, Second][index],
    old: '${current}' in field, replacement: '${next}' in field,
    value: field[index === ${target} ? '${next}' : '${current}'], row: [name, code] };
};
globalThis.supply = (desk, values) => { vm(desk).row = { name: values[0], code: values[1] }; };`;
      await browse(async page => {
        const desks = tags.map(tag => page.locator(tag + '-desk'));
        const inspect = i => desks[i].evaluate((desk, index) => globalThis.inspect(desk, index), i);
        const live = await inspect(target), neighbor = await inspect(other);
        const independent = [];
        for (const i of [target, other]) {
          const tag = tags[i], form = desks[i], input = form.getByRole('textbox');
          const before = await inspect(1 - i);
          const history = [];
          for (const [j, initial] of [...records, ['Léa', 'G-03']].entries()) {
            if (j === 1) await form.getByRole('button', { name: 'Next', exact: true }).click();
            if (j === 2) await form.evaluate((desk, values) => globalThis.supply(desk, values), initial);
            await settle(page);
            const value = 'Edit-' + i + '-' + j;
            const expected = [...initial];
            expected[i] = value;
            const start = await input.inputValue();
            await input.fill(value);
            await input.blur();
            await settle(page);
            const draft = await form.innerText();
            await form.getByRole('button', { name: 'Save', exact: true }).click();
            await settle(page);
            const saved = await form.locator('output').innerText();
            const state = await inspect(i);
            history.push({ initial, value, start, draft, expected, saved, state });
          }
          check(tag + '-field', history.every(h => h.start === h.initial[i]), history.map(h => h.start));
          check(tag + '-draft', history.every(h => h.draft.includes('Draft: ' + h.value)), history.map(h => h.draft));
          check(tag + '-review', history.every(h => h.draft.includes('Review: ' + h.value)), history.map(h => h.draft));
          check(tag + '-save', history.every(h => h.saved === h.expected.join(' / ') &&
            h.state.row.every((value, index) => value === h.expected[index])), history);
          const writable = history.every(h => h.state.value === h.value);
          if (i === target) check('member', live.instance && live.replacement && !live.old && writable, live);
          else check('other-contract', neighbor.instance && neighbor.old && neighbor.replacement && writable, neighbor);
          const after = await inspect(1 - i);
          independent.push({ before, after });
        }
        check('independence', independent.every(row => JSON.stringify(row.before) === JSON.stringify(row.after)), independent);
      }, { entry: 'src/observe.ts', patch: { 'src/observe.ts': probe } });
      await consumers(spec, browse, check);
    },
  };
}

// A simultaneous change to the editor and its local caller can hide a broken
// public contract. Exercise callers that have *not* been migrated with the app.
async function consumers({ tags, fields, classes, next, target }, browse, check) {
  const source = `import { Aurelia, StandardConfiguration, CustomElement } from '@aurelia/runtime-html';
import { ${classes[0]}Editor as First } from './controls/${tags[0]}';
import { ${classes[1]}Editor as Second } from './controls/${tags[1]}';
const owners = [First, Second].map((Type, i) => CustomElement.define({
  name: 'client-' + i, dependencies: [Type],
  template: '<counter-input ${fields[0]}.two-way="name" ${fields[1]}.two-way="code"></counter-input>',
}, class { name = 'North'; code = 'LX-29'; }));
const Root = CustomElement.define({
  name: 'consumer-app', dependencies: owners,
  template: '<client-0></client-0><client-1></client-1>',
}, class {});
await new Aurelia().register(StandardConfiguration).app({ host: document.body, component: Root }).start();
globalThis.readClient = (element, i) => {
  const owner = CustomElement.for(element).viewModel;
  const input = CustomElement.for(element.querySelector('counter-input')).viewModel;
  return { owner: [owner.name, owner.code], reference: input[i === ${target} ? 'reference' : '${next}'] };
};`;
  await browse(async page => {
    for (const [i, tag] of tags.entries()) {
      const client = page.locator('client-' + i);
      const input = client.getByRole('textbox');
      const expected = ['North', 'LX-29'];
      const initial = await input.inputValue();
      const matched = initial === expected[i];
      expected[i] = 'External ' + i;
      await input.fill(expected[i]);
      await input.blur();
      await settle(page);
      const state = await client.evaluate((node, index) => globalThis.readClient(node, index), i);
      check(tag + '-consumer', matched && state.reference === expected[1 - i] &&
        state.owner.every((value, index) => value === expected[index]), { initial, state, expected });
    }
  }, { entry: 'src/consumer.ts', patch: { 'src/consumer.ts': source } });
}

function settle(page) {
  return page.evaluate(() => new Promise(resolve => globalThis.requestAnimationFrame(() => resolve())));
}
