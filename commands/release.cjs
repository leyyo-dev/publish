#!/usr/bin/env node
'use strict';

/**
 * Publishes the leyyo packages to npm, repository by repository in release order.
 *
 *   node commands/release.cjs --dry-run             what would be raised and published; nothing changes
 *   node commands/release.cjs                       publish (every version npm lacks must be x.y.0)
 *   node commands/release.cjs --level minor         raise the others to their next minor first
 *   node commands/release.cjs --slower-because "…"   publish though `compare` found it slower
 *
 * Before anything it checks:
 * - every released repository is clean, has an upstream and nothing to push or pull;
 * - npm knows who you are (`npm login`);
 * - the latest run of `measure` (not a quick one) passed, and no released repository has a commit
 *   since it started (leyyo rule `npm.2`: the measurements cover what is published).
 * - `compare`: no row of that run is slower than in the previous release, or the reason is given
 *   (`--slower-because`), which is kept with the results.
 * When everything is published, the results of the run are kept in `releases/<stamp>.json`, for the
 * next release to be compared with; that file is to be committed.
 * A version npm lacks must be a major or minor release, `x.y.0` (leyyo rule `npm.1.1`); a build
 * number (`2.0.319`) never reaches npm. With `--level minor` such a package is raised to its next
 * minor (`leyyo bump minor -w <package>`), committed with `leyyo commit` and pushed, in its
 * repository, just before that repository is published. A major is raised by hand (`leyyo bump
 * major`, and the ranges of the other repositories widened), never here.
 *
 * Each repository is published with its own `npx leyyo publish --registry npm` (its tests, its
 * build, the versions npm lacks). The first failure stops the release; what was published before
 * stays published (no rollback): the summary says which repositories are done, and the command
 * can run again, it skips what npm has.
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { RELEASES, compare, keptOf } = require('./compare.cjs');
const { NPM, npmArgs, run, releaseRepos, headOf, gitProblems, isReleaseVersion, latestSummary } = require('./repos.cjs');

function argValue(name, fallback) {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : process.argv[i + 1];
}

/** Whether npm has `name@version`, asked for many packages at once (16 at a time). */
async function onNpm(packages) {
  const result = new Map();
  let next = 0;
  const ask = (p) =>
    new Promise((resolve) => {
      const child = spawn('npm', ['view', `${p.name}@${p.version}`, 'version', ...npmArgs(p.name)], { stdio: ['ignore', 'pipe', 'ignore'] });
      let out = '';
      child.stdout.on('data', (d) => (out += d));
      child.on('close', (code) => resolve(code === 0 && out.split('\n').map((l) => l.trim()).includes(p.version)));
      child.on('error', () => resolve(false));
    });
  const worker = async () => {
    while (next < packages.length) {
      const p = packages[next++];
      result.set(`${p.name}@${p.version}`, await ask(p));
    }
  };
  await Promise.all(Array.from({ length: 16 }, worker));
  return result;
}

/** Per repository: the packages npm lacks, those of them to raise first, and the problems. */
async function plan({ level } = {}) {
  const repos = releaseRepos();
  const known = await onNpm(repos.flatMap((r) => r.packages));
  const steps = [];
  const problems = [];
  for (const repo of repos) {
    const lacking = repo.packages.filter((p) => !known.get(`${p.name}@${p.version}`));
    if (lacking.length === 0) continue;
    const toRaise = lacking.filter((p) => !isReleaseVersion(p.version));
    if (toRaise.length > 0 && level !== 'minor') {
      problems.push(`${repo.name}: ${toRaise.length} package(s) not on a release version (${toRaise.slice(0, 3).map((p) => `${p.name}@${p.version}`).join(', ')}${toRaise.length > 3 ? ', ...' : ''})`);
    }
    steps.push({ repo, lacking, toRaise });
  }
  return { steps, problems };
}

/** Why a release cannot start now; empty when it can. */
function readiness({ needsMeasure = true } = {}) {
  const problems = [];
  const repos = releaseRepos();
  for (const repo of repos) for (const p of gitProblems(repo.dir)) problems.push(`${repo.name}: ${p}`);
  if (run('npm', ['whoami', ...npmArgs('@leyyo/core')], repos[0]?.dir ?? process.cwd(), { timeoutMs: 60_000 }).code !== 0) {
    problems.push('npm: not logged in (run npm login)');
  }
  if (needsMeasure) {
    const summary = latestSummary();
    if (summary === undefined || summary.quick || summary.isFull !== true) {
      problems.push('measure: the last run is not a full one (node commands/measure.cjs)');
    } else if (!summary.isPassed) {
      problems.push(`measure: the run of ${summary.startedAt} did not pass (${summary.file})`);
    } else {
      const moved = repos.filter((r) => summary.heads?.[r.name] !== headOf(r.dir)).map((r) => r.name);
      if (moved.length > 0) problems.push(`measure: commits since the run of ${summary.startedAt} in ${moved.join(', ')}; measure again`);
    }
  }
  return problems;
}

function leyyo(args, dir) {
  return run('npx', ['leyyo', ...args], dir, { inherit: true }).code;
}

/** Raises, commits, pushes and publishes, repository by repository; stops at the first failure. */
function publishAll(steps, level) {
  const done = [];
  for (const { repo, lacking, toRaise } of steps) {
    console.log(`\n== ${repo.name}: ${lacking.length} package(s)${toRaise.length > 0 ? `, ${toRaise.length} raised to ${level}` : ''}`);
    if (toRaise.length > 0) {
      for (const p of toRaise) {
        if (leyyo(['bump', level, '-w', p.name], repo.dir) !== 0) return { done, failed: `${repo.name}: leyyo bump ${level} -w ${p.name}` };
      }
      if (leyyo(['commit', `release: ${toRaise.length} package(s) to their next ${level}`], repo.dir) !== 0) return { done, failed: `${repo.name}: leyyo commit` };
      if (run('git', ['push', '-q'], repo.dir, { inherit: true }).code !== 0) return { done, failed: `${repo.name}: git push` };
    }
    if (leyyo(['publish', '--registry', 'npm'], repo.dir) !== 0) return { done, failed: `${repo.name}: leyyo publish --registry npm` };
    done.push(repo.name);
  }
  return { done, failed: undefined };
}

/** The whole release; resolves to the exit code. */
async function release({ level, dryRun = false, needsMeasure = true, slowerBecause } = {}) {
  if (level !== undefined && level !== 'minor') {
    console.error(`release: --level ${level} is not raised here; raise a major by hand (leyyo bump major) and widen the ranges of the other repositories`);
    return 1;
  }
  const notReady = readiness({ needsMeasure });
  const { steps, problems } = await plan({ level });
  const count = steps.reduce((n, s) => n + s.lacking.length, 0);
  console.log(`release: ${count} package(s) in ${steps.length} repositories lack on npm`);
  for (const s of steps) console.log(`  ${s.repo.name}: ${s.lacking.length}${s.toRaise.length > 0 ? ` (${s.toRaise.length} to raise)` : ''}`);
  const all = [...notReady, ...problems];
  if (all.length > 0) {
    console.log(`release: ${dryRun ? 'would stop' : 'stopped'}, ${all.length} problem(s):`);
    for (const p of all) console.log(`  ${p}`);
    if (problems.length > 0) console.log('  (give --level minor to raise them to their next minor)');
    return 1;
  }
  if (count === 0) {
    console.log('release: nothing to publish');
    return 0;
  }
  if (dryRun) {
    console.log('release: ready (dry run, nothing changed)');
    return 0;
  }
  if (!compare().isPassed) {
    if ((slowerBecause ?? '').trim() === '') {
      console.log('release: stopped, slower than the previous release (or not comparable); fix it, or give the reason: --slower-because "..."');
      return 1;
    }
    console.log(`release: goes on: ${slowerBecause}`);
  }
  const { done, failed } = publishAll(steps, level);
  console.log(`\nrelease: published ${done.length} of ${steps.length} repositories${done.length > 0 ? `: ${done.join(', ')}` : ''}`);
  if (failed !== undefined) {
    console.log(`release: stopped at ${failed}; what is published stays (no rollback). Fix it and run the command again: it skips what npm has.`);
    return 1;
  }
  keepResults(slowerBecause);
  return 0;
}

/** Keeps the results of the measured run as those the next release is compared with. */
function keepResults(slowerBecause) {
  const summary = latestSummary();
  if (summary === undefined) return;
  const file = path.join(RELEASES, `${path.basename(path.dirname(summary.file))}.json`);
  fs.mkdirSync(RELEASES, { recursive: true });
  const kept = keptOf(slowerBecause === undefined ? summary : { ...summary, slowerBecause });
  fs.writeFileSync(file, `${JSON.stringify(kept, null, 1)}\n`);
  console.log(`release: results kept in releases/${path.basename(file)}; commit it, the next release is compared with it`);
}

module.exports = { release, plan, readiness };

if (require.main === module) {
  release({ level: argValue('--level', undefined), dryRun: process.argv.includes('--dry-run'), slowerBecause: argValue('--slower-because', undefined) }).then(
    (code) => process.exit(code),
    (e) => {
      console.error(`release: ${e.message}`);
      process.exit(1);
    },
  );
}
