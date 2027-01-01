// 独自 lint の共通基盤。ソースツリーの読み込み、AST 走査、TODO 照合を提供する。

import fs from "node:fs";
import path from "node:path";
import { listCssFiles, parseCssNodes } from "./css-files.mjs";
import {
  dynamicImports,
  listSourceFiles,
  parseSourceFile,
  resolveRelativeModule,
} from "../lib/source-files.mjs";

export function isNode(value) {
  return value !== null && typeof value === "object" && typeof value.type === "string";
}

export function visitNodes(node, visitor) {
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

export function lineNumberAt(text, offset) {
  let line = 1;
  for (let index = 0; index < offset && index < text.length; index++) {
    if (text[index] === "\n") {
      line++;
    }
  }
  return line;
}

export function toPosix(relativePath) {
  return relativePath.split(path.sep).join("/");
}

export function isUnder(file, directory) {
  return file.startsWith(`${directory}/`);
}

export function topDirectory(file) {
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

export function violationKey(violation, target = null) {
  const filePath = target ? `${target}/${violation.file}` : violation.file;
  return `${filePath}: ${violation.detail}`;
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
