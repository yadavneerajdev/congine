const Parser = require("tree-sitter");
const JavaScript = require("tree-sitter-javascript");

const parser = new Parser();
parser.setLanguage(JavaScript);

function parseCode(code) {
  const tree = parser.parse(code);
  const root = tree.rootNode;

  const functions = [];
  const imports = [];

  function getCallName(callNode) {
    const fn = callNode.childForFieldName("function");
    if (!fn) return null;
    if (fn.type === "identifier") return fn.text;
    if (fn.type === "member_expression") {
      const prop = fn.childForFieldName("property");
      if (prop && prop.type === "property_identifier") return prop.text;
    }
    return null;
  }

  function collectCalls(functionNode) {
    const calls = [];

    function walkCalls(node) {
      if (node.type === "call_expression") {
        const callName = getCallName(node);
        if (callName) calls.push(callName);
      }
      node.children.forEach(walkCalls);
    }

    const body = functionNode.childForFieldName("body");
    if (body) walkCalls(body);

    return [...new Set(calls)];
  }

  function walk(node) {
    if (node.type === "function_declaration") {
      const nameNode = node.childForFieldName("name");
      if (nameNode && nameNode.text) {
        functions.push({
          name: nameNode.text,
          calls: collectCalls(node),
          code: node.text,
        });
      }
    } else if (node.type === "import_statement") {
      imports.push(node.text);
    }

    node.children.forEach(walk);
  }

  walk(root);

  return { functions, imports };
}

module.exports = { parseCode };
