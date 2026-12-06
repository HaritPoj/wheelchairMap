'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

function loadFunctions(relativePath, names, dependencies = {}) {
  const source = fs.readFileSync(path.join(ROOT, relativePath), 'utf8')
    .replace(/\bexport\s+function\s+/g, 'function ');
  const context = { ...dependencies };
  vm.createContext(context);
  const exposed = names.map(name => name + ': ' + name).join(', ');
  vm.runInContext(source + '\nthis.benchmarkExports = {' + exposed + '};', context, {
    filename: relativePath,
    timeout: 10000,
  });
  return context.benchmarkExports;
}

const routing = loadFunctions('src/logic/pathfinder.js', [
  'numeric', 'MinHeap', 'createAdjacency', 'getEdgeCost', 'getDoorMeasurements',
  'makeRouteConstraints', 'emptyConstrainedResult', 'dominatesRoute', 'solveConstrainedRoute',
]);
const { numeric, createAdjacency, getEdgeCost } = routing;

function adjacencyFor(mapData) {
  return createAdjacency(mapData.nodes, mapData.edges);
}

function neighbors(adjacency, id, goalId, nodeMap) {
  const valid = [];
  for (const { edge, next } of adjacency.get(id) || []) {
    if (nodeMap[next].type === 'room' && next !== goalId && !nodeMap[next].accessibility?.throughRoom) continue;
    const cost = getEdgeCost(edge, id, next, nodeMap);
    if (Number.isFinite(cost) && cost >= 0) valid.push({ next, cost });
  }
  return valid;
}

function pathCost(route, mapData, adjacency) {
  if (!Array.isArray(route) || route.length === 0) return Infinity;
  if (route.length === 1) return 0;
  const goalId = route[route.length - 1];
  let sum = 0;
  const visited = new Set();
  for (let index = 1; index < route.length; index += 1) {
    const source = route[index - 1];
    const dest = route[index];
    if (visited.has(source)) return Infinity;
    visited.add(source);
    const candidates = neighbors(adjacency, source, goalId, mapData.nodeMap)
      .filter(item => item.next === dest);
    if (!candidates.length) return Infinity;
    sum += Math.min(...candidates.map(item => item.cost));
  }
  return sum;
}

function reconstruct(previous, startId, goalId) {
  const path = [];
  let current = goalId;
  while (current !== undefined) {
    path.unshift(current);
    if (current === startId) return path;
    current = previous.get(current);
  }
  return [];
}

function createHeuristic(mapData) {
  const { edges, nodeMap } = mapData;
  let minCostPerHorizontalUnit = Infinity;
  let minCostPerFloorLevel = Infinity;

  for (const edge of edges) {
    const from = nodeMap[edge.from];
    const to = nodeMap[edge.to];
    if (!from || !to) continue;

    const dx = (Number(from.x) || 0) - (Number(to.x) || 0);
    const dy = (Number(from.y) || 0) - (Number(to.y) || 0);
    const horizontalDistance = Math.hypot(dx, dy);
    const fromFloor = numeric(from.floor);
    const toFloor = numeric(to.floor);
    const floorDistance =
      fromFloor === null || toFloor === null
        ? 0
        : Math.abs(fromFloor - toFloor);

    for (const [source, target] of [
      [from, to],
      [to, from],
    ]) {
      const cost = getEdgeCost(edge, source.id, target.id, nodeMap);
      if (!Number.isFinite(cost) || cost < 0) continue;

      if (horizontalDistance > 0) {
        minCostPerHorizontalUnit = Math.min(
          minCostPerHorizontalUnit,
          cost / horizontalDistance
        );
      }

      if (floorDistance > 0 && edge.transition) {
        minCostPerFloorLevel = Math.min(
          minCostPerFloorLevel,
          cost / floorDistance
        );
      }
    }
  }

  return (nodeId, goalId) => {
    const node = nodeMap[nodeId];
    const goal = nodeMap[goalId];
    if (!node || !goal) return 0;

    const dx = (Number(node.x) || 0) - (Number(goal.x) || 0);
    const dy = (Number(node.y) || 0) - (Number(goal.y) || 0);
    const horizontalDistance = Math.hypot(dx, dy);
    const horizontalBound = Number.isFinite(minCostPerHorizontalUnit)
      ? horizontalDistance * minCostPerHorizontalUnit
      : 0;

    const nodeFloor = numeric(node.floor);
    const goalFloor = numeric(goal.floor);
    const floorDistance =
      nodeFloor === null || goalFloor === null
        ? 0
        : Math.abs(nodeFloor - goalFloor);
    const floorBound = Number.isFinite(minCostPerFloorLevel)
      ? floorDistance * minCostPerFloorLevel
      : 0;

    return Math.max(horizontalBound, floorBound);
  };
}

module.exports = { ...routing, loadFunctions, adjacencyFor, neighbors, pathCost, reconstruct, createHeuristic };
