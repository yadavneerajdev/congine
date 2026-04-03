const crypto = require("crypto");

function hashText(text) {
  return crypto.createHash("md5").update(text || "").digest("hex");
}

function toFunctionMap(functions = []) {
  const map = {};

  for (const fn of functions) {
    if (!fn || !fn.name) continue;
    map[fn.name] = {
      name: fn.name,
      calls: Array.isArray(fn.calls) ? fn.calls : [],
      code: fn.code || "",
      hash: hashText(fn.code || ""),
    };
  }

  return map;
}

function compareFunctionMaps(previousMap = {}, nextMap = {}) {
  const added = [];
  const removed = [];
  const modified = [];
  const unchanged = [];

  const prevNames = new Set(Object.keys(previousMap));
  const nextNames = new Set(Object.keys(nextMap));

  for (const name of nextNames) {
    if (!prevNames.has(name)) {
      added.push(name);
      continue;
    }

    if (previousMap[name].hash !== nextMap[name].hash) {
      modified.push(name);
    } else {
      unchanged.push(name);
    }
  }

  for (const name of prevNames) {
    if (!nextNames.has(name)) {
      removed.push(name);
    }
  }

  return { added, removed, modified, unchanged };
}

function diffFile(previousFileState = {}, parsedFunctions = []) {
  const nextFunctionMap = toFunctionMap(parsedFunctions);
  const previousFunctionMap = previousFileState.functions || {};
  const changes = compareFunctionMaps(previousFunctionMap, nextFunctionMap);

  return {
    ...changes,
    previousFunctionMap,
    nextFunctionMap,
  };
}

function createVersionEntry({ fileHash, lastModified, changes }) {
  return {
    fileHash,
    lastModified,
    added: changes.added.length,
    removed: changes.removed.length,
    modified: changes.modified.length,
  };
}

module.exports = {
  hashText,
  toFunctionMap,
  compareFunctionMaps,
  diffFile,
  createVersionEntry,
};
