const fs = require("fs");
const path = require("path");
const { getRelevantContext } = require("../api/context");
const { detectProjectBugs } = require("../analysis/bugDetector");
const { getImpact } = require("../analysis/refactor");
const { suggestFix, applyFix } = require("./fixer");
const { generateFeature } = require("./generator");
const { generateTests } = require("./tester");
const { validateChange } = require("./validator");
const { applyPatch, rollbackPatch, createPatch } = require("./patch");
const { savePattern } = require("../memory/store");

function normalizeTask(taskInput = {}) {
  const task = typeof taskInput === "string" ? { type: "feature", query: taskInput } : taskInput;
  return {
    type: task.type || "feature",
    query: task.query || task.spec || task.issue || "",
    nodeId: task.nodeId || null,
    issue: task.issue || null,
    spec: task.spec || task.query || "",
    apply: Boolean(task.apply),
    runTests: Boolean(task.runTests),
    cwd: path.resolve(task.cwd || process.cwd()),
  };
}

function selectBugIssue(task, bugReport) {
  if (task.nodeId && task.issue) {
    return {
      nodeId: task.nodeId,
      issue: task.issue,
    };
  }

  if (task.nodeId && !task.issue) {
    const candidate =
      (bugReport.issues || []).find((entry) => entry.nodeId === task.nodeId) ||
      bugReport.issues?.[0];
    return {
      nodeId: task.nodeId,
      issue: candidate || "auto-selected bug issue",
    };
  }

  const preferred =
    (bugReport.issues || []).find((issue) => issue.severity === "high" && issue.nodeId) ||
    (bugReport.issues || []).find((issue) => issue.nodeId);

  if (!preferred) return null;

  return {
    nodeId: preferred.nodeId,
    issue: preferred,
  };
}

function mergeChangeSets(changeSets) {
  const files = [];
  for (const changeSet of changeSets) {
    for (const file of changeSet?.files || []) {
      if (!file?.filePath) continue;
      files.push(file);
    }
  }
  return { files };
}

function applyChangeSet(changeSet) {
  const applied = [];

  for (const file of changeSet.files || []) {
    const oldCode =
      file.oldCode ??
      (fs.existsSync(file.filePath) ? fs.readFileSync(file.filePath, "utf-8") : "");
    const newCode = file.newCode ?? oldCode;
    const patch = file.patch || createPatch(oldCode, newCode);
    const result = applyPatch(file.filePath, patch);
    if (!result.applied) {
      for (const entry of applied.reverse()) {
        rollbackPatch(entry.filePath, entry.backupPath);
      }
      return {
        ok: false,
        reason: result.reason || "Failed applying change set",
      };
    }
    applied.push({
      filePath: result.filePath,
      backupPath: result.backupPath,
    });
  }

  return {
    ok: true,
    applied,
    cleanup() {
      for (const entry of applied) {
        if (entry.backupPath && fs.existsSync(entry.backupPath)) {
          fs.unlinkSync(entry.backupPath);
        }
      }
    },
  };
}

async function runBugFixTask(task, context, bugReport) {
  const selection = selectBugIssue(task, bugReport);
  if (!selection) {
    return {
      ok: false,
      reason: "No bug issue with resolvable node found.",
      context,
      bugReport,
    };
  }

  const fixProposal = await suggestFix(selection.nodeId, selection.issue);
  if (!fixProposal.ok) {
    return {
      ok: false,
      reason: fixProposal.reason,
      context,
      bugReport,
      fixProposal,
    };
  }

  const testProposal = generateTests(selection.nodeId);
  const combined = mergeChangeSets([
    {
      files: [
        {
          filePath: fixProposal.filePath,
          oldCode: fixProposal.oldCode,
          newCode: fixProposal.newCode,
          patch: fixProposal.patch,
        },
      ],
    },
    testProposal.ok ? testProposal.changeSet : { files: [] },
  ]);

  const validation = validateChange(combined, {
    runTests: false,
    cwd: task.cwd,
  });
  if (!validation.ok) {
    return {
      ok: false,
      reason: "Validation failed for bug fix proposal",
      context,
      bugReport,
      fixProposal,
      validation,
    };
  }

  const revalidation = validateChange(combined, {
    runTests: task.runTests,
    cwd: task.cwd,
  });

  if (!revalidation.ok) {
    return {
      ok: false,
      reason: "Re-validation failed after test generation",
      context,
      bugReport,
      fixProposal,
      testProposal,
      revalidation,
    };
  }

  let applyResult = { applied: false, reason: "dry-run mode" };
  if (task.apply) {
    const mainApply = applyFix(selection.nodeId, fixProposal, {
      runTests: false,
      cwd: task.cwd,
    });
    if (!mainApply.applied) {
      return {
        ok: false,
        reason: mainApply.reason || "Failed to apply bug fix",
        context,
        bugReport,
        fixProposal,
        validation: mainApply.validation,
      };
    }

    if (testProposal.ok) {
      const applyTests = applyChangeSet(testProposal.changeSet);
      if (!applyTests.ok) {
        return {
          ok: false,
          reason: applyTests.reason,
          context,
          bugReport,
          fixProposal,
          testProposal,
        };
      }
    }

    applyResult = { applied: true };
  }

  savePattern("pipeline-bug-fix", {
    nodeId: selection.nodeId,
    issue: selection.issue,
    apply: task.apply,
  });

  return {
    ok: true,
    taskType: "bug_fix",
    context,
    bugReport,
    fixProposal,
    testProposal: testProposal.ok ? testProposal : null,
    validation,
    revalidation,
    finalPatch: fixProposal.patch,
    applyResult,
  };
}

async function runFeatureTask(task, context) {
  const featureProposal = await generateFeature(task.spec);
  const generationValidation = validateChange(featureProposal.changeSet, {
    runTests: false,
    cwd: task.cwd,
  });

  if (!generationValidation.ok) {
    return {
      ok: false,
      taskType: "feature",
      reason: "Feature generation failed validation",
      context,
      featureProposal,
      validation: generationValidation,
    };
  }

  const primaryFile = featureProposal.filesToModify[0] || featureProposal.filesToCreate[0];
  const testProposal = generateTests({
    filePath: primaryFile,
    functionName: featureProposal.featureName,
  });
  const combined = mergeChangeSets([
    featureProposal.changeSet,
    testProposal.ok ? testProposal.changeSet : { files: [] },
  ]);

  const revalidation = validateChange(combined, {
    runTests: task.runTests,
    cwd: task.cwd,
  });

  if (!revalidation.ok) {
    return {
      ok: false,
      taskType: "feature",
      reason: "Feature re-validation failed",
      context,
      featureProposal,
      testProposal,
      revalidation,
    };
  }

  let applyResult = { applied: false, reason: "dry-run mode" };
  if (task.apply) {
    const applied = applyChangeSet(combined);
    if (!applied.ok) {
      return {
        ok: false,
        taskType: "feature",
        reason: applied.reason,
        context,
        featureProposal,
      };
    }
    applied.cleanup();
    applyResult = { applied: true, details: applied };
  }

  savePattern("pipeline-feature", {
    featureName: featureProposal.featureName,
    file: primaryFile,
    apply: task.apply,
  });

  return {
    ok: true,
    taskType: "feature",
    context,
    featureProposal,
    testProposal: testProposal.ok ? testProposal : null,
    validation: generationValidation,
    revalidation,
    finalPatch: featureProposal.changeSet.files[0]?.patch || null,
    applyResult,
  };
}

function runRefactorTask(task, context) {
  if (!task.nodeId) {
    return {
      ok: false,
      taskType: "refactor",
      reason: "nodeId is required for refactor tasks",
      context,
    };
  }

  const impact = getImpact(task.nodeId);
  const patchPlan = {
    strategy: "impact-first",
    nodeId: task.nodeId,
    affectedNodes: impact.affectedNodes,
    riskLevel: impact.riskLevel,
  };

  savePattern("pipeline-refactor", patchPlan);

  return {
    ok: true,
    taskType: "refactor",
    context,
    impact,
    patchPlan,
    finalPatch: null,
    applyResult: { applied: false, reason: "analysis-only by default" },
  };
}

async function runTask(taskInput) {
  const task = normalizeTask(taskInput);
  const context = await getRelevantContext(task.query || task.type);

  if (task.type === "bug_fix") {
    const bugReport = await detectProjectBugs();
    return runBugFixTask(task, context, bugReport);
  }

  if (task.type === "feature") {
    return runFeatureTask(task, context);
  }

  if (task.type === "refactor") {
    return runRefactorTask(task, context);
  }

  return {
    ok: false,
    reason: `Unsupported task type: ${task.type}`,
    context,
  };
}

module.exports = {
  runTask,
};
