// 構造の決まりの表。ここが決まりの正で、lint はこの表を検査する。
// 各決まりは、違反を { file, detail } の配列で返す。file は検査するディレクトリからの相対パス。

import fs from "node:fs";
import path from "node:path";
import {
  dynamicImports,
  listSourceFiles,
  parseSourceFile,
  resolveRelativeModule,
} from "./source-files.mjs";
import { isReceiverOf, memberAccesses, namedClasses, publicMethods } from "./class-members.mjs";

const PROCESS_DIRECTORIES = new Set(["main", "renderer", "preload"]);

// service が知ってはいけない service。依存してよい向きの逆を禁じる。
const FORBIDDEN_SERVICE_DEPENDENCIES = {
  worktrees: ["bookmarks", "changes", "worktree-files", "preview", "code-search", "sessions"],
  github: ["bookmarks", "sessions"],
  changes: ["preview"],
  "worktree-files": ["preview"],
  errors: ["sessions", "yuru-update"],
  // repos は worktree の path から repo を引くので「worktree」の語を使う。worktrees は語で
  // 調べられないため、ここには入れない。
  repos: ["sessions", "bookmarks", "github", "changes", "worktree-files", "preview", "code-search"],
};

// shared のうち、どの service のものでもないファイル。
const SHARED_COMMON_FILES = new Set(["ipc", "result", "arg-names"]);

// 書いてあれば、その service を知っているとみなす語。preview・code-search・changes・worktree-files・
// errors・yuru-update は一般の語としても使うので、import だけで調べる。
const SERVICE_WORDS = {
  bookmarks: "bookmark",
  github: "github",
  sessions: "session",
  worktrees: "worktree",
};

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
  return { root, files };
}

function bareModuleName(specifier) {
  if (specifier.startsWith(".")) {
    return null;
  }
  return specifier.replace(/^node:/, "");
}

export const rules = [
  {
    id: "process-boundary",
    rule: "main・renderer・preload は互いを import しない。共有できるのは shared だけ。",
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
    id: "shared-files",
    rule: "shared のファイルは、契約を持つ service の名前にする (shared/worktree-files.ts など)。どの service のものでもないファイルは SHARED_COMMON_FILES に書く。",
    reason:
      "契約の置き場所を service の名前から決められるようにする。service と関係のない名前のファイルがあると、契約を探すことになる。",
    fix: "その契約を持つ service の名前のファイルに移す。どの service のものでもないなら、scripts/structure-rules.mjs の SHARED_COMMON_FILES に足す。",
    check(project) {
      const services = serviceNames(project);
      return project.files
        .filter(({ file }) => isUnder(file, "shared"))
        .filter(({ file }) => {
          const name = file.split("/")[1].replace(/\.ts$/, "");
          return !services.has(name) && !SHARED_COMMON_FILES.has(name);
        })
        .map(({ file }) => ({ file, detail: "is not named after a service" }));
    },
  },
  {
    id: "channel-names",
    rule: "shared/<service>.ts に書く channel 名は、service の名前を camelCase にして : を付けたもので始める (worktree-files なら worktreeFiles:read)。",
    reason: "channel 名から、その処理を持つ service と契約のファイルが分かるようにする。",
    fix: "channel 名の前半を service の名前にそろえるか、契約をその channel の service のファイルに移す。",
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
            violations.push({ file, detail: `names a channel ${key.value}` });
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
    rule: "preload は channel 名を持たない。ipcRenderer には、受け取った名前をそのまま渡す。",
    reason:
      "channel を足すたびに preload を書き換えなくて済むようにする。名前と型は shared/ipc.ts の契約だけが持つ。",
    fix: "invoke・send・event の channel は shared/ipc.ts の契約に足し、preload の汎用の橋（invoke・send・on）を通す。",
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
    rule: "main/services/<service> の外からは、その service の index.ts だけを import する。index.ts が出すプロセスの外からの入口（名前が Handlers か Topics で終わるもの）は、組み立て役の main/index.ts だけが import する。",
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
          for (const name of names.filter((importName) => /(Handlers|Topics)$/.test(importName))) {
            violations.push({ file, detail: `imports ${name} from ${target}` });
          }
        }
      }
      return violations;
    },
  },
  {
    id: "service-exports",
    rule: "main/services/<service>/index.ts が export する値は、クラスと定数、プロセスの外からの入口（名前が Handlers か Topics で終わる関数）だけ。型は自由。",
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
              (kind === "function" && /(Handlers|Topics)$/.test(name))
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
    id: "entry-own-service",
    rule: "service の handlers.ts と topics.ts は、その service の中と shared、購読の型（main/infra/live.ts）だけを import する。ほかの service、main のほかの場所、モジュールは不可。",
    reason:
      "handler と topic は、IPC の名前を、その service のインスタンスの操作に読み替えるだけにする。ほかの service を使うことは、service の中で決める。",
    fix: "要るものはその service のインスタンスに持たせ（ほかの service ならコンストラクタで受け取る）、handler と topic はインスタンスを呼ぶだけにする。",
    check(project) {
      const violations = [];
      for (const { file, imports } of project.files) {
        const entry = /^(main\/services\/[^/]+)\/(handlers|topics)\.ts$/.exec(file);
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
    rule: "main/infra と renderer/lib は、同じプロセスのほかのディレクトリを import しない。",
    reason:
      "main/infra と renderer/lib は Yuru を知らない部分。Yuru の判断が紛れると、見つけられなくなる。",
    fix: "汎用の処理だけを main/infra・renderer/lib に置く。Yuru の用語が出てくる処理は、それを呼ぶ側（services）に置く。",
    check(project) {
      const violations = [];
      for (const generic of ["main/infra", "renderer/lib"]) {
        const process = topDirectory(generic);
        for (const { file, imports } of project.files) {
          if (!isUnder(file, generic)) {
            continue;
          }
          for (const { target } of imports) {
            if (target && topDirectory(target) === process && !isUnder(target, generic)) {
              violations.push({ file, detail: `imports ${target}` });
            }
          }
        }
      }
      return violations;
    },
  },
  {
    id: "renderer-screen-folders",
    rule: "renderer 直下のフォルダを、コードの種類 (components・hooks・utils など) で作らない。画面の場所の名前か lib にする。",
    reason:
      "画面の作りや種類で分けると、置き場所が人によって変わる。画面の場所で分ければ、どこを見ればよいかを画面から決められる。",
    fix: "そのコードを使う画面の場所のフォルダに置く。Yuru の用語が出てこない汎用のものは renderer/lib に置く。",
    check(project) {
      const kinds = new Set([
        "components",
        "hooks",
        "utils",
        "helpers",
        "services",
        "types",
        "styles",
        "ipc",
        "api",
        "common",
        "shared",
      ]);
      const reported = new Set();
      const violations = [];
      for (const { file } of project.files) {
        const parts = file.split("/");
        if (parts[0] !== "renderer" || parts.length < 3 || !kinds.has(parts[1])) {
          continue;
        }
        const directory = `renderer/${parts[1]}`;
        if (!reported.has(directory)) {
          reported.add(directory);
          violations.push({ file: directory, detail: "is named after a kind of code" });
        }
      }
      return violations;
    },
  },
  {
    id: "hooks-in-lib",
    rule: "renderer のフック（use で始まる関数）は renderer/lib にだけ定義する。",
    reason:
      "機能ごとのフックは、取得・購読・状態の持ち方を機能ごとに作り直す入口になる。値の取得は useLive、状態はコンポーネントの中に置けば足りる。",
    fix: "main の値は useLive で購読する。コンポーネントの状態はコンポーネントの中に書く。Yuru の用語が出てこない汎用のフックなら renderer/lib に置く。",
    check(project) {
      const violations = [];
      const isHookName = (name) => /^use[A-Z0-9]/.test(name);
      for (const { file, parseResult } of project.files) {
        if (!isUnder(file, "renderer") || isUnder(file, "renderer/lib")) {
          continue;
        }
        for (const statement of parseResult.program.body) {
          const declaration =
            statement.type === "ExportNamedDeclaration" ||
            statement.type === "ExportDefaultDeclaration"
              ? statement.declaration
              : statement;
          if (!declaration) {
            continue;
          }
          const names = [];
          if (declaration.type === "FunctionDeclaration" && declaration.id) {
            names.push(declaration.id.name);
          }
          if (declaration.type === "VariableDeclaration") {
            for (const declarator of declaration.declarations) {
              if (declarator.id.type === "Identifier") {
                names.push(declarator.id.name);
              }
            }
          }
          for (const name of names.filter(isHookName)) {
            violations.push({ file, detail: `defines ${name}` });
          }
        }
      }
      return violations;
    },
  },
  {
    id: "default-export-lazy",
    rule: "export default は、lazy で読み込むコンポーネントのファイルにだけ書く。ほかは名前を付けて export する。",
    reason:
      "React の lazy は、読み込んだモジュールの default export をコンポーネントとして使うので、そこでは default export が要る。それ以外で使うと、import する側が好きな名前を付けられ、同じものが場所によって違う名前で呼ばれる。",
    fix: 'export function Foo のように名前を付けて export する。lazy で読み込むなら、読み込む側を lazy(() => import("./Foo")) にする。',
    check(project) {
      const lazyTargets = new Set();
      for (const { parseResult, imports } of project.files) {
        visitNodes(parseResult.program, (node) => {
          const callee = node.type === "CallExpression" ? node.callee : null;
          const isLazy =
            callee?.type === "Identifier"
              ? callee.name === "lazy"
              : callee?.type === "MemberExpression" &&
                !callee.computed &&
                callee.property.name === "lazy";
          const loader = isLazy ? node.arguments[0] : null;
          const body = loader?.type === "ArrowFunctionExpression" ? loader.body : null;
          if (body?.type === "ImportExpression" && body.source.type === "Literal") {
            const target = imports.find(({ specifier }) => specifier === body.source.value)?.target;
            if (target) {
              lazyTargets.add(target);
            }
          }
        });
      }
      return project.files
        .filter(
          ({ file, parseResult }) =>
            !lazyTargets.has(file) &&
            parseResult.module.staticExports.some((declaration) =>
              declaration.entries.some((entry) => entry.exportName.kind === "Default"),
            ),
        )
        .map(({ file }) => ({ file, detail: "has a default export but is not loaded by lazy" }));
    },
  },
  {
    id: "runtime-modules",
    rule: "electron を import できるのは main/infra/electron と preload だけ。child_process は main/infra/exec.ts だけ。",
    reason:
      "Electron と外部プロセスの扱いを入口と外部の包みに集め、Yuru の service のコードから切り離す。子プロセスを exec.ts からだけ起動すれば、アプリの終了時に残さず止められる。",
    fix: "Electron の API は main/infra/electron の関数で、Yuru の用語を出さずに包む。Yuru としての判断は、その関数を呼ぶ側（service・main 直下・組み立て役の main/index.ts）に書く。外部コマンドは main/infra/exec.ts の関数で起動する。",
    check(project) {
      const violations = [];
      for (const { file, imports } of project.files) {
        for (const { specifier } of imports) {
          const name = bareModuleName(specifier);
          const electronAllowed = ["main/infra/electron", "preload"].some((directory) =>
            isUnder(file, directory),
          );
          if (name === "electron" && !electronAllowed) {
            violations.push({ file, detail: "imports electron" });
          }
          if (name === "child_process" && file !== "main/infra/exec.ts") {
            violations.push({ file, detail: "imports child_process" });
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
    id: "renderer-polling",
    rule: "renderer で setInterval を使うのは renderer/lib だけ。",
    reason:
      "画面に出す main の値をいつ読み直すかは、main の live が決める。renderer が自分で定期的に取り直すと、読み直しの決まりが 2 か所に分かれる。",
    fix: "main の値なら topic にして useLive で購読する。今の時刻のように main の値でないものは、renderer/lib のフックにする。",
    check(project) {
      const violations = [];
      for (const { file, parseResult } of project.files) {
        if (!isUnder(file, "renderer") || isUnder(file, "renderer/lib")) {
          continue;
        }
        visitNodes(parseResult.program, (node) => {
          const callee = node.type === "CallExpression" ? node.callee : null;
          const name =
            callee?.type === "Identifier"
              ? callee.name
              : callee?.type === "MemberExpression" && callee.property.type === "Identifier"
                ? callee.property.name
                : null;
          if (name === "setInterval") {
            violations.push({ file, detail: "calls setInterval" });
          }
        });
      }
      return violations;
    },
  },
  {
    id: "forbidden-service-dependencies",
    rule: "service (main/services/<service>) は、FORBIDDEN_SERVICE_DEPENDENCIES で禁じた service を知らない。知るとは、相手のファイル (main/services/<相手>/・shared/<相手>.ts) を import するか、SERVICE_WORDS にある相手の語を書くこと。",
    reason:
      "service どうしが互いを知ると、片方を読むのにもう片方も読むことになる。依存は一方向にそろえる。",
    fix: "相手を知る処理を、相手に依存してよい側の service に移す。",
    check(project) {
      const violations = [];
      for (const { file, text, imports } of project.files) {
        const service = file.match(/^main\/services\/([^/]+)\//)?.[1];
        for (const forbidden of FORBIDDEN_SERVICE_DEPENDENCIES[service] ?? []) {
          for (const { target } of imports) {
            if (
              target?.startsWith(`main/services/${forbidden}/`) ||
              target === `shared/${forbidden}.ts`
            ) {
              violations.push({ file, detail: `knows ${forbidden}: imports ${target}` });
            }
          }
          const word = SERVICE_WORDS[forbidden];
          for (const match of word ? text.matchAll(new RegExp(`\\w*${word}\\w*`, "gi")) : []) {
            violations.push({ file, detail: `knows ${forbidden}: mentions ${match[0]}` });
          }
        }
      }
      return violations;
    },
  },
  {
    id: "service-names",
    rule: "FORBIDDEN_SERVICE_DEPENDENCIES と SERVICE_WORDS に書く名前は、main/services にある service の名前だけ。",
    reason:
      "service の名前を変えたり消したりしたときに古い名前が残ると、その決まりは何にも当たらないまま、黙って効かなくなる。",
    fix: "scripts/structure-rules.mjs の名前を、今の service の名前に直すか消す。",
    check(project) {
      const services = serviceNames(project);
      const names = new Set([
        ...Object.entries(FORBIDDEN_SERVICE_DEPENDENCIES).flat(2),
        ...Object.keys(SERVICE_WORDS),
      ]);
      return [...names]
        .filter((name) => !services.has(name))
        .map((name) => ({ file: "main/services", detail: `has no service named ${name}` }));
    },
  },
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
    rule: "関数・メソッドの名前を Of・For で終えない (pullRequestOf、contentTypeFor など)。",
    reason:
      "「〜の X」だけの名前は、何をする関数かを言っていない。呼び出しを読むたびに、引数まで読んで意味を補うことになる。",
    fix: "何をするかを動詞で始める (getPullRequest、getContentType など)。",
    check(project) {
      const violations = [];
      const isFunction = (node) =>
        node?.type === "FunctionExpression" || node?.type === "ArrowFunctionExpression";
      for (const { file, parseResult } of project.files) {
        visitNodes(parseResult.program, (node) => {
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
          if (key?.type === "Identifier" && /[a-z0-9](Of|For)$/.test(key.name)) {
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
    id: "no-backlog-id-in-comment",
    rule: "コードのコメントに backlog の ID（F43 など）を書かない。",
    reason:
      "コメントは、そのファイルを初めて読む人のために現在の姿を書く。ID は経緯への参照で、初めて読む人には意味が無い。",
    fix: "ID を消す。経緯はコミットメッセージや設計のドキュメントに書く。",
    check(project) {
      const violations = [];
      for (const { file, parseResult } of project.files) {
        for (const comment of parseResult.comments) {
          for (const match of comment.value.matchAll(/\b[BFIP]\d{1,3}\b/g)) {
            violations.push({ file, detail: `mentions ${match[0]}` });
          }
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

// baseline に載っている違反は見逃す。載っていない違反と、直ったのに載ったままの行を返す。
export function compareWithBaseline(results, baseline) {
  return results.map(({ rule, violations }) => {
    const known = new Set(baseline[rule.id] ?? []);
    const current = new Set(violations);
    return {
      rule,
      added: violations.filter((key) => !known.has(key)),
      fixed: [...known].filter((key) => !current.has(key)).sort(),
    };
  });
}

export function toBaseline(results) {
  return Object.fromEntries(
    results
      .filter(({ violations }) => violations.length > 0)
      .map(({ rule, violations }) => [rule.id, violations]),
  );
}
