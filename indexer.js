const fs = require("fs");
const path = require("path");
const { parseCode } = require("./parser/parse");
const { summarize } = require("./summaries/summarize");
const { getEmbedding } = require("./embeddings/embed");
const { loadGraph, saveGraph } = require("./graph/store");
const { diffFile, createVersionEntry, hashText } = require("./diff/diff");

function hash(content) {
  return hashText(content);
}

function ensureMeta(graph) {
  if (!graph.__meta || typeof graph.__meta !== "object") {
    graph.__meta = {};
  }
  if (!graph.__meta.files || typeof graph.__meta.files !== "object") {
    graph.__meta.files = {};
  }
  return graph.__meta;
}

function isGraphNode(node) {
  return node && typeof node === "object" && typeof node.id === "string";
}

function rebuildUsedBy(graph) {
  for (const [id, node] of Object.entries(graph)) {
    if (!isGraphNode(node)) continue;
    graph[id].usedBy = [];
  }

  for (const [id, node] of Object.entries(graph)) {
    if (!isGraphNode(node)) continue;
    const calls = Array.isArray(node.calls) ? node.calls : [];
    for (const targetId of calls) {
      if (!isGraphNode(graph[targetId])) continue;
      graph[targetId].usedBy.push(id);
    }
  }

  for (const [id, node] of Object.entries(graph)) {
    if (!isGraphNode(node)) continue;
    graph[id].usedBy = [...new Set(graph[id].usedBy)];
  }
}

function fallbackSummary(functionName, filePath) {
  const base = `${functionName} in ${path.basename(filePath)}`;
  return {
    ultra_short: base.split(" ").slice(0, 10).join(" "),
    short: `${functionName} logic in ${path.basename(filePath)}.`,
    detailed: `${functionName} logic in ${filePath}. Review source for exact flow.`,
  };
}

function buildEmbeddingText(filePath, functionName, summary) {
  return [
    `Function: ${functionName}`,
    `File: ${filePath}`,
    `Summary: ${summary.short || summary.ultra_short || summary.detailed}`,
  ].join("\n");
}

function compactToUltraShort(text) {
  return String(text || "")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 10)
    .join(" ");
}

async function indexFile(filePath) {
  const code = fs.readFileSync(filePath, "utf-8");
  const graph = loadGraph();
  const meta = ensureMeta(graph);
  const now = new Date().toISOString();
  const fileHash = hash(code);
  const parsed = parseCode(code);
  const importsHash = hash(parsed.imports.join("\n"));
  const existingFileState = meta.files[filePath] || {
    fileHash: "",
    importsHash: "",
    functions: {},
    versions: [],
  };

  if (existingFileState.fileHash === fileHash) {
    console.log(`Skipped (unchanged): ${filePath}`);
    return;
  }

  const changes = diffFile(existingFileState, parsed.functions);
  const hasFunctionChanges =
    changes.added.length > 0 || changes.removed.length > 0 || changes.modified.length > 0;

  for (const name of changes.removed) {
    const removedId = `${filePath}::${name}`;
    delete graph[removedId];
  }

  const unchangedMissingNodes = changes.unchanged.filter((name) => {
    const id = `${filePath}::${name}`;
    return !graph[id];
  });
  const changedFunctions = [...new Set([...changes.added, ...changes.modified, ...unchangedMissingNodes])];
  for (const functionName of changedFunctions) {
    const functionState = changes.nextFunctionMap[functionName];
    if (!functionState) continue;

    const id = `${filePath}::${functionName}`;
    const previousNode = graph[id] || {};
    const shouldResummarize =
      !previousNode.summaryUltraShort ||
      previousNode.functionHash !== functionState.hash ||
      !previousNode.summaryShort ||
      !previousNode.summaryDetailed;

    let summary;
    if (shouldResummarize) {
      try {
        summary = await summarize(functionState.code || code, {
          filePath,
          functionName,
        });
      } catch (_error) {
        summary = previousNode.summaryUltraShort
          ? {
              ultra_short: previousNode.summaryUltraShort,
              short: previousNode.summaryShort || previousNode.summary || "",
              detailed: previousNode.summaryDetailed || previousNode.summary || "",
            }
          : fallbackSummary(functionName, filePath);
      }
    } else {
      summary = {
        ultra_short: previousNode.summaryUltraShort,
        short: previousNode.summaryShort || previousNode.summary || "",
        detailed: previousNode.summaryDetailed || previousNode.summary || "",
      };
    }

    const textForEmbedding = buildEmbeddingText(filePath, functionName, summary);
    const embedTextHash = hash(textForEmbedding);
    const shouldReembed =
      !previousNode.embedding || previousNode.embedTextHash !== embedTextHash;

    let embedding = previousNode.embedding || null;
    if (shouldReembed) {
      embedding = (await getEmbedding(textForEmbedding)) || previousNode.embedding;
    }

    const finalEmbedding = embedding || previousNode.embedding;
    if (!finalEmbedding) continue;
    const callIds = functionState.calls.map((call) => `${filePath}::${call}`);
    const versionHistory = Array.isArray(previousNode.versionHistory)
      ? previousNode.versionHistory
      : [];
    const changeType = changes.added.includes(functionName) ? "added" : "modified";

    graph[id] = {
      ...previousNode,
      id,
      name: functionName,
      file: filePath,
      hash: fileHash,
      functionHash: functionState.hash,
      lastModified: now,
      imports: parsed.imports,
      calls: callIds,
      usedBy: [],
      source: functionState.code,
      summary: summary.detailed,
      summaryUltraShort: summary.ultra_short,
      summaryShort: summary.short,
      summaryDetailed: summary.detailed,
      embedTextHash,
      embedding: finalEmbedding,
      versionHistory: [...versionHistory, { timestamp: now, type: changeType }].slice(-10),
    };
  }

  for (const functionName of changes.unchanged) {
    const id = `${filePath}::${functionName}`;
    const existingNode = graph[id];
    const functionState = changes.nextFunctionMap[functionName];
    if (!existingNode || !functionState) continue;

    graph[id] = {
      ...existingNode,
      hash: fileHash,
      functionHash: functionState.hash,
      lastModified: now,
      imports: parsed.imports,
      calls: functionState.calls.map((call) => `${filePath}::${call}`),
      source: functionState.code || existingNode.source,
      summaryUltraShort:
        existingNode.summaryUltraShort ||
        compactToUltraShort(existingNode.summaryShort || existingNode.summary || ""),
    };
  }

  meta.files[filePath] = {
    fileHash,
    importsHash,
    lastModified: now,
    functions: Object.fromEntries(
      Object.entries(changes.nextFunctionMap).map(([name, functionState]) => {
        return [
          name,
          {
            hash: functionState.hash,
            calls: functionState.calls,
          },
        ];
      })
    ),
    versions: [
      ...(Array.isArray(existingFileState.versions) ? existingFileState.versions : []),
      createVersionEntry({
        fileHash,
        lastModified: now,
        changes,
      }),
    ].slice(-25),
  };

  rebuildUsedBy(graph);
  saveGraph(graph);

  if (!hasFunctionChanges && existingFileState.importsHash !== importsHash) {
    console.log(`Indexed metadata only (imports changed): ${filePath}`);
    return;
  }

  console.log(
    `Indexed: ${filePath} (added: ${changes.added.length}, modified: ${changes.modified.length}, removed: ${changes.removed.length})`
  );
}

async function indexProject(dir) {
  const files = fs.readdirSync(dir);

  for (const file of files) {
    if (file === "node_modules" || file === ".git") continue;

    const fullPath = path.join(dir, file);
    const stats = fs.statSync(fullPath);

    if (stats.isDirectory()) {
      await indexProject(fullPath);
    } else if (file.endsWith(".js")) {
      await indexFile(fullPath);
    }
  }
}

module.exports = { indexProject, indexFile };
