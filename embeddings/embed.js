const OpenAI = require("openai");

function getClient() {
  if (!process.env.OPENAI_API_KEY) {
    throw new Error("OPENAI_API_KEY is required for getEmbedding()");
  }
  return new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
}

async function getEmbedding(text) {
  try {
    const client = getClient();
    const res = await client.embeddings.create({
      model: "text-embedding-3-small",
      input: text,
    });

    return res.data[0].embedding || null;
  } catch (error) {
    if (!String(error.message || "").includes("OPENAI_API_KEY")) {
      console.error(`Embedding failed: ${error.message}`);
    }
    return null;
  }
}

module.exports = { getEmbedding };
