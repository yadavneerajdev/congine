const { getRelevantContext } = require("./api/context");

async function askCodex(userQuery, llm) {
  const context = await getRelevantContext(userQuery);

  const prompt = `Context:\n${context}\n\nUser Query:\n${userQuery}`;
  return llm(prompt);
}

module.exports = { askCodex };
