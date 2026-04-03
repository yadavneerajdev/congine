const fs = require("fs");
const path = require("path");

function toLines(text) {
  return String(text || "").split("\n");
}

function fromLines(lines) {
  return lines.join("\n");
}

function createPatch(oldCode, newCode) {
  const oldLines = toLines(oldCode);
  const newLines = toLines(newCode);

  if (oldCode === newCode) {
    return {
      kind: "no-op",
      startLine: 0,
      endLine: 0,
      oldLines: [],
      newLines: [],
      oldCode,
      newCode,
      diff: "",
    };
  }

  let prefix = 0;
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix += 1;
  }

  let oldSuffix = oldLines.length - 1;
  let newSuffix = newLines.length - 1;
  while (
    oldSuffix >= prefix &&
    newSuffix >= prefix &&
    oldLines[oldSuffix] === newLines[newSuffix]
  ) {
    oldSuffix -= 1;
    newSuffix -= 1;
  }

  const removed = oldLines.slice(prefix, oldSuffix + 1);
  const added = newLines.slice(prefix, newSuffix + 1);
  const startLine = prefix + 1;
  const endLine = oldSuffix + 1;

  const diffLines = [];
  diffLines.push(`@@ -${startLine},${removed.length} +${startLine},${added.length} @@`);
  for (const line of removed) diffLines.push(`-${line}`);
  for (const line of added) diffLines.push(`+${line}`);

  return {
    kind: "line-replace",
    startLine,
    endLine,
    oldLines: removed,
    newLines: added,
    oldCode,
    newCode,
    diff: diffLines.join("\n"),
  };
}

function applyPatch(filePath, patch) {
  if (!patch || patch.kind === "no-op") {
    return {
      applied: false,
      reason: "no-op patch",
      filePath,
    };
  }

  const absolutePath = path.resolve(filePath);
  const existed = fs.existsSync(absolutePath);
  const originalCode = existed ? fs.readFileSync(absolutePath, "utf-8") : "";
  const backupPath = `${absolutePath}.bak.${Date.now()}`;

  fs.writeFileSync(backupPath, originalCode);

  try {
    const currentLines = toLines(originalCode);
    const before = currentLines.slice(0, Math.max(0, patch.startLine - 1));
    const after = currentLines.slice(Math.max(0, patch.endLine));
    const nextCode = fromLines([...before, ...patch.newLines, ...after]);

    fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
    fs.writeFileSync(absolutePath, nextCode);

    return {
      applied: true,
      filePath: absolutePath,
      backupPath,
      existed,
      nextCode,
    };
  } catch (error) {
    if (fs.existsSync(backupPath)) {
      fs.writeFileSync(absolutePath, fs.readFileSync(backupPath, "utf-8"));
      fs.unlinkSync(backupPath);
    }
    return {
      applied: false,
      filePath: absolutePath,
      reason: error.message,
    };
  }
}

function rollbackPatch(filePath, backupPath) {
  const absolutePath = path.resolve(filePath);
  if (!backupPath || !fs.existsSync(backupPath)) {
    return { rolledBack: false, reason: "backup not found" };
  }

  const content = fs.readFileSync(backupPath, "utf-8");
  fs.writeFileSync(absolutePath, content);
  fs.unlinkSync(backupPath);

  return { rolledBack: true, filePath: absolutePath };
}

module.exports = {
  createPatch,
  applyPatch,
  rollbackPatch,
};
