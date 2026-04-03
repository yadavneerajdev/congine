const fs = require("fs");
const path = require("path");
const { loadGraph } = require("../graph/store");
const { createPatch } = require("./patch");

function resolveTarget(nodeIdOrTarget) {
  if (typeof nodeIdOrTarget === "string") {
    const graph = loadGraph();
    const node = graph[nodeIdOrTarget];
    if (!node) return null;
    return {
      nodeId: node.id,
      filePath: node.file,
      functionName: node.name,
    };
  }

  if (nodeIdOrTarget && typeof nodeIdOrTarget === "object") {
    return {
      nodeId: nodeIdOrTarget.nodeId || null,
      filePath: nodeIdOrTarget.filePath || null,
      functionName: nodeIdOrTarget.functionName || "generatedFeature",
    };
  }

  return null;
}

function toImportPath(testFilePath, sourceFilePath) {
  const relative = path.relative(path.dirname(testFilePath), sourceFilePath);
  const normalized = relative.startsWith(".") ? relative : `./${relative}`;
  return normalized.replace(/\\/g, "/").replace(/\.js$/, "");
}

function buildTestBlock(functionName, importPath) {
  return (
    `const moduleUnderTest = require("${importPath}");\n` +
    `const ${functionName} = moduleUnderTest.${functionName} || moduleUnderTest;\n\n` +
    `describe("${functionName}", () => {\n` +
    '  test("handles valid input", () => {\n' +
    `    const result = ${functionName}({ sample: true });\n` +
    "    expect(result).toBeDefined();\n" +
    "  });\n\n" +
    '  test("handles edge case: null input", () => {\n' +
    `    const result = ${functionName}(null);\n` +
    "    expect(result).toBeDefined();\n" +
    "  });\n\n" +
    '  test("failure path does not crash unexpectedly", () => {\n' +
    `    expect(() => ${functionName}(undefined)).not.toThrow();\n` +
    "  });\n" +
    "});\n"
  );
}

function generateTests(nodeIdOrTarget) {
  const target = resolveTarget(nodeIdOrTarget);
  if (!target || !target.filePath) {
    return {
      ok: false,
      reason: "Target node/file not found",
    };
  }

  const sourceFilePath = path.resolve(target.filePath);
  const baseName = sourceFilePath.replace(/\.js$/, "");
  const testFilePath = `${baseName}.test.js`;
  const importPath = toImportPath(testFilePath, sourceFilePath);
  const block = buildTestBlock(target.functionName, importPath);

  const oldCode = fs.existsSync(testFilePath) ? fs.readFileSync(testFilePath, "utf-8") : "";
  const hasBlock = oldCode.includes(`describe("${target.functionName}"`);
  const newCode = hasBlock
    ? oldCode
    : `${oldCode}${oldCode && !oldCode.endsWith("\n") ? "\n\n" : "\n"}${block}`;

  return {
    ok: true,
    nodeId: target.nodeId,
    testFilePath,
    code: newCode,
    changeSet: {
      files: [
        {
          filePath: testFilePath,
          oldCode,
          newCode,
          patch: createPatch(oldCode, newCode),
        },
      ],
    },
  };
}

module.exports = {
  generateTests,
};
