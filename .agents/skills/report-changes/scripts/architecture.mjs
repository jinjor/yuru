export const architecture = {
  sourceDir: "src",
  ipcDefinitionDir: "src/shared",
  ipcHandlerDir: "src/main",
  ipcCallerDir: "src/renderer",
  serviceWiringFile: "src/main/index.ts",
  serviceParentDir: "src/main/services",
  infraParentDir: "src/main/infra",
  ipc: {
    definitionSections: {
      invokes: { kind: "invoke", argsKey: "args", resultKey: "result", errorKey: "error" },
      sends: { kind: "send", argsKey: "args" },
      channels: { kind: "channel", argsKey: "params", resultKey: "value" },
    },
    channelLoaderKey: "load",
    channelArgIndexByCaller: { invoke: 0, send: 0, watch: 0, useLive: 0, useLiveWhile: 1 },
    formatSchemaAsTypeScript: formatTypeBoxSchemaAsTypeScript,
  },
};

function formatTypeBoxSchemaAsTypeScript(node, text) {
  const source = (n) => text.slice(n.start, n.end).replace(/\s+/g, " ").trim();
  const isTypeCall =
    node.type === "CallExpression" &&
    node.callee.type === "MemberExpression" &&
    node.callee.object.type === "Identifier" &&
    node.callee.object.name === "Type" &&
    node.callee.property.type === "Identifier";
  if (!isTypeCall) {
    return source(node);
  }
  const [first] = node.arguments;
  const format = (n) => formatTypeBoxSchemaAsTypeScript(n, text);
  switch (node.callee.property.name) {
    case "Tuple":
      return `(${first.elements.map(format).join(", ")})`;
    case "Union":
      return first.elements.map(format).join(" | ");
    case "Array":
      return `${format(first)}[]`;
    case "Optional":
      return `${format(first)}?`;
    case "Literal":
      return source(first);
    case "Unsafe":
      return node.typeArguments ? source(node.typeArguments.params[0]) : "unknown";
    case "String":
      return "string";
    case "Boolean":
      return "boolean";
    case "Integer":
    case "Number":
      return "number";
    case "Null":
      return "null";
    case "Unknown":
      return "unknown";
    default:
      return source(node);
  }
}
