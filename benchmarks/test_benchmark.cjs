#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');

const output = fs.mkdtempSync(path.join(os.tmpdir(), 'lc2-benchmark-smoke-'));
try {
  const script = path.join(__dirname, 'compare_routes.cjs');
  const run = spawnSync(process.execPath, [
    script, '--smoke', '--abc-runs', '10', '--output', output,
  ], { encoding: 'utf8', timeout: 120000 });
  assert.equal(run.status, 0, run.stderr || run.stdout || 'benchmark failed');
  assert.ok(run.stdout.includes('Baseline room pairs completed: 1/3'));
  assert.ok(run.stdout.includes('Baseline room pairs completed: 3/3'));
  assert.ok(run.stdout.includes('Constrained room pairs completed: 3/3'));
  const report = fs.readFileSync(path.join(output, 'report.md'), 'utf8');
  assert.ok(report.includes('| ABC | 30/30 (100%) |'));
  const dijkstraLine = report.split('\n').find(line => line.startsWith('| Dijkstra |'));
  assert.ok(dijkstraLine.includes('| 3/3 (100%) |') && dijkstraLine.endsWith('| 3/3 (100%) |'));
  const rows = fs.readFileSync(path.join(output, 'runs.csv'), 'utf8')
    .trim().split(/\r?\n/);
  assert.equal(rows.length, 40, 'Expected three deterministic trials and ten ABC trials per scenario, plus the header');
  for (const name of ['A*', 'Dijkstra', 'Greedy', 'ABC']) {
    const matches = rows.filter(row => row.includes(',' + name + ','));
    const repetitions = name === 'ABC' ? 10 : 1;
    for (const scenario of ['Q01', 'Q02', 'Q03']) {
      const trials = matches.filter(row => row.startsWith(scenario + ',')).map(row => row.split(','));
      assert.deepEqual(trials.map(fields => Number(fields[4])), Array.from({ length: repetitions }, (_, i) => i + 1));
      assert.equal(new Set(trials.map(fields => fields[5])).size, repetitions);
    }
  }
  for (const file of ['summary.csv', 'scenarios.json', 'report.md']) {
    assert.ok(fs.existsSync(path.join(output, file)), file + ' should exist');
  }
  const summary = fs.readFileSync(path.join(output, 'summary.csv'), 'utf8');
  assert.ok(summary.includes('Dijkstra,3,3,100'), 'Dijkstra should solve all smoke cases');
  const constrainedDir = path.join(output, 'constrained');
  const constrainedSummary = fs.readFileSync(path.join(constrainedDir, 'summary.csv'), 'utf8');
  for (const algorithm of ['Resource-Constrained A*', 'Resource-Constrained Dijkstra']) {
    const row = constrainedSummary.split('\n').find(line => line.startsWith(algorithm + ','));
    assert.ok(row, algorithm);
    const fields = row.split(',');
    assert.deepEqual(fields.slice(1, 4), ['3', '3', '100']);
    assert.equal(fields[9], '100');
  }
  console.log('Standalone routing benchmark smoke test passed.');
} finally {
  fs.rmSync(output, { recursive: true, force: true });
}
