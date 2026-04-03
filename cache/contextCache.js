const CACHE = new Map();
const DEFAULT_TTL_MS = 2 * 60 * 1000;
const DEFAULT_SIMILARITY_THRESHOLD = 0.72;

function normalizeQuery(query = "") {
  return query
    .toLowerCase()
    .replace(/[^a-z0-9\s_]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function toSet(query = "") {
  return new Set(normalizeQuery(query).split(" ").filter(Boolean));
}

function jaccard(a, b) {
  if (!a.size && !b.size) return 1;
  let intersection = 0;
  for (const item of a) {
    if (b.has(item)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union ? intersection / union : 0;
}

function getContextCache(query, options = {}) {
  const ttlMs = Number(options.ttlMs || DEFAULT_TTL_MS);
  const threshold = Number(options.threshold || DEFAULT_SIMILARITY_THRESHOLD);
  const normalized = normalizeQuery(query);
  const querySet = toSet(query);
  const now = Date.now();

  if (CACHE.has(normalized)) {
    const exact = CACHE.get(normalized);
    if (now - exact.timestamp <= ttlMs) return exact.value;
    CACHE.delete(normalized);
  }

  let best = null;
  for (const [key, entry] of CACHE.entries()) {
    if (now - entry.timestamp > ttlMs) {
      CACHE.delete(key);
      continue;
    }
    const score = jaccard(querySet, entry.querySet);
    if (score >= threshold && (!best || score > best.score)) {
      best = { score, value: entry.value };
    }
  }

  return best ? best.value : null;
}

function setContextCache(query, value) {
  const normalized = normalizeQuery(query);
  CACHE.set(normalized, {
    value,
    timestamp: Date.now(),
    querySet: toSet(query),
  });
}

module.exports = {
  getContextCache,
  setContextCache,
};
