function parseDiffText(diffText = "") {
  const files = new Set();
  const lines = diffText.split(/\r?\n/);
  let additions = 0;
  let deletions = 0;

  for (const line of lines) {
    if (line.startsWith("+++ b/")) {
      files.add(line.replace("+++ b/", "").trim());
    } else if (line.startsWith("+") && !line.startsWith("+++")) {
      additions += 1;
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      deletions += 1;
    }
  }

  return {
    files: [...files],
    additions,
    deletions,
  };
}

function normalizeDiff(diffInput) {
  if (typeof diffInput === "string") {
    return parseDiffText(diffInput);
  }

  if (diffInput && typeof diffInput === "object") {
    return {
      files: Array.isArray(diffInput.files) ? diffInput.files : [],
      additions: Number(diffInput.additions || 0),
      deletions: Number(diffInput.deletions || 0),
    };
  }

  return { files: [], additions: 0, deletions: 0 };
}

function guessImpactedAreas(files) {
  const modules = new Set();
  for (const file of files) {
    const top = file.split("/")[0] || file;
    modules.add(top);
  }
  return [...modules];
}

function detectRisks({ files, additions, deletions }) {
  const risks = [];
  const totalChangeSize = additions + deletions;

  if (totalChangeSize > 400) {
    risks.push("Large PR size may hide regressions.");
  }

  if (files.some((file) => /auth|security|permission/i.test(file))) {
    risks.push("Security-sensitive module changes detected.");
  }

  if (files.some((file) => /db|migration|schema|sql/i.test(file))) {
    risks.push("Data model changes may require migration validation.");
  }

  if (files.some((file) => /api|route|controller/i.test(file))) {
    risks.push("API surface changed; verify backward compatibility.");
  }

  if (risks.length === 0) {
    risks.push("No high-risk patterns detected from diff metadata.");
  }

  return risks;
}

function suggestTests({ files, additions, deletions }) {
  const tests = [];

  tests.push("Run targeted unit tests for each changed module.");

  if (files.some((file) => /api|route|controller/i.test(file))) {
    tests.push("Add/update API contract tests for changed endpoints.");
  }

  if (files.some((file) => /auth|security|permission/i.test(file))) {
    tests.push("Add authorization and authentication regression tests.");
  }

  if (files.some((file) => /db|migration|schema|sql/i.test(file))) {
    tests.push("Run migration tests and rollback verification.");
  }

  if (additions + deletions > 200) {
    tests.push("Run end-to-end smoke tests for critical user flows.");
  }

  return [...new Set(tests)];
}

function analyzePR(diff) {
  const normalized = normalizeDiff(diff);
  const impactedAreas = guessImpactedAreas(normalized.files);
  const risks = detectRisks(normalized);
  const suggestedTests = suggestTests(normalized);

  const summary =
    `Changed ${normalized.files.length} file(s) with ` +
    `${normalized.additions} addition(s) and ${normalized.deletions} deletion(s).`;

  return {
    summary,
    risks,
    impactedAreas,
    suggestedTests,
  };
}

module.exports = {
  analyzePR,
};
