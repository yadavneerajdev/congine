const fs = require("fs");
const path = require("path");

const GRAPH_FILE = path.join(__dirname, "graph.json");

function loadGraph() {
  if (!fs.existsSync(GRAPH_FILE)) return {};
  return JSON.parse(fs.readFileSync(GRAPH_FILE, "utf-8"));
}

function saveGraph(graph) {
  fs.writeFileSync(GRAPH_FILE, JSON.stringify(graph, null, 2));
}

function updateNode(id, data) {
  const graph = loadGraph();
  graph[id] = { ...(graph[id] || {}), ...data };
  saveGraph(graph);
}

module.exports = { loadGraph, saveGraph, updateNode };
