'use strict';

const { adjacencyFor, neighbors, pathCost } = require('./routing-helpers');

// Generate a feasible simple path without invoking any optimal search algorithm.
// Randomized DFS backtracking is only a candidate representation/operator for ABC.
function randomFeasiblePath(startId, goalId, adjacency, nodeMap, random, blocked, budget) {
  if (blocked.has(startId)) return null;
  const visited = new Set(blocked);
  visited.add(startId);
  const stack = [{ id: startId, choices: null, index: 0 }];
  let expanded = 0;
  while (stack.length && expanded < budget) {
    const frame = stack[stack.length - 1];
    if (frame.id === goalId) return stack.map(entry => entry.id);
    if (frame.choices === null) {
      expanded += 1;
      const choices = neighbors(adjacency, frame.id, goalId, nodeMap)
        .filter(entry => !visited.has(entry.next));
      // Stochastic neighbor order makes alternative valid paths discoverable.
      for (let i = choices.length - 1; i > 0; i -= 1) {
        const j = Math.floor(random() * (i + 1));
        [choices[i], choices[j]] = [choices[j], choices[i]];
      }
      frame.choices = choices;
    }
    if (frame.index >= frame.choices.length) {
      visited.delete(frame.id);
      stack.pop();
      continue;
    }
    const next = frame.choices[frame.index++].next;
    if (visited.has(next)) continue;
    visited.add(next);
    stack.push({ id: next, choices: null, index: 0 });
  }
  return null;
}

function artificialBeeColony(startId, goalId, mapData, config, random) {
  const adjacency = adjacencyFor(mapData);
  const nodeMap = mapData.nodeMap;
  const budget = Math.max(500, mapData.nodes.length * 40);
  const count = config.abcSources;
  let evaluations = 0;
  const makeNew = () => {
    const route = randomFeasiblePath(
      startId, goalId, adjacency, nodeMap, random, new Set(), budget
    );
    if (!route) return null;
    evaluations += 1;
    return { path: route, cost: pathCost(route, mapData, adjacency), trials: 0 };
  };
  const food = [];
  for (let i = 0; i < count; i += 1) {
    const source = makeNew();
    if (source) food.push(source);
  }
  if (!food.length) return { path: [], evaluations };
  let best = food.reduce((a, b) => a.cost <= b.cost ? a : b);
  best = { ...best };

  function explore(index) {
    const current = food[index];
    if (current.path.length < 2) return;
    const cut = Math.floor(random() * (current.path.length - 1));
    const prefix = current.path.slice(0, cut + 1);
    const blocked = new Set(prefix.slice(0, -1));
    const suffix = randomFeasiblePath(
      prefix[prefix.length - 1], goalId, adjacency, nodeMap, random, blocked, budget
    );
    if (!suffix) {
      current.trials += 1;
      return;
    }
    const candidate = prefix.slice(0, -1).concat(suffix);
    const score = pathCost(candidate, mapData, adjacency);
    evaluations += 1;
    if (score < current.cost) {
      food[index] = { path: candidate, cost: score, trials: 0 };
      if (score < best.cost) best = { ...food[index] };
    } else {
      current.trials += 1;
    }
  }

  function chooseFoodSource() {
    const fitness = food.map(item => 1 / (item.cost + 1));
    const total = fitness.reduce((a, b) => a + b, 0);
    let selection = random() * total;
    for (let i = 0; i < fitness.length; i += 1) {
      selection -= fitness[i];
      if (selection <= 0) return i;
    }
    return fitness.length - 1;
  }

  for (let cycle = 0; cycle < config.abcCycles; cycle += 1) {
    // Employed bees: local suffix-reconnection of each feasible route.
    for (let i = 0; i < food.length; i += 1) explore(i);
    // Onlooker bees: probabilistic selection by inverse route cost.
    for (let i = 0; i < food.length; i += 1) explore(chooseFoodSource());
    // Scout bees: abandon stagnant routes and discover new feasible routes.
    for (let i = 0; i < food.length; i += 1) {
      if (food[i].trials < config.abcLimit) continue;
      const replacement = makeNew();
      if (replacement) {
        food[i] = replacement;
        if (replacement.cost < best.cost) best = { ...replacement };
      } else {
        food[i].trials = 0;
      }
    }
  }
  return { path: best.path, evaluations };
}

module.exports = { artificialBeeColony };
