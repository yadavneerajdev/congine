const chokidar = require("chokidar");
const { indexFile } = require("./indexer");

function watch(dir) {
  const watcher = chokidar.watch(dir, {
    ignored: /(^|[\/\\])(\.git|node_modules)/,
    ignoreInitial: true,
  });

  watcher.on("change", async (filePath) => {
    if (filePath.endsWith(".js")) {
      await indexFile(filePath);
      console.log(`Updated: ${filePath}`);
    }
  });
}

module.exports = { watch };
