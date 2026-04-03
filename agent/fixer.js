const fs = require("fs");
const path = require("path");
const { loadGraph } = require("../graph/store");
const { searchByQuery } = require("../retrieval/search");
const { createPatch, applyPatch, rollbackPatch } = require("./patch");
const { validateChange } = require("./validator");
const { savePattern } = require("../memory/store");

function normalizeIssue(issue) {
  if (!issue) return { type: "unknown", message: "unknown issue" };
  if (typeof issue === "string") return { type: "unknown", message: issue };
  return {
    type: issue.type || "unknown",
    message: issue.message || JSON.stringify(issue),
  };
}

function getNode(graph, nodeId) {
  const node = graph[nodeId];
  if (!node || typeof node !== "object") return null;
  return node;
}

function findFunctionRange(code, functionName, sourceHint) {
  if (!code || !functionName) return null;

  if (sourceHint) {
    const sourceIndex = code.indexOf(sourceHint);
    if (sourceIndex !== -1) {
      return {
        start: sourceIndex,
        end: sourceIndex + sourceHint.length,
        source: sourceHint,
      };
    }
  }

  const declaration = new RegExp(`(?:async\\s+)?function\\s+${functionName}\\s*\\(`, "m");
  const match = declaration.exec(code);
  if (!match) return null;

  const start = match.index;
  const braceOpen = code.indexOf("{", start);
  if (braceOpen === -1) return null;

  let depth = 0;
  for (let i = braceOpen; i < code.length; i += 1) {
    if (code[i] === "{") depth += 1;
    if (code[i] === "}") depth -= 1;
    if (depth === 0) {
      return {
        start,
        end: i + 1,
        source: code.slice(start, i + 1),
      };
    }
  }

  return null;
}

function withAsyncKeyword(source) {
  if (/^\s*async\s+function\b/m.test(source)) return source;
  return source.replace(/^\s*function\b/m, (match) => match.replace("function", "async function"));
}

function withoutAsyncKeyword(source) {
  return source.replace(/^\s*async\s+function\b/m, (match) =>
    match.replace(/\basync\s+/, "")
  );
}

function addNullGuard(source, param) {
  if (!param) return source;
  if (new RegExp(`\\b${param}\\s*==\\s*null|\\b${param}\\s*===\\s*null`).test(source)) {
    return source;
  }

  const braceIndex = source.indexOf("{");
  if (braceIndex === -1) return source;

  const insertion =
    `\n  if (${param} == null) {\n` +
    `    throw new Error("${param} is required");\n` +
    "  }\n";

  return `${source.slice(0, braceIndex + 1)}${insertion}${source.slice(braceIndex + 1)}`;
}

function removeUnusedVariable(source, variable) {
  if (!variable) return source;
  const linePattern = new RegExp(
    `^\\s*(const|let|var)\\s+${variable}\\b[^\\n]*\\n?`,
    "m"
  );
  return source.replace(linePattern, "");
}

function prefixUnhandledPromiseWithAwait(source) {
  const linePattern = /^(\s*)([A-Za-z_$][\w$]*Async\s*\([^;\n]*\)\s*;)\s*$/m;
  const match = source.match(linePattern);
  if (!match) return source;

  const originalLine = match[0];
  if (/\bawait\b/.test(originalLine) || /\breturn\b/.test(originalLine)) {
    return source;
  }

  const replacement = `${match[1]}await ${match[2].trim()}`;
  return source.replace(originalLine, replacement);
}

function buildFixSource(functionSource, issue) {
  const issueText = issue.message;
  let nextSource = functionSource;

  const unusedVarMatch = issueText.match(/unused variable ['"]?([A-Za-z_$][\w$]*)['"]?/i);
  if (unusedVarMatch) {
    nextSource = removeUnusedVariable(nextSource, unusedVarMatch[1]);
  }

  const nullGuardMatch = issueText.match(/parameter ['"]?([A-Za-z_$][\w$]*)['"]?/i);
  if (/missing null\/undefined guard/i.test(issueText)) {
    nextSource = addNullGuard(nextSource, nullGuardMatch?.[1]);
  }

  if (/async function has no await/i.test(issueText)) {
    nextSource = withoutAsyncKeyword(nextSource);
  }

  if (/await used in non-async function/i.test(issueText)) {
    nextSource = withAsyncKeyword(nextSource);
  }

  if (/unhandled promise/i.test(issueText)) {
    nextSource = withAsyncKeyword(prefixUnhandledPromiseWithAwait(nextSource));
  }

  return nextSource;
}

function collectRelatedNodeIds(graph, nodeId, routed) {
  const related = new Set([nodeId]);
  const node = graph[nodeId];
  if (node) {
    for (const id of node.calls || []) related.add(id);
    for (const id of node.usedBy || []) related.add(id);
  }

  if (routed?.bugReport?.issues) {
    for (const issue of routed.bugReport.issues.slice(0, 5)) {
      if (issue.nodeId) related.add(issue.nodeId);
    }
  }

  if (routed?.results) {
    for (const entry of routed.results.slice(0, 5)) {
      if (entry.id) related.add(entry.id);
    }
  }

  return [...related];
}

async function suggestFix(nodeId, issueInput) {
  const issue = normalizeIssue(issueInput);
  const graph = loadGraph();
  const node = getNode(graph, nodeId);
  if (!node) {
    return { ok: false, reason: `Node not found: ${nodeId}` };
  }
  if (!node.file || !fs.existsSync(node.file)) {
    return { ok: false, reason: `Source file not found for node: ${nodeId}` };
  }

  const filePath = path.resolve(node.file);
  const fileCode = fs.readFileSync(filePath, "utf-8");
  const range = findFunctionRange(fileCode, node.name, node.source);
  if (!range) {
    return { ok: false, reason: `Function source not found in file: ${node.name}` };
  }

  const fixedSource = buildFixSource(range.source, issue);
  if (fixedSource === range.source) {
    return {
      ok: false,
      reason: "No safe automatic fix available for this issue.",
    };
  }

  const newCode = `${fileCode.slice(0, range.start)}${fixedSource}${fileCode.slice(range.end)}`;
  const patch = createPatch(fileCode, newCode);

  let routed = null;
  try {
    routed = await searchByQuery(issue.message);
  } catch (_error) {
    routed = null;
  }

  const relatedNodes = collectRelatedNodeIds(graph, nodeId, routed);

  return {
    ok: true,
    nodeId,
    issue,
    filePath,
    oldCode: fileCode,
    newCode,
    patch,
    relatedNodes,
  };
}

function applyFix(nodeId, fixPatch, options = {}) {
  if (!fixPatch || !fixPatch.ok || !fixPatch.patch) {
    return { applied: false, reason: "Invalid fix patch" };
  }

  const validation = validateChange(
    {
      files: [
        {
          filePath: fixPatch.filePath,
          oldCode: fixPatch.oldCode,
          newCode: fixPatch.newCode,
        },
      ],
    },
    {
      runTests: Boolean(options.runTests),
      cwd: options.cwd || process.cwd(),
    }
  );

  if (!validation.ok) {
    return {
      applied: false,
      reason: "Validation failed before applying patch",
      validation,
    };
  }

  const applyResult = applyPatch(fixPatch.filePath, fixPatch.patch);
  if (!applyResult.applied) {
    return {
      applied: false,
      reason: applyResult.reason || "Patch apply failed",
      applyResult,
    };
  }

  const postValidation = validateChange(
    {
      files: [
        {
          filePath: fixPatch.filePath,
        },
      ],
    },
    {
      runTests: Boolean(options.runTests),
      cwd: options.cwd || process.cwd(),
    }
  );

  if (!postValidation.ok) {
    rollbackPatch(fixPatch.filePath, applyResult.backupPath);
    return {
      applied: false,
      reason: "Post-apply validation failed; rolled back.",
      validation: postValidation,
    };
  }

  if (applyResult.backupPath && fs.existsSync(applyResult.backupPath)) {
    fs.unlinkSync(applyResult.backupPath);
  }

  savePattern("fix", {
    nodeId,
    issue: fixPatch.issue,
    filePath: fixPatch.filePath,
    diff: fixPatch.patch.diff.slice(0, 1000),
  });

  return {
    applied: true,
    filePath: fixPatch.filePath,
    patch: fixPatch.patch,
    validation: postValidation,
  };
}

module.exports = {
  suggestFix,
  applyFix,
};
