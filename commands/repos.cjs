'use strict';

/**
 * What the other commands share: the leyyo repositories next to this project, their published
 * packages, the order they are released in, and small helpers to run git and npm.
 *
 * The repositories are the folders `*-mono` of the parent folder of this project (or of
 * `LEYYO_ROOT`) whose package.json is a monorepo (`x-monorepo`). A repository is released when one
 * of its workspaces is a published component (`x-be-component`, `x-nj-component`,
 * `x-ng-component`, `x-js-component`, not private).
 */

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = process.env.LEYYO_ROOT
  ? path.resolve(process.env.LEYYO_ROOT)
  : path.resolve(__dirname, '..', '..');
const PROJECT = path.resolve(__dirname, '..');
const NEST_VS = 'nest-vs-leyyo-mono';
const NPM = 'https://registry.npmjs.org';
const COMPONENT_TYPES = ['x-be-component', 'x-nj-component', 'x-ng-component', 'x-js-component'];

/** Runs a command and returns its exit code and output; never throws. */
function run(command, args, cwd, options = {}) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    stdio: options.inherit ? 'inherit' : 'pipe',
    env: { ...process.env, ...(options.env ?? {}) },
    timeout: options.timeoutMs,
  });
  return {
    code: result.status ?? 1,
    out: (result.stdout ?? '').trim(),
    err: (result.stderr ?? '').trim(),
  };
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

/** The workspace folders of a monorepo: its `workspaces` entries, a trailing `/*` expanded. */
function workspaceDirs(repoDir, json) {
  const entries = Array.isArray(json.workspaces) ? json.workspaces : (json.workspaces?.packages ?? []);
  const dirs = [];
  for (const entry of entries) {
    if (entry.endsWith('/*')) {
      const base = path.join(repoDir, entry.slice(0, -2));
      if (!fs.existsSync(base)) continue;
      for (const name of fs.readdirSync(base).sort()) {
        if (fs.existsSync(path.join(base, name, 'package.json'))) dirs.push(path.join(base, name));
      }
    } else if (fs.existsSync(path.join(repoDir, entry, 'package.json'))) {
      dirs.push(path.join(repoDir, entry));
    }
  }
  return dirs;
}

/** The published packages of a workspace: itself, or the `projects/*` of an Angular workspace. */
function packagesOf(dir) {
  const json = readJson(path.join(dir, 'package.json'));
  if (json === undefined) return [];
  const keywords = Array.isArray(json.keywords) ? json.keywords : [];
  const projects = path.join(dir, 'projects');
  if (keywords.includes('x-ng-component') && fs.existsSync(projects)) {
    return fs
      .readdirSync(projects)
      .sort()
      .map((name) => path.join(projects, name))
      .filter((p) => fs.existsSync(path.join(p, 'package.json')))
      .map((p) => ({ dir: p, json: readJson(path.join(p, 'package.json')) }))
      .filter((p) => p.json !== undefined && p.json.private !== true);
  }
  if (json.private === true || !keywords.some((k) => COMPONENT_TYPES.includes(k))) return [];
  return [{ dir, json }];
}

/** Every leyyo monorepo next to this project, with its published packages, sorted by name. */
function allRepos() {
  return fs
    .readdirSync(ROOT)
    .filter((name) => name.endsWith('-mono'))
    .sort()
    .map((name) => {
      const dir = path.join(ROOT, name);
      const json = readJson(path.join(dir, 'package.json'));
      if (json === undefined || !(json.keywords ?? []).includes('x-monorepo')) return undefined;
      const packages = workspaceDirs(dir, json).flatMap(packagesOf);
      return {
        name,
        dir,
        packages: packages.map((p) => ({
          name: p.json.name,
          version: p.json.version,
          dir: p.dir,
          workspace: path.relative(dir, p.dir),
          needs: Object.keys({ ...(p.json.dependencies ?? {}), ...(p.json.peerDependencies ?? {}) }),
        })),
      };
    })
    .filter((r) => r !== undefined);
}

/**
 * The repositories with published packages, in release order: a repository comes after every
 * repository whose packages its packages depend on (dependencies and peers; dev dependencies are
 * left out, a test may use an older version); a cycle is broken where the fewest wait.
 */
function releaseRepos() {
  const repos = allRepos().filter((r) => r.packages.length > 0);
  const owner = new Map();
  for (const repo of repos) for (const p of repo.packages) owner.set(p.name, repo.name);
  const needs = new Map(
    repos.map((r) => [
      r.name,
      new Set(
        r.packages
          .flatMap((p) => p.needs)
          .map((n) => owner.get(n))
          .filter((o) => o !== undefined && o !== r.name),
      ),
    ]),
  );
  const ordered = [];
  const done = new Set();
  const left = new Set(repos.map((r) => r.name));
  while (left.size > 0) {
    let ready = [...left].filter((n) => [...needs.get(n)].every((d) => done.has(d))).sort();
    if (ready.length === 0) {
      // A cycle (cli-mono and server-mono are peers of each other): the repository that waits for
      // the fewest others goes first. `leyyo publish` reads no floor for a dependency the registry
      // does not know yet when the installed version is in the range, so a cycle does not stop
      // the first release.
      const waiting = (n) => [...needs.get(n)].filter((d) => !done.has(d)).length;
      ready = [[...left].sort((a, b) => waiting(a) - waiting(b) || a.localeCompare(b))[0]];
    }
    for (const name of ready) {
      ordered.push(repos.find((r) => r.name === name));
      done.add(name);
      left.delete(name);
    }
  }
  return ordered;
}

/** The commit of HEAD of a repository. */
function headOf(dir) {
  return run('git', ['rev-parse', 'HEAD'], dir).out;
}

/** What keeps a repository from a release: changes, no upstream, commits not pushed or not pulled. */
function gitProblems(dir, { fetch = true } = {}) {
  const problems = [];
  if (fetch) run('git', ['fetch', '-q'], dir, { timeoutMs: 60_000 });
  const status = run('git', ['status', '--porcelain'], dir);
  if (status.code !== 0) return [`git status failed: ${status.err}`];
  const changed = status.out.split('\n').filter(Boolean);
  if (changed.length > 0) problems.push(`${changed.length} changed or untracked file(s)`);
  const upstream = run('git', ['rev-parse', '--abbrev-ref', '@{u}'], dir);
  if (upstream.code !== 0) {
    problems.push('the branch has no upstream');
    return problems;
  }
  const counts = run('git', ['rev-list', '--left-right', '--count', 'HEAD...@{u}'], dir).out.split(/\s+/);
  if (Number(counts[0]) > 0) problems.push(`${counts[0]} commit(s) not pushed`);
  if (Number(counts[1]) > 0) problems.push(`${counts[1]} commit(s) not pulled`);
  return problems;
}

/**
 * The npm arguments that send a command about `name` to npm: the scope mapping of an `.npmrc`
 * (`@leyyo:registry=http://localhost:4873`) wins over `--registry`, so a scoped name gives its
 * scope's registry too (as `leyyo publish` does).
 */
function npmArgs(name) {
  const scope = name.startsWith('@') ? name.split('/')[0] : undefined;
  return ['--registry', NPM, ...(scope === undefined ? [] : [`--${scope}:registry=${NPM}`])];
}

/** Whether `name@version` is on npm. */
function isOnNpm(name, version) {
  const result = run('npm', ['view', `${name}@${version}`, 'version', ...npmArgs(name)], ROOT, {
    timeoutMs: 60_000,
  });
  return result.code === 0 && result.out.split('\n').includes(version);
}

/** A version npm takes: a major or minor release, `x.y.0` with no pre-release (leyyo `npm.1.1`). */
function isReleaseVersion(version) {
  return /^\d+\.\d+\.0$/.test(version);
}

/** The latest `runs/<stamp>/summary.json` of `measure`, or undefined. */
function latestSummary() {
  const runs = path.join(PROJECT, 'runs');
  if (!fs.existsSync(runs)) return undefined;
  const stamps = fs
    .readdirSync(runs)
    .filter((s) => fs.existsSync(path.join(runs, s, 'summary.json')))
    .sort();
  if (stamps.length === 0) return undefined;
  const file = path.join(runs, stamps[stamps.length - 1], 'summary.json');
  return { file, ...readJson(file) };
}

function stamp(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}`;
}

module.exports = {
  ROOT,
  PROJECT,
  NEST_VS,
  NPM,
  run,
  readJson,
  allRepos,
  releaseRepos,
  headOf,
  gitProblems,
  isOnNpm,
  npmArgs,
  isReleaseVersion,
  latestSummary,
  stamp,
};
