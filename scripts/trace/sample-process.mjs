// Preload only in a third, synthetic server process; never time a
// workload with a profiler attached and call it the normal build.
import { startSampling } from './sampling.mjs';

const stop = await startSampling(process.env.LS_LAB_SAMPLE);
process.once('message', async message => {
  if (message !== 'export-samples') return;
  process.send(await stop());
});
process.channel.unref();
