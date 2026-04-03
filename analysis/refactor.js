const { loadGraph } = require("../graph/store");

function getGraphNodes(graph) {
  return Object.entries(graph).filter(([, node]) => {
    return node && typeof node === "object" && typeof node.id === "string";
  });
}

function traverse(startId, edgeSelector, nodesById) {
  const visited = new Set();
  const queue = [{ id: startId, depth: 0 }];
  let maxDepth = 0;

  while (queue.length) {
    const { id, depth } = queue.shift();
    const node = nodesById.get(id);
    if (!node) continue;
    const edges = edgeSelector(node);

    for (const nextId of edges) {
      if (!nodesById.has(nextId) || visited.has(nextId) || nextId === startId) continue;
      visited.add(nextId);
      maxDepth = Math.max(maxDepth, depth + 1);
      queue.push({ id: nextId, depth: depth + 1 });
    }
  }

  return { ids: [...visited], maxDepth };
}

function getRiskLevel({ downstreamCount, upstreamCount, depth }) {
  const fanout = downstreamCount + upstreamCount;
  if (downstreamCount >= 8 || depth >= 5 || fanout >= 14) return "high";
  if (downstreamCount >= 3 || fanout >= 6 || depth >= 3) return "medium";
  return "low";
}

function getImpact(nodeId) {
  const graph = loadGraph();
  const nodes = getGraphNodes(graph).map(([, node]) => node);
  const nodesById = new Map(nodes.map((node) => [node.id, node]));

  if (!nodesById.has(nodeId)) {
    return {
      affectedNodes: [],
      riskLevel: "low",
      upstream: [],
      downstream: [],
    };
  }

  const upstream = traverse(
    nodeId,
    (node) => (Array.isArray(node.calls) ? node.calls : []),
    nodesById
  );
  const downstream = traverse(
    nodeId,
    (node) => (Array.isArray(node.usedBy) ? node.usedBy : []),
    nodesById
  );

  const affectedSet = new Set([...upstream.ids, ...downstream.ids]);
  const affectedNodes = [...affectedSet].map((id) => {
    const node = nodesById.get(id);
    return {
      id,
      name: node?.name,
      file: node?.file,
    };
  });

  const riskLevel = getRiskLevel({
    downstreamCount: downstream.ids.length,
    upstreamCount: upstream.ids.length,
    depth: Math.max(upstream.maxDepth, downstream.maxDepth),
  });

  return {
    affectedNodes,
    riskLevel,
    upstream: upstream.ids,
    downstream: downstream.ids,
  };
}

module.exports = {
  getImpact,
};
