// 構造の決まりの表。ここが決まりの正で、lint はこの表を検査する。
// 各決まりは、違反を { file, detail } の配列で返す。file は検査するディレクトリからの相対パス。

import fs from "node:fs";
import { isBuiltin } from "node:module";
import path from "node:path";
import {
  dynamicImports,
  listSourceFiles,
  moduleSpecifiers,
  parseSourceFile,
  resolveRelativeModule,
} from "./source-files.mjs";
import {
  collectLocalClasses,
  listCssCommentLines,
  listCssFiles,
  parseCssNodes,
  splitSelectorList,
} from "./css-files.mjs";
import { isReceiverOf, memberAccesses, namedClasses, publicMethods } from "./class-members.mjs";

const PROCESS_DIRECTORIES = new Set(["main", "renderer", "preload", "mobile"]);

// shared のうち、どの service のものでもないファイル。
const SHARED_COMMON_FILES = new Set(["ipc", "result", "arg-names"]);

function isNode(value) {
  return value !== null && typeof value === "object" && typeof value.type === "string";
}

function visitNodes(node, visitor) {
  visitor(node);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        if (isNode(item)) {
          visitNodes(item, visitor);
        }
      }
    } else if (isNode(value)) {
      visitNodes(value, visitor);
    }
  }
}

function lineNumberAt(text, offset) {
  let line = 1;
  for (let index = 0; index < offset && index < text.length; index++) {
    if (text[index] === "\n") {
      line++;
    }
  }
  return line;
}

function toPosix(relativePath) {
  return relativePath.split(path.sep).join("/");
}

function isUnder(file, directory) {
  return file.startsWith(`${directory}/`);
}

function topDirectory(file) {
  return file.split("/")[0];
}

// import と export ... from、動的 import の指定子を、取り込む名前とともに集める。名前を指定
// しない取り込み (名前空間・default・export *・動的 import) は "*" と数える。
function collectImports(parseResult) {
  const namesBySpecifier = new Map();
  const add = (specifier, importName) => {
    const names = namesBySpecifier.get(specifier) ?? new Set();
    names.add(importName?.kind === "Name" ? importName.name : "*");
    namesBySpecifier.set(specifier, names);
  };
  for (const declaration of parseResult.module.staticImports) {
    if (declaration.entries.length === 0) {
      add(declaration.moduleRequest.value, null);
    }
    for (const entry of declaration.entries) {
      add(declaration.moduleRequest.value, entry.importName);
    }
  }
  for (const declaration of parseResult.module.staticExports) {
    for (const entry of declaration.entries) {
      if (entry.moduleRequest) {
        add(entry.moduleRequest.value, entry.importName);
      }
    }
  }
  for (const { specifier, names } of dynamicImports(parseResult)) {
    for (const name of names) {
      add(specifier, name === "*" ? null : { kind: "Name", name });
    }
  }
  return [...namesBySpecifier].map(([specifier, names]) => ({ specifier, names: [...names] }));
}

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

export function loadProject(rootDirectory) {
  const root = path.resolve(rootDirectory);
  const absoluteFiles = listSourceFiles(root);
  const sourceFiles = new Set(absoluteFiles);
  const files = absoluteFiles.map((absolutePath) => {
    const text = fs.readFileSync(absolutePath, "utf8");
    const parseResult = parseSourceFile(absolutePath, text);
    const imports = collectImports(parseResult).map(({ specifier, names }) => {
      const target = resolveRelativeModule(absolutePath, specifier, sourceFiles);
      return {
        specifier,
        names,
        target: target ? toPosix(path.relative(root, target)) : null,
      };
    });
    return { file: toPosix(path.relative(root, absolutePath)), text, parseResult, imports };
  });
  const cssFiles = listCssFiles(root).map((absolutePath) => {
    const text = fs.readFileSync(absolutePath, "utf8");
    return {
      file: toPosix(path.relative(root, absolutePath)),
      text,
      nodes: parseCssNodes(text),
    };
  });
  return { root, files, cssFiles };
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

function siblingDirectoryDependency(fromFile, toFile) {
  const fromDir = path.posix.dirname(fromFile);
  const toDir = path.posix.dirname(toFile);
  const fromDirectories = fromDir === "." ? [] : fromDir.split("/");
  const toDirectories = toDir === "." ? [] : toDir.split("/");
  let commonLength = 0;

  while (
    commonLength < fromDirectories.length &&
    commonLength < toDirectories.length &&
    fromDirectories[commonLength] === toDirectories[commonLength]
  ) {
    commonLength++;
  }

  if (commonLength === fromDirectories.length || commonLength === toDirectories.length) {
    return null;
  }

  return {
    parentDirectory: fromDirectories.slice(0, commonLength).join("/"),
    fromDirectory: fromDirectories[commonLength],
    toDirectory: toDirectories[commonLength],
    fromFile,
    toFile,
  };
}

function stronglyConnectedComponents(nodes, adjacency) {
  const components = [];
  const stack = [];
  const stackNodes = new Set();
  const indices = new Map();
  const lowLinks = new Map();
  let nextIndex = 0;

  function connect(node) {
    indices.set(node, nextIndex);
    lowLinks.set(node, nextIndex);
    nextIndex++;
    stack.push(node);
    stackNodes.add(node);

    for (const neighbor of [...(adjacency.get(node) ?? [])].sort()) {
      if (!indices.has(neighbor)) {
        connect(neighbor);
        lowLinks.set(node, Math.min(lowLinks.get(node), lowLinks.get(neighbor)));
      } else if (stackNodes.has(neighbor)) {
        lowLinks.set(node, Math.min(lowLinks.get(node), indices.get(neighbor)));
      }
    }

    if (lowLinks.get(node) !== indices.get(node)) {
      return;
    }

    const component = [];
    let member;
    do {
      member = stack.pop();
      stackNodes.delete(member);
      component.push(member);
    } while (member !== node);
    components.push(component.sort());
  }

  for (const node of [...nodes].sort()) {
    if (!indices.has(node)) {
      connect(node);
    }
  }

  return components;
}

function findCycle(component, adjacency, dependencies) {
  const componentNodes = new Set(component);
  const start = component[0];

  function visit(node, pathNodes, pathDependencies) {
    for (const neighbor of [...(adjacency.get(node) ?? [])].sort()) {
      if (!componentNodes.has(neighbor)) {
        continue;
      }
      const dependency = dependencies.get(`${node}\0${neighbor}`);
      if (neighbor === start) {
        return [...pathDependencies, dependency];
      }
      if (pathNodes.has(neighbor)) {
        continue;
      }
      pathNodes.add(neighbor);
      const cycle = visit(neighbor, pathNodes, [...pathDependencies, dependency]);
      if (cycle) {
        return cycle;
      }
      pathNodes.delete(neighbor);
    }
    return null;
  }

  return visit(start, new Set([start]), []);
}

function findSiblingDirectoryCyclesInProject(project) {
  const relativeByAbsolute = new Map(
    project.files.map(({ file }) => [path.join(project.root, ...file.split("/")), file]),
  );
  const sourceFiles = new Set(relativeByAbsolute.keys());
  const graphs = new Map();

  for (const { file: fromFile, parseResult } of project.files) {
    const absoluteFrom = path.join(project.root, ...fromFile.split("/"));
    for (const specifier of moduleSpecifiers(parseResult)) {
      const absoluteTo = resolveRelativeModule(absoluteFrom, specifier, sourceFiles);
      if (!absoluteTo) {
        continue;
      }
      const toFile = relativeByAbsolute.get(absoluteTo);
      if (!toFile) {
        continue;
      }
      const dependency = siblingDirectoryDependency(fromFile, toFile);
      if (!dependency || dependency.fromDirectory === dependency.toDirectory) {
        continue;
      }
      let graph = graphs.get(dependency.parentDirectory);
      if (!graph) {
        graph = { nodes: new Set(), adjacency: new Map(), dependencies: new Map() };
        graphs.set(dependency.parentDirectory, graph);
      }
      graph.nodes.add(dependency.fromDirectory);
      graph.nodes.add(dependency.toDirectory);
      let neighbors = graph.adjacency.get(dependency.fromDirectory);
      if (!neighbors) {
        neighbors = new Set();
        graph.adjacency.set(dependency.fromDirectory, neighbors);
      }
      neighbors.add(dependency.toDirectory);
      const dependencyKey = `${dependency.fromDirectory}\0${dependency.toDirectory}`;
      if (!graph.dependencies.has(dependencyKey)) {
        graph.dependencies.set(dependencyKey, dependency);
      }
    }
  }

  const cycles = [];
  for (const [parentDirectory, graph] of [...graphs.entries()].sort(([left], [right]) =>
    left.localeCompare(right),
  )) {
    for (const component of stronglyConnectedComponents(graph.nodes, graph.adjacency)) {
      if (component.length < 2) {
        continue;
      }
      cycles.push({
        parentDirectory,
        directories: component,
        dependencies: findCycle(component, graph.adjacency, graph.dependencies),
      });
    }
  }

  return cycles;
}

export const siblingDirectoryCyclesRule = {
  id: "sibling-directory-cycles",
  rule: "同じ親ディレクトリにある兄弟ディレクトリどうしの依存は循環しない。型だけの import や文字列リテラルの動的 import も依存に数える。",
  reason:
    "兄弟ディレクトリどうしが循環依存すると、片方を理解・変更するのにもう片方も必要になり、ディレクトリ単位の境界が崩れる。",
  fix: "依存が一方向になるように処理や型を移すか、共通の依存先を切り出す。",
  check(project) {
    const violations = [];
    for (const cycle of findSiblingDirectoryCyclesInProject(project)) {
      const directoryCycle = [
        ...cycle.dependencies.map((dependency) => dependency.fromDirectory),
        cycle.dependencies.at(-1).toDirectory,
      ].join(" -> ");
      for (const dependency of cycle.dependencies) {
        violations.push({
          file: dependency.fromFile,
          detail: `imports ${dependency.toFile} (sibling directory cycle: ${directoryCycle})`,
        });
      }
    }
    return violations;
  },
};

export const rules = [
  {
    id: "process-boundary",
    rule: "main・renderer・preload・mobile は互いを import しない。共有できるのは shared だけ。",
    reason:
      "動くプロセスが違う。renderer に Node のコードが混ざると、bundle が壊れるか、安全のための隔離が崩れる。",
    fix: "両方で要る型や契約は shared に置く。処理は、それを動かすプロセスの側に置く。",
    check(project) {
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
  },
  {
    id: "shared-isolation",
    rule: "shared は shared とスキーマのライブラリ（typebox）以外を import しない。node:*・electron・react などのモジュールも不可。",
    reason:
      "shared は main と renderer の両方から import される。片側にしか無いものに依存できない。",
    fix: "片側でしか使わないものは、使う側のプロセスに置く。",
    check(project) {
      const violations = [];
      for (const { file, imports } of project.files) {
        if (!isUnder(file, "shared")) {
          continue;
        }
        for (const { specifier, target } of imports) {
          const moduleName = target ? null : bareModuleName(specifier);
          if (
            target ? !isUnder(target, "shared") : moduleName !== null && moduleName !== "typebox"
          ) {
            violations.push({ file, detail: `imports ${target ?? specifier}` });
          }
        }
      }
      return violations;
    },
  },
  {
    id: "shared-no-functions",
    rule: "shared には関数（とクラス）を書かない。置けるのは、プロセス間で渡す値の型と定数だけ。",
    reason:
      "main と renderer が同じ関数を使いたくなるのは、本来どちらかの責務の判断が両側に散らばっている合図。shared に置くと、その分散を固定してしまう。",
    fix: "判断をどちらかのプロセスに寄せ、もう一方には結果を渡す。入力の形の規則なら、スキーマとして契約に書く。",
    check(project) {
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
  },
  {
    id: "shared-no-optional-args-or-undefined",
    rule: "shared の契約スキーマ（args・params）では引数の省略（Type.Optional・minItems・タプルの省略要素）を使わず、shared 全体で undefined（Type.Undefined・undefined 型）も使わない。値が無いときは null に揃える。",
    reason:
      "IPC や Live の引数は配列として JSON を通るため、undefined は配列内で null に変わり、省略可能な引数は TypeBox の minItems と境界の変換を増やす。引数の欠損を null に揃えて省略を無くす。DTO の optional プロパティ（?:）は JSON でキーが省略される形と一致するため許す。",
    fix: "省略可能な引数は Type.Union([..., Type.Null()]) の必須引数に変えて呼び出し側で明示的に null を渡す。型の undefined は | null か optional プロパティ（?:）に変える。",
    check(project) {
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
  },
  {
    id: "web-shared-boundary",
    rule: "mobile が shared から import できるのは shared/web だけ。shared/web も shared のほかのファイルを import しない。renderer・preload は shared/web を import しない。",
    reason:
      "shared 直下は Electron の IPC 契約、shared/web は Web（HTTP）の契約で通信経路が違う。混ぜるとブラウザ側が Electron IPC 契約に依存し、renderer 側も Web API 契約に直接結び付いてしまう。",
    fix: "Web（HTTP）の契約は shared/web/<service>.ts に置き、mobile からはそれだけを使う。IPC 側でも必要な型は shared/<service>.ts から型として再公開する。",
    check(project) {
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
  },
  {
    id: "shared-files",
    rule: "shared のファイルは、契約を持つ service の名前にする (IPC 契約は shared/worktree-files.ts、Web 契約は shared/web/mobile-terminals.ts など)。どの service のものでもないファイルは SHARED_COMMON_FILES に書く。",
    reason:
      "契約の置き場所を service の名前から決められるようにする。service と関係のない名前のファイルがあると、契約を探すことになる。",
    fix: "その契約を持つ service の名前のファイルに移す。どの service のものでもないなら、scripts/quality/structure-rules.mjs の SHARED_COMMON_FILES に足す。",
    check(project) {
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
  },
  {
    id: "ipc-names",
    rule: "shared/<service>.ts に書く IPC 名は、service の名前を camelCase にして : を付けたもので始める (worktree-files なら worktreeFiles:read)。",
    reason: "IPC 名から、その処理を持つ service と契約のファイルが分かるようにする。",
    fix: "IPC 名の前半を service の名前にそろえるか、契約をその IPC 名の service のファイルに移す。",
    check(project) {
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
  },
  {
    id: "protocol-schemes",
    rule: "handleProtocol で応答する scheme は、それを持つ service の中で登録し、名前を yuru-<service>- で始める (preview の HTML なら yuru-preview-html)。",
    reason:
      "Electron は 1 つの scheme に応答を 1 つしか登録できない。名前に service を入れて service 同士でぶつからないようにし、URL から持ち主の service が分かるようにする。",
    fix: "scheme を yuru-<service>- で始まる文字列の const にして、その scheme を持つ service の中で handleProtocol に渡す。",
    check(project) {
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
  },
  {
    id: "generic-preload",
    rule: "preload は IPC 名を持たない。ipcRenderer には、受け取った名前をそのまま渡す。",
    reason:
      "IPC 名を足すたびに preload を書き換えなくて済むようにする。名前と型は shared/ipc.ts の契約だけが持つ。",
    fix: "invoke・send・event の IPC 名は shared/ipc.ts の契約に足し、preload の汎用の橋（invoke・send・on）を通す。",
    check(project) {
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
  },
  {
    id: "renderer-ipc-entry",
    rule: "renderer で preload の橋（window.yuru）に触れるのは renderer/lib/ipc.ts だけ。",
    reason: "main とのやりとりの入口を 1 つにし、呼び方と結果の扱いをそろえる。",
    fix: "renderer/lib/ipc.ts の invoke・send・subscribe を使う。",
    check(project) {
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
  },
  {
    id: "service-entry",
    rule: "main/services/<service> の外からは、その service の index.ts だけを import する。index.ts が出すプロセスの外からの入口（名前が Handlers か Channels で終わるもの）は、組み立て役の main/index.ts だけが import する。",
    reason:
      "service の中身は自由に変えられるようにする。ほかの service に使わせるクラスと、プロセスの外からの入口を分け、service 同士を IPC の型でつながない。",
    fix: "使いたいものを、その service の index.ts から export して使う。ほかの service の入口ではなく、入口が呼んでいるクラスのメソッドを使う。",
    check(project) {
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
          for (const name of names.filter((importName) =>
            /(Handlers|Channels)$/.test(importName),
          )) {
            violations.push({ file, detail: `imports ${name} from ${target}` });
          }
        }
      }
      return violations;
    },
  },
  {
    id: "service-exports",
    rule: "main/services/<service>/index.ts が export する値は、クラスと定数、プロセスの外からの入口（名前が Handlers か Channels で終わる関数）だけ。型は自由。",
    reason:
      "ほかの service を使うには、そのクラスのインスタンスをコンストラクタで受け取るしかなくなる。コンストラクタを見れば、その service が依存する service が全部わかる。",
    fix: "公開していた関数は、その service のクラスのメソッドにする（中身は今の関数を呼ぶだけでよい）。使う側はインスタンスをコンストラクタで受け取る。",
    check(project) {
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
  },
  {
    id: "service-class",
    rule: "main/services/<service>/index.ts が export するクラスは、service の名前のクラス 1 つだけ (worktree-files なら WorktreeFiles)。大文字・小文字と - は問わない。",
    reason:
      "service の外から見えるのを、その service のクラスだけにする。クラスがいくつも出ていると、どれが service の入口で、どれが中身なのかが分からない。",
    fix: "ほかのクラスは service の中に閉じ、service のクラスのメソッドを通して使わせる。独立したものなら、別の service にする。名前が違うだけなら、クラスか service の名前をそろえる。",
    check(project) {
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
  },
  {
    id: "service-method-names",
    rule: "service のクラス (main/services/<service>/index.ts が export するクラス) の公開メソッドの名前を 1 語にしない (list、get、start など)。",
    reason:
      "service のクラスは、広い範囲の複雑な処理を受け持つ。1 語の名前では何をどうするのかが分からず、呼び出しを読むたびに中身まで読むことになる。",
    fix: "何をどうするのかを名前で説明する (listWorktreeBookmarks、startYuruUpdate など)。",
    check(project) {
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
  },
  {
    id: "service-construction",
    rule: "service のクラス (main/services/<service>/index.ts が export するクラス) を作るのは、組み立て役の main/index.ts だけ。",
    reason:
      "service のインスタンスを 1 つにし、どの service がどの service を使うかを組み立て役だけで決める。ほかの場所で作ると、同じ service が 2 つできたり、依存が組み立て役から見えなくなったりする。",
    fix: "main/index.ts で作り、使う service のコンストラクタに渡す。",
    check(project) {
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
  },
  {
    id: "service-dependencies",
    rule: "ほかの service のクラス（main/services/<service>/index.ts が export するクラス）を import できるのは、組み立て役の main/index.ts と各 service の本体のファイル（main/services/<service>/<service>.ts）だけ。",
    reason:
      "service の内部のクラス・関数は、その service のドメインの処理に集中させる。ほかの service を使うと、service 同士の組み合わせというサービス層の都合が内部に入り込み、ドメインの処理だけを読んだり変えたりできなくなる。",
    fix: "内部のクラス・関数が、ほかの service を使わないようにする。内部のクラスがサービス層の仕事をしているなら、そのクラスを service として独立させることも考える。多数のコールバックを受け取る形に書き直せば表面上 lint エラーを回避できるが、それではサービス層との密結合は解消しないため、責務の分離を意識して適切な設計を考えること。",
    check(project) {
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
  },
  {
    id: "app-error-imports",
    rule: "AppError（エラーログに記録する 1 件）を import できるのは、組み立て役の main/index.ts と各 service の本体のファイル（main/services/<service>/<service>.ts）だけ。errors service の中は除く。",
    reason:
      "失敗を利用者にどう見せるかは、利用者に近い層が決める。service の内部のファイルやクラスが AppError を作ると、アプリでの扱いが奥の層に漏れ出し、奥の層がアプリの都合に縛られる。",
    fix: "内部のクラス・関数が AppError を使わないようにする。エラーを受け取る側がどう処理するかを意識せず、そのクラス自身の責務としてどのようなエラーを返すべきかを考えること。独自のエラー型を定義しても良いし、一般的なエラーであればそのまま投げても構わない。",
    check(project) {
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
  },
  {
    id: "entry-own-service",
    rule: "service の handlers.ts と channels.ts は、その service の中と shared、購読の型（main/infra/live.ts）だけを import する。ほかの service、main のほかの場所、モジュールは不可。",
    reason:
      "handler と channel は、IPC の名前を、その service のインスタンスの操作に読み替えるだけにする。ほかの service を使うことは、service の中で決める。",
    fix: "要るものはその service のインスタンスに持たせ（ほかの service ならコンストラクタで受け取る）、handler と channel はインスタンスを呼ぶだけにする。",
    check(project) {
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
  },
  {
    id: "agent-encapsulation",
    rule: "個別の agent のフォルダ（main/services/agents/claude など）は、ほかの agent のフォルダから import しない。",
    reason:
      "agent CLI ごとの知識は、その agent のフォルダに閉じ込める。直す場所を 1 つにするため。",
    fix: "agent どうしで共有するものは main/services/agents の直下に置く。",
    check(project) {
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
  },
  {
    id: "infra-isolation",
    rule: "main/infra と renderer/lib は、同じプロセスのほかのディレクトリと、service 固有の shared ファイル（SHARED_COMMON_FILES 以外）を import しない。",
    reason:
      "main/infra と renderer/lib は Yuru を知らない部分。Yuru の判断や個別 service の型が紛れると、汎用の層にアプリの都合が漏れ出す。",
    fix: "汎用の処理だけを main/infra・renderer/lib に置く。service 固有の型や Yuru の用語が出てくる処理は、それを呼ぶ側（services や画面フォルダ）に置くか、汎用な型に変換して渡す。",
    check(project) {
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
  },
  {
    id: "renderer-directories",
    rule: "renderer 直下のフォルダは lib と components だけ。renderer/components 配下のディレクトリはすべて先頭が大文字のコンポーネント名にし、入れ子は公開コンポーネント直下の 1 段（プライベートコンポーネント）までとする。各コンポーネントディレクトリに置ける .tsx ファイルはディレクトリと同名の 1 つだけ。",
    reason:
      "汎用部品は renderer/lib、画面の部品は 1 ディレクトリ 1 コンポーネントに揃え、プライベートコンポーネントの入れ子を 1 段に抑えることで、構造の深さや置き方が人によってぶれないようにする。",
    fix: "汎用部品は renderer/lib に置く。画面の部品は公開コンポーネントを renderer/components/<Component> に、その内部だけで使うプライベートコンポーネントは直下の <Component>/<Private> にそれぞれ 1 コンポーネントずつ分ける。プライベートコンポーネントの子もさらにネストせず同じ公開コンポーネント直下に並べるか、公開コンポーネントへ昇格させる。",
    check(project) {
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
  },
  {
    id: "component-entry",
    rule: "renderer/components 配下の各コンポーネントディレクトリの外からは、そのディレクトリの index.ts だけを import する（値・型とも）。プライベートコンポーネントは親の公開コンポーネントの中からのみ index.ts 経由で import でき、外からは import できない。",
    reason:
      "コンポーネントの内部構造は自由に変えられるようにし、外から使う入口を index.ts に 1 つに揃える。プライベートコンポーネントも親の公開コンポーネントの内部に閉じる。",
    fix: "使いたいコンポーネントや型は、そのディレクトリの index.ts から export して使う。親の公開コンポーネントの外からプライベートコンポーネントを使いたい場合は、公開コンポーネントとして renderer/components 直下へ独立させる。",
    check(project) {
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
  },
  {
    id: "component-exports",
    rule: "renderer/components 配下の各コンポーネントディレクトリには index.ts を置き、index.ts および .tsx ファイルから export する値（型を除く）はディレクトリと同じ名前のコンポーネント 1 つだけにする。型は自由。",
    reason:
      "1 ディレクトリ・1 ファイルあたりの公開コンポーネントを 1 つだけに絞ることで、別の部品や関数が紛れ込んで責務が曖昧になるのを防ぐ。",
    fix: "ディレクトリに index.ts を置いて代表コンポーネントだけを export する。2 つ以上のコンポーネントを export したい場合は別のコンポーネントディレクトリに分ける。型以外の補助関数は、呼び出し側に移すか汎用化して renderer/lib に置く。",
    check(project) {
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
  },
  {
    id: "hooks-in-lib",
    rule: "renderer で export するフック（use で始まる関数）は renderer/lib にだけ定義する。",
    reason:
      "ほかのファイルから使える機能ごとのフックは、取得・購読・状態の持ち方を機能ごとに作り直し、コンポーネントの間で持ち回る入口になる。値の取得は useLive、状態はコンポーネントの中に置けば足りる。1 つのファイルの中で、そこのコンポーネントのために切り出すのは構わない。",
    fix: "main の値は useLive で購読する。コンポーネントの状態はコンポーネントの中に書くか、同じファイルの中で export せずに切り出す。Yuru の用語が出てこない汎用のフックなら renderer/lib に置く。",
    check(project) {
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
  },
  {
    id: "context-in-lib",
    rule: "renderer で React の createContext を使うのは renderer/lib だけ。",
    reason:
      "機能フォルダで Context を生やすと暗黙のグローバル状態が広がり、コンポーネントの依存が見えにくくなる。",
    fix: "props で渡すか、Yuru の用語が出てこない汎用 UI の仕組みなら renderer/lib に置く。",
    check(project) {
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
  },
  {
    id: "live-subscription-entry",
    rule: "renderer/lib/ipc.ts の watch は renderer/lib/useLive.ts からだけ import し、live:* チャンネルの直接呼び出しは renderer/lib/ipc.ts の中に閉じる。",
    reason:
      "購読の開始・停止や loading の扱い、参照の安定性を ipc.ts と useLive.ts に閉じ、画面側で購読ロジックが散らばったり watch を迂回されたりするのを防ぐ。",
    fix: "renderer/lib/useLive.ts の useLive または useLiveWhile を使って購読する。新しい購読パターンが必要なら useLive.ts に追加する。",
    check(project) {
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
  },
  {
    id: "hooks-stable-return",
    rule: "renderer のカスタムフック（use で始まる関数）は、描画のたびに新しいオブジェクト・配列・関数を直接返さない。",
    reason:
      "カスタムフックが毎回新しい参照を返すと、呼び出し側が返り値を useEffect や useMemo の deps に入れたときに毎描画で再実行され、無限ループや不要な再購読の原因になる。",
    fix: "useMemo や useCallback で参照を安定させるか、モジュール直下の定数や state をそのまま返す。",
    check(project) {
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
  },
  {
    id: "no-default-export",
    rule: "export default を書かない。名前を付けて export する。",
    reason:
      "default export は、import する側が好きな名前を付けられるので、同じものが場所によって違う名前で呼ばれる。",
    fix: "export function Foo のように名前を付けて export し、import する側も同じ名前で import する。",
    check(project) {
      return project.files
        .filter(({ parseResult }) =>
          parseResult.module.staticExports.some((declaration) =>
            declaration.entries.some((entry) => entry.exportName.kind === "Default"),
          ),
        )
        .map(({ file }) => ({ file, detail: "has a default export" }));
    },
  },
  {
    id: "no-lazy",
    rule: "React の lazy を使わない。",
    reason:
      "Electron の画面のコードはローカルのディスクから読み込むので、遅延して読み込んでも、起動時に減るのはコードを解釈する時間くらいでほとんど変わらない。その代わりに、読み込み中の表示 (Suspense) と default export が要る。",
    fix: "コンポーネントを普通に import する。",
    check(project) {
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
  },
  {
    id: "runtime-modules",
    rule: "electron を import できるのは main/index.ts・main/infra/electron・preload だけ。child_process は main/infra/exec.ts、node-pty は main/infra/terminal/pty-terminal.ts、@vscode/ripgrep は main/infra/ripgrep.ts だけ。",
    reason:
      "Electron・外部プロセス・ネイティブモジュール・外部バイナリの扱いを入口と infra の包みに集め、Yuru の service のコードから切り離す。子プロセスや PTY を決まった入口からだけ起動すれば、アプリの終了時に残さず止められる。",
    fix: "Electron の API は main/infra/electron、外部コマンドは main/infra/exec.ts、PTY は main/infra/terminal/pty-terminal.ts、ripgrep は main/infra/ripgrep.ts の関数を通して使う。",
    check(project) {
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
  },
  {
    id: "library-boundaries",
    rule: "Node 標準・汎用基盤（react・react-dom・lucide-react・typebox）・runtime-modules の対象以外の外部パッケージは、すべて LIBRARY_BOUNDARIES に担当フォルダを登録し、そのフォルダの中だけで import する。",
    reason:
      "用途が限られる外部ライブラリへの依存が複数の機能フォルダに散らばると、API の知識や置き換え・保守のコストが画面やサービス全体へ広がる。未登録のパッケージを禁止しておくことで、新しくライブラリを入れたときに境界を決めずに散らばるのも防ぐ。",
    fix: "すでに担当フォルダがあるライブラリは、そのフォルダの公開コンポーネント・関数を通して使う。新しく導入した外部パッケージなら、用途が限られる場合は scripts/quality/structure-rules.mjs の LIBRARY_BOUNDARIES に担当フォルダを登録し、アプリ全体で使う汎用基盤なら CORE_EXTERNAL_PACKAGES に追加する。",
    check(project) {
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
  },
  {
    id: "agent-name-branching",
    rule: 'agent の名前（"claude" など、main/services/agents の下のフォルダの名前）で分岐するのは main/services/agents の中だけ。',
    reason:
      "agent ごとの違いが agents の外に漏れると、agent を足したり直したりするときに探す場所が増える。",
    fix: "agent ごとに違うものは Agent の定義に持たせ、agents の外ではそれを使う。",
    check(project) {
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
  },
  {
    id: "service-cycles",
    rule: "service どうしの依存は循環しない。service A が B に依存するとは、A のファイル (main/services/A/・shared/A.ts・shared/web/A.ts) が B のファイルを import すること。型だけの import も数える。",
    reason:
      "service どうしが互いを知ると、片方を読むのにもう片方も読むことになる。依存は一方向にそろえる。",
    fix: "相手を知る処理を、相手に依存している側の service に移す。依存されている側から知らせたいことは、相手が登録する口 (Worktrees.addRemovalListener など) を用意して、相手に登録してもらう。",
    check(project) {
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
  },
  siblingDirectoryCyclesRule,
  {
    id: "class-files",
    rule: "service の外で作る service のクラスは、そのクラスの名前のファイルに置く (GitHubStatus なら github-status.ts)。大文字・小文字と - は問わない。",
    reason:
      "service のディレクトリはドメインを、その中のクラスはドメインの中の状態を表す。クラスの名前からファイルが分かれば、探さずに済む。",
    fix: "クラスをその名前のファイルに移すか、ファイルの名前をクラスに合わせる。",
    check(project) {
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
  },
  {
    id: "function-names",
    rule: "関数・メソッドの名前を Of・For で終えず、to・from で始めない (pullRequestOf、contentTypeFor、toAppError、fromPrompt など)。",
    reason:
      "「〜の X」や「〜へ / 〜から」だけの名前は、何をする関数かを言っていない。呼び出しを読むたびに、引数や中身まで読んで意味を補うことになる。",
    fix: "何をするかを動詞で始める (getPullRequest、getContentType、formatAppError、parsePrompt など)。",
    check(project) {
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
  },
  {
    id: "instance-names",
    rule: "Yuru のクラスのインスタンスを入れる変数・引数・プロパティの名前は、クラス名で終わる。",
    reason:
      "名前がクラスと違うと、読む人は名前からクラスを探し直すことになる。略した名前で得をする人はいない。",
    fix: "名前をクラス名 (先頭は小文字) にする。同じクラスのものが並ぶなら、previousGitHubStatus のように前に文脈を足す。",
    check(project) {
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
  },
  {
    id: "no-unused-exports",
    rule: "export するのは、src のどこかが import するものだけ。テストからしか import しないものも export しない。",
    reason:
      "export はモジュールが外に約束するもので、使う側があって初めて決まる。使われていない export は、外から使われていると読み手に思わせ、公開面を広げ、要らなくなったものを見つけにくくする。テストのためだけに export すると、テストが中身に縛られ、中身を変えにくくなる。",
    fix: "export を外す。テストは、src が呼ぶ関数を通して確かめる。宣言ごと要らなければ消す。",
    check(project) {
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
  },
  {
    id: "no-unused-public-methods",
    rule: "クラスのメソッドを公開するのは、src のクラスの外から使うものだけ。テストからしか使わないものも公開しない。外から使っているかは、インスタンスを入れた名前 (クラス名で終わる) のメンバーとして触れているかで見る。",
    reason:
      "公開メソッドはクラスが外に約束するもので、使う側があって初めて決まる。使われていない公開メソッドは、外から使われていると読み手に思わせ、クラスの公開面を広げる。テストのためだけに公開すると、テストが中身に縛られ、中身を変えにくくなる。",
    fix: "private にする。テストは、外から使われているメソッドを通して確かめる。要らなければ消す。",
    check(project) {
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
  },
  {
    id: "no-getters",
    rule: "getter（get x() { ... }）を書かない。",
    reason:
      "getter はただのプロパティの読み取りに見えるのに、読むたびに処理が走る。読む人は、持っている値なのか、その場で計算した値なのかを見分けられない。",
    fix: "メソッドにして、呼ぶ側で () を付ける。値が変わらないものも同じ書き方にそろえる。",
    check(project) {
      const violations = [];
      for (const { file, parseResult } of project.files) {
        visitNodes(parseResult.program, (node) => {
          if (
            (node.type === "MethodDefinition" || node.type === "Property") &&
            node.kind === "get"
          ) {
            const name = node.key.type === "Identifier" ? node.key.name : "(computed)";
            violations.push({ file, detail: `defines getter ${name}` });
          }
        });
      }
      return violations;
    },
  },
  {
    id: "no-public-fields",
    rule: "クラスのフィールドは private にする。外に見せるものはメソッドで返す。",
    reason:
      "外に見せる書き方がフィールドとメソッドの 2 通りあると、読む人は使うたびにどちらかを確かめることになる。公開したフィールドは、外から書き換えられもする。",
    fix: "private にし、外から読むものはメソッドで返す。React のクラスコンポーネントの state のように、基底クラスが形を決めているものは対象外。",
    check(project) {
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
  },
  {
    id: "no-comments",
    rule: "src 配下のソースファイル・CSS ファイルにコメントを書かない。",
    reason: "コメントは変更に追従できず陳腐化しやすく、曖昧な命名や構造を放置する原因にもなる。",
    fix: "コメントを消す。意図は命名・型・構造で表現し、壊れては困る外部仕様や罠はテストとテスト名で守る。既知の割り切りは docs/wontfix.md に書く。",
    check(project) {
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
  },
  {
    id: "no-japanese",
    rule: "src 配下のソースファイル・CSS ファイルに日本語（ひらがな・カタカナ・漢字）を書かない。",
    reason:
      "UI の文言やエラーメッセージは英語で統一している。会話が日本語でも、コードや UI に日本語が紛れ込まないようにする。",
    fix: "該当箇所の日本語を英語に書き換える。",
    check(project) {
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
  },
  {
    id: "no-cross-file-data-attribute",
    rule: "同じ data-* 属性を複数のファイルに跨って使わない。",
    reason: "data-* 属性の文字列は型検査が効かず、ファイルを跨ぐと暗黙の契約になる。",
    fix: "要素の受け渡しは ref や props にするか、data-* 属性の読み書きを 1 つのファイルの中に閉じる。",
    check(project) {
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
  },
  {
    id: "css-layers",
    rule: "renderer の CSS ファイルは、renderer/base.css の先頭で @layer base, lib, features; を 1 回だけ宣言し、すべての規則を置き場所に応じた @layer ブロックの中に書く（base.css は base、renderer/lib は lib、それ以外は features）。",
    reason:
      "どの CSS がどの順で読み込まれても、土台 → 共通コンポーネント → 機能 の優先順位が崩れないようにする。@layer の外に規則を書くと全レイヤーより強くなり、この順序が壊れる。",
    fix: "ファイル全体を置き場所に応じた @layer ブロックで囲む。レイヤー順の宣言（@layer base, lib, features;）は renderer/base.css の先頭だけに置き、renderer/index.tsx の先頭で import する。",
    check(project) {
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
  },
  {
    id: "css-scoped-selectors",
    rule: "CSS Modules の @layer 直下のセレクタは、単一のクラス（.foo）にする。要素や子孫はそのクラスの中にネストして書く。::highlight(name) は同じ名前を複数ファイルで定義しない。",
    reason:
      "CSS Modules が閉じ込めるのはクラス名だけで、要素セレクタや :global() はファイルの外に効く。自分のクラスを起点にしてネストすれば、影響範囲を自分のコンポーネントに閉じ込められる。::highlight の名前は CSS Modules でも全体で共有される。",
    fix: "要素や子孫の指定は、そのコンポーネント自身のクラス（.myComponent { ... }）の中にネストする。ほかのライブラリの class は、ネストした中で :global(.name) と書く。",
    check(project) {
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
  },
  {
    id: "css-modules",
    rule: 'renderer の CSS は renderer/base.css を除いて CSS Modules（*.module.css）にし、import styles from "./X.module.css" で読み込む。class は styles.name で、その CSS に書いたクラスだけを指す。CSS に書いたクラスは、どこかで styles.name として使う。className などに class 名を文字列で書かない。',
    reason:
      "class 名を文字列で書くと、CSS 側の名前と食い違っても型検査でも実行時にも気づけない。CSS Modules と、使う名前と書いた名前の突き合わせで、効いていない class と使われていない CSS を見つけられる。",
    fix: 'CSS を X.module.css に改名し、import styles from "./X.module.css" で読み込んで className={styles.name} と書く。styles[...] や styles そのものの受け渡しはせず、種類ごとの class は Record<種類, string> の表に styles.name を並べて引く。使っていないクラスは CSS から消す。',
    check(project) {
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
  },
  {
    id: "css-root-class",
    rule: "renderer のコンポーネント（名前が大文字で始まる関数）が返すルートの要素に CSS Modules のクラスを付けるなら、その中にコンポーネント名を camelCase にしたクラス（CodePanel なら styles.codePanel）を含める。",
    reason:
      "コンポーネント名と一番外側のクラス名がずれると、画面の要素からコンポーネントを、コンポーネントから CSS を名前で辿れない。名前の正は画面のラベルで、コンポーネント名をそれに合わせ、クラスはコンポーネント名に合わせる。",
    fix: "ルートの要素のクラスをコンポーネント名に合わせて改名する。そのクラス名を接頭辞にしていた中のクラスも合わせて改名する。",
    check(project) {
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
  },
  {
    id: "css-colocation",
    rule: "renderer の CSS Modules（X.module.css）は、同じディレクトリにある同名のファイル（X.tsx・X.ts）からだけ import し、どこからも import されない CSS ファイルを残さない。renderer/base.css も同じディレクトリからだけ import する。",
    reason:
      "別ディレクトリや別名のファイルから CSS Modules を共有するとスタイルとコンポーネントの持ち主がずれ、ネスト前提のセレクタが効かなくなる原因にもなる。見た目を共有したいときは CSS ではなくコンポーネントで共有する。",
    fix: "CSS Modules はそれを使うファイルと同じディレクトリ・同じ名前に分けて 1 対 1 で import する。共有したい見た目はコンポーネントに切り出す。不要な CSS ファイルは消す。",
    check(project) {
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
  },
];

export function violationKey(violation) {
  return `${violation.file}: ${violation.detail}`;
}

export function checkRules(project) {
  return rules.map((rule) => ({
    rule,
    violations: [...new Set(rule.check(project).map(violationKey))].sort(),
  }));
}

// todo は、決まりの ID ごとに、まだ直していない違反と、それをまだ直さない理由を持つ。
// todo に載っている違反は一時的に見逃す。載っていない違反と、直ったのに載ったままの行と、
// 理由の書かれていない行を返す。
export function compareWithTodo(results, todo) {
  return results.map(({ rule, violations }) => {
    const reasons = todo[rule.id] ?? {};
    const current = new Set(violations);
    return {
      rule,
      added: violations.filter((key) => !Object.hasOwn(reasons, key)),
      fixed: Object.keys(reasons)
        .filter((key) => !current.has(key))
        .sort(),
      unexplained: violations.filter(
        (key) => Object.hasOwn(reasons, key) && reasons[key].trim() === "",
      ),
    };
  });
}

// 今の違反で todo を作り直す。前の todo に書いた理由は引き継ぎ、新しく載せる違反の
// 理由は空にする (理由を書くまで検査は通らない)。
export function toTodo(results, previousTodo) {
  return Object.fromEntries(
    results
      .filter(({ violations }) => violations.length > 0)
      .map(({ rule, violations }) => [
        rule.id,
        Object.fromEntries(violations.map((key) => [key, previousTodo[rule.id]?.[key] ?? ""])),
      ]),
  );
}
