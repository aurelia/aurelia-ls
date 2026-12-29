// Offline drill-down. Render only result classifications and aggregate costs,
// never the wire payloads, recordings, V8 frames or absolute clock origins.
const esc = s => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const fmt = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function ms(n) {
  if (!Number.isFinite(n)) return '—';
  if (n && Math.abs(n) < 0.005) return n < 0 ? '−<0.01' : '<0.01';
  return fmt.format(n);
}
const duration = n => esc(ms(n)) + ' ms';
const pct = (n, scale) => scale > 0 ? (Math.min(1, Math.max(0, n / scale)) * 100).toFixed(3) : 0;
const note = text => `<p>${text}</p>`;
const fold = (label, body) => `<details><summary>${label}</summary>${body}</details>`;
const range = pair => pair ? `${esc(ms(pair[0]))} to ${duration(pair[1])}` : 'unknown';

function budget(items, scale) {
  return `<dl>${items.map(([name, value]) => `<div><dt>${esc(name)}</dt>
    <dd style="--pct:${pct(value, scale)}%">${duration(value)}</dd></div>`).join('')}</dl>`;
}

function editorSteps(join, baseline, peers) {
  return join.gestures.map((g, i) => {
    const read = join.reads.find(r => r.logicalRequest === g.logicalRequest);
    const control = baseline.gestures[i];
    const item = { name: g.name, time: g.elapsedMs, base: control?.name === g.name ? control.elapsedMs : null,
      outcome: g.delivered ? 'delivered' : [g.status, g.outcome].filter(Boolean).join(' · '), slots: [], body: '' };
    if (!g.delivered) {
      item.body = note('No verified gesture-to-handler join. Inspect the individual messages below.');
      return item;
    }
    const parts = [['Outside the provider', g.outsideProviderMs], ['Provider outside RPCs', read.outsideRpcMs]];
    const waits = Object.entries(read.waitsMs).map(([name, n]) => `${esc(name)}: ${duration(n)}`);
    const notes = waits.length ? [note('Waits (not additive) · ' + waits.join(' · '))] : [];
    for (const a of read.attempts) {
      item.slots.push(a.slot);
      const label = 'RPC ' + a.attempt + ' · ';
      parts.push([label + 'transfer residual', a.transferResidualMs], [label + 'Worker queue', a.queueMs],
        [label + 'handler', a.serviceMs]);
      const overlaps = a.overlaps.map(o => {
        const id = peers.get(o.seq);
        const link = id ? `<a href="#${id}">${esc(o.method)}</a>` : esc(o.method);
        return note(`${link} overlapped ${range(o.beforeReceiptMs)} before receipt and ${duration(o.inQueueMs)} in queue.`);
      });
      const retry = a.withdrawnBeforeRetry ? ' Withdrawn before retry: ' + esc(a.withdrawnBeforeRetry) + '.' : '';
      notes.push(note(`${esc(label)}post to receipt: ${range(a.postToReceiptMs)}.${retry}`), ...overlaps);
    }
    item.body = budget(parts, g.elapsedMs) + notes.join('');
    return item;
  });
}

function stdioSteps(join, baseline, client) {
  return join.map((c, i) => {
    const control = baseline.requests[i];
    const outcome = client.results.find(t => t.step === c.step)?.outcome;
    return {
      name: c.step, time: c.clientMs, base: control?.step === c.step ? control.end - control.start : null,
      outcome: [c.status, outcome, c.code].filter(x => x != null).join(' · '), slots: c.slot ? [c.slot] : [],
      body: c.status === 'joined'
        ? budget([['Before dispatch', c.beforeMs], ['Handler', c.serverMs], ['After handler', c.afterMs]], c.clientMs)
        : note('No complete handler interval. Unobserved time is not a zero-cost answer.'),
    };
  });
}

function costs(rows, scale) {
  const sorted = rows.sort((a, b) => b.exclusiveMs - a.exclusiveMs || b.inclusiveMs - a.inclusiveMs);
  const table = entries => `<div class="scroll"><table><thead><tr><th>Operation</th><th>Calls</th>
    <th>Own ms</th><th>Of which FS</th><th>Incl. children</th></tr></thead><tbody>${entries.map(t =>
    `<tr><th scope="row"><small>${esc(t.kind)}</small> ${esc(t.name)}</th><td>${esc(t.calls)}</td>
     <td class="own" style="--pct:${pct(t.exclusiveMs, scale)}%">${esc(ms(t.exclusiveMs))}</td>
     <td>${esc(ms(t.exclusiveFsMs))}</td><td>${esc(ms(t.inclusiveMs))}</td></tr>`).join('')}</tbody></table></div>`;
  return table(sorted.slice(0, 10)) + (rows.length > 10
    ? fold(`Show the other ${rows.length - 10} operations`, table(sorted.slice(10))) : '');
}

function handler(row) {
  const { cost, decisions, slot, method, direction, outcome } = row;
  const title = `<h3 id="slot-${Number(slot)}">#${esc(slot)} · ${esc(method)}</h3><small>${esc(direction)} · ${esc(outcome ?? 'handler')}</small>`;
  if (!cost) return title + note('Still pending at capture.');
  const { elapsedMs, coveredMs, gapMs, ambiguousMs, fsMs, fsAmbiguousMs, totals } = cost;
  const owners = totals.filter(t => t.kind !== 'fs');
  const overlap = row.gapOverlap;
  const origin = overlap?.sources.map(t =>
    (t.slot ? '#' + Number(t.slot) : 'unowned') + ': ' + duration(t.observedMs));
  const files = totals.filter(t => t.kind === 'fs');
  const consumers = (cost.fsConsumers ?? []).map(t =>
    `<tr><th scope="row">${esc(t.name ?? t.kind)}</th><td>${esc(t.operation ?? 'ambiguous')}</td><td>${esc(t.calls)}</td><td>${duration(t.ms)}</td></tr>`);
  const marks = decisions.map(d => `<li><time>${duration(d.at - row.start)}</time>${esc(d.reason)}` +
    (d.count === undefined ? '' : `: <b>${esc(d.count)}</b>`) + '</li>');
  return title + `<strong>${duration(elapsedMs)}</strong>` +
    note(`${duration(coveredMs)} attributed + ${duration(gapMs)} gap + ${duration(ambiguousMs)} ambiguous.
      Filesystem: ${duration(fsMs)} inside this interval, not extra.`) +
    (origin?.length ? note(`During ${duration(overlap.observedMs)} of the gap, late or unowned work was observed.
      Sources may overlap: ${origin.join(' · ')}. This is not proof of blocking.`) : '') +
    (owners.length ? costs(owners, elapsedMs) : '') +
    (files.length ? fold('Filesystem operations · ' + duration(fsMs),
      costs(files, fsMs) + note('Ambiguous filesystem overlap: ' + duration(fsAmbiguousMs))) : '') +
    (consumers.length ? fold('Which operations needed these files?',
      '<div class="scroll"><table><thead><tr><th>Consumer</th><th>FS operation</th><th>Calls</th><th>Own FS</th></tr></thead><tbody>'
      + consumers.join('') + '</tbody></table></div>') : '') +
    (marks.length ? fold(`${marks.length} decisions · offset from dispatch`, `<ol>${marks.join('')}</ol>`) : '') +
    note(`Observed after this handler: ${duration(row.after.observedMs)}.
      Overlap with late or unowned work: ${duration(row.unrelatedOrLate.observedMs)}. Neither is an additional charge.`);
}

function profile(p) {
  const list = rows => `<ol>${rows.map(([name, count]) => `<li><b>${esc(count)}</b>${esc(name)}</li>`).join('')}</ol>`;
  const rows = p.byStep.map(({ step, owners, hotSites }) => {
    const n = owners.reduce((sum, [, count]) => sum + count, 0);
    const gc = p.gcByStep.find(g => g.step === step)?.overlapMs;
    return fold(`${esc(step)} · ${esc(n)} ${esc(p.unit)}`,
      (gc != null ? note('GC overlap: ' + duration(gc)) : '') +
      (hotSites?.length ? fold('Top mapped calling frames (function locations, not executing lines)', list(hotSites)) : '') +
      list(owners));
  });
  return `<h3>${esc(p.mode)} · ${esc(p.total)} ${esc(p.unit)}</h3>` +
    note(`Separate replay. Not handler milliseconds. Clock margin: ${duration(p.clockErrorMs)}.
      ${esc(p.gcEvents)} GC events, ${duration(p.gcUnionMs)} total observed GC union.`) + rows.join('');
}

export function render({ build, report, baseline, client, profiles = [], calls }) {
  const files = calls?.rows.filter(r => r.kind === 'fs');
  const count = field => files.reduce((total, row) => total + row[field], 0);
  const { rows, join } = report;
  const editor = !Array.isArray(join);
  const name = editor ? 'VS Code ' + build.editor : 'stdio · ' + build.scenario;
  const bySlot = new Map(rows.map(r => [r.slot, r]));
  const peers = new Map(rows.filter(r => r.direction === 'request' && r.seq != null)
    .map(r => [r.seq, 'slot-' + Number(r.slot)]));
  const steps = editor ? editorSteps(join, baseline, peers) : stdioSteps(join, baseline, client);
  const claimed = new Set(steps.flatMap(s => s.slots));
  const other = rows.filter(r => !claimed.has(r.slot)).map(r => ({
    name: '#' + r.slot + ' ' + r.method, time: r.cost?.elapsedMs,
    outcome: r.pending ? 'pending' : r.direction, slots: [r.slot], body: '',
  }));
  const pages = [...steps, ...other];
  // Open the longest offered step, not a coincident background interval.
  const first = steps.reduce((best, page) => (page.time ?? 0) > (best?.time ?? -1) ? page : best, null) ?? pages[0];
  const nav = items => items.map(p => `<a href="#${p.id}"><span>${esc(p.name)}</span><b>${duration(p.time)}</b></a>`).join('');
  const articles = pages.map((p, i) => {
    p.id = 'step-' + i;
    const seen = p.slots.map(slot => bySlot.get(slot)).filter(Boolean);
    return `<article id="${p.id}" tabindex="-1" class="${p === first ? 'default' : ''}">
      <a href="#steps" class="back">All steps</a>
      <small>${i < steps.length ? editor ? 'Visible gesture' : 'Client request' : 'Other message'} · ${esc(p.outcome)}</small>
      <h2>${esc(p.name)}</h2>
      ${i < steps.length ? `<strong>${duration(p.time)}</strong> observed · ${duration(p.base)} control` : ''}
      ${p.body}${seen.map(handler).join('')}</article>`;
  });
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
  <title>Aurelia LS · ${esc(name)} trace</title><style>${css}</style>
  <header><small>Aurelia LS / execution trace</small><h1>${esc(name)}</h1>
    ${Number.isFinite(client?.hostBusy) && Number.isFinite(baseline.hostBusy)
      ? 'Host busy: ' + Math.round(100 * client.hostBusy) + '% observed · ' + Math.round(100 * baseline.hostBusy) + '% control<br>' : ''}
    ${esc(report.used)} spans · ${esc(report.open)} open · ${report.complete ? 'recording reconciled' : 'partial recording'}
    ${files ? note(`All slots: ${count('closed')} closed FS calls, including ${count('sameTick')} on one clock tick.
      Only positive durations contribute to the tables.`) : ''}
    ${editor ? ' · clock ' + esc(join.clock.status) + ' (' + duration(join.clock.widthMs) + ' window)' +
      ' · ' + esc(join.omittedReads) + ' omitted reads' : ''}
    ${fold('Reading this trace', note('Select a step. Each bar is a share of its own interval. Own time excludes nested work; inclusive rows overlap. Async lifetimes measure elapsed time, not CPU. Overlap does not prove blocking.') +
    note('Control and observed are separate runs, not a speed ranking. Residuals are signed: replies may precede the end of bookkeeping. Values are rounded individually.') +
    note('Late and unowned union: ' + duration(report.lateAndUnowned.observedMs) + '. Node ' + esc(build.node) +
      ' · control ' + esc(build.hashes.control.slice(0, 12)) + ' · observed ' + esc(build.hashes.server.slice(0, 12))))}
  </header>
  <main><nav id="steps" aria-label="Trace steps"><h3>${editor ? 'Gestures' : 'Client requests'}</h3>${nav(steps)}
    ${other.length ? '<h3>Other messages</h3>' + nav(other) : ''}
    ${profiles.length ? '<a href="#samples">V8 samples</a>' : ''}</nav>
    <section>${articles.join('')}${profiles.length ? `<article id="samples" tabindex="-1"><a href="#steps" class="back">All steps</a><h2>V8 samples</h2>${profiles.map(profile).join('')}</article>` : ''}</section>
  </main></html>`;
}

const css = `
*{box-sizing:border-box}
body{background:#f4f6f7;color:#152e3b;margin:auto;padding:2rem 3vw;max-width:84rem;font:15px/1.5 system-ui,sans-serif;font-variant-numeric:tabular-nums}
h1,h2,h3,p{margin:0 0 .45rem}h1,h2{letter-spacing:-.035em}h2{font-size:2rem}h3{margin-top:1.6rem}
p{color:#415566;margin-top:.7rem}small{color:#476075;letter-spacing:.065em;text-transform:uppercase;font-size:.73rem}
main{margin-top:1.5rem;display:grid;grid-template-columns:17rem minmax(0,1fr);gap:1.5rem;align-items:start}
nav{position:sticky;top:1rem;overflow:auto;max-height:92vh;padding-right:.5rem}nav h3:first-child{margin-top:0}
a,summary{color:#00675c;text-underline-offset:.2rem;cursor:pointer}nav a{display:flex;justify-content:space-between;gap:.45rem;padding:.45rem .6rem;border-bottom:1px solid #d5dfe4;text-decoration:none}
nav b{white-space:nowrap}nav a:hover,summary:hover{background:#d7eee9}
article{background:white;border:1px solid #d8e0e5;border-radius:.65rem;padding:1.6rem;scroll-margin-top:1rem;overflow-wrap:anywhere}
@supports selector(article:has(:target)){
  article{display:none}
  article:target,article:has(:target),section:not(:has(:target)) article.default{display:block}
}
strong{color:#005d55;font-size:1.25rem;margin-left:.35rem}details{margin-top:.7rem}
summary{padding:.35rem 0;font-weight:600}
dl div,li{display:flex;gap:1rem;justify-content:space-between;border-bottom:1px solid #e6eaee;padding:.2rem 0}
dd{margin:0;padding:0 .4rem;text-align:right;width:54%}ol{padding:0}li{justify-content:start}time,li b{min-width:7rem;text-align:right}
.scroll{overflow-x:auto}table{width:100%;border-collapse:collapse;font-size:.87rem;min-width:34rem}
th,td{border-bottom:1px solid #e6eaee;padding:.35rem .45rem;text-align:right;white-space:nowrap}
th:first-child{text-align:left;white-space:normal;max-width:23rem;overflow-wrap:anywhere}tbody th{font-weight:500}th small{font-size:.64rem}
.own,dd{background:linear-gradient(to right,#cdece5 var(--pct),transparent var(--pct));font-weight:650}
.back{display:none;float:right}
@media(max-width:850px){main{display:block}nav{position:static;max-height:12rem;margin-bottom:1rem}article{padding:1rem}.back{display:block}}
@media print{main{display:block}nav{display:none}article{display:block;margin:1rem 0}}
`;
