import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { read } from './design.mjs';
import { blocks, packet, report, rows } from './results.mjs';

const { positionals: [plan, output], values } = parseArgs({
  allowPositionals: true, options: { decisions: { type: 'string' }, blind: { type: 'boolean' } },
});
const study = read(plan);
const data = rows(study);
const matched = blocks(data, Object.keys(study.arms), study.screen?.jobs);
const result = values.blind
  ? data.map(packet).filter(p => p.criteria.length).sort((a, b) => a.id.localeCompare(b.id))
  : { blocks: matched, ...report(data, values.decisions ? read(values.decisions) : {}) };
writeFileSync(output, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
console.log(values.blind ? result.length + ' masked answers' : JSON.stringify(result.summary));
