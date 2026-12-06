'use strict';

const { MinHeap, adjacencyFor, neighbors, reconstruct } = require('./routing-helpers');

// Dijkstra is the optimal-cost reference on this nonnegative weighted graph.
function dijkstra(startId, goalId, mapData) {
  const adjacency = adjacencyFor(mapData);
  const queue = new MinHeap((a, b) => a.g - b.g || a.id.localeCompare(b.id));
  const dist = new Map([[startId, 0]]);
  const prev = new Map();
  let expanded = 0;
  queue.push({ id: startId, g: 0 });
  while (queue.size) {
    const current = queue.pop();
    if (current.g !== dist.get(current.id)) continue;
    expanded += 1;
    if (current.id === goalId) {
      return { path: reconstruct(prev, startId, goalId), expanded };
    }
    for (const { next, cost } of neighbors(adjacency, current.id, goalId, mapData.nodeMap)) {
      const tentative = current.g + cost;
      if (tentative >= (dist.get(next) ?? Infinity)) continue;
      dist.set(next, tentative);
      prev.set(next, current.id);
      queue.push({ id: next, g: tentative });
    }
  }
  return { path: [], expanded };
}

module.exports = { dijkstra };
