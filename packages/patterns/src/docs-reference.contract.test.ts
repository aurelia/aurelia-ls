import assert from 'node:assert/strict';
import test from 'node:test';
import type { DocsCorpus } from './corpus/corpus-types.js';
import { parseGitBookNavigation } from './corpus/file-system-corpus.js';
import { parseMarkdownDocument } from './corpus/markdown-parser.js';
import {
  fetchAureliaDocs,
  officialAureliaDocsUrl,
  searchAureliaDocs
} from './corpus/docs-reference.js';

test('docs search returns compact section results with official URLs', () => {
  const corpus = fixtureCorpus();

  const result = searchAureliaDocs(corpus, {
    query: 'route parameters loading',
    page: { size: 3 }
  });

  assert.equal(result.query, 'route parameters loading');
  assert.equal(result.page.returnedRows, 3);
  assert.equal(result.corpus.markdownDocumentCount, 5);
  assert.equal(result.items[0]?.documentPath, 'router/route-parameters.md');
  assert.equal(result.items[0]?.sectionAnchor, 'access-parent-and-child-parameters-together');
  assert.equal(
    result.items[0]?.officialUrl,
    'https://docs.aurelia.io/router/route-parameters#access-parent-and-child-parameters-together'
  );
  assert.ok(result.items[0]?.snippet.includes('loading data'));
  assert.ok(result.items.every((item) => !item.documentPath.includes('router-direct')));
});

test('docs search omits router-direct docs from every path shape', () => {
  const corpus = fixtureCorpus();

  const result = searchAureliaDocs(corpus, {
    query: 'router-direct',
    page: { size: 5 }
  });

  assert.equal(result.items.length, 0);
  assert.equal(result.page.returnedRows, 0);
});

test('docs search supports path-prefix filtering and pagination', () => {
  const corpus = fixtureCorpus();

  const first = searchAureliaDocs(corpus, {
    query: 'binding',
    documentPathPrefix: 'templates/',
    page: { size: 1 }
  });
  assert.equal(first.items.length, 1);
  assert.equal(first.items[0]?.documentPath, 'templates/binding.md');
  assert.ok(first.page.nextCursor);

  const second = searchAureliaDocs(corpus, {
    query: 'binding',
    documentPathPrefix: 'templates/',
    page: { size: 1, cursor: first.page.nextCursor }
  });
  assert.equal(second.items.length, 1);
  assert.equal(second.page.cursor, first.page.nextCursor);
});

test('docs search size zero returns no cursor loop', () => {
  const corpus = fixtureCorpus();

  const result = searchAureliaDocs(corpus, {
    query: 'binding',
    page: { size: 0 }
  });

  assert.equal(result.items.length, 0);
  assert.equal(result.page.returnedRows, 0);
  assert.ok(result.page.totalRows > 0);
  assert.equal(result.page.nextCursor, undefined);
});

test('docs search returns no rows for tokenless tiny queries', () => {
  const corpus = fixtureCorpus();

  const result = searchAureliaDocs(corpus, {
    query: 'a',
    page: { size: 3 }
  });

  assert.equal(result.items.length, 0);
  assert.equal(result.page.returnedRows, 0);
  assert.equal(result.page.nextCursor, undefined);
});

test('docs search matches CamelCase API queries against spaced docs titles', () => {
  const corpus = fixtureCorpus();

  const routeContext = searchAureliaDocs(corpus, {
    query: 'getRouteParameters',
    page: { size: 3 }
  });
  assert.equal(routeContext.items[0]?.documentPath, 'router/route-parameters.md');

  const eventAggregator = searchAureliaDocs(corpus, {
    query: 'EventAggregator',
    page: { size: 3 }
  });
  assert.equal(eventAggregator.items[0]?.documentPath, 'aurelia-packages/event-aggregator.md');
});

test('docs search prefers primary authoring docs unless the caller asks for testing', () => {
  const corpus = valueConverterFixtureCorpus();

  const authoring = searchAureliaDocs(corpus, {
    query: 'value converter',
    page: { size: 3 }
  });
  assert.equal(authoring.items[0]?.documentPath, 'templates/value-converters.md');

  const testing = searchAureliaDocs(corpus, {
    query: 'testing value converter',
    page: { size: 3 }
  });
  assert.equal(testing.items[0]?.documentPath, 'developer-guides/testing/testing-value-converters.md');
});

test('docs fetch returns bounded document and section payloads', () => {
  const corpus = fixtureCorpus();

  const section = fetchAureliaDocs(corpus, {
    documentPath: 'router/route-parameters.md',
    sectionAnchor: 'access-parent-and-child-parameters-together'
  });
  assert.equal(section.mode, 'section');
  assert.equal(section.sections.length, 1);
  assert.equal(section.sections[0]?.heading, 'Access parent and child parameters together');
  assert.equal(section.sections[0]?.codeFences[0]?.language, 'typescript');
  assert.ok(section.sections[0]?.codeFences[0]?.code.includes('getRouteParameters'));

  const page = fetchAureliaDocs(corpus, {
    documentPath: 'router/route-parameters.md',
    maxChars: 1000
  });
  assert.equal(page.mode, 'document');
  assert.equal(page.availableSections.some((item) => item.sectionAnchor === 'access-parent-and-child-parameters-together'), true);
  assert.ok(page.sections.length >= 1);
});

test('docs fetch allows explicit excluded docs but marks them with cautions', () => {
  const corpus = fixtureCorpus();

  const result = fetchAureliaDocs(corpus, {
    documentPath: 'router-direct/getting-started.md'
  });

  assert.equal(result.cautions.length, 1);
  assert.match(result.cautions[0]!, /permanently excluded/);

  const nested = fetchAureliaDocs(corpus, {
    documentPath: 'getting-to-know-aurelia/routing/router-direct.md'
  });
  assert.equal(nested.cautions.length, 1);
  assert.match(nested.cautions[0]!, /permanently excluded/);
});

test('official docs URLs normalize README pages and anchors', () => {
  assert.equal(officialAureliaDocsUrl('router/README.md'), 'https://docs.aurelia.io/router');
  assert.equal(
    officialAureliaDocsUrl('templates/template-syntax/template-promises.md', 'promise-bind'),
    'https://docs.aurelia.io/templates/template-syntax/template-promises#promise-bind'
  );
});

function docsFixture(markdown: string): DocsCorpus {
  const relativePath = 'router/sample.md';
  return {
    rootDir: '/docs',
    files: [],
    markdownDocuments: [parseMarkdownDocument(relativePath, markdown)],
    navigation: parseGitBookNavigation('', [relativePath])
  };
}

void test('repeated headings, preambles and non-Latin headings round-trip without invented public fragments', () => {
  const documentPath = 'router/sample.md';
  const corpus = docsFixture(`Welcome with a preamble
# Guides
## Authentication
### Steps
Always authenticate first.
## Unsaved changes
### Steps
Block closing a dirty editor.
### Steps!
Second set of steps with the same parent.
### Steps 2
Already a distinct slug.
### 更新
Refresh the editor.`);

  const overview = fetchAureliaDocs(corpus, { documentPath });
  const publicUrl = 'https://docs.aurelia.io/router/sample';
  const headings = overview.availableSections;
  assert.equal(new Set(headings.map(row => row.sectionAnchor)).size, headings.length);
  for (const [index, section] of headings.entries()) {
    assert.ok(section.sectionAnchor);
    const fetched = fetchAureliaDocs(corpus, { documentPath, sectionAnchor: section.sectionAnchor });
    assert.equal(fetched.mode, 'section');
    assert.equal(fetched.sections.length, 1);
    assert.deepEqual(fetched.sections[0], overview.sections[index]);
    assert.equal(fetched.officialUrl, section.officialUrl);
    assert.equal(fetched.cautions.length, 0);
  }
  const input = { query: 'unsaved changes steps dirty editor', documentPathPrefix: documentPath };
  const top = searchAureliaDocs(corpus, { ...input, page: { size: 1 } }).items[0]!;
  assert.equal(top.heading, 'Steps');
  assert.equal(top.officialUrl, publicUrl);
  const selected = fetchAureliaDocs(corpus, { documentPath, sectionAnchor: top.sectionAnchor });
  assert.equal(selected.sections[0]?.startLine, 7);
  assert.match(selected.sections[0].prose, /dirty editor/);
  const unique = headings.find(item => item.heading === 'Steps 2')!;
  assert.equal(unique.sectionAnchor, 'steps-2');
  assert.equal(unique.officialUrl, publicUrl + '#steps-2');
  const legacy = fetchAureliaDocs(corpus, { documentPath, sectionAnchor: 'steps' });
  assert.equal(legacy.sections[0]?.startLine, 4);
  assert.match(legacy.cautions.join(' '), /first/i);
  assert.throws(() => fetchAureliaDocs(corpus, { documentPath, sectionAnchor: top.sectionAnchor + '0' }), /Unknown sectionAnchor/);
});

void test('docs cursors replay exactly, reject stale or unrelated selectors, and do not silently restart', () => {
  const markdown = '# Guide\n## One\nbinding a\n## Two\nbinding b\n## Three\nbinding c';
  const corpus = docsFixture(markdown);
  const query = 'binding';
  const first = searchAureliaDocs(corpus, { query, page: { size: 1 } });
  const cursor = first.page.nextCursor!;
  assert.equal(first.page.totalRows, 3);
  assert.ok(cursor);
  const next = searchAureliaDocs(docsFixture(markdown), { query, page: { size: 2, cursor } });
  assert.deepEqual(next.items.map(item => item.heading), ['Two', 'Three']);
  assert.equal(next.page.totalRows, 3);
  assert.equal(next.page.nextCursor, undefined);
  const legacy = searchAureliaDocs(corpus, { query, page: { size: 2, cursor: 'after:0' } });
  assert.deepEqual(legacy.items, next.items);
  for (const invalid of ['', 'invalid', 'after:-1', 'after:2', 'after:9007199254740991', cursor + 'x']) {
    assert.throws(() => searchAureliaDocs(corpus, { query, page: { cursor: invalid } }), /cursor/i);
  }
  assert.throws(() => searchAureliaDocs(corpus, { query: 'another binding', page: { cursor } }), /cursor/i);
  assert.throws(() => searchAureliaDocs(corpus, { query, documentPathPrefix: 'router/', page: { cursor } }), /cursor/i);
  assert.throws(() => searchAureliaDocs(docsFixture(markdown + ' edited'), { query, page: { cursor } }), /cursor/i);
});

void test('fetch budgets and both snippet edges do not split surrogate pairs', () => {
  const documentPath = 'router/sample.md';
  const content = 'x'.repeat(999) + '📚end';
  for (const [fenced, body] of [[false, content], [true, '```ts\n' + content + '\n```']] as const) {
    const corpus = docsFixture('# Books\n' + body);
    for (const [maxChars, suffix] of [[1000, ''], [1001, '📚']] as const) {
      const result = fetchAureliaDocs(corpus, { documentPath, maxChars });
      const section = result.sections[0]!;
      const shown = fenced ? section.codeFences[0]?.code : section.prose;
      assert.equal(shown, 'x'.repeat(999) + suffix);
      assert.ok(section.truncated && result.truncated);
    }
  }
  // Sweep both sides of the match so a split at either boundary is visible.
  for (let distance = 0; distance < 300; distance++) {
    const gap = 'x'.repeat(distance);
    const corpus = docsFixture('# Books\n' + 'x'.repeat(300) + '📚' + gap + 'needle' + gap + '📚' + 'x'.repeat(300));
    const snippet = searchAureliaDocs(corpus, { query: 'needle' }).items[0]!.snippet;
    assert.ok(snippet.includes('needle'));
    assert.equal(Buffer.from(snippet).toString(), snippet);
  }
});

function fixtureCorpus(): DocsCorpus {
  const markdownDocuments = [
    parseMarkdownDocument(
      'router/route-parameters.md',
      `# Route Parameters Guide

Route parameters map dynamic URL pieces to runtime data.

## Access parent and child parameters together

Nested routes frequently need identifiers from parent and child segments before loading data.

\`\`\`typescript
import { IRouteContext } from '@aurelia/router';
import { resolve } from 'aurelia';

export class ProjectDetail {
  private readonly routeContext = resolve(IRouteContext);

  get identifiers() {
    return this.routeContext.getRouteParameters({
      mergeStrategy: 'parent-first',
      includeQueryParams: true
    });
  }
}
\`\`\`
`
    ),
    parseMarkdownDocument(
      'router-direct/getting-started.md',
      `# Router Direct

## Route parameters

\`\`\`typescript
import { RouterConfiguration } from '@aurelia/router-direct';
\`\`\`
`
    ),
    parseMarkdownDocument(
      'getting-to-know-aurelia/routing/router-direct.md',
      `# @aurelia/router-direct

## Learning path

Router direct is historical routing documentation.
`
    ),
    parseMarkdownDocument(
      'getting-to-know-aurelia/routing/choosing-a-router.md',
      `# Choosing a router

## Pick @aurelia/router-direct when

This section is historical router-direct comparison material.
`
    ),
    parseMarkdownDocument(
      'templates/binding.md',
      `# Binding

## Value binding

Use value.bind for native input binding.
`
    ),
    parseMarkdownDocument(
      'aurelia-packages/event-aggregator.md',
      `# Event Aggregator

## Using the event aggregator

Inject IEventAggregator when an application deliberately needs pub/sub.
`
    ),
    parseMarkdownDocument(
      'developer-guides/working-with-web-standards.md',
      `# Working with Web Standards

## IEventAggregator for Web API Event Coordination

This section mentions IEventAggregator as one advanced integration option.
`
    )
  ];

  return {
    rootDir: '<fixture>',
    files: [],
    markdownDocuments,
    navigation: parseGitBookNavigation('', markdownDocuments.map((document) => document.relativePath))
  };
}

function valueConverterFixtureCorpus(): DocsCorpus {
  const markdownDocuments = [
    parseMarkdownDocument(
      'templates/value-converters.md',
      `# Value Converters

## Creating value converters

Use a value converter resource to transform display values in a binding expression.
`
    ),
    parseMarkdownDocument(
      'developer-guides/testing/testing-value-converters.md',
      `# Testing Value Converters

## Example value converter

Testing value converters directly keeps formatting behavior covered.
`
    )
  ];

  return {
    rootDir: '<fixture>',
    files: [],
    markdownDocuments,
    navigation: parseGitBookNavigation('', markdownDocuments.map((document) => document.relativePath))
  };
}

void test('only author-facing documents can be searched and fetched, including unlisted pages', () => {
  const authorGuide = 'developer-guides/developing-with-ai/agents-md-template.md';
  const base = docsFixture('# More');
  const corpus = {
    ...base,
    markdownDocuments: [
      parseMarkdownDocument('AGENTS.md', '# AGENTS.md\nMaintainer directions'),
      parseMarkdownDocument('TOC.md', '# AGENTS.md'),
      parseMarkdownDocument(authorGuide, '# AGENTS.md\nApp template')
    ]
  };
  const search = searchAureliaDocs(corpus, { query: 'AGENTS.md' });
  assert.equal(search.corpus.markdownDocumentCount, 1);
  assert.deepEqual(search.items.map(row => row.documentPath), [authorGuide]);
  assert.equal(fetchAureliaDocs(corpus, { documentPath: authorGuide }).sections[0]?.prose, 'App template');
  for (const documentPath of ['AGENTS.md', 'TOC.md']) {
    assert.equal(searchAureliaDocs(corpus, { query: 'AGENTS.md', documentPathPrefix: documentPath }).page.totalRows, 0);
    assert.throws(() => fetchAureliaDocs(corpus, { documentPath }), /Unknown Aurelia docs/);
  }
  assert.equal(corpus.markdownDocuments.length, 3);
});

void test('docs reads honor small positive budgets across prose and fences, not just entire documents', () => {
  const documentPath = 'router/sample.md';
  const corpus = docsFixture('# Intro\nA\n```ts\n📚BC\n```\n## More\nXYZ');
  for (const [maxChars, expected] of [[1, 'A'], [2, 'A'], [3, 'A📚'], [4, 'A📚B'], [5, 'A📚BC']] as const) {
    const result = fetchAureliaDocs(corpus, { documentPath, sectionAnchor: 'intro', maxChars });
    const section = result.sections[0]!;
    const fence = section.codeFences[0]!;
    assert.equal(result.maxChars, maxChars);
    assert.equal(section.prose + fence.code, expected);
    assert.equal(fence.truncated, maxChars < 5);
    assert.equal(section.truncated, maxChars < 5);
    assert.equal(result.truncated, maxChars < 5);
    const page = fetchAureliaDocs(corpus, { documentPath, maxChars });
    assert.equal(page.sections.length, 1);
    assert.equal(page.truncated, true);
  }
  assert.equal(fetchAureliaDocs(corpus, { documentPath, maxChars: 20000 }).maxChars, 12000);
  for (const maxChars of [NaN, Infinity, 0, -1, 1.1]) {
    assert.throws(() => fetchAureliaDocs(corpus, { documentPath, maxChars }), /positive integer/);
  }
});
