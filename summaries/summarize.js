const OpenAI = require("openai");

function getClient() {
  if (!process.env.OPENAI_API_KEY) {
    throw new Error("OPENAI_API_KEY is required for summarize()");
  }
  return new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
}

function truncateToTokenBudget(text, maxTokens) {
  const words = String(text || "")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
  return words.slice(0, maxTokens).join(" ");
}

function normalizeSummary(summary = {}) {
  const ultra = truncateToTokenBudget(summary.ultra_short || "", 10);
  const short = truncateToTokenBudget(summary.short || ultra, 25);
  const detailed = truncateToTokenBudget(summary.detailed || short, 80);

  return {
    ultra_short: ultra || "No summary",
    short: short || ultra || "No summary",
    detailed: detailed || short || ultra || "No summary",
  };
}

function parseSummaryJSON(raw) {
  try {
    const parsed = JSON.parse(raw);
    return normalizeSummary({
      ultra_short: String(parsed.ultra_short || "").trim(),
      short: String(parsed.short || "").trim(),
      detailed: String(parsed.detailed || "").trim(),
    });
  } catch (error) {
    return normalizeSummary({
      ultra_short: raw.trim(),
      short: raw.trim(),
      detailed: raw.trim(),
    });
  }
}

async function summarize(code, metadata = {}) {
  const client = getClient();
  const header = [
    metadata.filePath ? `File: ${metadata.filePath}` : "",
    metadata.functionName ? `Function: ${metadata.functionName}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const res = await client.chat.completions.create({
    model: "gpt-4o-mini",
    messages: [
      {
        role: "system",
        content:
          "Summarize JavaScript code with strict token caps. Return JSON only.",
      },
      {
        role: "user",
        content:
          `${header}\n\nCode:\n${code}\n\n` +
          "Return strict JSON only:\n" +
          "{\n" +
          '  "ultra_short": "<=10 tokens",\n' +
          '  "short": "<=25 tokens",\n' +
          '  "detailed": "<=80 tokens"\n' +
          "}\n" +
          "No markdown. No extra keys. No extra text.",
      },
    ],
  });

  const content = res.choices[0].message.content || "";
  return parseSummaryJSON(content);
}

module.exports = { summarize };
