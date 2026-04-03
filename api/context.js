const path = require("path");
const { loadGraph } = require("../graph/store");
const { getEmbedding } = require("../embeddings/embed");
const { searchByQuery, searchMultiLevel } = require("../retrieval/search");
const { getRelevantPatterns } = require("../memory/store");
const { getContextCache, setContextCache } = require("../cache/contextCache");

const MAX_CONTEXT_TOKENS = 1200;
const MAX_TOTAL_TOKENS = 2500;
const MAX_SELECTED_NODES = 5;
const MAX_LOOKUP_NODES = 10;

function estimateTokens(text = "") {
  return Math.ceil(String(text).length / 4);
}

function normalizeSummary(text = "") {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function classifyQueryComplexity(query = "") {
  const q = query.toLowerCase();

  if (/(where|what|which|find|lookup|locate|list|show)/.test(q)) {
    return "lookup";
  }
  if (/(generate|create|build|implement|add|write|feature|fix)/.test(q)) {
    return "generation";
  }
  return "analysis";
}

function dedupeAndMergeNodes(nodes = []) {
  const byId = new Map();

  for (const node of nodes) {
    if (!node || !node.id) continue;
    const existing = byId.get(node.id);
    if (!existing || (node.score || 0) > (existing.score || 0)) {
      byId.set(node.id, node);
    }
  }

  const bySummary = new Map();
  for (const node of byId.values()) {
    const key = normalizeSummary(node.short || node.ultra_short || node.detailed).slice(0, 80);
    if (!key) {
      bySummary.set(node.id, node);
      continue;
    }
    const existing = bySummary.get(key);
    if (!existing || (node.score || 0) > (existing.score || 0)) {
      bySummary.set(key, node);
    }
  }

  return [...bySummary.values()];
}

function getNodeMap(graph) {
  const map = new Map();
  for (const [id, node] of Object.entries(graph)) {
    if (!node || typeof node !== "object" || !node.id) continue;
    map.set(id, node);
  }
  return map;
}

function toView(node, score = 0) {
  return {
    id: node.id,
    name: node.name || "unknown",
    file: node.file || "unknown",
    ultra_short: node.summaryUltraShort || node.summaryShort || node.summary || "",
    short: node.summaryShort || node.summary || "",
    detailed: node.summaryDetailed || node.summary || "",
    score: score || 0,
    calls: Array.isArray(node.calls) ? node.calls : [],
    usedBy: Array.isArray(node.usedBy) ? node.usedBy : [],
  };
}

function pickRoutedNodes(routed, nodeMap, fallbackSelected) {
  if (routed.mode === "bug" || routed.mode === "bug_fix") {
    const out = [];
    for (const issue of routed.bugReport?.issues || []) {
      if (!issue.nodeId) continue;
      const node = nodeMap.get(issue.nodeId);
      if (!node) continue;
      out.push(
        toView(node, issue.severity === "high" ? 1 : issue.severity === "medium" ? 0.7 : 0.4)
      );
    }
    return out;
  }

  if (routed.mode === "refactor") {
    const out = [];
    if (routed.nodeId && nodeMap.has(routed.nodeId)) {
      out.push(toView(nodeMap.get(routed.nodeId), 1));
    }
    for (const impacted of routed.impact?.affectedNodes || []) {
      if (!impacted.id || !nodeMap.has(impacted.id)) continue;
      out.push(toView(nodeMap.get(impacted.id), 0.8));
    }
    return out;
  }

  if (routed.mode === "test") {
    const node = nodeMap.get(routed.nodeId);
    return node ? [toView(node, 1)] : [];
  }

  if (Array.isArray(routed.results) && routed.results.length) {
    return routed.results
      .map((result) => {
        const node = nodeMap.get(result.id);
        if (!node) return null;
        return toView(node, result.score || result.rankScore || result.semanticScore || 0);
      })
      .filter(Boolean);
  }

  return fallbackSelected.map((node) => toView(node, node.score || node.rankScore || 0));
}

function fileAliasBuilder() {
  const map = new Map();
  let count = 0;

  function getAlias(filePath) {
    if (!map.has(filePath)) {
      count += 1;
      map.set(filePath, `f${count}`);
    }
    return map.get(filePath);
  }

  function lines() {
    return [...map.entries()].map(([filePath, alias]) => {
      return `[${alias}:${path.basename(filePath)}]`;
    });
  }

  return { getAlias, lines };
}

function buildDependencySnippet(node, nodeMap) {
  const depNames = [];
  for (const depId of node.calls.slice(0, 2)) {
    const dep = nodeMap.get(depId);
    if (dep && dep.name) depNames.push(dep.name);
  }

  if (!depNames.length) return "";
  return ` -> ${depNames.join(",")}`;
}

function getSummaryByLevel(node, level, detailedAllowed) {
  if (level === "lookup") return node.ultra_short;
  if (level === "generation" && detailedAllowed) return node.detailed || node.short;
  return node.short || node.ultra_short;
}

function computeConstraints(mode) {
  const base = ["min-diff", "no unrelated edits", "validate before apply"];
  if (mode === "generation" || mode === "feature") base.push("keep style consistent");
  if (mode === "refactor") base.push("depth=1 deps by default");
  return base;
}

function compactRisks(routed, nodes, nodeMap) {
  const out = [];

  if (routed.mode === "bug" || routed.mode === "bug_fix") {
    for (const issue of routed.bugReport?.issues || []) {
      out.push(`[r:${issue.severity || "i"}] ${issue.message}`);
      if (out.length >= 4) break;
    }
    return out;
  }

  if (routed.mode === "refactor" && routed.impact) {
    out.push(`[r] impact:${routed.impact.riskLevel}`);
  }

  for (const node of nodes) {
    const graphNode = nodeMap.get(node.id);
    if (!graphNode) continue;
    const unresolved = (graphNode.calls || []).filter((id) => !nodeMap.has(id));
    if (unresolved.length) out.push(`[r] ${node.name}:unresolved-call`);
    if (out.length >= 4) break;
  }

  return out;
}

function compactPatterns(query) {
  const patterns = getRelevantPatterns(query, { limit: 3 });
  return patterns.map((pattern) => {
    const payload = JSON.stringify(pattern.data || {}).replace(/\s+/g, " ").slice(0, 70);
    return `[p:${pattern.type}] ${payload}`;
  });
}

function pushWithinBudget(state, line) {
  if (!line) return;
  const tokens = estimateTokens(line);
  if (state.usedTokens + tokens > state.tokenBudget) return;
  state.lines.push(line);
  state.usedTokens += tokens;
}

async function getRelevantContext(query) {
  const cached = getContextCache(query);
  if (cached) return cached;

  const queryTokens = estimateTokens(query);
  const tokenBudget = Math.min(MAX_CONTEXT_TOKENS, Math.max(200, MAX_TOTAL_TOKENS - queryTokens));
  const queryComplexity = classifyQueryComplexity(query);

  const routed = await searchByQuery(query);
  const mode =
    routed.mode === "feature" || routed.mode === "bug_fix"
      ? "generation"
      : routed.complexity || queryComplexity;

  let semantic = { stage1: [], selected: [] };
  const queryEmbedding = await getEmbedding(query);
  if (queryEmbedding) {
    semantic = await searchMultiLevel(queryEmbedding, {
      stage1Limit: 10,
      stage2Limit: 5,
    });
  }

  const graph = loadGraph();
  const nodeMap = getNodeMap(graph);
  const routedNodes = pickRoutedNodes(routed, nodeMap, semantic.selected);
  const deduped = dedupeAndMergeNodes(routedNodes).sort((a, b) => (b.score || 0) - (a.score || 0));
  const selected =
    mode === "lookup"
      ? dedupeAndMergeNodes(
          semantic.stage1.map((candidate) => ({
            id: candidate.id,
            name: candidate.name || "unknown",
            file: nodeMap.get(candidate.id)?.file || "unknown",
            ultra_short: candidate.ultra_short || "",
            short: nodeMap.get(candidate.id)?.summaryShort || candidate.ultra_short || "",
            detailed:
              nodeMap.get(candidate.id)?.summaryDetailed ||
              nodeMap.get(candidate.id)?.summary ||
              candidate.ultra_short ||
              "",
            score: candidate.score || 0,
            calls: nodeMap.get(candidate.id)?.calls || [],
            usedBy: nodeMap.get(candidate.id)?.usedBy || [],
          }))
        ).slice(0, MAX_LOOKUP_NODES)
      : deduped.slice(0, MAX_SELECTED_NODES);

  const aliases = fileAliasBuilder();
  const state = { lines: [], usedTokens: 0, tokenBudget };
  pushWithinBudget(state, `[q:${mode}|${routed.mode || "general"}|b:${tokenBudget}]`);

  for (const node of selected) {
    const alias = aliases.getAlias(node.file || "unknown");
    const detailedAllowed = mode === "generation" && state.lines.length <= 3;
    const summary = getSummaryByLevel(node, mode, detailedAllowed);
    const depSnippet =
      mode === "lookup" ? "" : buildDependencySnippet(node, nodeMap); // depth=1 only
    pushWithinBudget(state, `[fn:${node.name}@${alias}] ${summary}${depSnippet}`);
  }

  for (const risk of compactRisks(routed, selected, nodeMap)) {
    pushWithinBudget(state, risk);
  }

  if (mode !== "lookup") {
    for (const pattern of compactPatterns(query)) {
      pushWithinBudget(state, pattern);
    }
  }

  const constraintLine = `[c] ${computeConstraints(mode).join("; ")}`;
  pushWithinBudget(state, constraintLine);

  for (const aliasLine of aliases.lines()) {
    pushWithinBudget(state, aliasLine);
  }

  const context = state.lines.join("\n");
  setContextCache(query, context);
  return context;
}

module.exports = {
  getRelevantContext,
  classifyQueryComplexity,
  MAX_CONTEXT_TOKENS,
  MAX_TOTAL_TOKENS,
};
