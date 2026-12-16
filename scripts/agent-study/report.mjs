import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { read } from './design.mjs';
import { blocks, editReport, packet, report, rows } from './results.mjs';
import { auditTemplate } from './evidence.mjs';

const { positionals: [plan, output], values } = parseArgs({
  allowPositionals: true, options: {
    decisions: { type: 'string' }, blind: { type: 'boolean' },
    audit: { type: 'string' }, 'audit-template': { type: 'boolean' },
  },
});
const study = read(plan);
const data = rows(study);
const matched = blocks(data, Object.keys(study.arms), study.screen?.jobs);
if ((values.audit || values['audit-template']) && !study.screen) throw new Error('Audits require an edit screen');
if ([values.blind, values.audit, values['audit-template']].filter(Boolean).length > 1) {
  throw new Error('Keep blind scoring and action audits separate');
}
let result;
if (values.blind) {
  result = data.map(packet).filter(p => p.criteria.length).sort((a, b) => a.id.localeCompare(b.id));
} else if (values['audit-template']) {
  result = auditTemplate(data);
} else {
  const decisions = values.decisions ? read(values.decisions) : {};
  const findings = study.screen
    ? editReport(study, data, decisions, values.audit ? read(values.audit) : undefined)
    : report(data, decisions);
  result = { blocks: matched, ...findings };
  if (study.screen && study.stack?.pin) {
    const { revision, pinSha256, archiveSha256, serverSha256, cliSha256, layout, coreSha256 } = study.stack.pin;
    result.candidate = { revision, pinSha256, archiveSha256, serverSha256, cliSha256, layout, coreSha256 };
  }
}
writeFileSync(output, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
console.log(values.blind ? result.length + ' masked answers' : values['audit-template']
  ? data.length + ' audit records' : JSON.stringify(result.summary));
