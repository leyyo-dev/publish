'use strict';

/**
 * The measurements a release waits for (leyyo rule `npm.2`): every timing command of
 * nest-vs-leyyo-mono, as its README runs it, in this order. `minutes` is the duration the README
 * states for the whole run; `quick` the arguments of its quick run, `null` when it has none.
 * Add a topic here when nest-vs-leyyo-mono gets a new timing command.
 */

/** The measurements, for the folder of nest-vs-leyyo-mono. */
function measurements(nestVs) {
  const container = (memory) => ({
    name: `first-minute-1cpu-${memory}`,
    minutes: 120,
    docker: true,
    command: 'docker',
    args: [
      'run', '--rm', '--cpus=1', `--memory=${memory}`,
      '-v', `${nestVs}:/repo:ro`,
      '-v', `${nestVs}/workspaces/first-minute/results:/repo/workspaces/first-minute/results`,
      '-w', '/repo', 'node:24.22.1',
      'node', 'workspaces/first-minute/commands/measure.cjs', '--no-build', '--suffix', `linux-1cpu-${memory}`,
    ],
    quick: null,
  });
  const node = (name, script, minutes, extra = []) => ({
    name,
    minutes,
    command: 'node',
    args: [`workspaces/${script}`, ...extra],
    quick: [`workspaces/${script}`, '--quick'],
  });
  return [
    node('cold-start', 'cold-start/commands/measure.cjs', 5),
    { ...node('footprint', 'footprint/commands/footprint.cjs', 5), quick: ['workspaces/footprint/commands/footprint.cjs', '--runs', '2'] },
    { ...node('lazy', 'lazy/commands/lazy.cjs', 10), quick: ['workspaces/lazy/commands/lazy.cjs', '--runs', '2'] },
    { ...node('lazy-curve', 'lazy-curve/commands/curve.cjs', 10), quick: ['workspaces/lazy-curve/commands/curve.cjs', '--runs', '2'] },
    node('build-cost', 'build-cost/commands/measure.cjs', 10),
    node('sse', 'sse/commands/measure.cjs', 9),
    node('large-upload', 'large-upload/commands/measure.cjs', 15),
    node('hung-downstream', 'hung-downstream/commands/measure.cjs', 35),
    node('slow-client', 'slow-client/commands/measure.cjs', 35),
    node('first-minute', 'first-minute/commands/measure.cjs', 90),
    container('512m'),
    container('1024m'),
    node('watch-loop', 'watch-loop/commands/measure.cjs', 150),
    node('soak', 'soak/commands/measure.cjs', 185),
  ];
}

module.exports = { measurements };
