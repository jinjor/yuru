// src 向け独自 lint ルールの check 実装。メタ情報は ../rules.mjs にある。

import { isBuiltin } from "node:module";
import path from "node:path";
import {
  isReceiverOf,
  memberAccesses,
  namedClasses,
  publicMethods,
} from "../../lib/class-members.mjs";
import {
  collectLocalClasses,
  listCssCommentLines,
  parseCssNodes,
  splitSelectorList,
} from "../css-files.mjs";
import { isNode, isUnder, lineNumberAt, topDirectory, visitNodes } from "../project.mjs";

const PROCESS_DIRECTORIES = new Set(["main", "renderer", "preload", "mobile"]);

// shared のうち、どの service のものでもないファイル。
const SHARED_COMMON_FILES = new Set(["ipc", "result", "arg-names"]);

// main/services/<service> の <service> の一覧。
function serviceNames(project) {
  return new Set(
    project.files
      .map(({ file }) => file.match(/^main\/services\/([^/]+)\//)?.[1])
      .filter((name) => name !== undefined),
  );
}

// "worktree-files" → "worktreeFiles"。
function toCamelCase(name) {
  return name.replace(/-([a-z0-9])/g, (_, letter) => letter.toUpperCase());
}

// そのファイルで export 付きで宣言された name が、クラス・関数・定数のどれか。無ければ null。
function exportedKind(parseResult, name) {
  for (const statement of parseResult.program.body) {
    const declaration = statement.type === "ExportNamedDeclaration" ? statement.declaration : null;
    if (!declaration) {
      continue;
    }
    if (declaration.type === "ClassDeclaration" && declaration.id?.name === name) {
      return "class";
    }
    if (declaration.type === "FunctionDeclaration" && declaration.id?.name === name) {
      return "function";
    }
    if (declaration.type === "VariableDeclaration") {
      const declarator = declaration.declarations.find(
        (candidate) => candidate.id.type === "Identifier" && candidate.id.name === name,
      );
      if (declarator) {
        const isFunction =
          declarator.init?.type === "ArrowFunctionExpression" ||
          declarator.init?.type === "FunctionExpression";
        return declaration.kind === "const" && !isFunction ? "constant" : "function";
      }
    }
  }
  return null;
}

// main/services/<service>/index.ts が export する値（型を除く）と、その宣言の種類。
function serviceIndexExports(project) {
  const filesByPath = new Map(project.files.map((entry) => [entry.file, entry]));
  const exported = [];
  for (const { file, parseResult, imports } of project.files) {
    const service = file.match(/^main\/services\/([^/]+)\/index\.ts$/)?.[1];
    if (!service) {
      continue;
    }
    for (const declaration of parseResult.module.staticExports) {
      for (const entry of declaration.entries) {
        if (entry.isType || entry.exportName.kind !== "Name") {
          continue;
        }
        const name = entry.exportName.name;
        const sourceName = entry.importName.kind === "Name" ? entry.importName.name : name;
        const target = entry.moduleRequest
          ? imports.find(({ specifier }) => specifier === entry.moduleRequest.value)?.target
          : file;
        const source = target ? filesByPath.get(target) : undefined;
        exported.push({
          service,
          file,
          name,
          kind: source ? exportedKind(source.parseResult, sourceName) : null,
        });
      }
    }
  }
  return exported;
}

// entry のファイルで、name という const に書いた文字列。相対 import した名前なら、import 先で探す。
// 文字列の const でなければ null。
function constantString(filesByPath, entry, name) {
  for (const statement of entry.parseResult.program.body) {
    const declaration =
      statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
    if (declaration?.type !== "VariableDeclaration" || declaration.kind !== "const") {
      continue;
    }
    const declarator = declaration.declarations.find(
      (candidate) => candidate.id.type === "Identifier" && candidate.id.name === name,
    );
    if (declarator) {
      return declarator.init?.type === "Literal" && typeof declarator.init.value === "string"
        ? declarator.init.value
        : null;
    }
  }
  for (const declaration of entry.parseResult.module.staticImports) {
    const imported = declaration.entries.find((candidate) => candidate.localName.value === name);
    if (!imported || imported.importName.kind !== "Name") {
      continue;
    }
    const target = entry.imports.find(
      ({ specifier }) => specifier === declaration.moduleRequest.value,
    )?.target;
    const source = target ? filesByPath.get(target) : undefined;
    return source ? constantString(filesByPath, source, imported.importName.name) : null;
  }
  return null;
}

const CSS_LAYER_ORDER = "@layer base, lib, features";
const CSS_SINGLE_CLASS = /^\.([a-zA-Z_-][a-zA-Z0-9_-]*)$/;
const CSS_HIGHLIGHT_PSEUDO = /^::highlight\(([a-zA-Z_-][a-zA-Z0-9_-]*)\)$/;

function expectedCssLayer(file) {
  if (file === "renderer/base.css") {
    return "base";
  }
  if (isUnder(file, "renderer/lib")) {
    return "lib";
  }
  return "features";
}

// 相対 CSS import を root 基準の POSIX パスに解決する。相対の .css でなければ null。
function resolveRelativeCssImport(fromFile, specifier) {
  if (!specifier.startsWith(".") || !specifier.endsWith(".css")) {
    return null;
  }
  return path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), specifier));
}

function isCssModule(file) {
  return file.endsWith(".module.css");
}

// コンポーネント（名前が大文字で始まる関数）と、それが返すルートの JSX 要素。
// return は関数そのものの return だけを見て、中に書いた関数の return は数えない。
function collectComponentRoots(program) {
  const components = [];
  for (const statement of program.body) {
    const declaration =
      statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
    if (declaration?.type === "FunctionDeclaration" && /^[A-Z]/.test(declaration.id?.name ?? "")) {
      components.push({ name: declaration.id.name, fn: declaration });
    }
    if (declaration?.type === "VariableDeclaration") {
      for (const declarator of declaration.declarations) {
        if (
          declarator.id.type === "Identifier" &&
          /^[A-Z]/.test(declarator.id.name) &&
          (declarator.init?.type === "ArrowFunctionExpression" ||
            declarator.init?.type === "FunctionExpression")
        ) {
          components.push({ name: declarator.id.name, fn: declarator.init });
        }
      }
    }
  }
  return components.map(({ name, fn }) => ({
    name,
    roots: collectReturnedJsx(fn),
    constants: collectLocalConstants(fn),
  }));
}

// 関数そのものに書いた const の名前と初期値。className を変数に組み立ててから渡す書き方を辿るのに使う。
function collectLocalConstants(fn) {
  const constants = new Map();
  if (fn.body?.type !== "BlockStatement") {
    return constants;
  }
  for (const statement of fn.body.body) {
    if (statement.type !== "VariableDeclaration" || statement.kind !== "const") {
      continue;
    }
    for (const declarator of statement.declarations) {
      if (declarator.id.type === "Identifier" && declarator.init) {
        constants.set(declarator.id.name, declarator.init);
      }
    }
  }
  return constants;
}

const FUNCTION_TYPES = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
]);

function collectReturnedJsx(fn) {
  const returned = [];
  if (fn.body?.type !== "BlockStatement") {
    returned.push(fn.body);
  } else {
    const visit = (node) => {
      if (node.type === "ReturnStatement" && node.argument) {
        returned.push(node.argument);
      }
      for (const value of Object.values(node)) {
        for (const child of Array.isArray(value) ? value : [value]) {
          if (isNode(child) && !FUNCTION_TYPES.has(child.type)) {
            visit(child);
          }
        }
      }
    };
    visit(fn.body);
  }
  const roots = [];
  const unwrap = (expression) => {
    if (!expression) {
      return;
    }
    if (expression.type === "ParenthesizedExpression") {
      unwrap(expression.expression);
    } else if (expression.type === "ConditionalExpression") {
      unwrap(expression.consequent);
      unwrap(expression.alternate);
    } else if (expression.type === "LogicalExpression") {
      unwrap(expression.right);
    } else if (expression.type === "JSXElement") {
      roots.push(expression);
    }
  };
  returned.forEach(unwrap);
  return roots;
}

const CLASS_ATTRIBUTE = /^(class|className|[a-zA-Z]+ClassName)$/;

// class 名を置く場所 (className などの属性・プロパティ・変数、.className への代入、classList の操作) に
// 文字列で書かれた class 名を集める。条件の比較などに使う文字列は、class 名の位置ではないので数えない。
function collectPlainClassStrings(parseResult) {
  const strings = [];
  const visitValue = (node) => {
    if (!node) {
      return;
    }
    switch (node.type) {
      case "Literal":
        if (typeof node.value === "string" && node.value.trim() !== "") {
          strings.push(node.value.trim());
        }
        return;
      case "TemplateLiteral":
        for (const quasi of node.quasis) {
          const raw = quasi.value?.raw ?? "";
          if (raw.trim() !== "") {
            strings.push(raw.trim());
          }
        }
        node.expressions.forEach(visitValue);
        return;
      case "ConditionalExpression":
        visitValue(node.consequent);
        visitValue(node.alternate);
        return;
      case "LogicalExpression":
        if (node.operator !== "&&") {
          visitValue(node.left);
        }
        visitValue(node.right);
        return;
      case "ArrayExpression":
        node.elements.forEach(visitValue);
        return;
      case "ParenthesizedExpression":
        visitValue(node.expression);
        return;
      case "BinaryExpression":
        if (node.operator === "+") {
          visitValue(node.left);
          visitValue(node.right);
        }
        return;
      case "CallExpression":
        // [...].filter(...).join(" ") の形。並べた中身を見る。
        if (node.callee?.type === "MemberExpression") {
          visitValue(node.callee.object);
        }
        return;
      default:
        return;
    }
  };

  visitNodes(parseResult.program, (node) => {
    if (
      node.type === "JSXAttribute" &&
      node.name?.type === "JSXIdentifier" &&
      CLASS_ATTRIBUTE.test(node.name.name) &&
      node.value
    ) {
      visitValue(node.value.type === "JSXExpressionContainer" ? node.value.expression : node.value);
      return;
    }
    if (
      node.type === "Property" &&
      !node.computed &&
      node.key?.type === "Identifier" &&
      CLASS_ATTRIBUTE.test(node.key.name)
    ) {
      visitValue(node.value);
      return;
    }
    if (
      node.type === "VariableDeclarator" &&
      node.id?.type === "Identifier" &&
      CLASS_ATTRIBUTE.test(node.id.name)
    ) {
      visitValue(node.init);
      return;
    }
    if (
      node.type === "AssignmentExpression" &&
      node.left?.type === "MemberExpression" &&
      !node.left.computed &&
      node.left.property?.name === "className"
    ) {
      visitValue(node.right);
      return;
    }
    if (
      node.type === "CallExpression" &&
      node.callee?.type === "MemberExpression" &&
      node.callee.object?.type === "MemberExpression" &&
      node.callee.object.property?.name === "classList"
    ) {
      node.arguments.forEach(visitValue);
    }
  });

  return strings;
}

function bareModuleName(specifier) {
  if (specifier.startsWith(".")) {
    return null;
  }
  return specifier.replace(/^node:/, "");
}

function packageName(specifier) {
  const name = bareModuleName(specifier);
  if (!name) {
    return null;
  }
  const parts = name.split("/");
  return name.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

// どこからでも使うことが想定される汎用基盤パッケージ（shared-isolation などの対象は別ルールで縛る）。
const CORE_EXTERNAL_PACKAGES = new Set(["react", "react-dom", "lucide-react", "typebox"]);

// runtime-modules ルールで置き場所を縛っている外部パッケージ。
const RUNTIME_EXTERNAL_PACKAGES = new Set(["electron", "node-pty", "@vscode/ripgrep"]);

const LIBRARY_BOUNDARIES = [
  {
    packages: ["@xterm/xterm", "@xterm/addon-fit"],
    directories: ["renderer/components/TerminalHost", "mobile"],
  },
  {
    packages: ["@xterm/headless", "@xterm/addon-serialize"],
    directories: ["main/infra/terminal"],
  },
  {
    packages: ["codemirror-lang-hcl"],
    scopes: ["@codemirror/", "@lezer/"],
    directories: ["renderer/components/CodePanel/CodeEditor"],
  },
  {
    packages: ["markdown-it", "yaml"],
    directories: ["renderer/components/CodePanel/MarkdownPreview"],
  },
  {
    packages: ["shiki", "diff"],
    directories: ["renderer/components/CodePanel"],
  },
  {
    packages: ["vscode-languageserver-protocol"],
    directories: ["main/infra/language-server"],
  },
  {
    packages: ["uqr"],
    directories: ["renderer/components/TopicTerminalPanel/PairingModal"],
  },
];

export const srcChecks = {
  "process-boundary"(project) {
    const violations = [];
    for (const { file, imports } of project.files) {
      const from = topDirectory(file);
      for (const { target } of imports) {
        if (!target) {
          continue;
        }
        const to = topDirectory(target);
        if (PROCESS_DIRECTORIES.has(from) && PROCESS_DIRECTORIES.has(to) && from !== to) {
          violations.push({ file, detail: `imports ${target}` });
        }
      }
    }
    return violations;
  },
  "shared-isolation"(project) {
    const violations = [];
    for (const { file, imports } of project.files) {
      if (!isUnder(file, "shared")) {
        continue;
      }
      for (const { specifier, target } of imports) {
        const moduleName = target ? null : bareModuleName(specifier);
        if (target ? !isUnder(target, "shared") : moduleName !== null && moduleName !== "typebox") {
          violations.push({ file, detail: `imports ${target ?? specifier}` });
        }
      }
    }
    return violations;
  },
  "shared-no-functions"(project) {
    const violations = [];
    const functionTypes = new Set([
      "FunctionDeclaration",
      "FunctionExpression",
      "ArrowFunctionExpression",
      "ClassDeclaration",
      "ClassExpression",
    ]);
    for (const { file, parseResult } of project.files) {
      if (!isUnder(file, "shared")) {
        continue;
      }
      let found = false;
      visitNodes(parseResult.program, (node) => {
        if (functionTypes.has(node.type)) {
          found = true;
        }
      });
      if (found) {
        violations.push({ file, detail: "defines a function" });
      }
    }
    return violations;
  },
  "shared-no-optional-args-or-undefined"(project) {
    const violations = [];
    for (const { file, parseResult } of project.files) {
      if (!isUnder(file, "shared")) {
        continue;
      }
      visitNodes(parseResult.program, (node) => {
        if (
          node.type === "TSOptionalType" ||
          (node.type === "TSNamedTupleMember" && node.optional)
        ) {
          violations.push({ file, detail: "uses an optional tuple element" });
          return;
        }
        if (node.type === "TSUndefinedKeyword") {
          violations.push({ file, detail: "uses undefined in a type" });
          return;
        }
        if (
          node.type === "CallExpression" &&
          node.callee.type === "MemberExpression" &&
          !node.callee.computed &&
          node.callee.object.type === "Identifier" &&
          node.callee.object.name === "Type" &&
          node.callee.property.type === "Identifier"
        ) {
          const method = node.callee.property.name;
          if (method === "Optional" || method === "Undefined") {
            violations.push({ file, detail: `uses Type.${method}` });
            return;
          }
          if (method === "Tuple" && node.arguments[1]?.type === "ObjectExpression") {
            const hasMinItems = node.arguments[1].properties.some(
              (property) =>
                property.type === "Property" &&
                !property.computed &&
                ((property.key.type === "Identifier" && property.key.name === "minItems") ||
                  (property.key.type === "Literal" && property.key.value === "minItems")),
            );
            if (hasMinItems) {
              violations.push({ file, detail: "uses minItems in Type.Tuple" });
            }
          }
        }
      });
    }
    return violations;
  },
  "web-shared-boundary"(project) {
    const violations = [];
    for (const { file, imports } of project.files) {
      for (const { target } of imports) {
        if (!target || !isUnder(target, "shared")) {
          continue;
        }
        if (
          (isUnder(file, "mobile") || isUnder(file, "shared/web")) &&
          !isUnder(target, "shared/web")
        ) {
          violations.push({ file, detail: `imports ${target}` });
        }
        if (
          (isUnder(file, "renderer") || isUnder(file, "preload")) &&
          isUnder(target, "shared/web")
        ) {
          violations.push({ file, detail: `imports ${target}` });
        }
      }
    }
    return violations;
  },
  "shared-files"(project) {
    const services = serviceNames(project);
    return project.files
      .filter(({ file }) => isUnder(file, "shared"))
      .filter(({ file }) => {
        const match = file.match(/^shared\/(?:web\/)?([^/]+)\.ts$/);
        if (!match) {
          return true;
        }
        const isWeb = isUnder(file, "shared/web");
        const name = match[1];
        return !services.has(name) && (isWeb || !SHARED_COMMON_FILES.has(name));
      })
      .map(({ file }) => ({ file, detail: "is not named after a service" }));
  },
  "ipc-names"(project) {
    const services = serviceNames(project);
    const violations = [];
    for (const { file, parseResult } of project.files) {
      const service = file.match(/^shared\/([^/]+)\.ts$/)?.[1];
      if (!service || !services.has(service)) {
        continue;
      }
      const prefix = `${toCamelCase(service)}:`;
      visitNodes(parseResult.program, (node) => {
        const key = node.type === "Property" && !node.computed ? node.key : null;
        if (
          key?.type === "Literal" &&
          typeof key.value === "string" &&
          key.value.includes(":") &&
          !key.value.startsWith(prefix)
        ) {
          violations.push({ file, detail: `uses the IPC name ${key.value}` });
        }
      });
    }
    return violations;
  },
  "protocol-schemes"(project) {
    const filesByPath = new Map(project.files.map((entry) => [entry.file, entry]));
    const violations = [];
    for (const entry of project.files) {
      const { file, parseResult, imports } = entry;
      const importsHandleProtocol = imports.some(
        ({ target, names }) =>
          target === "main/infra/electron/protocol.ts" && names.includes("handleProtocol"),
      );
      if (!importsHandleProtocol) {
        continue;
      }
      const service = file.match(/^main\/services\/([^/]+)\//)?.[1];
      visitNodes(parseResult.program, (node) => {
        if (
          node.type !== "CallExpression" ||
          node.callee.type !== "Identifier" ||
          node.callee.name !== "handleProtocol"
        ) {
          return;
        }
        if (!service) {
          violations.push({ file, detail: "handles a protocol outside a service" });
          return;
        }
        const [schemeArgument] = node.arguments;
        let scheme = null;
        if (schemeArgument?.type === "Literal" && typeof schemeArgument.value === "string") {
          scheme = schemeArgument.value;
        } else if (schemeArgument?.type === "Identifier") {
          scheme = constantString(filesByPath, entry, schemeArgument.name);
        }
        if (scheme === null) {
          violations.push({
            file,
            detail: "handles a protocol whose scheme is not a string constant",
          });
        } else if (!scheme.startsWith(`yuru-${service}-`)) {
          violations.push({ file, detail: `handles the scheme ${scheme}` });
        }
      });
    }
    return violations;
  },
  "generic-preload"(project) {
    const violations = [];
    for (const { file, parseResult } of project.files) {
      if (!isUnder(file, "preload")) {
        continue;
      }
      visitNodes(parseResult.program, (node) => {
        if (
          node.type === "CallExpression" &&
          node.callee.type === "MemberExpression" &&
          node.callee.object.type === "Identifier" &&
          node.callee.object.name === "ipcRenderer" &&
          node.arguments[0]?.type === "Literal"
        ) {
          violations.push({ file, detail: `passes "${node.arguments[0].value}" to ipcRenderer` });
        }
      });
    }
    return violations;
  },
  "renderer-ipc-entry"(project) {
    const violations = [];
    for (const { file, parseResult } of project.files) {
      if (!isUnder(file, "renderer") || file === "renderer/lib/ipc.ts") {
        continue;
      }
      let found = false;
      visitNodes(parseResult.program, (node) => {
        if (
          node.type === "MemberExpression" &&
          node.object.type === "Identifier" &&
          node.object.name === "window" &&
          !node.computed &&
          node.property.name === "yuru"
        ) {
          found = true;
        }
      });
      if (found) {
        violations.push({ file, detail: "touches window.yuru" });
      }
    }
    return violations;
  },
  "service-entry"(project) {
    const violations = [];
    for (const { file, imports } of project.files) {
      for (const { target, names } of imports) {
        if (!target || !isUnder(target, "main/services")) {
          continue;
        }
        const serviceDirectory = target.split("/").slice(0, 3).join("/");
        if (isUnder(file, serviceDirectory)) {
          continue;
        }
        if (target.slice(serviceDirectory.length + 1) !== "index.ts") {
          violations.push({ file, detail: `imports ${target}` });
          continue;
        }
        if (file === "main/index.ts") {
          continue;
        }
        for (const name of names.filter((importName) => /(Handlers|Channels)$/.test(importName))) {
          violations.push({ file, detail: `imports ${name} from ${target}` });
        }
      }
    }
    return violations;
  },
  "service-exports"(project) {
    return serviceIndexExports(project)
      .filter(
        ({ name, kind }) =>
          !(
            kind === "class" ||
            kind === "constant" ||
            (kind === "function" && /(Handlers|Channels)$/.test(name))
          ),
      )
      .map(({ file, name }) => ({
        file,
        detail: `exports ${name}, which is not a class or a constant`,
      }));
  },
  "service-class"(project) {
    return serviceIndexExports(project)
      .filter(
        ({ service, name, kind }) =>
          kind === "class" && name.toLowerCase() !== service.replaceAll("-", ""),
      )
      .map(({ file, name }) => ({
        file,
        detail: `exports ${name}, which is not the service class`,
      }));
  },
  "service-method-names"(project) {
    const classNamesByService = new Map();
    for (const { service, name, kind } of serviceIndexExports(project)) {
      if (kind === "class") {
        classNamesByService.set(service, [...(classNamesByService.get(service) ?? []), name]);
      }
    }
    const violations = [];
    for (const { file, parseResult } of project.files) {
      const service = file.match(/^main\/services\/([^/]+)\//)?.[1];
      const classNames = service ? classNamesByService.get(service) : undefined;
      if (!classNames) {
        continue;
      }
      for (const classNode of namedClasses(parseResult.program)) {
        if (!classNames.includes(classNode.id.name)) {
          continue;
        }
        for (const method of publicMethods(classNode)) {
          if (!/[A-Z]/.test(method.key.name)) {
            violations.push({
              file,
              detail: `names ${classNode.id.name}.${method.key.name} with a single word`,
            });
          }
        }
      }
    }
    return violations;
  },
  "service-construction"(project) {
    const serviceClasses = new Set(
      serviceIndexExports(project)
        .filter(({ kind }) => kind === "class")
        .map(({ name }) => name),
    );
    const violations = [];
    for (const { file, parseResult } of project.files) {
      if (file === "main/index.ts") {
        continue;
      }
      visitNodes(parseResult.program, (node) => {
        if (
          node.type === "NewExpression" &&
          node.callee.type === "Identifier" &&
          serviceClasses.has(node.callee.name)
        ) {
          violations.push({ file, detail: `creates ${node.callee.name}` });
        }
      });
    }
    return violations;
  },
  "service-dependencies"(project) {
    const classesByIndex = new Map();
    for (const { file, service, name, kind } of serviceIndexExports(project)) {
      if (kind === "class") {
        const entry = classesByIndex.get(file) ?? { service, names: new Set() };
        entry.names.add(name);
        classesByIndex.set(file, entry);
      }
    }
    const violations = [];
    for (const { file, imports } of project.files) {
      if (file === "main/index.ts") {
        continue;
      }
      const ownService = file.match(/^main\/services\/([^/]+)\//)?.[1];
      const isServiceMainFile =
        ownService !== undefined && file === `main/services/${ownService}/${ownService}.ts`;
      if (isServiceMainFile) {
        continue;
      }
      for (const { target, names } of imports) {
        const targetService = target ? classesByIndex.get(target) : undefined;
        if (!targetService || targetService.service === ownService) {
          continue;
        }
        for (const name of names) {
          if (name === "*" || targetService.names.has(name)) {
            violations.push({ file, detail: `imports ${name} from ${target}` });
          }
        }
      }
    }
    return violations;
  },
  "app-error-imports"(project) {
    const violations = [];
    for (const { file, imports } of project.files) {
      if (file === "main/index.ts" || file.startsWith("main/services/errors/")) {
        continue;
      }
      const ownService = file.match(/^main\/services\/([^/]+)\//)?.[1];
      if (ownService !== undefined && file === `main/services/${ownService}/${ownService}.ts`) {
        continue;
      }
      for (const { target, names } of imports) {
        if (!target?.startsWith("main/services/errors/")) {
          continue;
        }
        for (const name of names) {
          if (name === "AppError" || name === "*") {
            violations.push({ file, detail: `imports ${name} from ${target}` });
          }
        }
      }
    }
    return violations;
  },
  "entry-own-service"(project) {
    const violations = [];
    for (const { file, imports } of project.files) {
      const entry = /^(main\/services\/[^/]+)\/(handlers|channels)\.ts$/.exec(file);
      if (!entry) {
        continue;
      }
      const serviceDirectory = entry[1];
      for (const { specifier, target } of imports) {
        if (
          target &&
          (isUnder(target, serviceDirectory) ||
            isUnder(target, "shared") ||
            target === "main/infra/live.ts")
        ) {
          continue;
        }
        violations.push({ file, detail: `imports ${target ?? specifier}` });
      }
    }
    return violations;
  },
  "agent-encapsulation"(project) {
    const violations = [];
    // main/services/agents/<agent>/... の <agent>。直下のファイルなら null。
    const agentFolder = (file) => {
      const parts = file.split("/");
      return isUnder(file, "main/services/agents") && parts.length >= 5 ? parts[3] : null;
    };
    for (const { file, imports } of project.files) {
      const fromAgent = agentFolder(file);
      for (const { target } of imports) {
        const toAgent = target ? agentFolder(target) : null;
        if (fromAgent !== null && toAgent !== null && fromAgent !== toAgent) {
          violations.push({ file, detail: `imports ${target}` });
        }
      }
    }
    return violations;
  },
  "infra-isolation"(project) {
    const violations = [];
    for (const generic of ["main/infra", "renderer/lib"]) {
      const process = topDirectory(generic);
      for (const { file, imports } of project.files) {
        if (!isUnder(file, generic)) {
          continue;
        }
        for (const { target } of imports) {
          if (!target) {
            continue;
          }
          if (topDirectory(target) === process && !isUnder(target, generic)) {
            violations.push({ file, detail: `imports ${target}` });
            continue;
          }
          if (isUnder(target, "shared")) {
            const commonFile = target.match(/^shared\/([^/]+)\.ts$/)?.[1];
            if (!commonFile || !SHARED_COMMON_FILES.has(commonFile)) {
              violations.push({ file, detail: `imports ${target}` });
            }
          }
        }
      }
    }
    return violations;
  },
  "renderer-directories"(project) {
    const reported = new Set();
    const violations = [];
    const report = (file, detail) => {
      const key = `${file}\0${detail}`;
      if (!reported.has(key)) {
        reported.add(key);
        violations.push({ file, detail });
      }
    };
    for (const { file } of [...project.files, ...project.cssFiles]) {
      const parts = file.split("/");
      if (parts[0] !== "renderer" || parts.length < 3) {
        continue;
      }
      if (parts[1] !== "lib" && parts[1] !== "components") {
        report(`renderer/${parts[1]}`, "is not lib or components");
        continue;
      }
      if (parts[1] !== "components") {
        continue;
      }
      if (parts.length === 3) {
        report(file, "is placed directly under renderer/components");
        continue;
      }
      let hasInvalidDirectory = false;
      for (let index = 2; index < Math.min(parts.length - 1, 4); index++) {
        if (!/^[A-Z][A-Za-z0-9]*$/.test(parts[index])) {
          report(parts.slice(0, index + 1).join("/"), "is not a PascalCase component directory");
          hasInvalidDirectory = true;
        }
      }
      if (parts.length >= 6) {
        report(
          parts.slice(0, 5).join("/"),
          "is nested more than one level below a top-level component",
        );
        continue;
      }
      if (!hasInvalidDirectory && file.endsWith(".tsx")) {
        const componentName = parts[parts.length - 2];
        const fileBase = path.posix.basename(file, ".tsx");
        if (fileBase !== componentName) {
          report(file, `does not match its component directory ${componentName}`);
        }
      }
    }
    return violations;
  },
  "component-entry"(project) {
    const violations = [];
    for (const { file, imports } of project.files) {
      for (const { target } of imports) {
        if (!target || !isUnder(target, "renderer/components")) {
          continue;
        }
        const parts = target.split("/");
        if (parts.length < 4) {
          continue;
        }
        for (let depth = 3; depth < parts.length; depth++) {
          const componentDirectory = parts.slice(0, depth).join("/");
          if (isUnder(file, componentDirectory)) {
            continue;
          }
          if (target !== `${componentDirectory}/index.ts`) {
            violations.push({ file, detail: `imports ${target}` });
            break;
          }
        }
      }
    }
    return violations;
  },
  "component-exports"(project) {
    const violations = [];
    const filesByPath = new Map(project.files.map((entry) => [entry.file, entry]));
    const componentDirectories = new Set();
    for (const { file } of [...project.files, ...project.cssFiles]) {
      if (!isUnder(file, "renderer/components")) {
        continue;
      }
      const parts = file.split("/");
      for (let depth = 3; depth < parts.length; depth++) {
        componentDirectories.add(parts.slice(0, depth).join("/"));
      }
    }
    for (const directory of [...componentDirectories].sort()) {
      const componentName = directory.split("/").at(-1);
      const indexPath = `${directory}/index.ts`;
      const entryFile = filesByPath.get(indexPath);
      if (!entryFile) {
        violations.push({ file: directory, detail: "is missing index.ts" });
        continue;
      }
      let exportsOwnComponent = false;
      for (const declaration of entryFile.parseResult.module.staticExports) {
        for (const entry of declaration.entries) {
          if (entry.isType) {
            continue;
          }
          if (entry.exportName.kind !== "Name") {
            violations.push({
              file: indexPath,
              detail: `exports *, which is not the component ${componentName}`,
            });
            continue;
          }
          const name = entry.exportName.name;
          if (name === componentName) {
            exportsOwnComponent = true;
          } else {
            violations.push({
              file: indexPath,
              detail: `exports ${name}, which is not the component ${componentName}`,
            });
          }
        }
      }
      if (!exportsOwnComponent) {
        violations.push({
          file: indexPath,
          detail: `does not export the component ${componentName}`,
        });
      }
    }
    for (const { file, parseResult } of project.files) {
      if (!isUnder(file, "renderer/components") || !file.endsWith(".tsx")) {
        continue;
      }
      const componentName = path.posix.basename(file, ".tsx");
      for (const declaration of parseResult.module.staticExports) {
        for (const entry of declaration.entries) {
          if (entry.isType) {
            continue;
          }
          if (entry.exportName.kind !== "Name") {
            violations.push({
              file,
              detail: `exports *, which is not the component ${componentName}`,
            });
            continue;
          }
          const name = entry.exportName.name;
          if (name !== componentName) {
            violations.push({
              file,
              detail: `exports ${name}, which is not the component ${componentName}`,
            });
          }
        }
      }
    }
    return violations;
  },
  "hooks-in-lib"(project) {
    const violations = [];
    const isHookName = (name) => /^use[A-Z0-9]/.test(name);
    const declaredNames = (declaration) => {
      if (declaration?.type === "FunctionDeclaration" && declaration.id) {
        return [declaration.id.name];
      }
      if (declaration?.type === "VariableDeclaration") {
        return declaration.declarations.flatMap((declarator) =>
          declarator.id.type === "Identifier" ? [declarator.id.name] : [],
        );
      }
      return [];
    };
    for (const { file, parseResult } of project.files) {
      if (!isUnder(file, "renderer") || isUnder(file, "renderer/lib")) {
        continue;
      }
      const exported = [];
      for (const statement of parseResult.program.body) {
        if (statement.type === "ExportNamedDeclaration") {
          exported.push(...declaredNames(statement.declaration));
          if (!statement.source) {
            exported.push(...statement.specifiers.map((specifier) => specifier.local.name));
          }
        }
        if (statement.type === "ExportDefaultDeclaration") {
          exported.push(
            ...(statement.declaration.type === "Identifier"
              ? [statement.declaration.name]
              : declaredNames(statement.declaration)),
          );
        }
      }
      for (const name of exported.filter(isHookName)) {
        violations.push({ file, detail: `exports ${name}` });
      }
    }
    return violations;
  },
  "context-in-lib"(project) {
    const violations = [];
    for (const { file, parseResult } of project.files) {
      if (!isUnder(file, "renderer") || isUnder(file, "renderer/lib")) {
        continue;
      }
      const reactObjects = new Set();
      for (const declaration of parseResult.module.staticImports) {
        if (declaration.moduleRequest.value !== "react") {
          continue;
        }
        for (const entry of declaration.entries) {
          if (entry.importName.kind === "Name" && entry.importName.name === "createContext") {
            violations.push({ file, detail: "imports createContext" });
          }
          if (entry.importName.kind !== "Name") {
            reactObjects.add(entry.localName.value);
          }
        }
      }
      visitNodes(parseResult.program, (node) => {
        if (
          node.type === "MemberExpression" &&
          !node.computed &&
          node.object.type === "Identifier" &&
          reactObjects.has(node.object.name) &&
          node.property.name === "createContext"
        ) {
          violations.push({ file, detail: `uses ${node.object.name}.createContext` });
        }
      });
    }
    return violations;
  },
  "live-subscription-entry"(project) {
    const violations = [];
    for (const { file, imports, parseResult } of project.files) {
      if (!isUnder(file, "renderer")) {
        continue;
      }
      if (file !== "renderer/lib/useLive.ts") {
        for (const { target, names } of imports) {
          if (target !== "renderer/lib/ipc.ts") {
            continue;
          }
          if (names.includes("watch")) {
            violations.push({ file, detail: "imports watch from renderer/lib/ipc.ts" });
          }
          if (names.includes("*")) {
            violations.push({ file, detail: "imports * from renderer/lib/ipc.ts" });
          }
        }
      }
      if (file !== "renderer/lib/ipc.ts") {
        visitNodes(parseResult.program, (node) => {
          if (
            node.type === "CallExpression" &&
            node.arguments.length > 0 &&
            node.arguments[0].type === "Literal" &&
            typeof node.arguments[0].value === "string" &&
            node.arguments[0].value.startsWith("live:")
          ) {
            violations.push({
              file,
              detail: `uses "${node.arguments[0].value}" outside renderer/lib/ipc.ts`,
            });
          }
        });
      }
    }
    return violations;
  },
  "hooks-stable-return"(project) {
    const violations = [];
    const isHookName = (name) => /^use[A-Z0-9]/.test(name);
    const isUnstableExpression = (node, unstableLocals) => {
      if (!node) {
        return false;
      }
      switch (node.type) {
        case "ParenthesizedExpression":
        case "TSAsExpression":
        case "TSSatisfiesExpression":
        case "TSNonNullExpression":
        case "TSTypeAssertion":
          return isUnstableExpression(node.expression, unstableLocals);
        case "ConditionalExpression":
          return (
            isUnstableExpression(node.consequent, unstableLocals) ||
            isUnstableExpression(node.alternate, unstableLocals)
          );
        case "LogicalExpression":
          return (
            isUnstableExpression(node.left, unstableLocals) ||
            isUnstableExpression(node.right, unstableLocals)
          );
        case "ObjectExpression":
        case "ArrayExpression":
        case "ArrowFunctionExpression":
        case "FunctionExpression":
        case "NewExpression":
          return true;
        case "Identifier":
          return unstableLocals.has(node.name);
        default:
          return false;
      }
    };
    const hookReturnsUnstable = (fnNode) => {
      const unstableLocals = new Set();
      const returnExpressions = [];
      if (fnNode.body.type !== "BlockStatement") {
        return isUnstableExpression(fnNode.body, unstableLocals);
      }
      const walk = (node) => {
        if (!isNode(node)) {
          return;
        }
        if (node.type === "FunctionDeclaration") {
          if (node.id?.name) {
            unstableLocals.add(node.id.name);
          }
          return;
        }
        if (
          node.type === "ArrowFunctionExpression" ||
          node.type === "FunctionExpression" ||
          node.type === "ClassDeclaration" ||
          node.type === "ClassExpression"
        ) {
          return;
        }
        if (
          node.type === "VariableDeclarator" &&
          node.id.type === "Identifier" &&
          isUnstableExpression(node.init, unstableLocals)
        ) {
          unstableLocals.add(node.id.name);
        }
        if (
          node.type === "AssignmentExpression" &&
          node.left.type === "Identifier" &&
          isUnstableExpression(node.right, unstableLocals)
        ) {
          unstableLocals.add(node.left.name);
        }
        if (node.type === "ReturnStatement") {
          if (node.argument) {
            returnExpressions.push(node.argument);
          }
          return;
        }
        for (const value of Object.values(node)) {
          if (Array.isArray(value)) {
            for (const item of value) {
              walk(item);
            }
          } else {
            walk(value);
          }
        }
      };
      for (const statement of fnNode.body.body) {
        walk(statement);
      }
      return returnExpressions.some((expr) => isUnstableExpression(expr, unstableLocals));
    };
    for (const { file, parseResult } of project.files) {
      if (!isUnder(file, "renderer")) {
        continue;
      }
      const hooks = [];
      visitNodes(parseResult.program, (node) => {
        if (node.type === "FunctionDeclaration" && node.id && isHookName(node.id.name)) {
          hooks.push({ name: node.id.name, fnNode: node });
        }
        if (
          node.type === "VariableDeclarator" &&
          node.id.type === "Identifier" &&
          isHookName(node.id.name) &&
          (node.init?.type === "ArrowFunctionExpression" ||
            node.init?.type === "FunctionExpression")
        ) {
          hooks.push({ name: node.id.name, fnNode: node.init });
        }
      });
      for (const { name, fnNode } of hooks) {
        if (hookReturnsUnstable(fnNode)) {
          violations.push({
            file,
            detail: `${name} returns a new reference on every render`,
          });
        }
      }
    }
    return violations;
  },
  "no-default-export"(project) {
    return project.files
      .filter(({ parseResult }) =>
        parseResult.module.staticExports.some((declaration) =>
          declaration.entries.some((entry) => entry.exportName.kind === "Default"),
        ),
      )
      .map(({ file }) => ({ file, detail: "has a default export" }));
  },
  "no-lazy"(project) {
    const violations = [];
    for (const { file, parseResult } of project.files) {
      // react を default や名前空間で取り込んだときの、ローカルの名前 (React.lazy の React)。
      const reactObjects = new Set();
      for (const declaration of parseResult.module.staticImports) {
        if (declaration.moduleRequest.value !== "react") {
          continue;
        }
        for (const entry of declaration.entries) {
          if (entry.importName.kind === "Name" && entry.importName.name === "lazy") {
            violations.push({ file, detail: "imports lazy" });
          }
          if (entry.importName.kind !== "Name") {
            reactObjects.add(entry.localName.value);
          }
        }
      }
      visitNodes(parseResult.program, (node) => {
        if (
          node.type === "MemberExpression" &&
          !node.computed &&
          node.object.type === "Identifier" &&
          reactObjects.has(node.object.name) &&
          node.property.name === "lazy"
        ) {
          violations.push({ file, detail: `uses ${node.object.name}.lazy` });
        }
      });
    }
    return violations;
  },
  "runtime-modules"(project) {
    const violations = [];
    for (const { file, imports } of project.files) {
      for (const { specifier } of imports) {
        const name = bareModuleName(specifier);
        const electronAllowed =
          file === "main/index.ts" ||
          ["main/infra/electron", "preload"].some((directory) => isUnder(file, directory));
        if (name === "electron" && !electronAllowed) {
          violations.push({ file, detail: "imports electron" });
        }
        if (name === "child_process" && file !== "main/infra/exec.ts") {
          violations.push({ file, detail: "imports child_process" });
        }
        if (name === "node-pty" && file !== "main/infra/terminal/pty-terminal.ts") {
          violations.push({ file, detail: "imports node-pty" });
        }
        if (name === "@vscode/ripgrep" && file !== "main/infra/ripgrep.ts") {
          violations.push({ file, detail: "imports @vscode/ripgrep" });
        }
      }
    }
    return violations;
  },
  "library-boundaries"(project) {
    const violations = [];
    const allowedDirectories = (pkg) => {
      for (const boundary of LIBRARY_BOUNDARIES) {
        if (
          boundary.packages.includes(pkg) ||
          boundary.scopes?.some((scope) => pkg.startsWith(scope))
        ) {
          return boundary.directories;
        }
      }
      return null;
    };
    for (const { file, imports } of project.files) {
      const reported = new Set();
      for (const { specifier, target } of imports) {
        if (target !== null || isBuiltin(specifier)) {
          continue;
        }
        const pkg = packageName(specifier);
        if (
          !pkg ||
          reported.has(pkg) ||
          CORE_EXTERNAL_PACKAGES.has(pkg) ||
          RUNTIME_EXTERNAL_PACKAGES.has(pkg)
        ) {
          continue;
        }
        const directories = allowedDirectories(pkg);
        if (!directories) {
          reported.add(pkg);
          violations.push({ file, detail: `imports unregistered package ${pkg}` });
        } else if (!directories.some((directory) => isUnder(file, directory))) {
          reported.add(pkg);
          violations.push({ file, detail: `imports ${pkg} outside ${directories.join(", ")}` });
        }
      }
    }
    return violations;
  },
  "agent-name-branching"(project) {
    const violations = [];
    const agentNames = new Set(
      project.files
        .map(({ file }) => file.match(/^main\/services\/agents\/([^/]+)\//)?.[1])
        .filter((name) => name !== undefined),
    );
    for (const { file, parseResult } of project.files) {
      if (isUnder(file, "main/services/agents")) {
        continue;
      }
      const names = new Set();
      visitNodes(parseResult.program, (node) => {
        const comparedLiterals =
          node.type === "BinaryExpression" && ["===", "!==", "==", "!="].includes(node.operator)
            ? [node.left, node.right]
            : node.type === "SwitchCase" && node.test
              ? [node.test]
              : [];
        for (const literal of comparedLiterals) {
          if (literal.type === "Literal" && agentNames.has(literal.value)) {
            names.add(literal.value);
          }
        }
      });
      for (const name of names) {
        violations.push({ file, detail: `branches on "${name}"` });
      }
    }
    return violations;
  },
  "service-cycles"(project) {
    const services = serviceNames(project);
    const serviceOf = (file) => {
      const service =
        file.match(/^main\/services\/([^/]+)\//)?.[1] ??
        file.match(/^shared\/(?:web\/)?([^/]+)\.ts$/)?.[1];
      return service && services.has(service) ? service : null;
    };
    const dependencies = new Map([...services].map((service) => [service, new Set()]));
    const edges = [];
    for (const { file, imports } of project.files) {
      const from = serviceOf(file);
      if (!from) {
        continue;
      }
      for (const { target } of imports) {
        const to = target ? serviceOf(target) : null;
        if (to && to !== from) {
          dependencies.get(from).add(to);
          edges.push({ file, target, from, to });
        }
      }
    }
    const reaches = (start, goal) => {
      const seen = new Set();
      const stack = [start];
      while (stack.length > 0) {
        const current = stack.pop();
        if (current === goal) {
          return true;
        }
        if (!seen.has(current)) {
          seen.add(current);
          stack.push(...dependencies.get(current));
        }
      }
      return false;
    };
    return edges
      .filter(({ from, to }) => reaches(to, from))
      .map(({ file, target, from, to }) => ({
        file,
        detail: `imports ${target}, but ${to} depends on ${from}`,
      }));
  },
  "class-files"(project) {
    const violations = [];
    const classFiles = new Map();
    for (const { file, parseResult } of project.files) {
      visitNodes(parseResult.program, (node) => {
        if (node.type === "ClassDeclaration" && node.id) {
          classFiles.set(node.id.name, [...(classFiles.get(node.id.name) ?? []), file]);
        }
      });
    }
    const isNamedAfter = (file, name) =>
      path.posix.basename(file, ".ts").replaceAll("-", "") === name.toLowerCase();
    for (const { file, parseResult, imports } of project.files) {
      if (isUnder(file, "main/services")) {
        continue;
      }
      const serviceByName = new Map();
      for (const { target, names } of imports) {
        const service = target?.match(/^main\/services\/([^/]+)\/index\.ts$/)?.[1];
        for (const name of service ? names : []) {
          serviceByName.set(name, service);
        }
      }
      visitNodes(parseResult.program, (node) => {
        const name =
          node.type === "NewExpression" && node.callee.type === "Identifier"
            ? node.callee.name
            : null;
        const service = name ? serviceByName.get(name) : undefined;
        if (!service) {
          return;
        }
        const declaredIn = (classFiles.get(name) ?? []).filter((classFile) =>
          isUnder(classFile, `main/services/${service}`),
        );
        if (!declaredIn.some((classFile) => isNamedAfter(classFile, name))) {
          violations.push({ file, detail: `creates ${name} declared outside its own file` });
        }
      });
    }
    return violations;
  },
  "function-names"(project) {
    const violations = [];
    const isFunction = (node) =>
      node?.type === "FunctionExpression" || node?.type === "ArrowFunctionExpression";
    for (const { file, parseResult } of project.files) {
      visitNodes(parseResult.program, (node) => {
        if (node.type === "MethodDefinition" && node.override) {
          return;
        }
        const key =
          node.type === "FunctionDeclaration"
            ? node.id
            : node.type === "MethodDefinition" || node.type === "TSMethodSignature"
              ? node.key
              : node.type === "VariableDeclarator" && isFunction(node.init)
                ? node.id
                : (node.type === "Property" && (node.method || isFunction(node.value))) ||
                    (node.type === "PropertyDefinition" && isFunction(node.value)) ||
                    (node.type === "TSPropertySignature" &&
                      node.typeAnnotation?.typeAnnotation.type === "TSFunctionType")
                  ? node.key
                  : null;
        if (
          key?.type === "Identifier" &&
          (/[a-z0-9](Of|For)$/.test(key.name) || /^(to|from)[A-Z]/.test(key.name))
        ) {
          violations.push({ file, detail: `names ${key.name}` });
        }
      });
    }
    return violations;
  },
  "instance-names"(project) {
    const classNames = new Set();
    for (const { parseResult } of project.files) {
      visitNodes(parseResult.program, (node) => {
        if ((node.type === "ClassDeclaration" || node.type === "ClassExpression") && node.id) {
          classNames.add(node.id.name);
        }
      });
    }
    const newedClass = (expression) =>
      expression?.type === "NewExpression" &&
      expression.callee.type === "Identifier" &&
      classNames.has(expression.callee.name)
        ? expression.callee.name
        : null;
    const annotatedClass = (annotation) => {
      let type = annotation?.typeAnnotation;
      if (type?.type === "TSUnionType") {
        const present = type.types.filter(
          (member) => member.type !== "TSNullKeyword" && member.type !== "TSUndefinedKeyword",
        );
        type = present.length === 1 ? present[0] : null;
      }
      return type?.type === "TSTypeReference" &&
        type.typeName.type === "Identifier" &&
        classNames.has(type.typeName.name)
        ? type.typeName.name
        : null;
    };
    const violations = [];
    for (const { file, parseResult } of project.files) {
      const check = (key, className) => {
        if (key?.type !== "Identifier" || !className) {
          return;
        }
        const name = key.name;
        const expected = `${className[0].toLowerCase()}${className.slice(1)}`;
        if (name !== expected && !name.endsWith(className)) {
          violations.push({ file, detail: `names ${className} ${name}` });
        }
      };
      visitNodes(parseResult.program, (node) => {
        if (node.type === "VariableDeclarator") {
          check(node.id, newedClass(node.init) ?? annotatedClass(node.id.typeAnnotation));
        }
        if (node.type === "PropertyDefinition" && !node.computed) {
          check(node.key, newedClass(node.value) ?? annotatedClass(node.typeAnnotation));
        }
        if (node.type === "TSPropertySignature" && !node.computed) {
          check(node.key, annotatedClass(node.typeAnnotation));
        }
        if (
          node.type === "AssignmentExpression" &&
          node.left.type === "MemberExpression" &&
          node.left.object.type === "ThisExpression" &&
          !node.left.computed
        ) {
          check(node.left.property, newedClass(node.right));
        }
        if (Array.isArray(node.params)) {
          for (const param of node.params) {
            const target = param.type === "TSParameterProperty" ? param.parameter : param;
            const binding = target.type === "AssignmentPattern" ? target.left : target;
            check(binding, annotatedClass(binding.typeAnnotation));
          }
        }
      });
    }
    return violations;
  },
  "no-unused-exports"(project) {
    const usedNames = new Map();
    for (const { imports } of project.files) {
      for (const { target, names } of imports) {
        if (target) {
          usedNames.set(target, new Set([...(usedNames.get(target) ?? []), ...names]));
        }
      }
    }
    const violations = [];
    for (const { file, parseResult } of project.files) {
      const used = usedNames.get(file) ?? new Set();
      if (used.has("*")) {
        continue;
      }
      for (const declaration of parseResult.module.staticExports) {
        for (const entry of declaration.entries) {
          const name =
            entry.exportName.kind === "Name"
              ? entry.exportName.name
              : entry.exportName.kind === "Default"
                ? "default"
                : null;
          if (name && !used.has(name)) {
            violations.push({ file, detail: `exports ${name} that nothing imports` });
          }
        }
      }
    }
    return violations;
  },
  "no-unused-public-methods"(project) {
    const accessesByFile = project.files.map(({ file, parseResult }) => ({
      file,
      accesses: memberAccesses(parseResult.program),
    }));
    const violations = [];
    for (const { file, parseResult } of project.files) {
      for (const classNode of namedClasses(parseResult.program)) {
        const className = classNode.id.name;
        const isOutside = (accessFile, start) =>
          accessFile !== file || start < classNode.start || start >= classNode.end;
        for (const method of publicMethods(classNode)) {
          const name = method.key.name;
          const used = accessesByFile.some(({ file: accessFile, accesses }) =>
            accesses.some(
              (access) =>
                access.name === name &&
                isReceiverOf(access.receiver, className) &&
                isOutside(accessFile, access.start),
            ),
          );
          if (!used) {
            violations.push({
              file,
              detail: `makes ${className}.${name} public, but nothing outside the class uses it`,
            });
          }
        }
      }
    }
    return violations;
  },
  "no-getters"(project) {
    const violations = [];
    for (const { file, parseResult } of project.files) {
      visitNodes(parseResult.program, (node) => {
        if ((node.type === "MethodDefinition" || node.type === "Property") && node.kind === "get") {
          const name = node.key.type === "Identifier" ? node.key.name : "(computed)";
          violations.push({ file, detail: `defines getter ${name}` });
        }
      });
    }
    return violations;
  },
  "no-public-fields"(project) {
    const violations = [];
    const reactBaseClasses = new Set(["Component", "PureComponent"]);
    for (const { file, parseResult } of project.files) {
      visitNodes(parseResult.program, (node) => {
        if (node.type !== "ClassDeclaration" && node.type !== "ClassExpression") {
          return;
        }
        const superClass = node.superClass;
        const superName =
          superClass?.type === "Identifier"
            ? superClass.name
            : superClass?.type === "MemberExpression"
              ? superClass.property.name
              : null;
        if (reactBaseClasses.has(superName)) {
          return;
        }
        const className = node.id?.name ?? "(anonymous)";
        for (const member of node.body.body) {
          const fields =
            member.type === "PropertyDefinition" || member.type === "AccessorProperty"
              ? [{ accessibility: member.accessibility, key: member.key }]
              : member.type === "MethodDefinition" && member.kind === "constructor"
                ? member.value.params
                    .filter((param) => param.type === "TSParameterProperty")
                    .map((param) => ({
                      accessibility: param.accessibility,
                      key:
                        param.parameter.type === "AssignmentPattern"
                          ? param.parameter.left
                          : param.parameter,
                    }))
                : [];
          for (const { accessibility, key } of fields) {
            if (accessibility === "private" || key.type === "PrivateIdentifier") {
              continue;
            }
            const name = key.type === "Identifier" ? key.name : "(computed)";
            violations.push({ file, detail: `makes ${className}.${name} a public field` });
          }
        }
      });
    }
    return violations;
  },
  "no-comments"(project) {
    const violations = [];
    for (const { file, text, parseResult } of project.files) {
      for (const comment of parseResult.comments) {
        violations.push({
          file,
          detail: `contains comment at line ${lineNumberAt(text, comment.start)}`,
        });
      }
    }
    for (const { file, text } of project.cssFiles) {
      for (const line of listCssCommentLines(text)) {
        violations.push({ file, detail: `contains comment at line ${line}` });
      }
    }
    return violations;
  },
  "no-japanese"(project) {
    const japaneseCharacter = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;
    const violations = [];
    for (const { file, text } of [...project.files, ...project.cssFiles]) {
      const lines = text.split("\n");
      for (let index = 0; index < lines.length; index++) {
        if (japaneseCharacter.test(lines[index])) {
          violations.push({ file, detail: `contains Japanese text at line ${index + 1}` });
        }
      }
    }
    return violations;
  },
  "no-cross-file-data-attribute"(project) {
    const filesByAttribute = new Map();
    const add = (attribute, file) => {
      const files = filesByAttribute.get(attribute) ?? new Set();
      files.add(file);
      filesByAttribute.set(attribute, files);
    };
    for (const { file, parseResult } of project.files) {
      visitNodes(parseResult.program, (node) => {
        if (
          node.type === "JSXAttribute" &&
          node.name?.type === "JSXIdentifier" &&
          /^data-[a-z][a-z0-9-]*$/.test(node.name.name)
        ) {
          add(node.name.name, file);
          return;
        }
        if (node.type === "Literal" && typeof node.value === "string") {
          for (const match of node.value.matchAll(/\bdata-[a-z][a-z0-9-]*\b/g)) {
            add(match[0], file);
          }
          return;
        }
        if (node.type === "TemplateElement" && typeof node.value?.raw === "string") {
          for (const match of node.value.raw.matchAll(/\bdata-[a-z][a-z0-9-]*\b/g)) {
            add(match[0], file);
          }
          return;
        }
        if (
          node.type === "MemberExpression" &&
          !node.computed &&
          node.property?.type === "Identifier" &&
          node.object?.type === "MemberExpression" &&
          !node.object.computed &&
          node.object.property?.type === "Identifier" &&
          node.object.property.name === "dataset"
        ) {
          const kebab = node.property.name.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
          add(`data-${kebab}`, file);
        }
      });
    }
    const violations = [];
    for (const [attribute, files] of filesByAttribute) {
      if (files.size < 2) {
        continue;
      }
      for (const file of files) {
        violations.push({ file, detail: `uses ${attribute} shared across files` });
      }
    }
    return violations;
  },
  "css-layers"(project) {
    const violations = [];
    const rendererCss = project.cssFiles.filter(({ file }) => isUnder(file, "renderer"));
    for (const { file, nodes } of rendererCss) {
      const expected = expectedCssLayer(file);
      const isBase = file === "renderer/base.css";
      if (isBase) {
        const first = nodes[0];
        const normalized = first?.prelude.replace(/\s+/g, " ");
        if (first?.kind !== "statement" || normalized !== CSS_LAYER_ORDER) {
          violations.push({
            file,
            detail: `must start with "${CSS_LAYER_ORDER};"`,
          });
        }
      }
      nodes.forEach((node, index) => {
        const normalized = node.prelude.replace(/\s+/g, " ");
        if (node.kind === "statement") {
          if (isBase && index === 0 && normalized === CSS_LAYER_ORDER) {
            return;
          }
          violations.push({ file, detail: `has top-level statement "${normalized}"` });
          return;
        }
        const layerMatch = /^@layer\s+([a-zA-Z_-][a-zA-Z0-9_-]*)$/.exec(normalized);
        if (!layerMatch) {
          violations.push({ file, detail: `has unlayered block "${normalized}"` });
        } else if (layerMatch[1] !== expected) {
          violations.push({
            file,
            detail: `uses @layer ${layerMatch[1]}, expected @layer ${expected}`,
          });
        }
      });
    }
    const hasBaseCss = rendererCss.some(({ file }) => file === "renderer/base.css");
    const entry = project.files.find(({ file }) => file === "renderer/index.tsx");
    if (hasBaseCss && entry) {
      const firstImport = entry.parseResult.module.staticImports[0]?.moduleRequest.value;
      if (firstImport !== "./base.css") {
        violations.push({
          file: entry.file,
          detail: 'must import "./base.css" first',
        });
      }
    }
    return violations;
  },
  "css-scoped-selectors"(project) {
    const violations = [];
    // ::highlight(name) ごとの定義元 CSS ファイル。
    const highlightFiles = new Map();

    for (const { file, nodes } of project.cssFiles) {
      if (!isCssModule(file)) {
        continue;
      }
      for (const node of nodes) {
        if (node.kind !== "block" || !/^@layer\s+/.test(node.prelude)) {
          continue;
        }
        for (const child of parseCssNodes(node.body)) {
          if (child.kind !== "block") {
            violations.push({
              file,
              detail: `has top-level statement "${child.prelude}" inside @layer`,
            });
            continue;
          }
          if (/^@keyframes\b/i.test(child.prelude)) {
            continue;
          }
          if (child.prelude.startsWith("@")) {
            violations.push({
              file,
              detail: `uses top-level ${child.prelude.split(/\s+/)[0]} outside a root class`,
            });
            continue;
          }
          for (const selector of splitSelectorList(child.prelude)) {
            const highlightMatch = CSS_HIGHLIGHT_PSEUDO.exec(selector);
            if (highlightMatch) {
              const name = highlightMatch[1];
              highlightFiles.set(name, [...(highlightFiles.get(name) ?? []), file]);
              continue;
            }
            if (!CSS_SINGLE_CLASS.test(selector)) {
              violations.push({
                file,
                detail: `uses non-class top-level selector "${selector}"`,
              });
            }
          }
        }
      }
    }

    for (const [name, files] of highlightFiles) {
      const unique = [...new Set(files)];
      if (unique.length > 1) {
        for (const file of unique) {
          violations.push({ file, detail: `defines duplicate ::highlight(${name})` });
        }
      }
    }

    return violations;
  },
  "css-modules"(project) {
    const violations = [];
    const localClassesByModule = new Map();
    for (const { file, text } of project.cssFiles) {
      if (!isUnder(file, "renderer")) {
        continue;
      }
      if (file === "renderer/base.css") {
        continue;
      }
      if (!isCssModule(file)) {
        violations.push({ file, detail: "is not a CSS Module (*.module.css)" });
        continue;
      }
      localClassesByModule.set(file, collectLocalClasses(text));
    }

    // module ごとの、styles.name として使われた名前。
    const usedClassesByModule = new Map();
    for (const { file, parseResult } of project.files) {
      if (!isUnder(file, "renderer")) {
        continue;
      }
      const bindings = new Map();
      for (const declaration of parseResult.module.staticImports) {
        const target = resolveRelativeCssImport(file, declaration.moduleRequest.value);
        if (!target || !isCssModule(target)) {
          continue;
        }
        const defaultEntry = declaration.entries.find(
          (entry) => entry.importName.kind === "Default",
        );
        if (!defaultEntry) {
          violations.push({ file, detail: `imports ${target} without a default import` });
          continue;
        }
        bindings.set(defaultEntry.localName.value, target);
      }

      const handledIdentifiers = new Set();
      visitNodes(parseResult.program, (node) => {
        if (node.type === "ImportDeclaration") {
          for (const specifier of node.specifiers ?? []) {
            handledIdentifiers.add(specifier.local);
          }
          return;
        }
        if (
          node.type === "MemberExpression" &&
          node.object?.type === "Identifier" &&
          bindings.has(node.object.name)
        ) {
          handledIdentifiers.add(node.object);
          const target = bindings.get(node.object.name);
          if (node.computed || node.property?.type !== "Identifier") {
            violations.push({ file, detail: `reads ${node.object.name}[...] of ${target}` });
            return;
          }
          const name = node.property.name;
          const used = usedClassesByModule.get(target) ?? new Set();
          used.add(name);
          usedClassesByModule.set(target, used);
          if (!(localClassesByModule.get(target) ?? new Set()).has(name)) {
            violations.push({ file, detail: `uses .${name} not defined in ${target}` });
          }
          return;
        }
        if (
          node.type === "Identifier" &&
          bindings.has(node.name) &&
          !handledIdentifiers.has(node)
        ) {
          violations.push({ file, detail: `passes ${node.name} of ${bindings.get(node.name)}` });
        }
      });

      for (const literal of collectPlainClassStrings(parseResult)) {
        violations.push({ file, detail: `writes class "${literal}" as a string` });
      }
    }

    for (const [file, classes] of localClassesByModule) {
      const used = usedClassesByModule.get(file) ?? new Set();
      for (const name of classes) {
        if (!used.has(name)) {
          violations.push({ file, detail: `defines .${name} that is never used` });
        }
      }
    }

    return violations;
  },
  "css-root-class"(project) {
    const violations = [];
    for (const { file, parseResult } of project.files) {
      if (!isUnder(file, "renderer")) {
        continue;
      }
      const bindings = new Set();
      for (const declaration of parseResult.module.staticImports) {
        const target = resolveRelativeCssImport(file, declaration.moduleRequest.value);
        if (!target || !isCssModule(target)) {
          continue;
        }
        for (const entry of declaration.entries) {
          if (entry.importName.kind === "Default") {
            bindings.add(entry.localName.value);
          }
        }
      }
      if (bindings.size === 0) {
        continue;
      }
      for (const { name, roots, constants } of collectComponentRoots(parseResult.program)) {
        const expected = name[0].toLowerCase() + name.slice(1);
        for (const root of roots) {
          const classAttribute = root.openingElement.attributes.find(
            (attribute) =>
              attribute.type === "JSXAttribute" && attribute.name?.name === "className",
          );
          if (!classAttribute?.value) {
            continue;
          }
          const moduleClasses = [];
          const visitedConstants = new Set();
          const collect = (node) => {
            if (
              node.type === "Identifier" &&
              constants.has(node.name) &&
              !visitedConstants.has(node.name)
            ) {
              visitedConstants.add(node.name);
              visitNodes(constants.get(node.name), collect);
              return;
            }
            if (
              node.type === "MemberExpression" &&
              !node.computed &&
              node.object?.type === "Identifier" &&
              bindings.has(node.object.name) &&
              node.property?.type === "Identifier"
            ) {
              moduleClasses.push(node.property.name);
            }
          };
          visitNodes(classAttribute.value, collect);
          if (moduleClasses.length > 0 && !moduleClasses.includes(expected)) {
            const actual = moduleClasses.map((className) => `.${className}`).join(", ");
            violations.push({
              file,
              detail: `${name} gives its root ${actual} without .${expected}`,
            });
          }
        }
      }
    }
    return violations;
  },
  "css-colocation"(project) {
    const violations = [];
    const rendererCssSet = new Set(
      project.cssFiles.filter(({ file }) => isUnder(file, "renderer")).map(({ file }) => file),
    );
    const importedCss = new Set();

    for (const { file, imports } of project.files) {
      if (!isUnder(file, "renderer")) {
        continue;
      }
      for (const { specifier } of imports) {
        const targetCss = resolveRelativeCssImport(file, specifier);
        if (!targetCss) {
          continue;
        }
        importedCss.add(targetCss);
        if (path.posix.dirname(file) !== path.posix.dirname(targetCss)) {
          violations.push({
            file,
            detail: `imports ${targetCss} from another directory`,
          });
          continue;
        }
        if (isCssModule(targetCss)) {
          const sourceBase = path.posix.basename(file, path.posix.extname(file));
          const cssBase = path.posix.basename(targetCss, ".module.css");
          if (sourceBase !== cssBase) {
            violations.push({
              file,
              detail: `imports ${targetCss} without a matching file name`,
            });
          }
        }
      }
    }

    for (const cssFile of rendererCssSet) {
      if (!importedCss.has(cssFile)) {
        violations.push({ file: cssFile, detail: "is not imported by any file" });
      }
    }

    return violations;
  },
};
