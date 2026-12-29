import path from 'node:path';
import { expect, test } from 'vitest';

import { createSemanticRuntime } from '../src/api/runtime.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { sourceTextContentRevision } from '../src/kernel/source-text-revision.js';
import { renewTemplateDefinitions } from '../src/resources/template-renewal.js';
import { canonicalTypeSystemPath } from '../src/type-system/source-file-path.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const fixture = (name: string) => path.resolve(import.meta.dirname, '../fixtures/pressure', name);

test('renew every attached definition and contribution, but bind executable slots to the new evaluator', async () => {
  const root = fixture('template-overlay-type-errors');
  const overlay = new MutableProjectSourceOverlay();
  const authority = new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay));
  const owner = path.join(root, 'src/template-overlay-type-errors-app');
  const file = owner + '.html';
  const changed = new Set([canonicalTypeSystemPath(file)]);
  const body = '<import from="./kept"></import>📍<p>${message}</p>';
  overlay.write(file, body);
  overlay.write(owner + '.ts', `
    import {customElement} from '@aurelia/runtime-html';
    import template from './template-overlay-type-errors-app.html';
    @customElement({name:'ticket-board', template})
    @customElement({name:'earlier-board', template})
    export class TemplateOverlayTypeErrorsApp { message = 'current'; }
    @customElement({name:'ticket-item', capture: key => key === 'state', template})
    export class Item { static processContent() {return false;} }
  `);
  const runtime = await createSemanticRuntime({workspaceRoot: root, projectInputAuthority: authority});
  try {
    const open = () => runtime.openApp({analysisDepth:'binding-observation'});
    let prior = (await open()).emission.resources;
    expect(prior.readSupersededDefinitions()).toHaveLength(1);
    expect(prior.callableBindings.readBindings()).toHaveLength(2);
    for (const [from, to] of [[body, body + '!'], [body + '!', body]] as const) {
      overlay.write(file, to);
      authority.advance();
      const { emission } = await open();
      const project = emission.project;
      const renewed = renewTemplateDefinitions(prior, project, changed, {
        store: runtime.workspace.store, publication: runtime.workspace.store,
        evaluation: emission.evaluation, typeSystem: emission.typeSystem,
      });
      if (!renewed) throw new Error('Expected refreshed template bodies.');
      expect(renewed.definitions).toHaveLength(3);
      expect(renewed.records).toHaveLength(3);
      for (const record of renewed.records) {
        expect(record).toMatchObject({kind:'source-span-address', start:0, end:to.length});
      }
      for (const definition of renewed.definitions) {
        if (definition.type !== 'custom-element') throw new Error('Expected a custom element.');
        expect(definition.template).toBe(definition.contributions[0]!.template);
        expect(definition.template!.authoredSourceRevision).toBe(sourceTextContentRevision(to));
        expect(definition.template!.sourceMap).not.toBeNull();
        const attachment = renewed.resources.readDefinitionSourceAttachment(definition.productHandle)
          ?? renewed.resources.readSupersededDefinitionSourceAttachments().find(row => row.definitionProductHandle === definition.productHandle);
        expect(attachment?.templateSource).toMatchObject({start:0,end:to.length,oldText:to});
        expect(attachment?.projectInputRevision).toBe(project.inputGeneration.revision);
      }
      expect(renewed.resources.readDefinitionSourceAttachments()).toEqual(emission.resources.readDefinitionSourceAttachments());
      expect(renewed.resources.readSupersededDefinitionSourceAttachments())
        .toEqual(emission.resources.readSupersededDefinitionSourceAttachments());
      for (const {slot, target} of renewed.resources.callableBindings.readBindings()) {
        const previous = prior.callableBindings.target(slot)!;
        expect(target.value).not.toBe(previous.value);
        expect(target.receiver).toBe(emission.resources.callableBindings.target(slot)?.receiver);
        expect(target.value.environment.readValue('template')).toMatchObject({value: to});
        expect(previous.value.environment.readValue('template')).toMatchObject({value: from});
      }
      expect(prior.readDefinitionSourceAttachments().every(a => a.templateSource?.oldText === from)).toBe(true);
      prior = renewed.resources;
    }
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('a paired template renews body evidence only, not dependency, local or asset evidence', async () => {
  const root = fixture('resource-conventions-enabled');
  const file = path.join(root, 'src/convention-card.html');
  const changed = new Set([canonicalTypeSystemPath(file)]);
  const overlay = new MutableProjectSourceOverlay();
  const authority = new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay));
  const body = '<import from="./one.html"></import><p>${message}</p>';
  overlay.write(file, body);
  const runtime = await createSemanticRuntime({workspaceRoot:root, projectInputAuthority:authority});
  try {
    const old = (await runtime.openApp({analysisDepth:'binding-observation'})).emission;
    const read = async (text: string) => {
      overlay.write(file,text);
      authority.advance();
      const { emission } = await runtime.openApp({analysisDepth:'binding-observation'});
      return renewTemplateDefinitions(old.resources, emission.project, changed, {
        store: runtime.workspace.store, publication: runtime.workspace.store,
        evaluation: emission.evaluation, typeSystem: emission.typeSystem,
      });
    };
    expect(await read(body.replace('one','two'))).toBeNull();
    expect(await read(body + '<bindable name="extra"></bindable>')).toBeNull();
    expect(await read(body + '<template as-custom-element="test"></template>')).toBeNull();
    expect(await read(body + '<img src="./late.svg">')).toBeNull();
    const renewed = await read(body.replace('message','missing'));
    expect(renewed?.definitions).toHaveLength(1);
    expect(renewed?.records).toHaveLength(0);
    expect(renewed?.resources.readDefinitionSourceAttachments().find(a => a.templateSource?.sourceFilePath === file)
      ?.templateSource?.oldText).toContain('missing');
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);
