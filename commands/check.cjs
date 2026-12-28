#!/usr/bin/env node
'use strict';

/**
 * Checks that the machine and the repositories are ready for a release; changes nothing.
 *
 *   node commands/check.cjs            every released repository and nest-vs-leyyo-mono
 *   node commands/check.cjs --no-fetch without `git fetch` (offline; ahead/behind as last fetched)
 *
 * A repository is ready when it has no changed or untracked file, its branch has an upstream, and
 * it has no commit to push or to pull. The machine is ready when Docker answers (the first-minute
 * containers need it). Exit code 1 when anything is not ready.
 */

const path = require('node:path');
const { ROOT, NEST_VS, run, releaseRepos, gitProblems } = require('./repos.cjs');

/** The problems of every repository and of the machine, by name; empty when all is ready. */
function check({ fetch = true, docker = true } = {}) {
  const problems = [];
  const dirs = [...releaseRepos().map((r) => r.dir), path.join(ROOT, NEST_VS)];
  for (const dir of dirs) {
    for (const p of gitProblems(dir, { fetch })) problems.push(`${path.basename(dir)}: ${p}`);
  }
  if (docker && run('docker', ['info', '--format', '{{.ServerVersion}}'], ROOT).code !== 0) {
    problems.push('docker: does not answer (start Docker Desktop)');
  }
  return { count: dirs.length, problems };
}

module.exports = { check };

if (require.main === module) {
  const { count, problems } = check({ fetch: !process.argv.includes('--no-fetch') });
  if (problems.length === 0) {
    console.log(`check: ready (${count} repositories, Docker)`);
  } else {
    console.log(`check: not ready, ${problems.length} problem(s):`);
    for (const p of problems) console.log(`  ${p}`);
    process.exit(1);
  }
}
