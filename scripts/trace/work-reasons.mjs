// Counts on completed batches, never paths, source ids or a row per edge.
// Counters live in the measured function, not in an ambient "last request".
import assert from 'node:assert/strict';

export const workReasons = {
  keys: ['type-system/project', 'configuration/application-entrypoint-preflight',
    'evaluation/module-graph', 'configuration/app-world-project-pass', 'configuration/app-analysis-computation'],
  instrument(key, body, mark) {
    assert(!body.includes('__traceWork'), 'Duplicate work hook');
    const replace = (anchor, text) => {
      assert.equal(body.split(anchor).length, 2, 'Work hook drift: ' + key + ' ' + anchor.slice(0, 60));
      body = body.replace(anchor, () => text);
    };
    const before = (anchor, text) => replace(anchor, text + '\n' + anchor);
    const after = (anchor, text) => replace(anchor, anchor + '\n' + text);

    if (key === 'type-system/project') {
      // Only count existing-source returns by this host during createProgram.
      // An offered script can still lose on package, language or host policy.
      const call = 'createTypeSystemCompilerHost(options, sourceFiles.byPath, overlaySourcesByPath, project.rootDir, inputReadScope, moduleResolver, templateImports)';
      const host = 'function createTypeSystemCompilerHost(options, byPath, overlaySourcesByPath, projectRootDir, inputReadScope, moduleResolver, templateImports)';
      before("const host = measureTypeSystemProjectPhase(phases, 'compiler-host',",
        'const __traceWork = { shared: 0, parsed: 0, declined: 0, generated: 0 };');
      for (const site of [call, host]) replace(site, site.slice(0, -1) + ', __traceWork)');
      const guard = '&& sameScriptPackage(script, input, matchedPackages))';
      replace(guard + '\n                    return script;', guard + ' { __traceWork.shared++; return script; }');
      after('const source = ts.createSourceFile(fileName, existing.text, input, true, kind);',
        'if (overlay != null) __traceWork.generated++; else {' +
        ' __traceWork.parsed++; if (typeof script === "object") __traceWork.declined++; }');
      before("const checker = measureTypeSystemProjectPhase(phases, 'checker',", [
        'if (templateImports != null) {',
        mark('compiler.overlay.script-returned', '__traceWork.shared'),
        mark('compiler.overlay.script-parsed', '__traceWork.parsed'),
        mark('compiler.overlay.offered-but-parsed', '__traceWork.declined'),
        mark('compiler.overlay.generated-parsed', '__traceWork.generated'),
        '}',
      ].join('\n'));
    }

    if (key === 'configuration/application-entrypoint-preflight') {
      before('if (directActivations.length <= 1) {', mark('preflight.direct.sources', 'directActivations.length'));
      after('if (directActivations.length <= 1) {', mark('preflight.direct.no-graph'));
      after('const graph = buildEvaluationModuleGraphForEntries(entryModuleKeys, host).graph;',
        mark('preflight.direct.graph-built'));
      before('for (const source of evaluation.sources) {', 'let __traceWorkSkipped = 0, __traceWorkScanned = 0;');
      after('&& !source.evaluation.invocations.some(invocation => invocation.node.getSourceFile() !== source.sourceFile)) {',
        '__traceWorkSkipped++;');
      before('const observations = recognition.recognize(new ConfigurationRecognitionContext(', '__traceWorkScanned++;');
      before("return summarizeApplicationEntrypoints(activationSources, 'evaluated-closed',",
        mark('preflight.evaluated.skipped', '__traceWorkSkipped') + '\n' +
        mark('preflight.evaluated.scanned', '__traceWorkScanned'));
    }

    if (key === 'evaluation/module-graph') {
      after('visitEntryOrigins(entries, accept) {', 'let __traceWorkPairs = 0;');
      after('accept(entry, key);', '__traceWorkPairs++;');
      const end = 'pending.push(normalizeModuleKey(target));\n                }\n            }\n        }';
      after(end, mark('graph.entry-module-pairs', '__traceWorkPairs'));
    }

    if (key === 'configuration/app-world-project-pass') {
      before('const computedObserverSources = deferObservers',
        'if (deferObservers) { ' + mark('observers.deferred') + ' } else { ' + mark('observers.eager') + ' }');
      const handoff = 'this.expandObservation(preTemplate, new AureliaAppAnalysisPhaseLocus(this.project.projectKey, AureliaAppAnalysisPhase.PreTemplate))';
      replace('? prior : ' + handoff + ';\n            }',
        '? (' + mark('observers.supplement-installed').slice(0, -1) + ', prior)' +
        ' : ' + handoff + ';\n            } else { ' + mark('observers.document-only') + ' }');
      before('throw new NeedsObserverSources();', mark('observers.lookup-required'));
    }

    if (key === 'configuration/app-analysis-computation') {
      before('return this.build(project, { ...options, documentProjection: false }, pass => pass.constructAndEmit());',
        mark('observers.retry-full'));
    }
    return body;
  },
};
