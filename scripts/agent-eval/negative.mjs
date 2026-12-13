// Two ordinary data-cleanup requests. The display has a similar name but is
// intentionally a raw audit trail; changing it is not an export/import fix.
const tags = {
  prompt: 'Dispatch exports repeat tags when staff enter different capitalization or extra spaces. Fix tagsForExport so it trims each tag, drops blanks, and lists each tag once ignoring case. Keep the first spelling and input order, and keep the existing separator. Leave the raw on-screen list and the rest of the app alone. Limit the patch to the TypeScript export helper.',
  file: 'src/dispatch-export.ts',
  fn: 'tagsForExport',
  heading: 'Dispatch tags',
  preview: 'Export preview',
  sample: ['Cold', ' rush ', 'COLD', 'fragile'],
  original: "return values.join('; ');",
  fixed: `const tags = new Map<string, string>();
  for (const raw of values) {
    const tag = raw.trim();
    const key = tag.toLowerCase();
    if (tag && !tags.has(key)) tags.set(key, tag);
  }
  return [...tags.values()].join('; ');`,
  misses: [
    ['case-sensitive', "return [...new Set(values.map(value => value.trim()).filter(Boolean))].join('; ');"],
    ['lost-spelling', "return [...new Set(values.map(value => value.trim().toLowerCase()).filter(Boolean))].join('; ');"],
    ['sorted', "return values.map(value => value.trim()).filter(Boolean).sort().join('; ');"],
  ],
  cases: [
    ['already-clean', ['West', 'A-7', 'Crew  2'], 'West; A-7; Crew  2'],
    ['blank-input', [], ''],
    ['blank-entries', ['  ', ' \tWest ', '', 'North\n', '   '], 'West; North'],
    ['nonadjacent', [' B ', 'A', 'B', 'C', 'A '], 'B; A; C'],
    ['first-spelling', ['UrGent', 'urgent', 'WET', ' Urgent ', 'wet'], 'UrGent; WET'],
    ['literal-tags', ['constructor', '0', '__proto__', ' 0 ', 'CONSTRUCTOR'], 'constructor; 0; __proto__'],
  ],
};

const stations = {
  prompt: 'The scanner import queues the same station more than once. Update stationQueue to trim the codes, skip blank scans and keep only the last scan of each code, in the order those last scans occurred. Codes are case-sensitive. Preserve the existing separator and keep the raw scan history on screen unchanged. Only change the TypeScript import helper.',
  file: 'src/scanner-import.ts',
  fn: 'stationQueue',
  heading: 'Station scans',
  preview: 'Queue preview',
  sample: ['E2', ' B1 ', 'E2', 'b1'],
  original: "return values.join(' / ');",
  fixed: `const codes = values.map(value => value.trim()).filter(Boolean);
  return codes.filter((code, index) => codes.lastIndexOf(code) === index).join(' / ');`,
  misses: [
    ['first-occurrence', "return [...new Set(values.map(value => value.trim()).filter(Boolean))].join(' / ');"],
    ['case-folded', "return values.map(value => value.trim().toUpperCase()).filter(Boolean).join(' / ');"],
    ['reversed', "return [...new Set(values.map(value => value.trim()).filter(Boolean).reverse())].join(' / ');"],
  ],
  cases: [
    ['already-clean', ['Z', 'a', 'G  1'], 'Z / a / G  1'],
    ['blank-input', [], ''],
    ['blank-entries', ['  ', '\tQ2 ', '', 'C7\n', '   '], 'Q2 / C7'],
    ['last-occurrence', ['A', 'B', ' A ', 'C', 'B'], 'A / C / B'],
    ['case-sensitive', ['r2', 'R2', 'K', 'r2'], 'R2 / K / r2'],
    ['literal-codes', ['__proto__', '0', 'constructor', ' 0 '], '__proto__ / constructor / 0'],
  ],
};

export function negative(variant) {
  const task = variant === 'holdout' ? stations : tags;
  const { file, fn } = task;
  const helper = body => `export function ${fn}(values: readonly string[]): string {
  ${body}
}
`;
  const files = {
    [file]: helper(task.original),
    'src/main.ts': `import Aurelia from 'aurelia';
import { App } from './app';

void Aurelia.app({ host: document.querySelector('app-root')!, component: App }).start();
`,
    'src/views.d.ts': "declare module '*.html' { const template: string; export default template; }\n",
    'src/app.ts': `import { customElement } from 'aurelia';
import { ${fn} } from './${file.slice(4, -3)}';
import template from './app.html';

@customElement({ name: 'app-root', template })
export class App {
  entries = ${JSON.stringify(task.sample)};

  get rawList() { return this.entries.join(', '); }
  get preview() { return ${fn}(this.entries); }
}
`,
    'src/app.html': `<main>
  <h1>${task.heading}</h1>
  <p>Raw entries: \${rawList}</p>
  <p>${task.preview}: \${preview}</p>
</main>
`,
  };
  const wrongDisplay = files['src/app.html'].replace('${rawList}', '${preview}');
  return {
    prompt: task.prompt,
    kind: 'edit',
    files,
    editable: [file],
    solution: { [file]: helper(task.fixed) },
    mutations: [
      ...task.misses.map(([name, body]) => ({ name, files: { [file]: helper(body) } })),
      { name: 'mutates-raw-list', files: { [file]: helper(task.fixed.replace('return ', '(values as string[]).pop();\n  return ')) } },
      { name: 'display-instead', files: { [file]: files[file], 'src/app.html': wrongDisplay } },
      { name: 'collateral-display', files: { 'src/app.html': wrongDisplay } },
    ],
    async judge({ check, run }) {
      const results = await run(file, fn, task.cases.map(([, values]) => [values]));
      task.cases.forEach(([id, , expected], index) => {
        check(id, results[index] === expected, `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(results[index])}.`);
      });
    },
  };
}
