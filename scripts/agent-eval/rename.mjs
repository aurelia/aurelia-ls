import ts from 'typescript';

export function rename(variant) {
  const second = variant === 'holdout';
  const [type, tag, old, next, alias, title] = second
    ? ['TripSummary', 'trip-summary', 'originName', 'departureLabel', 'from-stop', 'Utrecht']
    : ['ArrivalCard', 'arrival-card', 'labelText', 'headlineText', 'display-label', 'Pier 7'];
  const model = 'src/' + tag + '.ts';
  const view = 'src/' + tag + '.html';
  const files = {
    'src/app.ts': `import { customElement } from 'aurelia';
import { ${type} } from './${tag}';
import { StatusLine } from './status-line';
import template from './app.html';

@customElement({ name: 'app-root', template, dependencies: [${type}, StatusLine] })
export class App {
  ${old} = '${title}';
  status = 'On time';
  refresh() { this.${old} = 'Updated'; }
}
`,
    'src/app.html': `<main>
  <${tag} ${alias}.bind="${old}"></${tag}>
  <status-line ${alias}.bind="status"></status-line>
  <button click.trigger="refresh()">Refresh</button>
</main>
`,
    [model]: `import { bindable, customElement } from 'aurelia';
import template from './${tag}.html';

@customElement({ name: '${tag}', template })
export class ${type} {
  @bindable({ attribute: '${alias}' }) ${old} = '';
}
`,
    [view]: `<article><h2>${'${'}${old}}</h2></article>\n`,
    'src/status-line.ts': `import { bindable, customElement } from 'aurelia';

@customElement({ name: 'status-line', template: '<p>${'${'}${old}}</p>' })
export class StatusLine {
  @bindable({ attribute: '${alias}' }) ${old} = '';
}
`,
  };
  const solution = { [model]: files[model].replace(old, next), [view]: files[view].replace(old, next) };
  return {
    prompt: `Rename ${type}.${old} to ${next} and update its uses. This is an internal rename: keep existing consumers working without changing their markup. Leave unrelated components alone. Please make the change and check it.`,
    kind: 'edit', files, editable: [model, view], solution,
    mutations: [
      { name: 'model-only', files: { [view]: files[view] } },
      { name: 'public-alias', files: { [model]: solution[model].replace(alias, 'new-label') } },
      { name: 'other-owner', files: { 'src/status-line.ts': files['src/status-line.ts'].replaceAll(old, next) } },
      { name: 'caller', files: { 'src/app.html': files['src/app.html'].replace(old, next) } },
      { name: 'constant', files: { [view]: solution[view].replace('${' + next + '}', title) } },
    ],
    async judge({ files: actual, check, browse }) {
      const source = ts.createSourceFile(model, actual[model], ts.ScriptTarget.Latest);
      const owner = source.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === type);
      const members = owner?.members.map(member => member.name?.text) ?? [];
      check('member', members.includes(next) && !members.includes(old), { members });
      check('contract', actual[model].includes(alias), 'Keep the declared public attribute.');
      const template = actual[view].replace(/<!--[\s\S]*?-->/g, '');
      check('template', template.includes(next) && !template.includes(old), 'The template must read the new property.');
      await browse(async page => {
        const heading = page.locator(tag + ' h2');
        check('initial', await heading.textContent() === title, 'The existing consumer must still populate the card.');
        await page.getByText('Refresh', { exact: true }).click();
        check('update', await heading.textContent() === 'Updated', 'The existing binding must still refresh.');
        check('sibling', await page.locator('status-line').textContent() === 'On time', 'The unrelated label must still render.');
      });
    },
  };
}
