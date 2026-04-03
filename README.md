# Context Engine (Plan 0 MVP)

## Setup

```bash
npm install
```

Set environment variable:

```bash
export OPENAI_API_KEY=your_key_here
```

## Run

```bash
npm start -- ../path-to-project
```

If no path is passed, it defaults to `../your-project`.

## Modules

- `parser/parse.js`: extracts function names and import statements
- `indexer.js`: parses, summarizes, embeds, and writes graph nodes
- function IDs are stored as `filePath::functionName` to avoid collisions
- `graph/store.js`: persists graph in `graph/graph.json`
- `diff/diff.js`: diff-aware function change detection (added/removed/modified)
- `analysis/bugDetector.js`: heuristic bug detection + graph integrity checks
- `analysis/refactor.js`: impact analysis (upstream/downstream + risk)
- `analysis/pr.js`: PR reasoning (summary, risk areas, test suggestions)
- `agent/fixer.js`: generates and applies minimal bug-fix patches
- `agent/generator.js`: feature code generation with insertion-point selection
- `agent/tester.js`: test generation for changed or new functions
- `agent/validator.js`: syntax/import/test validation for changes
- `agent/pipeline.js`: safe autonomous pipeline (`bug_fix`, `feature`, `refactor`)
- `agent/patch.js`: minimal patch creation, apply, rollback helpers
- `memory/store.js`: stores reusable fix and architecture patterns
- `retrieval/router.js`: query classification + routing (`bug|refactor|feature|general`)
- `retrieval/search.js`: semantic search + routing entrypoint
- `api/context.js`: Context Builder V3 with summaries, memory patterns, dependencies, constraints
- `watcher.js`: re-indexes changed `.js` files
- `codex-system-prompt.txt`: mandatory context usage prompt
- `codex-wrapper.js`: middleware that injects retrieved context before LLM calls

## Codex usage pattern

```js
const { getRelevantContext } = require("./api/context");

const ctx = await getRelevantContext("authentication logic");
// Send `ctx` + the user question to your coding assistant
```

## Wrapper usage

```js
const { askCodex } = require("./codex-wrapper");

const answer = await askCodex("where is auth?", codex);
```

## V3 analysis usage

```js
const { detectProjectBugs } = require("./analysis/bugDetector");
const { getImpact } = require("./analysis/refactor");
const { analyzePR } = require("./analysis/pr");
const { runTask } = require("./agent/pipeline");

const bugs = await detectProjectBugs();
const impact = getImpact("src/auth.js::login");
const pr = analyzePR(diffText);
const task = await runTask({ type: "bug_fix", query: "fix auth null crash", apply: false });
```
