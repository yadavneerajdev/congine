const fs = require("fs");
const path = require("path");
const { loadGraph } = require("../graph/store");
const { searchByQuery } = require("../retrieval/search");
const { createPatch } = require("./patch");
const { savePattern } = require("../memory/store");

function toFunctionName(input = "") {
  const cleaned = input
    .replace(/[^a-zA-Z0-9\s_]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 5);

  if (!cleaned.length) return "generatedFeature";
  const [head, ...tail] = cleaned;
  return (
    head.toLowerCase() +
    tail.map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase()).join("")
  );
}

function pickNodeByUsage(nodes) {
  const scored = nodes
    .filter((node) => node && node.file)
    .map((node) => ({
      ...node,
      usage: Array.isArray(node.usedBy) ? node.usedBy.length : 0,
    }))
    .sort((a, b) => b.usage - a.usage);
  return scored[0] || null;
}

async function findInsertionPoint(spec) {
  const graph = loadGraph();
  const graphNodes = Object.values(graph).filter(
    (node) => node && typeof node === "object" && typeof node.id === "string"
  );

  if (spec.targetFile && fs.existsSync(spec.targetFile)) {
    return {
      filePath: path.resolve(spec.targetFile),
      nodeId: null,
      reason: "explicit target file",
    };
  }

  if (process.env.OPENAI_API_KEY) {
    try {
      const routed = await searchByQuery(spec.request || spec.description || "");
      const top = routed?.results?.[0];
      if (top?.file && fs.existsSync(top.file)) {
        return {
          filePath: path.resolve(top.file),
          nodeId: top.id,
          reason: "semantic retrieval match",
        };
      }
    } catch (_error) {
      // fallback below
    }
  }

  const usageNode = pickNodeByUsage(graphNodes);
  if (usageNode?.file && fs.existsSync(usageNode.file)) {
    return {
      filePath: path.resolve(usageNode.file),
      nodeId: usageNode.id,
      reason: "graph usage fallback",
    };
  }

  const fallbackFile = path.resolve(
    process.cwd(),
    "generated",
    "features",
    `${spec.featureName}.js`
  );
  return {
    filePath: fallbackFile,
    nodeId: null,
    reason: "new file fallback",
  };
}

function generateFunctionCode(featureName, description) {
  return (
    `function ${featureName}(input) {\n` +
    "  if (input == null) {\n" +
    "    return { ok: false, reason: \"input is required\" };\n" +
    "  }\n\n" +
    "  return {\n" +
    "    ok: true,\n" +
    "    feature: \"" +
    featureName +
    "\",\n" +
    "    input,\n" +
    "  };\n" +
    "}\n\n" +
    `// ${description || "Generated feature stub."}\n`
  );
}

function attachExport(code, featureName) {
  if (new RegExp(`module\\.exports\\.${featureName}\\s*=`).test(code)) {
    return code;
  }

  const objectExport = /module\.exports\s*=\s*{([\s\S]*?)}/m;
  if (objectExport.test(code)) {
    return code.replace(objectExport, (match, body) => {
      if (new RegExp(`\\b${featureName}\\b`).test(body)) return match;
      const updatedBody = body.trim() ? `${body.trim()}, ${featureName}` : ` ${featureName} `;
      return `module.exports = {${updatedBody}}`;
    });
  }

  return `${code}\nmodule.exports.${featureName} = ${featureName};\n`;
}

function normalizeSpec(specInput) {
  if (typeof specInput === "string") {
    return {
      request: specInput,
      description: specInput,
      featureName: toFunctionName(specInput),
      targetFile: null,
    };
  }

  const input = specInput || {};
  const description = input.description || input.request || "generated feature";
  return {
    request: input.request || description,
    description,
    featureName: input.featureName || toFunctionName(description),
    targetFile: input.targetFile || null,
  };
}

async function generateFeature(specInput) {
  const spec = normalizeSpec(specInput);
  const insertion = await findInsertionPoint(spec);
  const targetFile = insertion.filePath;
  const featureCode = generateFunctionCode(spec.featureName, spec.description);

  const fileExists = fs.existsSync(targetFile);
  const oldCode = fileExists ? fs.readFileSync(targetFile, "utf-8") : "";

  let newCode;
  if (fileExists) {
    const separator = oldCode.endsWith("\n") ? "\n" : "\n\n";
    newCode = attachExport(`${oldCode}${separator}${featureCode}`, spec.featureName);
  } else {
    newCode =
      `${featureCode}` +
      `module.exports = { ${spec.featureName} };\n`;
  }

  const patch = createPatch(oldCode, newCode);
  const filesToCreate = fileExists ? [] : [targetFile];
  const filesToModify = fileExists ? [targetFile] : [];

  savePattern("feature", {
    featureName: spec.featureName,
    targetFile,
    reason: insertion.reason,
  });

  return {
    featureName: spec.featureName,
    insertionReason: insertion.reason,
    insertionNodeId: insertion.nodeId,
    filesToCreate,
    filesToModify,
    code: {
      [targetFile]: newCode,
    },
    changeSet: {
      files: [
        {
          filePath: targetFile,
          oldCode,
          newCode,
          patch,
        },
      ],
    },
  };
}

module.exports = {
  generateFeature,
};
