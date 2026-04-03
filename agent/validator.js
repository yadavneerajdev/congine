const fs = require("fs");
const os = require("os");
const path = require("path");
const { execSync } = require("child_process");

function normalizeChangeSet(changeSet = {}) {
  const files = Array.isArray(changeSet.files) ? changeSet.files : [];
  return files
    .filter((entry) => entry && entry.filePath)
    .map((entry) => {
      const filePath = path.resolve(entry.filePath);
      const fromDisk = fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf-8") : "";
      return {
        filePath,
        oldCode: entry.oldCode ?? fromDisk,
        newCode: entry.newCode ?? fromDisk,
      };
    });
}

function parseSpecifiers(code = "") {
  const specifiers = [];
  const importPattern = /import\s+[^'"]*from\s+["']([^"']+)["']/g;
  const requirePattern = /require\(\s*["']([^"']+)["']\s*\)/g;

  let match = importPattern.exec(code);
  while (match) {
    specifiers.push(match[1]);
    match = importPattern.exec(code);
  }

  match = requirePattern.exec(code);
  while (match) {
    specifiers.push(match[1]);
    match = requirePattern.exec(code);
  }

  return specifiers;
}

function resolveRelativeImport(fromPath, specifier, virtualFiles) {
  if (!specifier.startsWith(".")) return true;

  const base = path.resolve(path.dirname(fromPath), specifier);
  const candidates = [base, `${base}.js`, path.join(base, "index.js")];

  for (const candidate of candidates) {
    if (virtualFiles.has(candidate) || fs.existsSync(candidate)) return true;
  }

  return false;
}

function checkImports(files) {
  const errors = [];
  const virtualFiles = new Set(files.map((entry) => path.resolve(entry.filePath)));

  for (const file of files) {
    const specifiers = parseSpecifiers(file.newCode);
    for (const specifier of specifiers) {
      if (!resolveRelativeImport(file.filePath, specifier, virtualFiles)) {
        errors.push({
          type: "import-resolution",
          filePath: file.filePath,
          message: `Cannot resolve import '${specifier}'`,
        });
      }
    }
  }

  return errors;
}

function checkSyntax(filePath, code) {
  const ext = path.extname(filePath) || ".js";
  const tempPath = path.join(
    os.tmpdir(),
    `context-engine-validate-${Date.now()}-${Math.random().toString(16).slice(2)}${ext}`
  );

  fs.writeFileSync(tempPath, code);
  try {
    execSync(`node --check "${tempPath}"`, { stdio: "pipe" });
    return null;
  } catch (error) {
    return {
      type: "syntax",
      filePath,
      message: String(error.stderr || error.message || "Syntax check failed"),
    };
  } finally {
    if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
  }
}

function maybeRunTests(options = {}) {
  const runTests = Boolean(options.runTests);
  if (!runTests) {
    return {
      executed: false,
      passed: true,
      output: "Test execution skipped.",
    };
  }

  const cwd = path.resolve(options.cwd || process.cwd());
  try {
    const output = execSync("npm test --silent", {
      cwd,
      stdio: "pipe",
      timeout: Number(options.testTimeoutMs || 60000),
    }).toString();

    return {
      executed: true,
      passed: true,
      output,
    };
  } catch (error) {
    return {
      executed: true,
      passed: false,
      output: String(error.stdout || error.stderr || error.message || "Tests failed"),
    };
  }
}

function validateChange(changeSet = {}, options = {}) {
  const files = normalizeChangeSet(changeSet);
  const errors = [];
  const warnings = [];

  for (const file of files) {
    if (!file.filePath.endsWith(".js")) continue;
    const syntaxError = checkSyntax(file.filePath, file.newCode);
    if (syntaxError) errors.push(syntaxError);
  }

  errors.push(...checkImports(files));

  const testResult = maybeRunTests(options);
  if (!testResult.passed) {
    errors.push({
      type: "tests",
      message: testResult.output,
    });
  } else if (testResult.executed && !testResult.output.trim()) {
    warnings.push("Tests ran with empty output.");
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    checks: {
      fileCount: files.length,
      tests: testResult,
    },
  };
}

module.exports = {
  validateChange,
};
