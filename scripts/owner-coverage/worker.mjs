import { writeFileSync } from 'node:fs';
import path from 'node:path';

const { directory } = JSON.parse(process.env.AURELIA_OWNER_RUN);
writeFileSync(path.join(directory, 'worker.json'), JSON.stringify({
  pid: process.pid, parent: process.ppid,
}), { flag: 'wx' });
