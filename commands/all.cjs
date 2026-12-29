#!/usr/bin/env node
'use strict';

/**
 * The whole release in one command: check, measure, then publish to npm.
 *
 *   node commands/all.cjs --level minor     raise to the next minor where needed, then publish
 *   node commands/all.cjs                   every version npm lacks is already x.y.0
 *
 * 1. `check`: the repositories are clean and pushed, Docker answers.
 * 2. The release plan (`release --dry-run`): npm login, and every version to publish is x.y.0 or
 *    raised by `--level minor`. This runs before the measurements, so a run of many hours does not
 *    end in a refusal.
 * 3. `measure`: every measurement, each alone on a quiet machine (about 12 hours).
 * 4. `compare`: the new version against the results of the previous release; a slower one stops here
 *    unless `--slower-because "..."` gives the reason.
 * 5. When all of them passed: `release` (raise, commit, push, `leyyo publish --registry npm`).
 * The first step that fails stops it; nothing is published unless every measurement passed.
 */

const { check } = require('./check.cjs');
const { compare } = require('./compare.cjs');
const { measure } = require('./measure.cjs');
const { release } = require('./release.cjs');

function argValue(name, fallback) {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : process.argv[i + 1];
}

async function main() {
  const level = argValue('--level', undefined);
  console.log('all: 1/5 check');
  const { problems } = check();
  if (problems.length > 0) {
    for (const p of problems) console.log(`  ${p}`);
    return 1;
  }
  console.log('all: 2/5 release plan');
  if ((await release({ level, dryRun: true, needsMeasure: false })) !== 0) return 1;
  console.log('all: 3/5 measure');
  const summary = await measure({ maxLoad: Number(argValue('--max-load', '4')) });
  if (!summary.isPassed) {
    console.log(`all: a measurement failed, nothing published (${summary.measurements.filter((e) => e.code !== 0).map((e) => e.name).join(', ')})`);
    return 1;
  }
  const slowerBecause = argValue('--slower-because', undefined);
  console.log('all: 4/5 compare');
  if (!compare().isPassed && slowerBecause === undefined) {
    console.log('all: nothing published; look at the rows above, or go on with npm run release -- --slower-because "..."');
    return 1;
  }
  console.log('all: 5/5 release');
  return release({ level, slowerBecause });
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(`all: ${e.message}`);
    process.exit(1);
  },
);
