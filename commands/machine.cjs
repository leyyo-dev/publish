#!/usr/bin/env node
'use strict';

/**
 * Measures the machine, not Leyyo and not any other package: a fixed load of plain Node.js for
 * about a minute, so two releases measured on different days can be compared (todo publish-1).
 *
 *   node commands/machine.cjs            about a minute, the figures as JSON on stdout
 *   node commands/machine.cjs --quick    a few seconds, to see that it works
 *
 * One part per kind of work, each repeated for the same time; a figure is the time of one round:
 *   processor   parse, stringify and hash a fixed text
 *   files       write, read and load a few hundred small modules
 *   process     start Node.js and end it
 *   memory      allocate and collect many small objects
 *   loopback    requests to a server of node:http over 127.0.0.1
 *
 * NEVER CHANGE the work of a part once results are kept in `releases/`: the figures of two
 * releases would no longer mean the same. A change raises `SERIES`, and the release that brings it
 * has nothing to compare its machine with.
 */

const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const SERIES = 1;
/** The Node.js the figures are measured with; another version is another load. */
const NODE = '24.22.1';

const TEXT = JSON.stringify(
  Array.from({ length: 2000 }, (_, i) => ({ id: i, name: `item ${i}`, price: i * 1.25, tags: ['a', 'b', `t${i % 7}`] })),
);

function processor() {
  let last = '';
  for (let i = 0; i < 40; i += 1) {
    last = createHash('sha256').update(JSON.stringify(JSON.parse(TEXT))).update(last).digest('hex');
  }
  return last;
}

function files(dir) {
  const round = fs.mkdtempSync(path.join(dir, 'files-'));
  let sum = 0;
  for (let i = 0; i < 300; i += 1) {
    const file = path.join(round, `m${i}.cjs`);
    fs.writeFileSync(file, `module.exports = { value: ${i}, text: ${JSON.stringify('x'.repeat(200))} };\n`);
    sum += fs.readFileSync(file).length;
    sum += require(file).value;
    delete require.cache[file];
  }
  module.children.length = 0;
  fs.rmSync(round, { recursive: true, force: true });
  return sum;
}

function processStart() {
  const child = spawnSync(process.execPath, ['-e', '0'], { stdio: 'ignore' });
  if (child.status !== 0) throw new Error('a plain Node.js process did not start');
}

function memory() {
  let kept = [];
  for (let i = 0; i < 400_000; i += 1) {
    kept.push({ i, text: `v${i}`, inner: [i, i + 1] });
    if (kept.length === 40_000) kept = [];
  }
  return kept.length;
}

async function loopback(port, agent) {
  const once = () =>
    new Promise((resolve, reject) => {
      http
        .get({ host: '127.0.0.1', port, agent }, (res) => {
          res.resume();
          res.on('end', resolve);
        })
        .on('error', reject);
    });
  for (let i = 0; i < 200; i += 1) await once();
}

/** The middle of a list of numbers. */
function medianOf(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const half = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
}

/** Runs every part for `partMs` after one round of warm-up; the median round of each, in ms. */
async function machine({ partMs = 11_000 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-machine-'));
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const body = 'x'.repeat(1024);
  const server = http.createServer((_, res) => res.end(body));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const parts = {
    processor,
    files: () => files(dir),
    process: processStart,
    memory,
    loopback: () => loopback(server.address().port, agent),
  };
  const figures = {};
  try {
    for (const [name, work] of Object.entries(parts)) {
      await work();
      const rounds = [];
      const until = performance.now() + partMs;
      while (performance.now() < until || rounds.length < 3) {
        const started = performance.now();
        await work();
        rounds.push(performance.now() - started);
      }
      figures[name] = Math.round(medianOf(rounds) * 1000) / 1000;
    }
  } finally {
    agent.destroy();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return { series: SERIES, node: process.versions.node, cpu: os.cpus()[0].model, cpus: os.cpus().length, figures };
}

module.exports = { NODE, SERIES, machine, medianOf };

if (require.main === module) {
  if (process.versions.node !== NODE) {
    console.error(`machine: measured with Node.js ${NODE} only, this is ${process.versions.node}`);
    process.exit(1);
  }
  machine(process.argv.includes('--quick') ? { partMs: 300 } : {}).then(
    (m) => console.log(JSON.stringify(m)),
    (e) => {
      console.error(`machine: ${e.message}`);
      process.exit(1);
    },
  );
}
