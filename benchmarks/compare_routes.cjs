#!/usr/bin/env node
'use strict';

// Standalone Node.js benchmark. This module is never imported by the Expo app.
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const os = require('node:os');

const ROOT = path.resolve(__dirname, '..');

const { loadFunctions, adjacencyFor, pathCost, solveConstrainedRoute } = require('./routing-helpers');
const { findAStarPath, solveConstrainedAStar } = require('./astar');
const { dijkstra } = require('./dijkstra');
const { greedyBestFirst } = require('./greedy');
const { artificialBeeColony } = require('./abc');

const { parseIndoorGML } = require('../assets/data/indoorgml/indoorGMLParser');
const { migrateBuildingV1ToV2 } = loadFunctions(
  'assets/data/schemaV2.js', ['migrateBuildingV1ToV2']
);
const { normalizeBuildingData } = loadFunctions(
  'assets/data/buildingAdapter.js', ['normalizeBuildingData']
);
function readMap() {
  const gmlDir = path.join(ROOT, 'assets', 'data', 'indoorgml');
  const merged = parseIndoorGML(
    fs.readFileSync(path.join(gmlDir, 'lc2.gml'), 'utf8'),
    require('../assets/data/buildings/lc2.doors.json')
  );
  if (merged.floors.length !== 3) {
    throw new Error('Unified LC2 GML must contain all three building levels.');
  }
  const site = JSON.parse(fs.readFileSync(
    path.join(ROOT, 'assets/data/buildings/lc2.site.json'), 'utf8'
  ));
  return normalizeBuildingData(migrateBuildingV1ToV2(merged, site, {
    siteId: 'tu_rangsit',
    siteName: 'Thammasat University Rangsit Campus',
  }));
}

function optionsFromArgs(argv) {
  const options = {
    pairs: 200, abcRuns: 10, seed: 42,
    abcSources: 12, abcCycles: 40, abcLimit: 12,
    output: path.join(__dirname, 'results'),
  };
  const keys = {
    '--pairs': 'pairs', '--abc-runs': 'abcRuns', '--runs': 'abcRuns', '--seed': 'seed',
    '--abc-sources': 'abcSources', '--abc-cycles': 'abcCycles',
    '--abc-limit': 'abcLimit',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node benchmarks/compare_routes.cjs [options]\n' +
        '--pairs N        Number of test origin/destination pairs (default 200)\n' +
        '--abc-runs N     ABC repetitions per pair (default 10; alias: --runs)\n' +
        '--seed N         Reproducible random seed (default 42)\n' +
        '--abc-sources N  ABC food sources (default 12)\n' +
        '--abc-cycles N   ABC cycles (default 40)\n' +
        '--abc-limit N    ABC scout abandonment threshold (default 12)\n' +
        '--output DIR     CSV/report directory (default benchmarks/results)\n' +
        '--smoke          Fast, 3-pair, 1-run check'
      );
      process.exit(0);
    }
    if (arg === '--smoke') {
      options.pairs = 3; options.abcRuns = 1;
      options.abcSources = 5; options.abcCycles = 6; options.abcLimit = 4;
      continue;
    }
    if (arg === '--output' && argv[i + 1]) {
      options.output = path.resolve(argv[++i]);
      continue;
    }
    if (keys[arg] && argv[i + 1] !== undefined) {
      const value = Number(argv[++i]);
      if (!Number.isSafeInteger(value) || (arg !== '--seed' && value < 1)) {
        throw new Error('Invalid integer for ' + arg);
      }
      options[keys[arg]] = value;
      continue;
    }
    throw new Error('Unknown/incomplete option: ' + arg);
  }
  return options;
}

function rngFromSeed(seed) {
  let a = seed >>> 0;
  return function random() {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function getPairs(mapData, count, seed) {
  const cases = [
    ['room_111', 'room_109'],
    ['room_230', 'room_211'],
    ['room_124', 'room_211'],
    ['room_126', 'room_106'],
    ['room_224', 'room_217'],
    ['room_106', 'room_230'],
    ['room_124', 'room_120'],
    ['room_211', 'room_213'],
    ['room_115', 'room_217'],
    ['room_108', 'room_125'],
    ['room_229', 'room_212'],
    ['room_113', 'room_223'],
  ];
  const valid = cases.filter(([a, b]) => mapData.nodeMap[a] && mapData.nodeMap[b]);
  const known = new Set(valid.map(pair => pair.join('|')));
  const rooms = mapData.nodes.filter(node => node.type === 'room')
    .map(node => node.id).sort();
  const random = rngFromSeed(seed);
  let attempts = 0;
  while (valid.length < count && attempts < count * 40) {
    attempts += 1;
    const a = rooms[Math.floor(random() * rooms.length)];
    const b = rooms[Math.floor(random() * rooms.length)];
    if (a === b || known.has(a + '|' + b)) continue;
    known.add(a + '|' + b);
    valid.push([a, b]);
  }
  if (valid.length < count) throw new Error('Not enough distinct room pairs.');
  return valid.slice(0, count).map((pair, index) => ({
    id: 'Q' + String(index + 1).padStart(2, '0'),
    from: pair[0], to: pair[1],
    group: mapData.nodeMap[pair[0]].floor === mapData.nodeMap[pair[1]].floor
      ? 'same_floor' : 'cross_floor',
  }));
}

function mean(values) {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
}
function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)];
}
function round(value, digits = 5) {
  return Number.isFinite(value) ? Number(value.toFixed(digits)) : '';
}
function csvValue(value) {
  const str = value === null || value === undefined ? '' : String(value);
  return /[,"\n]/.test(str) ? '"' + str.replace(/"/g, '""') + '"' : str;
}
function csvText(records, columns) {
  return [
    columns.map(csvValue).join(','),
    ...records.map(record => columns.map(column => csvValue(record[column])).join(',')),
  ].join('\n') + '\n';
}

function runSuite(config, mapData, constrained) {
  const rawAdjacency = adjacencyFor(mapData);
  const scenarios = getPairs(mapData, config.pairs, config.seed);
  const constrainedDijkstra = (a, b) => solveConstrainedRoute(a, b, mapData, {
    maxElevatorTransfers: 1,
  });
  const algorithms = constrained ? {
    'Resource-Constrained A*': (a, b) => solveConstrainedAStar(a, b, mapData, { maxElevatorTransfers: 1 }),
    'Resource-Constrained Dijkstra': constrainedDijkstra,
  } : {
    'A*': (a, b) => ({ path: findAStarPath(a, b, mapData) }),
    Dijkstra: (a, b) => dijkstra(a, b, mapData),
    Greedy: (a, b) => greedyBestFirst(a, b, mapData),
    ABC: (a, b, random) => artificialBeeColony(a, b, mapData, config, random),
  };
  const names = Object.keys(algorithms);
  const records = [];
  let invalid = 0;

  // Warm up each method once before collecting the timed trials.
  for (const name of names) {
    algorithms[name](scenarios[0].from, scenarios[0].to, rngFromSeed(config.seed));
  }
  const referenceName = constrained ? 'Resource-Constrained Dijkstra' : 'Dijkstra';
  const suiteLabel = constrained ? 'Constrained' : 'Baseline';
  for (const [index, scenario] of scenarios.entries()) {
    const offset = index % names.length;
    const order = names.slice(offset).concat(names.slice(0, offset));
    const trials = [];
    for (const name of order) {
      const repetitions = name === 'ABC' ? config.abcRuns : 1;
      for (let run = 1; run <= repetitions; run += 1) {
        const runSeed = (config.seed + run * 100003 +
          Number(scenario.id.slice(1)) * 1009) >>> 0;
        const random = rngFromSeed(runSeed);
        const started = performance.now();
        const result = algorithms[name](scenario.from, scenario.to, random);
        const duration = performance.now() - started;
        const route = result.path || [];
        const score = pathCost(route, mapData, rawAdjacency);
        const success = route.length > 0 && Number.isFinite(score) &&
          (!constrained || (result.feasible && result.resources.elevatorTransfers <= 1 &&
            route.filter((id, i) => i > 0 && mapData.nodeMap[id].floor !== mapData.nodeMap[route[i - 1]].floor).length <= 1)) &&
          route[0] === scenario.from && route[route.length - 1] === scenario.to;
        if (route.length && !success) invalid += 1;
        trials.push({
          scenario: scenario.id, group: scenario.group,
          from: scenario.from, to: scenario.to, run, seed: runSeed,
          algorithm: name, success: success ? 1 : 0,
          cost: success ? score : null,
          elapsed_ms: round(duration),
          expanded_nodes: result.expanded ?? '',
          abc_evaluations: result.evaluations ?? '',
          path: success ? route.join('>') : '',
        });
      }
    }
    const optimum = trials.find(row => row.algorithm === referenceName).cost;
    for (const row of trials) {
      const gap = row.success && optimum > 0 ? 100 * (row.cost - optimum) / optimum : null;
      records.push({ ...row, cost: round(row.cost), dijkstra_optimum: round(optimum), gap_percent: round(gap) });
    }
    console.log(`${suiteLabel} room pairs completed: ${index + 1}/${scenarios.length}`);
  }

  const summary = names.map(name => {
    const rows = records.filter(record => record.algorithm === name);
    const successful = rows.filter(row => row.success === 1);
    const optimalTrials = successful.filter(row => Number.isFinite(row.dijkstra_optimum) &&
      Math.abs(row.cost - row.dijkstra_optimum) <= 1e-6).length;
    const gaps = successful.map(row => row.gap_percent).filter(Number.isFinite);
    const costs = successful.map(row => row.cost).filter(Number.isFinite);
    const times = rows.map(row => row.elapsed_ms);
    return {
      algorithm: name, trials: rows.length,
      successes: successful.length,
      success_percent: round(100 * successful.length / rows.length, 2),
      mean_ms: round(mean(times)),
      median_ms: round(percentile(times, 0.5)),
      p95_ms: round(percentile(times, 0.95)),
      mean_cost: round(mean(costs)),
      mean_gap_percent: round(mean(gaps)),
      optimal_trials: optimalTrials,
      optimal_percent: round(100 * optimalTrials / rows.length, 2),
      mean_expanded: round(mean(rows.map(row => row.expanded_nodes)
        .filter(Number.isFinite))),
      mean_abc_evaluations: round(mean(rows.map(row => row.abc_evaluations)
        .filter(Number.isFinite))),
    };
  });

  fs.mkdirSync(config.output, { recursive: true });
  fs.writeFileSync(path.join(config.output, 'runs.csv'),
    csvText(records, [
      'scenario', 'group', 'from', 'to', 'run', 'seed', 'algorithm',
      'success', 'cost', 'dijkstra_optimum', 'gap_percent', 'elapsed_ms',
      'expanded_nodes', 'abc_evaluations', 'path',
    ]));
  fs.writeFileSync(path.join(config.output, 'summary.csv'),
    csvText(summary, [
      'algorithm', 'trials', 'successes', 'success_percent', 'mean_ms',
      'median_ms', 'p95_ms', 'mean_cost', 'mean_gap_percent',
      'optimal_percent', 'mean_expanded', 'mean_abc_evaluations', 'optimal_trials',
    ]));
  fs.writeFileSync(path.join(config.output, 'scenarios.json'),
    JSON.stringify({
      generated_at: new Date().toISOString(),
      runtime: { node: process.version, platform: process.platform,
        arch: process.arch, cpu: os.cpus()[0]?.model },
      input: ['assets/data/indoorgml/lc2.gml', 'assets/data/buildings/lc2.doors.json'],
      maxElevatorTransfers: constrained ? 1 : null,
      config, nodes: mapData.nodes.length, edges: mapData.edges.length,
      scenarios,
    }, null, 2) + '\n');

  const table = summary.map(row =>
    `| ${row.algorithm} | ${row.successes}/${row.trials} (${row.success_percent}%) | ` +
    row.mean_ms + ' | ' + row.p95_ms + ' | ' + row.mean_gap_percent +
    `% | ${row.optimal_trials}/${row.trials} (${row.optimal_percent}%) |`
  ).join('\n');
  const report = [
    '# LC2 wheelchair-routing algorithm benchmark',
    '',
    'Generated: ' + new Date().toISOString(),
    '',
    constrained ? '## Single elevator ride limit' : '## Baseline algorithms',
    '| Algorithm | Successful trials | Mean time (ms) | p95 (ms) | Mean optimality gap | Optimal answers |',
    '|---|---:|---:|---:|---:|---:|',
    table,
    '',
    '## Experimental method',
    '- The graph combines the LC2 IndoorGML map and its doorway survey via the project parser and adapter.',
    '- Identical wheelchair eligibility and directed transition costs come from the production pathfinder getEdgeCost().',
    ...(constrained ? [
      '- Both methods use the same edge costs, resource limits and label dominance rules with maxElevatorTransfers = 1.',
      '- The Dijkstra reference uses the live routing solver and prioritizes accumulated cost.',
    ] : [
    '- A* is the preserved baseline findAStarPath(); the live app uses Resource-Constrained Dijkstra with COP constraints. Dijkstra is the optimal-cost reference for nonnegative weights.',
    '- Greedy means Greedy Best-First Search using the benchmark distance heuristic (not Greedy Nearest Neighbor).',
    '- ABC is a stochastic, fixed-budget Artificial Bee Colony **route-search adaptation** with employed/onlooker/scout phases and randomized feasible-path repair; it does not call Dijkstra/A* internally.',
    ]),
    '- All algorithms are warmed up; timed runs include their per-query graph/heuristic preparation.',
    '- The Dijkstra trial for each pair supplies its reference cost. Route scoring and comparisons are outside the timed search.',
    '- Costs are **abstract routing weights**, not meters or guaranteed travel time.',
    '- Failures count against success and optimal-answer rates; gap averages cover successful paths only.',
    '- Performance depends on CPU, Node version, JIT and ABC budget. Repeat with more routes and independent seeds.',
    '',
    '## Configuration',
    'Node: ' + process.version + '; platform: ' + process.platform + '; CPU: ' + os.cpus()[0]?.model,
    'Pairs: ' + config.pairs + '; seed: ' + config.seed,
    constrained ? 'Timed runs per pair: 1 per method.' : 'Timed runs per pair: 1 each for A*, Dijkstra and Greedy; ' + config.abcRuns + ' for ABC.',
    'ABC food sources: ' + config.abcSources + '; cycles: ' +
      config.abcCycles + '; scout limit: ' + config.abcLimit,
    'Graph: ' + mapData.nodes.length + ' nodes, ' + mapData.edges.length + ' edges.',
    '',
    'Raw data: runs.csv; aggregated statistics: summary.csv; setup and scenarios: scenarios.json.',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(config.output, 'report.md'), report);
  console.log('\n' + report);
  console.log('Output: ' + config.output);
  if (invalid > 0) {
    console.error('Invalid returned paths: ' + invalid);
    process.exitCode = 1;
  }
}

try {
  const config = optionsFromArgs(process.argv.slice(2));
  const mapData = readMap();
  runSuite(config, mapData, false);
  runSuite({ ...config, output: path.join(config.output, 'constrained') }, mapData, true);
} catch (error) {
  console.error(error.stack || error.message);
  process.exitCode = 1;
}
