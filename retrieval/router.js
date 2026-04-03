const { loadGraph } = require("../graph/store");
const { detectProjectBugs } = require("../analysis/bugDetector");
const { getImpact } = require("../analysis/refactor");

const QUERY_CACHE = new Map();
const CACHE_TTL_MS = 2 * 60 * 1000;

function classifyQuery(query = "") {
  const q = query.toLowerCase();

  if (/(unit test|generate test|write test|coverage|\btest\b)/.test(q)) {
    return "test";
  }

  if (/(fix|patch|resolve|hotfix|repair)/.test(q) && /(bug|error|issue|crash|fail)/.test(q)) {
    return "bug_fix";
  }

  if (/(bug|error|fail|exception|undefined|null|crash|promise|broken)/.test(q)) {
    return "bug";
  }

  if (/(refactor|rename|impact|dependency|cleanup|extract|decouple)/.test(q)) {
    return "refactor";
  }

  if (/(feature|implement|add|build|create|support|new)/.test(q)) {
    return "feature";
  }

  return "general";
}

function classifyComplexity(query = "") {
  const q = query.toLowerCase();
  if (/(where|what|which|find|lookup|locate|list|show)/.test(q)) return "lookup";
  if (/(generate|create|build|implement|add|write|feature|fix)/.test(q)) {
    return "generation";
  }
  return "analysis";
}

function getCacheKey(query, options = {}) {
  return `${query.trim().toLowerCase()}::${options.execute ? "exec" : "preview"}`;
}

function getCached(query, options = {}) {
  const key = getCacheKey(query, options);
  const cached = QUERY_CACHE.get(key);
  if (!cached) return null;
  if (Date.now() - cached.timestamp > CACHE_TTL_MS) {
    QUERY_CACHE.delete(key);
    return null;
  }
  return cached.value;
}

function setCached(query, value, options = {}) {
  const key = getCacheKey(query, options);
  QUERY_CACHE.set(key, { timestamp: Date.now(), value });
}

function getGraphNodes(graph) {
  return Object.entries(graph)
    .filter(([, node]) => node && typeof node === "object" && typeof node.id === "string")
    .map(([, node]) => node);
}

function extractNodeIdFromQuery(query, nodes) {
  const explicit = query.match(/[^\s]+::[A-Za-z_$][\w$]*/);
  if (explicit && nodes.find((node) => node.id === explicit[0])) {
    return explicit[0];
  }

  const words = query
    .toLowerCase()
    .split(/[^a-z0-9_$]+/i)
    .filter(Boolean);

  for (const node of nodes) {
    if (!node.name) continue;
    if (words.includes(node.name.toLowerCase())) {
      return node.id;
    }
  }

  return null;
}

function rankBugIssues(issues, query) {
  const q = query.toLowerCase();
  return [...issues]
    .sort((a, b) => {
      const aMatch = a.message?.toLowerCase().includes(q) ? 1 : 0;
      const bMatch = b.message?.toLowerCase().includes(q) ? 1 : 0;
      if (aMatch !== bMatch) return bMatch - aMatch;
      const severityScore = { high: 3, medium: 2, low: 1 };
      return (severityScore[b.severity] || 0) - (severityScore[a.severity] || 0);
    })
    .slice(0, 10);
}

async function maybeExecuteTask(routeType, payload, helpers = {}) {
  if (!helpers.execute) return null;

  if (routeType === "test") {
    const generateTests =
      helpers.testGenerator || require("../agent/tester").generateTests;
    if (!payload.nodeId) return { ok: false, reason: "No nodeId found for test task." };
    return generateTests(payload.nodeId);
  }

  if (routeType === "bug_fix" || routeType === "feature" || routeType === "refactor") {
    const runTask = helpers.taskRunner || require("../agent/pipeline").runTask;
    return runTask(payload.task);
  }

  return null;
}

async function routeQuery(query, helpers = {}) {
  const cached = getCached(query, helpers);
  if (cached) return cached;

  const type = classifyQuery(query);
  const complexity = classifyComplexity(query);
  const graph = loadGraph();
  const nodes = getGraphNodes(graph);

  let result;
  if (type === "bug") {
    const report = await detectProjectBugs();
    result = {
      type,
      mode: "bug",
      complexity,
      bugReport: {
        ...report,
        issues: rankBugIssues(report.issues || [], query),
      },
    };
  } else if (type === "bug_fix") {
    const report = await detectProjectBugs();
    const nodeId = extractNodeIdFromQuery(query, nodes) || report.issues?.find((i) => i.nodeId)?.nodeId;
    const issue =
      report.issues?.find((entry) => entry.nodeId === nodeId) ||
      report.issues?.[0] ||
      "auto-detected issue";

    result = {
      type,
      mode: "bug_fix",
      complexity,
      bugReport: {
        ...report,
        issues: rankBugIssues(report.issues || [], query),
      },
      nodeId,
      issue,
      task: {
        type: "bug_fix",
        query,
        nodeId,
        issue,
      },
    };
  } else if (type === "test") {
    const nodeId = extractNodeIdFromQuery(query, nodes);
    result = {
      type,
      mode: "test",
      complexity,
      nodeId,
      task: {
        type: "test",
        query,
        nodeId,
      },
    };
  } else if (type === "refactor") {
    let nodeId = extractNodeIdFromQuery(query, nodes);

    if (!nodeId && helpers.getEmbedding && helpers.semanticSearchByEmbedding) {
      const embedding = await helpers.getEmbedding(query);
      if (embedding) {
        const candidates = await helpers.semanticSearchByEmbedding(embedding, { limit: 3 });
        nodeId = candidates[0]?.id || null;
      }
    }

    const impact = nodeId ? getImpact(nodeId) : { affectedNodes: [], riskLevel: "low" };
    result = {
      type,
      mode: "refactor",
      complexity,
      nodeId,
      impact,
      patchPlan: {
        strategy: "impact-first-minimal-diff",
        riskLevel: impact.riskLevel,
      },
      task: {
        type: "refactor",
        query,
        nodeId,
      },
    };
  } else {
    let results = [];
    if (helpers.getEmbedding && helpers.semanticSearchByEmbedding) {
      const embedding = await helpers.getEmbedding(query);
      if (embedding) {
        results = await helpers.semanticSearchByEmbedding(embedding, {
          limit: type === "feature" ? 7 : 5,
        });
      }
    }

    result = {
      type,
      mode: type,
      complexity,
      results,
      task:
        type === "feature"
          ? {
              type: "feature",
              query,
              spec: query,
            }
          : null,
    };
  }

  const executed = await maybeExecuteTask(type, result, helpers);
  if (executed) {
    result.executed = executed;
  }

  setCached(query, result, helpers);
  return result;
}

module.exports = {
  classifyQuery,
  classifyComplexity,
  routeQuery,
};
