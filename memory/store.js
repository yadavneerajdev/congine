const fs = require("fs");
const path = require("path");

const MEMORY_FILE = path.join(__dirname, "memory.json");
const PATTERN_CACHE = new Map();
const CACHE_TTL_MS = 2 * 60 * 1000;

function loadMemory() {
  if (!fs.existsSync(MEMORY_FILE)) {
    return { patterns: [] };
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(MEMORY_FILE, "utf-8"));
    if (!Array.isArray(parsed.patterns)) {
      return { patterns: [] };
    }
    return parsed;
  } catch (_error) {
    return { patterns: [] };
  }
}

function saveMemory(memory) {
  fs.mkdirSync(path.dirname(MEMORY_FILE), { recursive: true });
  fs.writeFileSync(MEMORY_FILE, JSON.stringify(memory, null, 2));
}

function savePattern(type, data) {
  const memory = loadMemory();
  const entry = {
    id: `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
    type,
    data,
    timestamp: new Date().toISOString(),
  };

  memory.patterns.push(entry);
  memory.patterns = memory.patterns.slice(-500);
  saveMemory(memory);
  PATTERN_CACHE.clear();

  return entry;
}

function scorePattern(query, pattern) {
  const q = query.toLowerCase();
  const haystack = `${pattern.type} ${JSON.stringify(pattern.data || {})}`.toLowerCase();

  let score = 0;
  const queryTerms = q.split(/[^a-z0-9_]+/).filter(Boolean);
  for (const term of queryTerms) {
    if (haystack.includes(term)) score += 1;
  }

  const recencyBoost = Math.max(
    0,
    1 - (Date.now() - new Date(pattern.timestamp).getTime()) / (7 * 24 * 60 * 60 * 1000)
  );

  return score + recencyBoost * 0.2;
}

function getRelevantPatterns(query, options = {}) {
  const normalized = query.trim().toLowerCase();
  const cacheKey = `${normalized}::${Number(options.limit || 5)}`;
  const cached = PATTERN_CACHE.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
    return cached.value;
  }

  const memory = loadMemory();
  const limit = Number(options.limit || 5);
  const ranked = memory.patterns
    .map((pattern) => ({
      ...pattern,
      score: scorePattern(normalized, pattern),
    }))
    .filter((pattern) => pattern.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);

  PATTERN_CACHE.set(cacheKey, {
    timestamp: Date.now(),
    value: ranked,
  });

  return ranked;
}

module.exports = {
  savePattern,
  getRelevantPatterns,
};
