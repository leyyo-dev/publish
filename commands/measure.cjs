#!/usr/bin/env node
'use strict';

/**
 * Runs the measurements of vs-nest-mono one after another, each alone on a quiet machine
 * (the measuring protocol of vs-nest-mono); publishes nothing.
 *
 *   node commands/measure.cjs                     every measurement (about 11 hours)
 *   node commands/measure.cjs --list              the list and the minutes, nothing run
 *   node commands/measure.cjs --only sse,soak     some of them
 *   node commands/measure.cjs --quick             the quick runs, to see that the commands work
 *   node commands/measure.cjs --max-load 4        the load average to wait for (default 4)
 *
 * Before each measurement it waits until the 1-minute load average is below `--max-load`; the
 * quick runs do not wait (their numbers mean nothing).
 * `machine.cjs`, a load of plain Node.js, runs for about a minute before and after each measurement
 * (not in a quick run). When the machine got slower than it was in this run by more than 15 % in any
 * kind of work, the measurement is run once more after a quiet wait.
 * A measurement that fails does not stop the others. Each writes its results into its topic of
 * vs-nest-mono (`workspaces/<topic>/results/`), as when it runs alone; its output goes to
 * `runs/<stamp>/<name>.log` here, and `runs/<stamp>/summary.json` tells, for each, the start and
 * end time, the load average before and after, the exit code, and the HEAD of every released
 * repository at the start (the release checks that nothing was committed since). It keeps the Leyyo
 * rows of the results too (`rows.cjs`) and the figures of the machine, for `compare`.
 * Exit code 1 when a measurement failed.
 *
 * A quick run leaves the results as they were: what it wrote is removed or put back.
 *
 * Its numbers are not written into the READMEs: that is a person's (or a session's) work after
 * the run, from the results files.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { ROOT, NEST_VS, PROJECT, run, releaseRepos, headOf, stamp } = require('./repos.cjs');
const { measurements } = require('./measurements.cjs');
const { machine, NODE } = require('./machine.cjs');
const { rowsOf, jsonOfLog } = require('./rows.cjs');

/** How much slower than the best of this run the machine may get before a measurement is repeated. */
const MACHINE_DRIFT = 1.15;

function argValue(name, fallback) {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : process.argv[i + 1];
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const load = () => os.loadavg().map((l) => Math.round(l * 100) / 100);
const time = () => new Date().toTimeString().slice(0, 5);

async function waitForQuiet(maxLoad) {
  let said = false;
  while (os.loadavg()[0] >= maxLoad) {
    if (!said) {
      console.log(`  waiting for the load average to fall below ${maxLoad} (now ${load()[0]})`);
      said = true;
    }
    await sleep(30_000);
  }
}

function runOne(m, args, cwd, logFile) {
  return new Promise((resolve) => {
    const out = fs.openSync(logFile, 'w');
    const child = spawn(m.command, args, { cwd, stdio: ['ignore', out, out] });
    child.on('close', (code) => {
      fs.closeSync(out);
      resolve(code ?? 1);
    });
    child.on('error', (e) => {
      fs.writeSync(out, `could not start: ${e.message}\n`);
      fs.closeSync(out);
      resolve(1);
    });
  });
}

/** Every results file of vs-nest-mono (`workspaces/<topic>/results/...`) with its content. */
function resultsOf(nestVs) {
  const found = new Map();
  const workspaces = path.join(nestVs, 'workspaces');
  for (const topic of fs.readdirSync(workspaces)) {
    const dir = path.join(workspaces, topic, 'results');
    if (!fs.existsSync(dir)) continue;
    for (const e of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (!e.isFile()) continue;
      const file = path.join(e.parentPath, e.name);
      found.set(file, fs.readFileSync(file));
    }
  }
  return found;
}

/**
 * Undoes what a quick run wrote into the results: its new files are removed, and a real run of the
 * same day it wrote over (`watch-loop-<date>.json`) comes back, committed or not. Their numbers
 * mean nothing, and a changed vs-nest-mono stops `check`.
 */
function undoQuickResults(nestVs, before) {
  for (const [file, content] of resultsOf(nestVs)) {
    const old = before.get(file);
    if (old === undefined) fs.rmSync(file);
    else if (!old.equals(content)) fs.writeFileSync(file, old);
  }
}

/** The kinds of work the machine did slower than the best figure of this run; adds the figures to it. */
function driftOf(figures, taken) {
  const slow = [];
  for (const [kind, ms] of Object.entries(taken)) {
    const all = (figures[kind] ??= []);
    all.push(ms);
    const best = Math.min(...all);
    if (ms > best * MACHINE_DRIFT) slow.push(`${kind} ${ms} ms, best ${best} ms`);
  }
  return slow;
}

/** The Leyyo rows of what a measurement wrote: its new or changed results files, else its log. */
function rowsWritten(m, before, nestVs, logFile) {
  const written = [...resultsOf(nestVs)].filter(([file, content]) => file.endsWith('.json') && before.get(file)?.equals(content) !== true);
  const rows = written.flatMap(([, content]) => rowsOf(m.name, JSON.parse(content.toString('utf8'))));
  if (rows.length > 0) return rows;
  const json = jsonOfLog(fs.readFileSync(logFile, 'utf8'));
  return json === undefined ? [] : rowsOf(m.name, json);
}

/** Runs the measurements; resolves to the summary. */
async function measure({ only, quick = false, maxLoad = 4 } = {}) {
  const nestVs = path.join(ROOT, NEST_VS);
  let list = measurements(nestVs);
  if (only !== undefined) {
    const names = only.split(',');
    const unknown = names.filter((n) => !list.some((m) => m.name === n));
    if (unknown.length > 0) throw new Error(`unknown measurement(s): ${unknown.join(', ')}`);
    list = list.filter((m) => names.includes(m.name));
  }
  if (quick) list = list.filter((m) => m.quick !== null);
  if (!quick && process.versions.node !== NODE) {
    throw new Error(`the machine is measured with Node.js ${NODE} only, this is ${process.versions.node}`);
  }
  const dir = path.join(PROJECT, 'runs', `${stamp()}${quick ? '-quick' : ''}`);
  fs.mkdirSync(dir, { recursive: true });
  const summary = {
    startedAt: new Date().toISOString(),
    quick,
    isFull: !quick && only === undefined,
    maxLoad,
    versions: Object.fromEntries(releaseRepos().flatMap((r) => r.packages.map((p) => [p.name, p.version]))),
    heads: Object.fromEntries(releaseRepos().map((r) => [r.name, headOf(r.dir)])),
    nestVsHead: headOf(nestVs),
    machine: undefined,
    measurements: [],
    rows: [],
  };
  const figures = {};
  const checkMachine = async () => {
    const { figures: taken, ...about } = await machine();
    summary.machine = { ...about, figures };
    return driftOf(figures, taken);
  };
  const save = () => fs.writeFileSync(path.join(dir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  save();
  console.log(`measure: ${list.length} measurement(s), output in ${path.relative(PROJECT, dir)}/`);
  for (const [index, m] of list.entries()) {
    const logFile = path.join(dir, `${m.name}.log`);
    let entry;
    let rows = [];
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      if (!quick) await waitForQuiet(maxLoad);
      const slowBefore = quick ? [] : await checkMachine();
      entry = { name: m.name, startedAt: new Date().toISOString(), loadBefore: load() };
      console.log(`[${index + 1}/${list.length}] ${time()} ${m.name} (about ${quick ? 'a few' : m.minutes} minutes)`);
      const before = resultsOf(nestVs);
      entry.code = await runOne(m, quick ? m.quick : m.args, nestVs, logFile);
      entry.endedAt = new Date().toISOString();
      entry.loadAfter = load();
      entry.minutes = Math.round((Date.parse(entry.endedAt) - Date.parse(entry.startedAt)) / 600) / 100;
      console.log(`  ${entry.code === 0 ? 'done' : `FAILED (exit ${entry.code}), see ${m.name}.log`} in ${entry.minutes} min`);
      if (quick) {
        undoQuickResults(nestVs, before);
        break;
      }
      rows = entry.code === 0 ? rowsWritten(m, before, nestVs, logFile) : [];
      const slow = [...slowBefore, ...(await checkMachine())];
      if (slow.length > 0) entry.machineSlow = slow;
      if (entry.code !== 0 || slow.length === 0) break;
      console.log(`  the machine got slower (${slow.join('; ')})${attempt === 1 ? '; once more' : ', again; kept as it is'}`);
    }
    summary.measurements.push(entry);
    summary.rows.push(...rows);
    save();
  }
  summary.endedAt = new Date().toISOString();
  summary.isPassed = summary.measurements.length === list.length && summary.measurements.every((e) => e.code === 0);
  save();
  return summary;
}

module.exports = { measure };

if (require.main === module) {
  if (process.argv.includes('--list')) {
    const list = measurements(path.join(ROOT, NEST_VS));
    for (const m of list) console.log(`${m.name.padEnd(24)} about ${m.minutes} min${m.docker ? ', Docker' : ''}`);
    console.log(`in all about ${Math.round(list.reduce((n, m) => n + m.minutes, 0) / 6) / 10} hours`);
    process.exit(0);
  }
  measure({
    only: argValue('--only', undefined),
    quick: process.argv.includes('--quick'),
    maxLoad: Number(argValue('--max-load', '4')),
  }).then(
    (s) => {
      const failed = s.measurements.filter((e) => e.code !== 0).map((e) => e.name);
      console.log(failed.length === 0 ? 'measure: all passed' : `measure: failed: ${failed.join(', ')}`);
      process.exit(failed.length === 0 ? 0 : 1);
    },
    (e) => {
      console.error(`measure: ${e.message}`);
      process.exit(1);
    },
  );
}
