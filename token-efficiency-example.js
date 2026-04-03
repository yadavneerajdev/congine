function estimateTokens(text = "") {
  return Math.ceil(String(text).length / 4);
}

const sampleNodes = [
  {
    name: "createUser",
    file: "/app/services/user/createUser.js",
    short: "validates payload and inserts user row",
    detailed:
      "Validates required fields, checks duplicates, inserts DB row, returns sanitized user object.",
  },
  {
    name: "validateUser",
    file: "/app/services/user/validateUser.js",
    short: "checks schema and required fields",
    detailed: "Performs schema checks, null guards, and normalizes input fields.",
  },
  {
    name: "insertUser",
    file: "/app/db/insertUser.js",
    short: "writes user to database",
    detailed: "Builds SQL payload, inserts into users table, maps DB response to domain model.",
  },
];

function buildBefore(nodes) {
  return nodes
    .map((node) => {
      return (
        `### Function Name: ${node.name}\n` +
        `File Path: ${node.file}\n` +
        "Summary:\n" +
        `${node.detailed}\n`
      );
    })
    .join("\n");
}

function buildAfter(nodes) {
  return nodes
    .map((node, idx) => {
      return `[fn:${node.name}@f${idx + 1}] ${node.short}`;
    })
    .join("\n");
}

const before = buildBefore(sampleNodes);
const after = buildAfter(sampleNodes);

const beforeTokens = estimateTokens(before);
const afterTokens = estimateTokens(after);
const saved = beforeTokens - afterTokens;
const reduction = beforeTokens ? ((saved / beforeTokens) * 100).toFixed(1) : "0.0";

console.log("Before tokens:", beforeTokens);
console.log("After tokens:", afterTokens);
console.log("Saved tokens:", saved);
console.log("Reduction %:", reduction);
