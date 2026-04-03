const fs = require("fs");
const path = require("path");
const { loadGraph } = require("../graph/store");
const { parseCode } = require("../parser/parse");

function getGraphNodes(graph) {
  return Object.entries(graph).filter(([, node]) => {
    return node && typeof node === "object" && typeof node.id === "string";
  });
}

function parseNodeId(nodeId) {
  const idx = nodeId.lastIndexOf("::");
  if (idx === -1) return { file: null, name: nodeId };
  return { file: nodeId.slice(0, idx), name: nodeId.slice(idx + 2) };
}

function getNodeSource(node) {
  if (node.source) return node.source;
  if (!node.file || !node.name || !fs.existsSync(node.file)) return "";

  const code = fs.readFileSync(node.file, "utf-8");
  const parsed = parseCode(code);
  const fn = parsed.functions.find((candidate) => candidate.name === node.name);
  return fn?.code || "";
}

function collectUnusedVariables(source) {
  const issues = [];
  const declarationPattern = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g;
  const seen = new Set();
  let match = declarationPattern.exec(source);

  while (match) {
    const variable = match[1];
    if (!seen.has(variable)) {
      seen.add(variable);
      const usagePattern = new RegExp(`\\b${variable}\\b`, "g");
      const count = (source.match(usagePattern) || []).length;
      if (count <= 1) {
        issues.push(`unused variable '${variable}'`);
      }
    }
    match = declarationPattern.exec(source);
  }

  return issues;
}

function collectNullCheckIssues(source) {
  const issues = [];
  const signatureMatch = source.match(/function\s+[A-Za-z_$][\w$]*\s*\(([^)]*)\)/);
  if (!signatureMatch) return issues;

  const params = signatureMatch[1]
    .split(",")
    .map((param) => param.trim())
    .filter(Boolean);

  for (const param of params) {
    const derefPattern = new RegExp(`\\b${param}\\.`, "m");
    const optionalPattern = new RegExp(`\\b${param}\\?\\.`, "m");
    const guardPattern = new RegExp(
      `if\\s*\\(([^)]*\\b${param}\\b[^)]*)\\)|${param}\\s*&&|${param}\\s*\\?`,
      "m"
    );

    if (derefPattern.test(source) && !optionalPattern.test(source) && !guardPattern.test(source)) {
      issues.push(`missing null/undefined guard for parameter '${param}'`);
    }
  }

  return issues;
}

function collectAsyncIssues(source) {
  const issues = [];
  const isAsyncFunction = /^\s*async\s+function\b/m.test(source);
  const hasAwait = /\bawait\b/.test(source);

  if (isAsyncFunction && !hasAwait) {
    issues.push("async function has no await");
  }

  if (!isAsyncFunction && hasAwait) {
    issues.push("await used in non-async function");
  }

  const unhandledPromisePattern =
    /(^|[;\n\r])\s*([A-Za-z_$][\w$]*Async\s*\([^;]*\)\s*;)/g;
  const matches = source.match(unhandledPromisePattern) || [];
  if (matches.length) {
    issues.push("possible unhandled promise result");
  }

  return issues;
}

function resolveImport(fromFile, importStatement) {
  const match = importStatement.match(/from\s+["']([^"']+)["']/);
  if (!match) return null;

  const specifier = match[1];
  if (!specifier.startsWith(".")) return null;

  const base = path.resolve(path.dirname(fromFile), specifier);
  const candidates = [base, `${base}.js`, path.join(base, "index.js")];
  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

function detectCircularDependencies(nodes) {
  const fileImports = {};

  for (const node of nodes) {
    if (!node.file) continue;
    if (!fileImports[node.file]) fileImports[node.file] = new Set();
    const imports = Array.isArray(node.imports) ? node.imports : [];
    for (const statement of imports) {
      const resolved = resolveImport(node.file, statement);
      if (resolved) fileImports[node.file].add(resolved);
    }
  }

  const issues = [];
  const visited = new Set();
  const stack = new Set();

  function dfs(file, chain) {
    if (stack.has(file)) {
      const cycleStart = chain.indexOf(file);
      const cycle = [...chain.slice(cycleStart), file];
      issues.push({
        type: "circular-dependency",
        severity: "high",
        file,
        message: `circular dependency detected: ${cycle.join(" -> ")}`,
      });
      return;
    }

    if (visited.has(file)) return;
    visited.add(file);
    stack.add(file);

    const deps = fileImports[file] || new Set();
    for (const dep of deps) dfs(dep, [...chain, dep]);
    stack.delete(file);
  }

  for (const file of Object.keys(fileImports)) {
    dfs(file, [file]);
  }

  return issues;
}

function detectUndefinedCalls(node, nodesById, nodesByName) {
  const issues = [];
  const calls = Array.isArray(node.calls) ? node.calls : [];

  for (const targetId of calls) {
    if (nodesById.has(targetId)) continue;

    const { name } = parseNodeId(targetId);
    const candidates = nodesByName.get(name) || [];
    if (candidates.length > 0) continue;

    issues.push({
      type: "undefined-call",
      severity: "high",
      nodeId: node.id,
      message: `calls undefined function '${name}'`,
      target: targetId,
    });
  }

  return issues;
}

function detectBrokenChains(node, nodesById) {
  const issues = [];
  const queue = [{ id: node.id, depth: 0 }];
  const seen = new Set([node.id]);

  while (queue.length) {
    const { id, depth } = queue.shift();
    if (depth >= 6) continue;
    const current = nodesById.get(id);
    if (!current) continue;

    const calls = Array.isArray(current.calls) ? current.calls : [];
    for (const targetId of calls) {
      if (!nodesById.has(targetId)) {
        issues.push({
          type: "broken-chain",
          severity: "medium",
          nodeId: node.id,
          message: `broken dependency chain via '${targetId}'`,
        });
        continue;
      }

      if (!seen.has(targetId)) {
        seen.add(targetId);
        queue.push({ id: targetId, depth: depth + 1 });
      }
    }
  }

  return issues;
}

function detectNodeBugs(node, nodesById, nodesByName) {
  const issues = [];
  const source = getNodeSource(node);

  for (const message of collectUnusedVariables(source)) {
    issues.push({
      type: "unused-variable",
      severity: "low",
      nodeId: node.id,
      message,
    });
  }

  for (const message of collectNullCheckIssues(source)) {
    issues.push({
      type: "missing-null-check",
      severity: "medium",
      nodeId: node.id,
      message,
    });
  }

  for (const message of collectAsyncIssues(source)) {
    issues.push({
      type: "async-misuse",
      severity: "medium",
      nodeId: node.id,
      message,
    });
  }

  issues.push(...detectUndefinedCalls(node, nodesById, nodesByName));
  issues.push(...detectBrokenChains(node, nodesById));

  return issues;
}

async function detectBugs(nodeId) {
  const graph = loadGraph();
  const nodes = getGraphNodes(graph).map(([, node]) => node);
  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  const nodesByName = new Map();

  for (const node of nodes) {
    if (!nodesByName.has(node.name)) nodesByName.set(node.name, []);
    nodesByName.get(node.name).push(node.id);
  }

  const node = nodesById.get(nodeId);
  if (!node) return [];
  return detectNodeBugs(node, nodesById, nodesByName);
}

async function detectProjectBugs() {
  const graph = loadGraph();
  const nodes = getGraphNodes(graph).map(([, node]) => node);
  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  const nodesByName = new Map();

  for (const node of nodes) {
    if (!nodesByName.has(node.name)) nodesByName.set(node.name, []);
    nodesByName.get(node.name).push(node.id);
  }

  const issues = [];
  for (const node of nodes) {
    issues.push(...detectNodeBugs(node, nodesById, nodesByName));
  }

  issues.push(...detectCircularDependencies(nodes));

  return {
    generatedAt: new Date().toISOString(),
    totalIssues: issues.length,
    issues,
  };
}

module.exports = {
  detectBugs,
  detectProjectBugs,
};
