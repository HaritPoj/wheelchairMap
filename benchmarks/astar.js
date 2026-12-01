// Benchmark-only search methods. compare_routes.cjs supplies the shared routing helpers.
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

function compareQueueItems(a, b) {
  return (
    a.f - b.f ||
    a.g - b.g ||
    a.path.length - b.path.length ||
    a.path.join('|').localeCompare(b.path.join('|'))
  );
}

function findAStarPath(startId, goalId, mapData) {
  const { nodes, edges, nodeMap } = mapData;
  if (!nodeMap[startId] || !nodeMap[goalId]) return [];
  if (startId === goalId) return [startId];

  const adjacency = createAdjacency(nodes, edges);
  const heuristic = createHeuristic(mapData);
  const open = new MinHeap(compareQueueItems);
  const bestCost = new Map([[startId, 0]]);
  const previous = new Map();

  open.push({
    id: startId,
    g: 0,
    f: heuristic(startId, goalId),
    path: [startId],
  });

  while (open.size > 0) {
    const current = open.pop();
    if (current.g !== bestCost.get(current.id)) continue;

    if (current.id === goalId) {
      const path = [];
      let id = goalId;
      while (id !== undefined) {
        path.unshift(id);
        if (id === startId) break;
        id = previous.get(id);
      }
      return path[0] === startId ? path : [];
    }

    for (const { edge, next } of adjacency.get(current.id) || []) {
      if (nodeMap[next]?.type === 'room' && next !== goalId && !nodeMap[next].accessibility?.throughRoom) continue;

      const edgeCost = getEdgeCost(edge, current.id, next, nodeMap);
      if (!Number.isFinite(edgeCost)) continue;

      const candidateCost = current.g + edgeCost;
      if (candidateCost >= (bestCost.get(next) ?? Infinity)) continue;

      bestCost.set(next, candidateCost);
      previous.set(next, current.id);
      open.push({
        id: next,
        g: candidateCost,
        f: candidateCost + heuristic(next, goalId),
        path: [...current.path, next],
      });
    }
  }

  return [];
}

function solveConstrainedAStar(startId, goalId, mapData, options = {}) {
  const { nodes, edges, nodeMap } = mapData;
  const rules = makeRouteConstraints(options);
  const start = nodeMap[startId];
  const goal = nodeMap[goalId];

  if (
    !start || !goal ||
    rules.blockedNodeIds.has(startId) ||
    rules.blockedNodeIds.has(goalId) ||
    start.type === 'stairs' || goal.type === 'stairs' ||
    start.accessibility?.wheelchairAccessible === false ||
    goal.accessibility?.wheelchairAccessible === false
  ) {
    return emptyConstrainedResult();
  }

  if (startId === goalId) {
    return {
      path: [startId],
      cost: 0,
      feasible: true,
      resources: { elevatorTransfers: 0, steepSegments: 0, thresholdSegments: 0 },
    };
  }

  const adjacency = createAdjacency(nodes, edges);
  // A* lower bound remains admissible after imposing extra constraints:
  // restricting feasible paths cannot decrease the true remaining cost.
  const heuristic = createHeuristic(mapData);
  const frontier = new MinHeap((a, b) =>
    a.f - b.f || a.cost - b.cost || a.id.localeCompare(b.id)
  );
  const labels = new Map();
  const initial = {
    id: startId,
    cost: 0,
    f: heuristic(startId, goalId),
    elevatorTransfers: 0,
    steepSegments: 0,
    thresholdSegments: 0,
    parent: null,
    active: true,
  };
  labels.set(startId, [initial]);
  frontier.push(initial);

  while (frontier.size > 0) {
    const current = frontier.pop();
    if (!current.active) continue;

    if (current.id === goalId) {
      const path = [];
      for (let label = current; label; label = label.parent) {
        path.unshift(label.id);
      }
      return {
        path,
        cost: current.cost,
        feasible: true,
        resources: {
          elevatorTransfers: current.elevatorTransfers,
          steepSegments: current.steepSegments,
          thresholdSegments: current.thresholdSegments,
        },
      };
    }

    for (const { edge, next } of adjacency.get(current.id) || []) {
      if (rules.blockedEdgeIds.has(edge.id) || rules.blockedNodeIds.has(next)) continue;
      if (nodeMap[next]?.type === 'room' && next !== goalId && !nodeMap[next].accessibility?.throughRoom) continue;
      // Enforce all existing wheelchair-accessibility hard constraints.
      const stepCost = getEdgeCost(edge, current.id, next, nodeMap);
      if (!Number.isFinite(stepCost) || stepCost < 0) continue;

      const destination = nodeMap[next];
      if (rules.requireMeasuredWidths && numeric(edge.width) === null) continue;
      const doorway = getDoorMeasurements(edge, nodeMap[current.id], destination);
      if (rules.requireMeasuredDoorWidths &&
          doorway && doorway.doorWidth === null) continue;
      if (rules.requireMeasuredSlopes && numeric(edge.slope) === null) continue;

      const cost = current.cost + stepCost;
      if (cost > rules.maxCost) continue;
      const elevatorTransfers = current.elevatorTransfers + (
        current.id !== next &&
        nodeMap[current.id].floor !== destination.floor &&
        edge.transition === 'elevator' ? 1 : 0
      );
      const steepSegments = current.steepSegments + (
        numeric(edge.slope) !== null && numeric(edge.slope) >= 3 ? 1 : 0
      );
      const thresholdSegments = current.thresholdSegments + (
        (doorway ? doorway.threshold : numeric(destination.threshold)) !== null &&
        (doorway ? doorway.threshold : numeric(destination.threshold)) >= 0.01 ? 1 : 0
      );

      if (
        elevatorTransfers > rules.maxElevatorTransfers ||
        steepSegments > rules.maxSteepSegments ||
        thresholdSegments > rules.maxThresholdSegments
      ) continue;

      const candidate = {
        id: next,
        cost,
        f: cost + heuristic(next, goalId),
        elevatorTransfers,
        steepSegments,
        thresholdSegments,
        parent: current,
        active: true,
      };
      const currentLabels = labels.get(next) || [];
      if (currentLabels.some(label => label.active && dominatesRoute(label, candidate, rules))) {
        continue;
      }
      const nonDominated = currentLabels.filter(label => {
        if (label.active && dominatesRoute(candidate, label, rules)) {
          label.active = false;
          return false;
        }
        return label.active;
      });
      nonDominated.push(candidate);
      labels.set(next, nonDominated);
      frontier.push(candidate);
    }
  }

  return emptyConstrainedResult();
}
