<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
                    ░██       ░██░██          ░██
                    ░██       ░██             ░██
░████████ ░██    ░██░████████ ░██░██ ░███████ ░████████
░██    ░██░██    ░██░██    ░██░██░██░██       ░██    ░██
░██    ░██░██    ░██░██    ░██░██░██ ░███████ ░██    ░██
░███   ░██░██   ░███░███   ░██░██░██       ░██░██    ░██
░██░█████  ░█████░██░██░█████ ░██░██ ░███████ ░██    ░██
░██
░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

_Commands that check repositories, run comparisons, and publish npm releases._

🟩 leyyo 🟩 release 🟩 npm

🟦 javascript

🟥 x-bare-app

# @leyyo/publish

The leyyo release, runnable by hand: it checks the repositories, runs every measurement of
vs-nest-mono, then publishes the packages to npm. Plain Node.js commands in `commands/`, no
runtime dependencies; Node.js 24 (`.nvmrc`).

The repositories are the folders `*-mono` next to this one (`../`), or under `LEYYO_ROOT`.

## The rules it follows

- A major or minor version (`2.1.0`) goes to npm; a build number (`2.0.319`) only to Verdaccio,
  never to npm. `release` refuses to publish anything else than `x.y.0`.
- Every measurement of vs-nest-mono runs before an npm publish, and only then, each alone
  on a quiet machine. `release` publishes only after a full `measure` that passed, with no commit
  in a released repository since it started.
- No rollback: when a step fails, what was published stays published. Run the command again; it
  skips what npm already has.

## Commands

| Command | What it does | Publishes |
| --- | --- | --- |
| `npm run check` | every released repository is clean, has an upstream, nothing to push or pull; Docker answers | no |
| `npm run measure` | every measurement, one after another (about 12 hours) | no |
| `npm run measure -- --list` | the measurements and their minutes | no |
| `npm run measure -- --quick` | the quick runs, to see that the commands work; their results files are removed | no |
| `npm run measure -- --only sse,soak` | some measurements | no |
| `npm run machine` | the fixed load of plain Node.js that measures the machine, about a minute | no |
| `npm run compare` | the last full run against the results of the previous release; runs nothing | no |
| `npm test` | the tests of the comparison | no |
| `npm run release -- --dry-run` | what would be raised and published | no |
| `npm run release -- --level minor` | raise to the next minor where needed, then publish | yes |
| `npm run all -- --level minor` | check, release plan, measure, then release | yes |

Only `release` (without `--dry-run`) and `all` publish, and only to npm; there is no
`--registry`.

### `all`

1. `check`.
2. The release plan, before the long part: npm login, and every version npm lacks is `x.y.0` or
   raised by `--level minor`.
3. `measure`: every measurement.
4. `compare`: the new version against the previous release.
5. When all of them passed: `release`.

The first step that fails stops it.

### `measure`

Before each measurement it waits until the 1-minute load average is below 4 (`--max-load`). The
quick runs do not wait. A
failed measurement does not stop the others, but the run does not pass. Each measurement writes
its results into its topic of vs-nest-mono (`workspaces/<topic>/results/`) as when it runs
alone; its output goes to `runs/<stamp>/<name>.log` here, and `runs/<stamp>/summary.json` holds
the times, the load before and after, the exit codes and the HEAD of every released repository.
The numbers are not written into the READMEs of the topics: that is done after the run, from the
results files. The list is in `commands/measurements.cjs`; a new timing command of
vs-nest-mono is added there.

The first-minute containers need Docker (`node:24.22.1`, one vCPU, 512 MB and 1024 MB).

`machine.cjs` runs for about a minute before and after each measurement: a fixed load of plain
Node.js 24.22.1 without Leyyo, NestJS or any other package, one part per kind of work (processor,
files, process starts, memory, requests over the loopback). When the machine got more than 15 %
slower than it was at its best in the run, the measurement is run once more; a second time it is
kept and marked (`machineSlow` in the summary). Never change the work of a part once results are
kept in `releases/`: a change raises `SERIES`, and that release cannot be compared with the one
before.

### `compare`

Did the new version of Leyyo get slower? `measure` ran it; `release` kept the results of the
version before in `releases/`. The rows are Leyyo's only (`commands/rows.cjs`), NestJS's are not
read.

- A row is slower when every sample is above every sample of the old version, with at least 5
  samples on each side and a median at least 3 % higher. Rows with fewer samples (`soak`,
  `large-upload`, `hung-downstream`) are only named, "look at".
- The machine is taken out first, per kind of work: where its figures of the two releases do not
  overlap, a row has to have moved more than the machine did.
- Another machine model, Node.js version or series of `machine.cjs` cannot be compared.
- The first release has nothing to compare with; it says so and passes.

A slower row, or two runs that cannot be compared, stop `release`. It goes on only with the reason:
`npm run release -- --slower-because "the extraction checks the names now"`; the reason is kept
with the results.

### `release`

Repository by repository, in the order of their dependencies (a cycle is broken where the fewest
wait):

1. With `--level minor`, each package npm lacks on a build number is raised to its next minor
   (`npx leyyo bump minor -w <package>`), committed (`npx leyyo commit`) and pushed.
2. `npx leyyo publish --registry npm`: the repository's tests, its build, and the versions npm
   lacks.

When everything is published it keeps the results in `releases/<stamp>.json`; commit that file, the
next release is compared with it.

A major is raised by hand (`npx leyyo bump major -w <package>`, and the ranges of the other
repositories widened), then `release` publishes it.

Before it starts: `npm login` for npm, and every released repository clean and pushed.
