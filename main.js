const fs = require("fs");
const path = require("path");
const { indexProject } = require("./indexer");
const { watch } = require("./watcher");

async function start() {
  const projectPath = process.argv[2] || "../your-project";
  const resolvedPath = path.resolve(__dirname, projectPath);

  if (!fs.existsSync(resolvedPath)) {
    throw new Error(
      `Project path does not exist: ${resolvedPath}\n` +
        "Pass a path as: node main.js ../path-to-project"
    );
  }

  await indexProject(resolvedPath);
  watch(resolvedPath);

  console.log(`Context engine running for ${resolvedPath}`);
}

start().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
