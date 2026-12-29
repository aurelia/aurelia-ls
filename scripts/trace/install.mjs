// Built into the disposable observed server only. Keep export off the
// measured path. A Worker has no extra message protocol; use a marker
// after the last visible action. Stdio gets an out-of-band IPC signal.
import fs from 'node:fs';
import path from 'node:path';
import { createRecorder, observeFiles } from './recorder.mjs';

export function install({ marker, files, ...options }) {
  const clock = createRecorder(options);
  const exists = fs.existsSync;
  const restore = files ? observeFiles(clock) : () => {};
  if (marker) {
    const timer = setInterval(() => {
      if (!exists(path.join(marker, 'finished'))) return;
      clearInterval(timer);
      restore();
      const tmp = path.join(marker, 'trace.tmp');
      fs.writeFileSync(tmp, JSON.stringify(clock.snapshot()), { flag: 'wx' });
      fs.renameSync(tmp, path.join(marker, 'trace.json'));
    }, 350);
    timer.unref();
  } else {
    process.once('message', message => {
      if (message !== 'export-trace') return;
      restore();
      process.send(clock.snapshot());
    });
    process.channel?.unref();
  }
  return clock;
}
