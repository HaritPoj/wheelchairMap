'use strict';

const { MinHeap, adjacencyFor, neighbors, reconstruct, createHeuristic } = require('./routing-helpers');

// Greedy = Greedy Best-First Search: prioritize h(n), not accumulated cost.
function greedyBestFirst(startId, goalId, mapData) {
  const adjacency = adjacencyFor(mapData);
  const heuristic = createHeuristic(mapData);
  const queue = new MinHeap((a, b) => a.h - b.h || a.id.localeCompare(b.id));
  const seen = new Set([startId]);
  const prev = new Map();
  let expanded = 0;
  queue.push({ id: startId, h: heuristic(startId, goalId) });
  while (queue.size) {
    const current = queue.pop();
    expanded += 1;
    if (current.id === goalId) {
      return { path: reconstruct(prev, startId, goalId), expanded };
    }
    for (const { next } of neighbors(adjacency, current.id, goalId, mapData.nodeMap)) {
      if (seen.has(next)) continue;
      seen.add(next);
      prev.set(next, current.id);
      queue.push({ id: next, h: heuristic(next, goalId) });
    }
  }
  return { path: [], expanded };
}

module.exports = { greedyBestFirst };
