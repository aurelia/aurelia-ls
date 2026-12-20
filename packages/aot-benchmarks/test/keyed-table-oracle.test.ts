import { afterEach, expect, test, vi } from 'vitest';

import { assertOutcome } from '../fixtures/keyed-table/pages/keyed-table-page-harness.js';
import {
  KEYED_TABLE_PUBLIC_OPERATIONS,
  keyedTableBrowserOracle,
  keyedTableBrowserOutcomeReached,
  type KeyedTableOperationDescriptor,
} from '../src/keyed-table-scenarios.js';

// The page oracle and the Playwright-side oracle run in different realms.
// Give them the same ordered snapshots and node identities without timing a page.
class Icon {
  getAttribute(name: string) { return name === 'aria-hidden' ? 'true' : null; }
}

class Link {
  constructor(readonly textContent: string) {}
  querySelector() { return new Icon(); }
}

class Row {
  label: string;
  constructor(readonly id: number) {
    this.label = id % 2 === 0 ? 'big red desk' : 'small blue table';
  }
  selected = false;
  isConnected = true;
  readonly classList = { contains: (name: string) => name === 'danger' && this.selected };
  get cells() {
    return [
      { className: 'col-md-1', textContent: String(this.id) },
      { className: 'col-md-4', textContent: this.label, querySelector: () => new Link(this.label) },
      { className: 'col-md-1', querySelector: () => new Link('') },
      { className: 'col-md-6', textContent: '' },
    ];
  }
}

function snapshot(rows: Row[]) {
  return {
    rows: rows.map((node) => ({ id: node.id, label: node.label, selected: node.selected, node })),
    nodes: new Map(rows.map(row => [row.id, row])),
  };
}

function prime(operation: KeyedTableOperationDescriptor) {
  const size = operation.preparation.at(-1)!.resultingRowCount;
  const rows = Array.from({ length: size }, (_, i) => new Row(i + 1));
  class Body { children = rows; }
  class Table { querySelector() { return new Body(); } }
  vi.stubGlobal('HTMLAnchorElement', Link);
  vi.stubGlobal('HTMLSpanElement', Icon);
  vi.stubGlobal('HTMLTableRowElement', Row);
  vi.stubGlobal('HTMLTableElement', Table);
  vi.stubGlobal('HTMLTableSectionElement', Body);
  vi.stubGlobal('document', { querySelector: () => new Table(), querySelectorAll: () => rows });
  vi.stubGlobal('__aureliaKeyedTableOracleV1', undefined);
  const settled = () => keyedTableBrowserOutcomeReached(operation);
  expect(settled()).toBe(false);
  keyedTableBrowserOracle({ phase: 'prime', operation });
  expect(settled()).toBe(false);
  const before = snapshot(rows);
  return {
    rows,
    settled,
    external: () => keyedTableBrowserOracle({ phase: 'assert', operation }),
    page: () => assertOutcome(operation.id, before, snapshot(rows)),
  };
}

afterEach(() => { vi.unstubAllGlobals(); });

test.each(KEYED_TABLE_PUBLIC_OPERATIONS)('$id checks content as well as settlement and identity', (operation) => {
  const { rows, settled, external, page } = prime(operation);
  function rejectedByBoth(reason: RegExp) {
    const answers = [page, external].map((check) => {
      try { check(); return 'accepted'; }
      catch (error) { return String(error); }
    });
    expect(answers).toEqual([expect.stringMatching(reason), expect.stringMatching(reason)]);
  }
  const originalCount = rows.length;
  const detach = () => { for (const row of rows.splice(0)) row.isConnected = false; };
  const append = (count: number) => {
    for (let i = 1; i <= count; i++) rows.push(new Row(originalCount + i));
  };
  switch (operation.id) {
    case 'keyed-create-1k': append(1_000); break;
    case 'keyed-create-10k': append(10_000); break;
    case 'keyed-replace-1k': detach(); append(1_000); break;
    case 'keyed-update-tenth-10k':
      for (let i = 0; i < rows.length; i += 10) rows[i]!.label += ' !!!';
      break;
    case 'keyed-select-1k': rows[1]!.selected = true; break;
    case 'keyed-swap-1k': [rows[1], rows[998]] = [rows[998]!, rows[1]!]; break;
    case 'keyed-remove-1k': rows.splice(4, 1)[0]!.isConnected = false; break;
    case 'keyed-append-1k-to-10k': append(1_000); break;
    case 'keyed-clear-10k': detach(); break;
  }
  expect(settled()).toBe(true);
  if (['preserve-and-swap', 'preserve-survivors', 'append', 'preserve-and-select', 'preserve-and-update']
    .includes(operation.identityLaw)) {
    const row = rows[1]!;
    const label = row.label;
    row.label = 'small red chair'; // Valid label, same node, same id, wrong row content.
    expect(settled()).toBe(true);
    rejectedByBoth(/text|label|wrong row/u);
    row.label = label;
    rows[1] = Object.assign(new Row(row.id), { selected: row.selected, label });
    rejectedByBoth(/replaced/u);
    rows[1] = row;
  }
  if (['create', 'replace', 'append'].includes(operation.identityLaw)) {
    const last = rows.length - 1;
    const invert = () => { [rows[last], rows[last - 1]] = [rows[last - 1]!, rows[last]!]; };
    invert(); // Both ids are fresh. Only checking the earlier maximum would let this pass.
    expect(settled()).toBe(true);
    rejectedByBoth(/monotonic/u);
    invert();
  }
  expect(page).not.toThrow();
  expect(external().rows).toHaveLength(rows.length);
});
