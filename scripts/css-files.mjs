// CSS ファイルを列挙・解析し、レイヤー・セレクタ・keyframes を取り出す。

import fs from "node:fs";
import path from "node:path";

export function listCssFiles(directory) {
  const files = [];

  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...listCssFiles(entryPath));
      continue;
    }
    if (entry.isFile() && path.extname(entry.name) === ".css") {
      files.push(path.resolve(entryPath));
    }
  }

  return files.sort();
}

// 文字列リテラルを壊さずに /* ... */ コメントを取り除く。
export function stripCssComments(cssText) {
  let result = "";
  let quote = null;
  for (let index = 0; index < cssText.length; index++) {
    const ch = cssText[index];
    if (quote) {
      result += ch;
      if (ch === "\\" && index + 1 < cssText.length) {
        result += cssText[++index];
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      result += ch;
      continue;
    }
    if (ch === "/" && cssText[index + 1] === "*") {
      const end = cssText.indexOf("*/", index + 2);
      if (end < 0) {
        break;
      }
      index = end + 1;
      continue;
    }
    result += ch;
  }
  return result;
}

// CSS テキスト（またはブロックの中身）を、その階層の文（...;）とブロック（prelude { body }）に分ける。
export function parseCssNodes(cssText) {
  const text = stripCssComments(cssText);
  const nodes = [];
  let start = 0;
  let depth = 0;
  let quote = null;
  let blockPrelude = null;
  let bodyStart = -1;

  for (let index = 0; index < text.length; index++) {
    const ch = text[index];
    if (quote) {
      if (ch === "\\" && index + 1 < text.length) {
        index++;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "{") {
      if (depth === 0) {
        blockPrelude = text.slice(start, index).trim();
        bodyStart = index + 1;
      }
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0 && blockPrelude !== null) {
        nodes.push({
          kind: "block",
          prelude: blockPrelude,
          body: text.slice(bodyStart, index),
        });
        blockPrelude = null;
        start = index + 1;
      }
    } else if (ch === ";" && depth === 0) {
      const statement = text.slice(start, index).trim();
      if (statement.length > 0) {
        nodes.push({ kind: "statement", prelude: statement, body: "" });
      }
      start = index + 1;
    }
  }

  return nodes;
}

// カンマ区切りのセレクタ列を、() や [] の中のカンマを壊さずに分ける。
export function splitSelectorList(selectorText) {
  const selectors = [];
  let start = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let quote = null;

  for (let index = 0; index < selectorText.length; index++) {
    const ch = selectorText[index];
    if (quote) {
      if (ch === "\\" && index + 1 < selectorText.length) {
        index++;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "(") {
      parenDepth++;
    } else if (ch === ")") {
      parenDepth--;
    } else if (ch === "[") {
      bracketDepth++;
    } else if (ch === "]") {
      bracketDepth--;
    } else if (ch === "," && parenDepth === 0 && bracketDepth === 0) {
      const part = selectorText.slice(start, index).trim();
      if (part.length > 0) {
        selectors.push(part);
      }
      start = index + 1;
    }
  }
  const tail = selectorText.slice(start).trim();
  if (tail.length > 0) {
    selectors.push(tail);
  }
  return selectors;
}

// CSS 内のセレクタに現れるクラス名（.foo の foo）をすべて集める。プロパティ値や keyframes は対象外。
export function collectSelectorClasses(cssText) {
  const classes = new Set();

  function visit(text) {
    for (const node of parseCssNodes(text)) {
      if (node.kind !== "block") {
        continue;
      }
      if (/^@keyframes\b/i.test(node.prelude)) {
        continue;
      }
      if (!node.prelude.startsWith("@")) {
        // 文字列リテラル（[attr=".foo"] 等）を除いてからクラス名を取り出す。
        const withoutStrings = node.prelude.replace(/"(?:\\.|[^"])*"|'(?:\\.|[^'])*'/g, "");
        for (const match of withoutStrings.matchAll(/\.([a-zA-Z_-][a-zA-Z0-9_-]*)/g)) {
          classes.add(match[1]);
        }
      }
      visit(node.body);
    }
  }

  visit(cssText);
  return classes;
}

// CSS 内のすべての @keyframes 定義の名前を集める。
export function collectKeyframes(cssText) {
  const names = [];

  function visit(text) {
    for (const node of parseCssNodes(text)) {
      if (node.kind !== "block") {
        continue;
      }
      const match = /^@keyframes\s+([a-zA-Z_-][a-zA-Z0-9_-]*)$/.exec(node.prelude);
      if (match) {
        names.push(match[1]);
        continue;
      }
      if (node.prelude.startsWith("@")) {
        visit(node.body);
      }
    }
  }

  visit(cssText);
  return names;
}
