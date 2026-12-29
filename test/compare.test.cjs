'use strict';

const { describe, test } = require('node:test');
const { strict: assert } = require('node:assert');
const { compareRuns } = require('../commands/compare.cjs');
const { rowsOf } = require('../commands/rows.cjs');

const five = (base) => [0, 1, 2, 3, 4].map((n) => base + n);
const runOf = ({ files = five(100), rows = [], ...about } = {}) => ({
  machine: { series: 1, node: '24.22.1', cpu: 'M3', cpus: 16, figures: { files }, ...about },
  rows: rows.map(([id, samples]) => ({ id, kind: 'files', samples })),
});

describe('compare', () => {
  test('a row is slower only when the ranges are apart and it moved 3 % or more', () => {
    const before = runOf({ rows: [['a', five(200)], ['b', five(200)], ['c', five(1000)], ['d', five(200)]] });
    const now = runOf({ rows: [['a', five(230)], ['b', five(203)], ['c', five(1005)], ['d', five(150)]] });
    const result = compareRuns(before, now);
    assert.deepEqual(result.slower.map((r) => r.id), ['a']);
    assert.equal(result.same, 2);
    assert.equal(result.faster, 1);
  });

  test('three samples apart are named, never called slower', () => {
    const result = compareRuns(runOf({ rows: [['a', [10, 11, 12]]] }), runOf({ rows: [['a', [20, 21, 22]]] }));
    assert.equal(result.slower.length, 0);
    assert.deepEqual(result.look.map((r) => r.id), ['a']);
  });

  test('a slower machine is taken out: a row that moved with it is the same, one that moved more is slower', () => {
    const before = runOf({ rows: [['with', five(200)], ['more', five(200)]] });
    const now = runOf({ files: five(150), rows: [['with', five(298)], ['more', five(400)]] });
    assert.deepEqual(compareRuns(before, now).slower.map((r) => r.id), ['more']);
  });

  test('another machine, Node.js or series is not compared', () => {
    for (const other of [{ cpu: 'M4' }, { node: '26.0.0' }, { series: 2 }]) {
      assert.match(compareRuns(runOf(), runOf(other)).problem, /^another /);
    }
  });

  test('rows only one of the two has are named', () => {
    const result = compareRuns(runOf({ rows: [['gone', five(1)]] }), runOf({ rows: [['new', five(1)]] }));
    assert.deepEqual([result.onlyBefore, result.onlyNow], [['gone'], ['new']]);
  });
});

describe('rows', () => {
  test('reads the rows of Leyyo by name and tells twins apart, and leaves NestJS out', () => {
    const json = { rows: [
      { name: 'leyyo-tsc', timing: [{ firstAnswerMs: 5 }, { firstAnswerMs: 6 }] },
      { name: 'nest-tsc', timing: [{ firstAnswerMs: 7 }] },
    ] };
    assert.deepEqual(rowsOf('cold-start', json), [
      { id: 'cold-start: leyyo-tsc rows.timing.firstAnswerMs', kind: 'process', samples: [5, 6] },
    ]);
    const twins = { wake: [
      { row: 'leyyo', first: 'ping', runs: [{ wakeMs: 1 }] },
      { row: 'leyyo', first: 'admin', runs: [{ wakeMs: 2 }] },
    ] };
    assert.deepEqual(rowsOf('first-minute-1cpu-512m', twins).map((r) => r.id), [
      'first-minute-1cpu-512m: leyyo first=ping wake.runs.wakeMs',
      'first-minute-1cpu-512m: leyyo first=admin wake.runs.wakeMs',
    ]);
  });
});
