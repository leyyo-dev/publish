#!/usr/bin/env node
'use strict';

/**
 * Compares the last full run of `measure` with the results kept from the previous release, to see
 * whether the new version of Leyyo got slower. It runs nothing: `measure` ran the new version, and
 * `release` kept the results of the one before in `releases/`.
 *
 *   node commands/compare.cjs            exit code 1 when a row is slower or cannot be compared
 *
 * - A row is slower when every sample of the new version is above every sample of the old one, with
 *   at least 5 samples on each side and a median at least 3 % higher. A row with fewer samples whose
 *   ranges are apart is only named: chance alone puts three and three apart once in twenty times.
 * - The machine (`machine.cjs`, no Leyyo in it) is compared first, per kind of work. Where its ranges
 *   of the two releases overlap, the rows are compared as they are; where they are apart, a row
 *   counts as slower only when it moved more than the machine did.
 * - Another machine model, another Node.js or another series of `machine.cjs` cannot be compared: it
 *   says so, and the release needs a reason to go on (`--slower-because`).
 * - Before the first release there is nothing to compare with; it says so and passes.
 */

const fs = require('node:fs');
const path = require('node:path');
const { PROJECT, latestSummary } = require('./repos.cjs');
const { medianOf } = require('./machine.cjs');

const RELEASES = path.join(PROJECT, 'releases');
const MIN_SAMPLES = 5;
const MIN_MOVE = 1.03;

const rangeOf = (samples) => ({ min: Math.min(...samples), median: medianOf(samples), max: Math.max(...samples) });
const shown = (n) => (Math.abs(n) >= 100 ? String(Math.round(n)) : String(Math.round(n * 100) / 100));
const textOf = (r) => `${shown(r.median)} (${shown(r.min)}-${shown(r.max)})`;

/** The results kept from the last release, or `undefined` before the first. */
function previousRelease(dir = RELEASES) {
  if (!fs.existsSync(dir)) return undefined;
  const last = fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}-\d{4}\.json$/.test(f)).sort().at(-1);
  return last === undefined ? undefined : { file: last, ...JSON.parse(fs.readFileSync(path.join(dir, last), 'utf8')) };
}

/** Why the two runs cannot be compared; `undefined` when they can. */
function unlike(before, now) {
  const a = before.machine;
  const b = now.machine;
  if (a === undefined || b === undefined) return 'one of the two runs has no figures of the machine';
  if (a.cpu !== b.cpu || a.cpus !== b.cpus) return `another machine: ${a.cpu} (${a.cpus}) before, ${b.cpu} (${b.cpus}) now`;
  if (a.node !== b.node) return `another Node.js: ${a.node} before, ${b.node} now`;
  if (a.series !== b.series) return `another series of machine.cjs: ${a.series} before, ${b.series} now`;
  return undefined;
}

/** How much slower the machine itself was, per kind of work: 1 where its ranges overlap. */
function machineMoves(before, now) {
  return Object.fromEntries(
    Object.keys(now.machine.figures).map((kind) => {
      const a = rangeOf(before.machine.figures[kind]);
      const b = rangeOf(now.machine.figures[kind]);
      const isApart = b.min > a.max || b.max < a.min;
      return [kind, isApart ? b.median / a.median : 1];
    }),
  );
}

/**
 * The comparison of two runs (`{ machine: { figures: { kind: number[] } }, rows }`): the rows that
 * are slower, those to look at (too few samples), those that only one of the two has.
 */
function compareRuns(before, now) {
  const problem = unlike(before, now);
  if (problem !== undefined) return { problem, slower: [], look: [], faster: 0, same: 0, onlyBefore: [], onlyNow: [], moves: {} };
  const moves = machineMoves(before, now);
  const old = new Map(before.rows.map((r) => [r.id, r]));
  const result = { problem, slower: [], look: [], faster: 0, same: 0, onlyBefore: [], onlyNow: [], moves };
  for (const row of now.rows) {
    const past = old.get(row.id);
    if (past === undefined) {
      result.onlyNow.push(row.id);
      continue;
    }
    old.delete(row.id);
    // The machine is taken out both ways: a row as slow as before on a faster machine got slower.
    const factor = moves[row.kind] ?? 1;
    const a = rangeOf(past.samples);
    const b = rangeOf(row.samples.map((s) => s / factor));
    if (b.max < a.min) {
      result.faster += 1;
    } else if (b.min > a.max && b.median > a.median * MIN_MOVE) {
      const isSure = Math.min(past.samples.length, row.samples.length) >= MIN_SAMPLES;
      (isSure ? result.slower : result.look).push({ id: row.id, before: a, now: b, factor, ratio: b.median / a.median });
    } else {
      result.same += 1;
    }
  }
  result.onlyBefore = [...old.keys()];
  const byRatio = (x, y) => y.ratio - x.ratio;
  result.slower.sort(byRatio);
  result.look.sort(byRatio);
  return result;
}

/** What `release` keeps of a run for the next one. */
function keptOf(summary) {
  return {
    startedAt: summary.startedAt,
    versions: summary.versions,
    heads: summary.heads,
    machine: summary.machine,
    measurements: summary.measurements.map(({ name, loadBefore, loadAfter }) => ({ name, loadBefore, loadAfter })),
    ...(summary.slowerBecause === undefined ? {} : { slowerBecause: summary.slowerBecause }),
    rows: summary.rows,
  };
}

/** Compares the last full run with the previous release and prints it: `{ isPassed, ... }`. */
function compare({ summary = latestSummary(), previous = previousRelease() } = {}) {
  if (summary?.rows === undefined || summary.quick || !summary.isFull) {
    console.log('compare: no full run with kept rows yet (npm run measure)');
    return { isPassed: false };
  }
  if (previous === undefined) {
    console.log(`compare: nothing to compare with, this is the first release; its ${summary.rows.length} rows are kept after the publish`);
    return { isPassed: true, isFirst: true };
  }
  const result = compareRuns(previous, summary);
  console.log(`compare: the run of ${summary.startedAt} with the release of ${previous.startedAt}`);
  if (result.problem !== undefined) {
    console.log(`  cannot be compared: ${result.problem}`);
    return { ...result, isPassed: false };
  }
  for (const [kind, move] of Object.entries(result.moves)) {
    if (move !== 1) console.log(`  the machine itself: ${kind} takes ${shown(move)} times as long as then; its rows are read with that`);
  }
  const line = (r) => `  ${r.id}: ${textOf(r.before)} -> ${textOf(r.now)}, ${shown(r.ratio)} times`;
  for (const r of result.slower) console.log(`SLOWER${line(r)}`);
  for (const r of result.look) console.log(`look at${line(r)}, too few samples to be sure`);
  if (result.onlyBefore.length > 0) console.log(`  no longer measured: ${result.onlyBefore.join('; ')}`);
  if (result.onlyNow.length > 0) console.log(`  new, nothing to compare with: ${result.onlyNow.length} row(s)`);
  console.log(`compare: ${result.slower.length} slower, ${result.look.length} to look at, ${result.faster} faster, ${result.same} the same`);
  // A row that vanished was perhaps renamed: it is said, and stops nothing.
  return { ...result, isPassed: result.slower.length === 0 };
}

module.exports = { RELEASES, compare, compareRuns, keptOf, previousRelease };

if (require.main === module) process.exit(compare().isPassed ? 0 : 1);
