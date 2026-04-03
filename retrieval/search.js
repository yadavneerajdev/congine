const { loadGraph } = require("../graph/store");
const { getEmbedding } = require("../embeddings/embed");
const { routeQuery } = require("./router");

function cosine(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || !a.length || !b.length) {
    return 0;
  }

  const limit = Math.min(a.length, b.length);
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < limit; i += 1) {
    dot += a[i] * b[i];
    magA += a[i] * a[i];
    magB += b[i] * b[i];
  }

  return dot / (Math.sqrt(magA) * Math.sqrt(magB) || 1);
}

function insertTopK(list, item, limit, scoreKey = "score") {
  const score = item[scoreKey];
  let inserted = false;
  for (let i = 0; i < list.length; i += 1) {
    if (score > list[i][scoreKey]) {
      list.splice(i, 0, item);
      inserted = true;
      break;
    }
  }
  if (!inserted) list.push(item);
  if (list.length > limit) list.pop();
}

function buildDirectDependencySet(graph, seedIds) {
  const direct = new Set();
  for (const seedId of seedIds) {
    const node = graph[seedId];
    if (!node || typeof node !== "object") continue;

    const calls = Array.isArray(node.calls) ? node.calls : [];
    const usedBy = Array.isArray(node.usedBy) ? node.usedBy : [];

    for (const dep of calls) direct.add(dep);
    for (const dep of usedBy) direct.add(dep);
  }
  return direct;
}

function expand(ids, graph) {
  return buildDirectDependencySet(graph, ids);
}

function normalizeNode(id, node) {
  return {
    id,
    name: node.name,
    file: node.file,
    ultra_short: node.summaryUltraShort || node.summaryShort || node.summary || "",
    short: node.summaryShort || node.summary || "",
    detailed: node.summaryDetailed || node.summary || "",
    summaryShort: node.summaryShort || node.summary || "",
    summary: node.summaryDetailed || node.summary || "",
  };
}

function dedupeById(list) {
  const seen = new Set();
  return list.filter((item) => {
    if (!item || seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

async function searchMultiLevel(queryEmbedding, options = {}) {
  const graph = loadGraph();
  const stage1Limit = Number(options.stage1Limit || 10);
  const stage2Limit = Number(options.stage2Limit || options.limit || 5);
  const maxSelected = Math.max(3, Math.min(5, stage2Limit));

  const stage1 = [];
  const entries = Object.entries(graph);
  for (let i = 0; i < entries.length; i += 1) {
    const [id, node] = entries[i];
    if (!node || typeof node !== "object" || !Array.isArray(node.embedding)) continue;
    const semanticScore = cosine(queryEmbedding, node.embedding);
    insertTopK(
      stage1,
      {
        ...normalizeNode(id, node),
        semanticScore,
        score: semanticScore,
      },
      stage1Limit,
      "score"
    );
  }

  const seedIds = stage1.map((item) => item.id);
  const directDeps = buildDirectDependencySet(graph, seedIds);

  const stage2 = [];
  for (let i = 0; i < stage1.length; i += 1) {
    const node = stage1[i];
    const depBoost = directDeps.has(node.id) ? 0.08 : 0;
    const rankScore = node.semanticScore + depBoost;
    insertTopK(
      stage2,
      {
        ...node,
        rankScore,
        score: rankScore,
      },
      maxSelected,
      "score"
    );
  }

  const selected = dedupeById(stage2).slice(0, maxSelected);

  return {
    stage1: stage1.map((node) => ({
      id: node.id,
      name: node.name,
      ultra_short: node.ultra_short,
      score: node.semanticScore,
    })),
    selected,
  };
}

async function search(queryEmbedding, options = {}) {
  const multi = await searchMultiLevel(queryEmbedding, options);
  return multi.selected;
}

async function searchByQuery(query) {
  return routeQuery(query, {
    getEmbedding,
    semanticSearchByEmbedding: search,
  });
}

module.exports = {
  search,
  searchMultiLevel,
  searchByQuery,
  cosine,
  expand,
};
