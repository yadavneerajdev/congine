const { suggestFix } = require("./agent/fixer");
const { generateFeature } = require("./agent/generator");
const { generateTests } = require("./agent/tester");
const { runTask } = require("./agent/pipeline");
const { loadGraph } = require("./graph/store");

function getFirstNodeId() {
  const graph = loadGraph();
  return Object.keys(graph).find((id) => !id.startsWith("__meta")) || null;
}

async function bugFixExample() {
  const nodeId = getFirstNodeId();
  if (!nodeId) {
    console.log("Bug fix example skipped: graph is empty.");
    return;
  }

  const issue = {
    type: "missing-null-check",
    message: "missing null/undefined guard for parameter 'input'",
  };

  const proposal = await suggestFix(nodeId, issue);
  console.log("=== Bug Fix Proposal ===");
  console.log({
    nodeId,
    ok: proposal.ok,
    filePath: proposal.filePath,
    diffPreview: proposal.patch?.diff?.split("\n").slice(0, 6).join("\n"),
  });
}

async function featureExample() {
  const feature = await generateFeature({
    request: "Add audit trail helper for API calls",
    description: "Tracks operation name and timestamp for diagnostics",
  });

  console.log("\n=== Feature Generation ===");
  console.log({
    featureName: feature.featureName,
    filesToCreate: feature.filesToCreate,
    filesToModify: feature.filesToModify,
  });
}

function testExample() {
  const nodeId = getFirstNodeId();
  if (!nodeId) {
    console.log("\nTest generation example skipped: graph is empty.");
    return;
  }

  const tests = generateTests(nodeId);
  console.log("\n=== Test Generation ===");
  console.log({
    ok: tests.ok,
    nodeId,
    testFilePath: tests.testFilePath,
  });
}

async function pipelineExample() {
  const nodeId = getFirstNodeId();
  if (!nodeId) {
    console.log("\nPipeline example skipped: graph is empty.");
    return;
  }

  const result = await runTask({
    type: "bug_fix",
    nodeId,
    issue: {
      type: "missing-null-check",
      message: "missing null/undefined guard for parameter 'input'",
    },
    query: "fix bug in input handling",
    apply: false,
    runTests: false,
  });

  console.log("\n=== Pipeline Dry Run ===");
  console.log({
    ok: result.ok,
    taskType: result.taskType,
    applyResult: result.applyResult,
  });
}

async function run() {
  await bugFixExample();
  await featureExample();
  testExample();
  await pipelineExample();
}

run().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
