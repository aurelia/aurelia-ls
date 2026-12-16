import path from 'node:path';
import { expect, test } from 'vitest';
import {
  createSemanticRuntime, NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority,
} from '../src/index.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

test('checks mixed select options against the actual writeback destination and mode', async () => {
  const root = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-convention-minimal-app');
  const filePath = 'src/my-app.html';
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(path.join(root, 'src/my-app.ts'), `
    import { customElement, valueConverter } from 'aurelia';
    import template from './my-app.html';
    @valueConverter('asText') class AsText {
      toView(value: string) { return value; }
      fromView(value: unknown): string { return String(value); }
    }
    @valueConverter('asNumber') class AsNumber {
      toView(value: string) { return value; }
      fromView(value: unknown): number { return Number(value); }
    }
    @valueConverter('display') class Display {
      toView(value: unknown): string { return String(value); }
    }
    @valueConverter('same') class Same {
      toView(value: unknown): string { return String(value); }
      fromView<T>(value: T): T { return value; }
    }
    @valueConverter('labels') class Labels {
      toView(value: string[]) { return value; }
      fromView(): string { return 'ok'; }
    }
    @valueConverter('choices') class Choices {
      toView(value: (string | number)[]) { return value; }
      fromView(): boolean { return false; }
    }
    @customElement({ name: 'my-app', dependencies: [AsText, AsNumber, Display, Same, Labels, Choices], template })
    export class MyApp {
      title = ''; fromSelect = ''; outbound = ''; exact: '' | 2 = ''; narrow: '' | 1 = '';
      flag = ''; required = ''; quoted = ''; id = 2; peer = ''; suggestions = ['One', 'Two'];
      formatted = ''; numeric = ''; unresolved = ''; missingOption = ''; converted = 1;
      passText: '' | 'x' = ''; passSafe: '' | 'y' = ''; passFrom: '' | 'x' = ''; passOpen = 1;
      generic: '' | 'x' = ''; genericOpen = 1; chain = '';
      digits = ''; literalText: 'x' = 'x'; texts = ''; many: (string | number)[] = [];
      record = ''; manyTexts: string[] = []; manyRecords: string[] = [];
      manyNumbers: number[] = []; labels: string[] = []; choices: (string | number)[] = [];
      multiple = false;
      either: string | number | (string | number)[] = '';
      scalarOnly: string | number | string[] = '';
      arrayOnly: string | (string | number)[] = '';
    }`);
  const placeholder = '<option value="">Custom title</option>';
  const mixed = placeholder + '<option model.bind="2">Two</option>';
  const open = mixed + '<option model.bind="missing.key">?</option>';
  const synthetic = placeholder + '<option model.bind="{key: id}">Object</option>';
  const strings = placeholder + `<option model.bind="'y'">Choice</option>`;
  const markup = [
    `<select value.bind="title">${placeholder}<option repeat.for="item of suggestions" model.bind="2">\${item}</option></select>`,
    `<select value.from-view="fromSelect">${mixed}</select>`,
    `<select value.to-view="outbound">${mixed}</select>`,
    `<select value.bind="exact">${mixed}</select>`,
    `<select value.bind="narrow">${mixed}</select>`,
    `<select value.bind="flag"><option model.bind="true">Yes</option>${placeholder}</select>`,
    `<select value.bind="required">${placeholder}<option model.bind="null">None</option></select>`,
    `<select value.bind="quoted"><option model.bind="'2'">Text</option><option model.bind="id">Number</option></select>`,
    `<select value.bind="peer">${placeholder}<option repeat.for="item of suggestions" value.bind="item">Text</option></select>`,
    `<select value.bind="formatted | asText">${mixed}</select>`,
    `<select value.bind="numeric | asNumber">${mixed}</select>`,
    `<select value.bind="unresolved | missingConverter">${mixed}</select>`,
    `<select value.bind="missingOption">${open}</select>`,
    `<select value.bind="converted | asText">${open}</select>`,
    `<select value.bind="passText | display">${strings}</select>`,
    `<select value.bind="passSafe | display">${strings}</select>`,
    `<select value.from-view="passFrom | display">${strings}</select>`,
    `<select value.bind="passOpen | display">${open}</select>`,
    `<select value.bind="generic | same">${strings}</select>`,
    `<select value.bind="genericOpen | same">${open}</select>`,
    `<select value.bind="chain | asText | display">${mixed}</select>`,
    '<select value.bind="digits"><option value="2">Text</option><option model.bind="2">Number</option></select>',
    '<select value.bind="literalText"><option value="x">X</option><option value="y">Y</option></select>',
    `<select value.bind="texts">${placeholder}<option value.bind="2">Two</option></select>`,
    `<select multiple value.bind="many">${mixed}</select>`,
    `<select multiple value.bind="manyTexts">${placeholder}<option model.bind="id">Two</option></select>`,
    `<select value.bind="record">${synthetic}</select>`,
    `<select multiple value.bind="manyRecords">${synthetic}</select>`,
    '<select multiple value.bind="manyNumbers"><option model.bind="2"></option><option model.bind="{id: id}"></option></select>',
    `<select multiple value.bind="labels | labels">${mixed}</select>`,
    `<select multiple value.bind="choices | choices">${mixed}</select>`,
    `<select multiple.bind="multiple" value.bind="either">${mixed}</select>`,
    `<select multiple.bind="multiple" value.bind="scalarOnly">${mixed}</select>`,
    `<select multiple.bind="multiple" value.bind="arrayOnly">${mixed}</select>`,
  ].join('\n');
  overlay.write(path.join(root, filePath), markup);
  const runtime = await createSemanticRuntime({
    workspaceRoot: root,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  try {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const rows = app.bindingDataFlows({ size: 256 }).value.rows;
    const flow = (name: string) => {
      const selected = rows.filter(row => row.sourceName === name);
      expect(selected, name).toHaveLength(1);
      return selected[0]!;
    };
    const title = flow('title');
    const channel = app.bindingValueChannels({ size: 256 }).value.rows.find(row =>
      row.channelKind === 'select-single-option-value' && row.source?.start === title.source?.start);
    expect(channel).toMatchObject({ valueDomain: [''], primitiveValueDomainDisplays: ['""', '2'] });
    const rejected = [
      'title', 'fromSelect', 'narrow', 'flag', 'required', 'quoted', 'numeric', 'converted',
      'passText', 'passFrom', 'generic', 'digits', 'literalText',
    ];
    for (const name of rejected) {
      expect(flow(name), name).toMatchObject({
        targetToSourceAssignable: false, sourceAssignmentReasonKinds: ['target-to-source-type-mismatch'],
      });
    }
    expect(flow('outbound')).toMatchObject({ direction: 'source-to-target', targetToSourceAssignable: null });
    expect(flow('exact').targetToSourceAssignable).toBe(true);
    expect(flow('texts').targetToSourceAssignable).toBe(true);
    expect(flow('many')).toMatchObject({
      valueChannelKind: 'select-multiple-option-values', targetToSourceAssignable: true, sourceAssignmentKind: null,
    });
    expect(flow('manyTexts')).toMatchObject({
      valueChannelKind: 'select-multiple-option-values', targetToSourceAssignable: false, sourceAssignmentKind: null,
    });
    expect(flow('labels')).toMatchObject({ targetToSourceAssignable: false, sourceAssignmentKind: null });
    expect(flow('choices')).toMatchObject({ targetToSourceAssignable: true, sourceAssignmentKind: null });
    for (const name of ['record', 'manyRecords', 'manyNumbers']) {
      expect(flow(name)).toMatchObject({ openReason: expect.any(String), targetToSourceAssignable: null });
    }
    expect(flow('either')).toMatchObject({
      valueChannelKind: 'select-dynamic-option-value', targetToSourceAssignable: true, openReason: null,
    });
    for (const name of ['scalarOnly', 'arrayOnly']) {
      expect(flow(name)).toMatchObject({
        valueChannelKind: 'select-dynamic-option-value', openReason: expect.any(String),
        sourceToTargetAssignable: null, targetToSourceAssignable: null,
      });
    }
    expect(flow('peer')).toMatchObject({ targetToSourceValueType: 'string', targetToSourceAssignable: true });
    expect(flow('formatted')).toMatchObject({ targetToSourceValueType: 'string', targetToSourceAssignable: true });
    expect(flow('numeric').targetToSourceValueType).toBe('number');
    expect(flow('unresolved')).toMatchObject({ targetToSourceValueType: null, targetToSourceAssignable: null });
    expect(flow('missingOption').openReason).toBeTruthy();
    expect(flow('missingOption').targetToSourceAssignable).toBeNull();
    expect(flow('converted').targetToSourceValueType).toBe('string');
    expect(flow('passSafe').targetToSourceAssignable).toBe(true);
    expect(flow('passOpen').targetToSourceAssignable).toBeNull();
    expect(flow('genericOpen').targetToSourceAssignable).toBeNull();
    expect(flow('chain')).toMatchObject({ targetToSourceValueType: 'string', targetToSourceAssignable: true });

    const warnings = app.appDiagnostics({ kind: 'app-diagnostics', sourceFile: { filePath }, page: { size: 100 } })
      .value.rows.filter(row => row.diagnosticKind === 'binding-source-assignment-strictness');
    expect(warnings.map(row => markup.slice(row.source!.start!, row.source!.end!)).sort()).toEqual(rejected.sort());
    const cursor = async (character: number) => {
      const answer = await runtime.templateCursorInfo({ cursor: { filePath, line: 0, character } });
      return answer.value.diagnostics.map(row => row.diagnosticKind);
    };
    expect(await cursor(markup.indexOf('value.bind'))).toEqual([]);
    expect(await cursor(markup.indexOf('title'))).toEqual(['binding-source-assignment-strictness']);
  } finally {
    runtime.retireWorkspaceIncarnation();
  }
}, 30_000);
