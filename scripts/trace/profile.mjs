// Separate runs: there is no legitimate join between a sample and an
// interval from a different server process, even on an identical replay.
import assert from 'node:assert/strict';
import { SourceMap } from 'node:module';
import { occupancy } from './occupancy.mjs';

// Persist just the mapping for sampled nodes, not a copy of the source map
// (which can include code, paths and third-party package contents).
export function mapFrames(frames, map) {
  const mapped = [];
  const sources = new SourceMap(map);
  for (const { id, category, line, column } of frames) {
    if (category === 'server' && line >= 0 && column >= 0) {
      const location = sources.findEntry(line, column);
      const file = location?.originalSource?.replaceAll('\\', '/');
      // Keep package-relative module identities from OUR compiler output only.
      const owner = file?.match(/(?:^|\/)packages\/((?:semantic-runtime|language-server)\/(?:src|out)\/[\w./-]+\.[jt]s)$/)?.[1];
      if (owner && !owner.includes('..')) mapped.push([id, owner, location.originalLine + 1]);
    }
  }
  return mapped;
}

export function sampleSummary({ frames, mode, samples, gc, start, end, clockErrorMs, dropped, mapped }, calls) {
  assert(Object.values(dropped).every(n => n === 0), 'Incomplete V8 sample tree');
  assert(Number.isFinite(start) && end > start && Number.isFinite(clockErrorMs) && clockErrorMs >= 0);
  const owners = new Map(mapped);
  const sites = new Map(mapped.map(([id, name, line]) => [id, name + ':' + line]));
  const seen = new Set();
  for (const { id, parent } of frames) {
    assert(!seen.has(id) && (parent == null || seen.has(parent)), 'Broken frame tree');
    seen.add(id);
    if (!owners.has(id)) {
      owners.set(id, owners.get(parent));
      sites.set(id, sites.get(parent));
    }
  }
  const leaves = new Map();
  const buckets = new Map();
  function add(bucket, frame, weight) {
    assert(frame && Number.isFinite(weight) && weight > 0);
    leaves.set(frame.category, (leaves.get(frame.category) ?? 0) + weight);
    const key = owners.get(frame.id) ?? frame.category;
    const rows = buckets.get(bucket) ?? { modules: new Map(), locations: new Map() };
    rows.modules.set(key, (rows.modules.get(key) ?? 0) + weight);
    const site = sites.get(frame.id);
    if (site) rows.locations.set(site, (rows.locations.get(site) ?? 0) + weight);
    buckets.set(bucket, rows);
  }
  let total = 0;
  if (mode === 'cpu') {
    const byId = new Map(frames.map(f => [f.id, f]));
    for (const { at, id } of samples) {
      assert(Number.isFinite(at));
      const left = at - clockErrorMs, right = at + clockErrorMs;
      const candidates = calls.filter(r => left <= r.end && right >= r.start);
      const [hit] = candidates;
      const phase = left < start || right > end ? 'instrument edges'
        : !hit ? 'outside requests'
        : candidates.length > 1 || left <= hit.start || right >= hit.end ? 'ambiguous'
        : hit.step;
      add(phase, byId.get(id), 1);
      total++;
    }
  } else {
    assert.equal(mode, 'allocation');
    for (const frame of frames) {
      if (!frame.bytes) continue;
      add('whole run', frame, frame.bytes);
      total += frame.bytes;
    }
  }
  const overlaps = occupancy(gc.map(event => ({ ...event, kind: 'scope' })));
  const gcByStep = calls.map(({ step, start, end }) => ({ step, overlapMs: overlaps([{ start, end }]).observedMs }));
  return {
    mode, unit: mode === 'cpu' ? 'samples' : 'sampled bytes', total, clockErrorMs,
    leaves: Object.fromEntries(leaves), gcEvents: gc.length, gcUnionMs: overlaps([{ start, end }]).observedMs, gcByStep,
    byStep: [...buckets].map(([step, rows]) => ({
      step, owners: [...rows.modules].sort((a, b) => b[1] - a[1]),
      hotSites: [...rows.locations].sort((a, b) => b[1] - a[1]).slice(0, 20),
    })),
  };
}
