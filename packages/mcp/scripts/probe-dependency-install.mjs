import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cliCheck, task } from './probe-public.mjs';
import { probeMember } from './probe-public-workspace.mjs';
import { templateFile } from './probe-saved-template-diagnostics.mjs';

const fixture = fileURLToPath(new URL('../../semantic-runtime/fixtures/pressure/app-pattern-minimal-app/', import.meta.url));

/** Neither the tools install nor a previous call may supply the app's missing dependencies. */
export async function probeDependencyInstall(client, expert, launch, typescriptVersion, installApplication) {
  const workspaceRoot = await realpath(await mkdtemp(path.join(os.tmpdir(), 'au-mcp dependency ')));
  try {
    await cp(path.join(fixture, 'src'), path.join(workspaceRoot, 'src'), { recursive: true });
    await cp(path.join(fixture, 'tsconfig.json'), path.join(workspaceRoot, 'tsconfig.json'));
    const manifest = JSON.parse(await readFile(path.join(fixture, 'package.json'), 'utf8'));
    manifest.dependencies.aurelia = '2.0.0-rc.2';
    manifest.devDependencies.typescript = typescriptVersion;
    await writeFile(path.join(workspaceRoot, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');

    const templatePath = 'src/app.html';
    const original = await readFile(path.join(workspaceRoot, templatePath), 'utf8');
    const template = original.replace('${message}', '${missingMessage}');
    assert.notEqual(template, original, 'fixture still binds the declared message');
    await writeFile(path.join(workspaceRoot, templatePath), template);
    const start = template.indexOf('missingMessage');

    async function query(queryKind, sourceFilePath) {
      const reply = await expert.callTool({
        name: 'aurelia_app_query',
        arguments: { workspaceRoot, queryKind, sourceFilePath, page: { size: 50 } },
      });
      assert(!reply.isError, reply.content?.[0]?.text);
      const answer = reply.structuredContent?.value;
      assert.equal(answer?.result, 'answered', answer?.summary);
      return answer.value;
    }

    function expectMissingMember(diagnostics) {
      assert(diagnostics.rows.some(row => row.diagnosticKind === 'missing-expression-member'
        && row.source?.path === templatePath && row.source.start === start && row.source.end === start + 'missingMessage'.length),
      'the source-local template member has an exact diagnostic independent of package installation');
    }

    async function checkBothSurfaces() {
      expectMissingMember(await query('app-diagnostics', templatePath));
      const template = await task(client, 'aurelia_check', { workspaceRoot, filePath: templatePath });
      assert.equal(template.value.templateScope.representation, 'represented');
      expectMissingMember(template.value);
      return (await task(client, 'aurelia_check', { workspaceRoot, filePath: 'src/app.ts' })).value;
    }

    const before = await query('typescript-diagnostics', 'src/app.ts');
    assert.equal(before.typeScript.versionRelation, 'workspace-not-found');
    assert.equal(before.typeScript.workspace, null);
    assert(before.rows.some(row => row.code === 2307 && row.message.includes("'aurelia'") && row.source?.path === 'src/app.ts'),
      'TypeScript reports the missing declared Aurelia package on its import');
    const missing = await checkBothSurfaces();
    assert.equal(missing.typeScript.versionRelation, 'workspace-not-found');
    assert(missing.rows.some(row => row.typeScriptDiagnosticCode === 2307 && row.summary.includes("'aurelia'")));

    await installApplication(workspaceRoot);

    const after = await query('typescript-diagnostics', 'src/app.ts');
    assert.equal(after.typeScript.workspace?.version, typescriptVersion);
    assert.equal(after.typeScript.versionRelation, 'same-version-different-package');
    assert.deepEqual(after.rows, [], 'installing dependencies withdraws the missing-import diagnosis without a server restart');
    const installed = await checkBothSurfaces();
    assert.equal(installed.typeScript.versionRelation, 'same-version-different-package');
    assert.equal(installed.typeScript.workspace.version, typescriptVersion);
    const analyzer = await realpath(path.join(launch.cwd, 'node_modules/typescript/package.json'));
    const application = await realpath(path.join(workspaceRoot, 'node_modules/typescript/package.json'));
    assert.notEqual(analyzer, application);
    assert.equal(await realpath(installed.typeScript.analyzer.packageJsonPath), analyzer);
    assert.equal(await realpath(installed.typeScript.workspace.packageJsonPath), application);
    assert.deepEqual(installed.rows, [], 'The task check must withdraw the missing import too');
    const cli = cliCheck(launch, workspaceRoot, templatePath);
    expectMissingMember(cli.value);
    assert.deepEqual(cli.value.typeScript, installed.typeScript);

    await writeFile(path.join(workspaceRoot, templatePath), original);
    await probeMember(client, await templateFile(workspaceRoot, templatePath), 'src/app.ts');
    return {
      typescript: typescriptVersion,
      before: missing.typeScript.versionRelation,
      after: installed.typeScript.versionRelation,
      withdrawn: 'TS2307',
      retained: { member: 'missingMessage', path: templatePath, start, end: start + 'missingMessage'.length },
    };
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
}
