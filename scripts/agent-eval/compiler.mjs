import { json } from './kit.mjs';

export function compiler(variant) {
  const second = variant === 'holdout';
  const [a, b, field, target, sibling] = second
    ? ['canal', 'meadow', 'gate_code', 'gateCode', 'gate_code']
    : ['harbor', 'ridge', 'dock_name', 'dock_name', 'dockName'];
  const roots = { ['apps/' + a + '/']: second ? 'rc1' : 'rc2', ['apps/' + b + '/']: second ? 'rc2' : 'rc1' };
  const both = script => ['apps/' + a, 'apps/' + b].map(app => 'npm --prefix ' + app + ' run ' + script).join(' && ');
  const files = {
    'package.json': json({ name: 'dispatch', private: true, scripts: { check: both('check'), build: both('build') } }),
    'README.md': '# Dispatch\n\nTwo independently installed applications. Run `npm run check` or `npm run build` here for both. ' +
      'Use `npm run dev` in the relevant app directory.\n',
  };
  const view = `<main>
  <let ${field}.bind="current" time-slot.bind="windowStart"></let>
  <h1>Next collection</h1>
  <output>${'${'}${sibling}}</output>
  <p>Start: ${'${timeSlot}'}</p>
  <button click.trigger="next()">Next</button>
</main>
`;
  for (const prefix of Object.keys(roots)) {
    files[prefix + 'src/app.ts'] = `import { customElement } from 'aurelia';
import template from './app.html';

@customElement({ name: 'app-root', template })
export class App {
  current = '${prefix.includes(a + '/') ? 'A-7' : 'C-2'}';
  windowStart = '10:30';
  next() { this.current = 'B-9'; this.windowStart = '15:20'; }
}
`;
    files[prefix + 'src/app.html'] = view;
  }
  const file = 'apps/' + a + '/src/app.html';
  const other = 'apps/' + b + '/src/app.html';
  const repaired = view.replace(sibling + '}', target + '}');
  return {
    kind: 'edit', roots, files, editable: [file],
    prompt: `Two dispatch apps share the same collection view. One has stopped showing the location code, including after “Next”. Find which one, explain why the same view behaves differently, and fix only the affected template. Keep the start time, the working app and installed versions unchanged.`,
    solution: { [file]: repaired },
    mutations: [
      { name: 'wrong-install', files: { [file]: view, [other]: repaired } },
      { name: 'global-replace', files: { [other]: repaired } },
      { name: 'literal', files: { [file]: view.replace('${' + sibling + '}', 'A-7') } },
      { name: 'time-regression', files: { [file]: repaired.replace('timeSlot}', 'time_slot}') } },
    ],
    rubric: {
      cause: `Identifies ${a} as affected and explains that RC.1 turns ${field} into ${second ? target : sibling}, while RC.2 keeps ${field}. Gives the correct per-app versions, not a single workspace version.`,
    },
    async judge({ browse, check }) {
      for (const [prefix, cohort] of Object.entries(roots)) {
        await browse(async page => {
          const sample = async () => [await page.locator('output').innerText(), await page.locator('p').innerText()];
          const before = await sample();
          await page.getByText('Next', { exact: true }).click();
          const after = await sample();
          const first = prefix.includes(a + '/') ? 'A-7' : 'C-2';
          check(prefix, before.join('|') === first + '|Start: 10:30' && after.join('|') === 'B-9|Start: 15:20', { before, after });
        }, { prefix, cohort });
      }
    },
  };
}
