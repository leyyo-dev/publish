'use strict';

/**
 * The Leyyo rows two releases are compared on, read from the results files of vs-nest-mono: the
 * rows of its Scoreboard that a new version of Leyyo can move, lower is better in all of them.
 * NestJS's rows of the same files are not read.
 *
 * `path` walks the JSON: `a.b` a key, `a[]` every item of a list, `a[-1]` the last one, `a<leyyo>`
 * every item of a list whose name starts with "leyyo" (also a list of numbers at the end). `kind`
 * is the part of `machine.cjs` that does the same kind of work.
 */
const ROWS = [
  ['cold-start', 'process', 'rows<leyyo>.timing[].firstAnswerMs'],
  ['cold-start', 'processor', 'rows<leyyo>.timing[].firstPostMs'],
  ['cold-start', 'memory', 'rows<leyyo>.memory[].afterRoutes.rss'],
  ['footprint', 'process', '<leyyo>.runsMs'],
  ['lazy', 'files', 'rows<leyyo>.startMs'],
  ['lazy', 'memory', 'rows<leyyo>.rssAtStartMb'],
  ['lazy-curve', 'files', 'steps<leyyo>.startMs'],
  ['lazy-curve', 'files', 'jobs<leyyo>.startMs'],
  ['build-cost', 'files', 'results[].rows<leyyo>.ms'],
  ['build-cost', 'memory', 'results[].rows<leyyo>.rssMb'],
  ['sse', 'memory', 'results.leyyo.keepUp[].heldPeakGrowth'],
  ['sse', 'memory', 'results.leyyo.manyStopped[].heldPeakPerReader'],
  ['large-upload', 'loopback', 'upload<leyyo>.runs[].ms'],
  ['large-upload', 'processor', 'upload<leyyo>.runs[].cpuMs'],
  ['large-upload', 'memory', 'upload<leyyo>.runs[].peakRssMiB'],
  ['hung-downstream', 'loopback', 'rows<leyyo>.runs[].latencyMs.median'],
  ['hung-downstream', 'memory', 'rows<leyyo>.runs[].rssPeakMb'],
  ['first-minute', 'process', 'wake<leyyo>.runs[].wakeMs'],
  ['first-minute', 'memory', 'wake<leyyo>.memory[].rssMb'],
  ['first-minute', 'processor', 'minute<leyyo>.runs[].points[-1].totalMs'],
  ['watch-loop', 'files', 'sizes[].rows<leyyo>.startMs'],
  ['watch-loop', 'files', 'sizes[].rows<leyyo>.restedMs'],
  ...['body', 'dto', 'route', 'file'].map((e) => ['watch-loop', 'files', `sizes[].rows<leyyo>.edits.${e}.servedMs`]),
  ['watch-loop', 'files', 'sizes[].oneOff<leyyo>.ms'],
  ['soak', 'processor', 'rows<leyyo>.runs[].latencyMs.lastTenth.p50'],
  ['soak', 'memory', 'rows<leyyo>.runs[].summary.rssMib.afterSettle'],
].map(([topic, kind, path]) => ({ topic, kind, path }));

/** The keys that name an item, and those that tell two items of one name apart. */
const NAMES = ['id', 'name', 'row', 'app', 'side', 'key', 'label'];
const PARTS = ['size', 'extraResources', 'areas', 'sizeMiB', 'sizeBytes', 'scenario', 'case', 'visits', 'delay', 'start', 'bundle', 'mode'];

function namesOf(item) {
  return NAMES.map((k) => item?.[k]).filter((v) => typeof v === 'string');
}

/** What an item of a list is called in the row: its name and what tells it from its twins. */
function labelOf(item, others) {
  const twins = others.filter((o) => namesOf(o)[0] === namesOf(item)[0]);
  const parts = PARTS.filter((k) => ['string', 'number'].includes(typeof item[k]) && twins.some((o) => o[k] !== item[k]));
  const rest =
    twins.length > 1 && parts.length === 0
      ? Object.keys(item).filter((k) => typeof item[k] === 'string' && twins.some((o) => o[k] !== item[k]))
      : parts;
  return [namesOf(item)[0], ...rest.map((k) => `${k}=${item[k]}`)].filter((p) => p !== undefined).join(' ');
}

/** The samples of a path by the label of the items on the way: `Map<label, number[]>`. */
function samplesOf(json, path) {
  const found = new Map();
  const add = (label, value) => {
    const values = (Array.isArray(value) ? value : [value]).filter((v) => typeof v === 'number' && Number.isFinite(v));
    if (values.length > 0) found.set(label, [...(found.get(label) ?? []), ...values]);
  };
  const walk = (value, steps, label) => {
    if (value === undefined || value === null) return;
    const [step, ...rest] = steps;
    if (step === undefined) return add(label.join(' / '), value);
    const key = step.replace(/[[<].*$/, '');
    const inner = key === '' ? value : value[key];
    if (!step.includes('[') && !step.includes('<')) return walk(inner, rest, label);
    if (!Array.isArray(inner)) return;
    if (step.endsWith('[-1]')) return walk(inner.at(-1), rest, label);
    const wanted = /<(.+)>$/.exec(step)?.[1];
    for (const item of inner) {
      if (wanted !== undefined && !namesOf(item).some((n) => n.toLowerCase().startsWith(wanted))) continue;
      const isCase = wanted !== undefined || PARTS.some((k) => typeof item?.[k] === 'number');
      walk(item, rest, isCase ? [...label, labelOf(item, inner)] : label);
    }
  };
  walk(json, path.split('.'), []);
  return found;
}

/**
 * The rows of one measurement from its results: `{ id, kind, samples }`, the id made of the
 * measurement, the item and the figure (`cold-start: leyyo-tsc-50 rows.timing.firstAnswerMs`).
 */
function rowsOf(measurement, json) {
  const topic = ROWS.map((r) => r.topic).filter((t) => measurement === t || measurement.startsWith(`${t}-1cpu`))[0];
  return ROWS.filter((r) => r.topic === topic).flatMap((r) =>
    [...samplesOf(json, r.path)].map(([label, samples]) => ({
      id: `${measurement}: ${[label, r.path.replace(/\[[^\]]*\]|<[^>]*>/g, '').replace(/^\./, '')].filter(Boolean).join(' ')}`,
      kind: r.kind,
      samples,
    })),
  );
}

/** The JSON a command writes to its output instead of a file (`footprint`). */
function jsonOfLog(text) {
  const block = /```json\n([\s\S]*?)\n```/.exec(text)?.[1];
  return block === undefined ? undefined : JSON.parse(block);
}

module.exports = { ROWS, rowsOf, samplesOf, jsonOfLog };
