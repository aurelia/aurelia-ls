import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import {
  createSemanticRuntime, NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority,
  type SemanticTemplateRenameResult,
} from '../src/index.js';

test('a shadowed lookup constrains the destination without forcing different definitions to move together', async () => {
  const root = path.resolve(import.meta.dirname, '../fixtures/pressure/resource-registration-component-scopes');
  const local = path.join(root, 'src/owner-a.html');
  const global = path.join(root, 'src/component-scopes-app.html');
  const declarations = path.join(root, 'src/resources.ts');
  const normal = '<scope-card></scope-card><section AS-ELEMENT="scope-card"></section>';
  const files = new Map([
    [local, normal],
    [declarations, readFileSync(declarations,'utf8').replace("name: 'a-only'", "name: 'a-only', aliases: ['a-alias']")],
  ]);
  const runtime = await createSemanticRuntime({
    workspaceRoot: root, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost({
      readFile: file => files.get(path.resolve(file)), fileExists: file => files.has(path.resolve(file)) || undefined,
    })),
  });
  const open = () => runtime.openApp({analysisDepth:'binding-observation',includeAuthoringTemplates:true});
  let app = await open();
  const plan = (filePath: string, newName: string) => {
    const text = files.get(filePath) ?? readFileSync(filePath,'utf8');
    const offset = text.indexOf('scope-card') + 1;
    const lines = text.slice(0,offset).split('\n');
    return app.ask({kind:'template-rename', cursor:{filePath,offset,line:lines.length-1,character:lines.at(-1)!.length},
      newName}).value as SemanticTemplateRenameResult;
  };
  try {
    const owner = plan(local,'owner-a-card');
    expect(owner,owner.displayText).toMatchObject({status:'available'});
    expect(owner.edits.map(e => e.source?.path)).toEqual([
      'src/owner-a.html','src/owner-a.html','src/owner-a.html','src/resources.ts',
    ]);
    expect(owner.edits.map(e => e.oldText)).toEqual(Array(4).fill('scope-card'));
    const inherited = plan(global,'global-card');
    expect(inherited,inherited.displayText).toMatchObject({status:'available'});
    expect(inherited.edits).toHaveLength(5);
    expect(inherited.edits.some(e => e.source?.path === 'src/owner-a.html')).toBe(false);
    // B-only is visible in B but not in the local owner's scope. The global
    // resource, unlike the owner-local one, has to check B as well.
    expect(plan(local,'b-only').status).toBe('available');
    expect(plan(global,'b-only')).toMatchObject({reason:'name-conflict',edits:[]});
    for (const file of [local,global]) {
      expect(plan(file,'a-alias')).toMatchObject({reason:'name-conflict',edits:[]});
    }

    // A replacement of the local declaration must not leave the decoded
    // key behind to resolve to the global component after the rename.
    files.set(local, normal.replace('"scope-card"', '"scop&#101;-card"'));
    app = await open();
    const encoded = plan(local,'owner-a-card');
    expect(encoded,encoded.displayText).toMatchObject({status:'not-available',edits:[]});
    expect(encoded.displayText).toMatch(/as-element/i);
    expect(plan(global,'global-card').edits).toHaveLength(5);
    files.set(local, normal + '<section AS-ELEMENT="owner-&#97;-card"></section>');
    app = await open();
    expect(plan(local,'owner-a-card')).toMatchObject({reason:'name-conflict',edits:[]});
    files.set(local, normal);
    app = await open();
    expect(plan(local,'owner-a-card').edits).toEqual(owner.edits);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);
