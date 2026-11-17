// ソースツリーのファイルを列挙・解析し、相対 import の解決先を求める。

import fs from "node:fs";
import path from "node:path";
import { parseSync, Visitor } from "oxc-parser";

const sourceExtensions = [".cjs", ".cts", ".js", ".jsx", ".mjs", ".mts", ".ts", ".tsx"];
const sourceExtensionSet = new Set(sourceExtensions);
const resolvableSourceExtensions = [
  ".cjs",
  ".cts",
  ".d.cts",
  ".d.mts",
  ".d.ts",
  ".js",
  ".jsx",
  ".mjs",
  ".mts",
  ".ts",
  ".tsx",
];
const sourceExtensionsByRuntimeExtension = new Map([
  [".js", [".ts", ".tsx", ".d.ts"]],
  [".jsx", [".tsx", ".d.ts"]],
  [".mjs", [".mts", ".d.mts"]],
  [".cjs", [".cts", ".d.cts"]],
]);

export function listSourceFiles(directory) {
  const files = [];

  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...listSourceFiles(entryPath));
      continue;
    }
    if (entry.isFile() && sourceExtensionSet.has(path.extname(entry.name))) {
      files.push(path.resolve(entryPath));
    }
  }

  return files.sort();
}

export function parseSourceFile(filePath, sourceText = fs.readFileSync(filePath, "utf8")) {
  const result = parseSync(filePath, sourceText);
  if (result.errors.length > 0) {
    throw new Error(`Could not parse ${filePath}: ${result.errors[0].message}`);
  }
  return result;
}

export function moduleSpecifiers(parseResult) {
  const specifiers = new Set();

  for (const declaration of parseResult.module.staticImports) {
    specifiers.add(declaration.moduleRequest.value);
  }
  for (const declaration of parseResult.module.staticExports) {
    for (const entry of declaration.entries) {
      if (entry.moduleRequest) {
        specifiers.add(entry.moduleRequest.value);
      }
    }
  }

  const visitor = new Visitor({
    ImportExpression(node) {
      if (node.source.type === "Literal" && typeof node.source.value === "string") {
        specifiers.add(node.source.value);
      }
    },
    TSImportType(node) {
      specifiers.add(node.source.value);
    },
  });
  visitor.visit(parseResult.program);

  return [...specifiers];
}

export function resolveRelativeModule(fromFile, specifier, sourceFiles) {
  if (!specifier.startsWith(".")) {
    return null;
  }

  const unresolvedPath = path.resolve(path.dirname(fromFile), specifier);
  const extension = path.extname(unresolvedPath);
  const candidates = [unresolvedPath];

  if (extension) {
    const sourceAlternatives = sourceExtensionsByRuntimeExtension.get(extension) ?? [];
    const pathWithoutExtension = unresolvedPath.slice(0, -extension.length);
    for (const sourceExtension of sourceAlternatives) {
      candidates.push(`${pathWithoutExtension}${sourceExtension}`);
    }
  } else {
    for (const sourceExtension of resolvableSourceExtensions) {
      candidates.push(`${unresolvedPath}${sourceExtension}`);
      candidates.push(path.join(unresolvedPath, `index${sourceExtension}`));
    }
  }

  return candidates.find((candidate) => sourceFiles.has(candidate)) ?? null;
}
