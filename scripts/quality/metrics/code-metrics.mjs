#!/usr/bin/env node

// コードの複雑さの指標を測る。構造を変える前後で値を比べ、良くなったかを確かめるための道具。
// 指標は合計ではなく分布（最大・上位 10%）で見る。ファイルを分けても合計は減らないため。

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  dynamicImports,
  listSourceFiles,
  moduleSpecifiers,
  parseSourceFile,
  resolveRelativeModule,
} from "../lib/source-files.mjs";
import {
  instanceFields,
  isReceiverOf,
  memberAccesses,
  namedClasses,
  publicMethods,
} from "../lib/class-members.mjs";

const FUNCTION_TYPES = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
]);
const LOOP_TYPES = new Set([
  "ForStatement",
  "ForInStatement",
  "ForOfStatement",
  "WhileStatement",
  "DoWhileStatement",
]);
const REACT_HOOKS = [
  "useEffect",
  "useLayoutEffect",
  "useState",
  "useReducer",
  "useRef",
  "useMemo",
  "useCallback",
];
const CLASS_FIELDS_THRESHOLD = 7;
// コンポーネントは、JSX と中に書いたハンドラなども含めて 1 つの関数として数えるので、認知的複雑度と
// 行数の基準をほかの関数と分ける。
const COGNITIVE_THRESHOLD = 15;
const COMPONENT_COGNITIVE_THRESHOLD = 30;
const FUNCTION_LINES_THRESHOLD = 50;
const COMPONENT_LINES_THRESHOLD = 150;
const FUNCTION_CALLBACKS_THRESHOLD = 3;
const COMPONENT_CALLBACKS_THRESHOLD = 3;
const PARAM_BRANCHES_THRESHOLD = 3;
const TS_SUPPRESSION_PATTERN = /@ts-(ignore|expect-error|nocheck)\b/;
// lint を止めるコメント。続く部分が止めるルールの一覧 (カンマ区切り、"--" の後は理由)。
const LINT_DISABLE_PATTERN = /^\s*(?:oxlint|eslint)-disable(?:-next-line|-line)?(?:\s+(.*))?$/s;

// React のルールを止めているコメントの数。
function reactLintDisables(comments) {
  return comments.filter((comment) => {
    const match = LINT_DISABLE_PATTERN.exec(comment.value);
    if (!match) {
      return false;
    }
    const rules = (match[1] ?? "").split("--")[0].split(",");
    return rules.some((rule) => rule.trim().startsWith("react/"));
  }).length;
}

// 独自 lint の TODO として残っている違反の数。測る src の隣の scripts にある。
// 古い commit では structure-todo.json や structure-baseline.json だったため、無ければそちらも見る。
function structureTodos(root) {
  const scriptsDir = path.join(path.dirname(root), "scripts");
  const todoPath = [
    path.join(scriptsDir, "quality", "lint", "todo.json"),
    path.join(scriptsDir, "quality", "structure-todo.json"),
    path.join(scriptsDir, "structure-todo.json"),
    path.join(scriptsDir, "structure-baseline.json"),
  ].find((candidate) => fs.existsSync(candidate));
  if (!todoPath) {
    return 0;
  }
  const todo = JSON.parse(fs.readFileSync(todoPath, "utf8"));
  return sum(
    Object.values(todo).map((violations) =>
      Array.isArray(violations) ? violations.length : Object.keys(violations).length,
    ),
  );
}

// 配列リテラルの定義から独自 lint ルールの ID 一覧を拾う。
// 変数参照の要素（siblingDirectoryCyclesRule 等）は、同ファイルの const 定義から id を引く。
function extractRuleIdsFromArray(filePath, exportName) {
  if (!fs.existsSync(filePath)) {
    return null;
  }
  const { program } = parseSourceFile(filePath);
  const objectId = (expr) => {
    if (expr?.type !== "ObjectExpression") {
      return null;
    }
    const idProp = expr.properties.find(
      (prop) => prop.type === "Property" && !prop.computed && prop.key?.name === "id",
    );
    return idProp?.value?.type === "Literal" && typeof idProp.value.value === "string"
      ? idProp.value.value
      : null;
  };
  const namedRuleIds = new Map();
  let arrayExpr = null;
  for (const statement of program.body) {
    const declaration =
      statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
    if (declaration?.type !== "VariableDeclaration") {
      continue;
    }
    for (const declarator of declaration.declarations) {
      if (declarator.id?.type !== "Identifier") {
        continue;
      }
      if (declarator.id.name === exportName && declarator.init?.type === "ArrayExpression") {
        arrayExpr = declarator.init;
      } else {
        const id = objectId(declarator.init);
        if (id) {
          namedRuleIds.set(declarator.id.name, id);
        }
      }
    }
  }
  if (!arrayExpr) {
    return [];
  }
  const ids = [];
  for (const element of arrayExpr.elements) {
    if (!element) {
      continue;
    }
    const id =
      element.type === "Identifier"
        ? (namedRuleIds.get(element.name) ?? element.name)
        : objectId(element);
    if (id) {
      ids.push(id);
    }
  }
  return ids;
}

// 旧 oxlint JS プラグインの `export default { rules: { ... } }` からルール名を拾う。
function extractPluginRuleIds(filePath) {
  if (!fs.existsSync(filePath)) {
    return [];
  }
  const { program } = parseSourceFile(filePath);
  for (const statement of program.body) {
    if (
      statement.type !== "ExportDefaultDeclaration" ||
      statement.declaration?.type !== "ObjectExpression"
    ) {
      continue;
    }
    const rulesProp = statement.declaration.properties.find(
      (prop) => prop.type === "Property" && !prop.computed && prop.key?.name === "rules",
    );
    if (rulesProp?.value?.type !== "ObjectExpression") {
      return [];
    }
    return rulesProp.value.properties
      .filter((prop) => prop.type === "Property")
      .map((prop) => propertyKeyName(prop.key))
      .filter((name) => name !== null);
  }
  return [];
}

// 独自 lint ルールの総数。新形式（lint-rules.mjs）があればそこから数え、
// 過去コミットでは旧ファイル群から重複を除いて復元する。
function lintRuleCount(root) {
  const scriptsDir = path.join(path.dirname(root), "scripts");
  const unifiedPath = path.join(scriptsDir, "quality", "lint", "rules.mjs");
  const unifiedIds = extractRuleIdsFromArray(unifiedPath, "lintRules");
  if (unifiedIds !== null) {
    return new Set(unifiedIds).size;
  }

  const ids = new Set();
  const structurePath = [
    path.join(scriptsDir, "quality", "structure-rules.mjs"),
    path.join(scriptsDir, "structure-rules.mjs"),
  ].find((candidate) => fs.existsSync(candidate));
  for (const id of (structurePath && extractRuleIdsFromArray(structurePath, "rules")) || []) {
    ids.add(id);
  }

  const scriptsRulesPath = path.join(scriptsDir, "quality", "scripts-rules.mjs");
  for (const id of extractRuleIdsFromArray(scriptsRulesPath, "scriptsRules") ?? []) {
    if (id !== "siblingDirectoryCyclesRule") {
      ids.add(id);
    }
  }

  for (const pluginName of ["oxlint-plugin-src.mjs", "oxlint-plugin-e2e.mjs"]) {
    const pluginPath = [
      path.join(scriptsDir, "quality", pluginName),
      path.join(scriptsDir, pluginName),
    ].find((candidate) => fs.existsSync(candidate));
    if (pluginPath) {
      for (const id of extractPluginRuleIds(pluginPath)) {
        ids.add(id);
      }
    }
  }

  if (!ids.has("sibling-directory-cycles")) {
    const checkStructurePath = [
      path.join(scriptsDir, "quality", "check-structure.mjs"),
      path.join(scriptsDir, "check-structure.mjs"),
    ].find((candidate) => fs.existsSync(candidate));
    if (
      checkStructurePath &&
      fs.readFileSync(checkStructurePath, "utf8").includes("findSiblingDirectoryCycles")
    ) {
      ids.add("sibling-directory-cycles");
    }
  }

  return ids.size;
}

const BACKLOG_ITEM_PATTERN = /^\|\s*[A-Z]\d+\s*\|/;

// docs/backlog.md に載っているバックログアイテムの数（Now / Next / Later は区別しない）。
function backlogItems(root) {
  const backlogPath = path.join(path.dirname(root), "docs", "backlog.md");
  if (!fs.existsSync(backlogPath)) {
    return 0;
  }
  return fs
    .readFileSync(backlogPath, "utf8")
    .split("\n")
    .filter((line) => BACKLOG_ITEM_PATTERN.test(line)).length;
}

// 区切りとして読む 1〜3 文字の記号 (":"、"://" など)。
const SEPARATOR_PATTERN = /^[^\sA-Za-z0-9]{1,3}$/;
// 区切りの文字列を渡して文字列を読むメソッド。
const SEPARATOR_METHODS = new Set([
  "split",
  "indexOf",
  "lastIndexOf",
  "includes",
  "replace",
  "replaceAll",
]);
// 接頭辞・接尾辞で文字列を読むメソッド。
const AFFIX_METHODS = new Set(["startsWith", "endsWith"]);
// 正規表現を渡して文字列を読むメソッドと、正規表現で文字列を読むメソッド。
const REGEX_ARGUMENT_METHODS = new Set([
  "split",
  "replace",
  "replaceAll",
  "match",
  "matchAll",
  "search",
]);
const REGEX_RECEIVER_METHODS = new Set(["test", "exec"]);
// 正規表現の箇所は、区切りの記号の代わりにこの名前でまとめる。
const REGEX_GROUP = "正規表現";

function isStringLiteral(node) {
  return node.type === "Literal" && typeof node.value === "string";
}

function hasWhitespace(text) {
  return /\s/.test(text);
}

// 文字列の中の最初の記号 (英数字以外)。
function firstSymbol(text) {
  return /[^A-Za-z0-9]/.exec(text)?.[0] ?? null;
}

// 一覧に出すときに、制御文字が見えるようにする。
function visible(text) {
  return JSON.stringify(text).slice(1, -1);
}

function isRegexLiteral(node) {
  return node.type === "Literal" && node.regex !== undefined;
}

// 同じファイルの const に置いた正規表現。名前から中身を引けるようにする。
function regexConstants(program) {
  const constants = new Map();
  function visit(node) {
    if (
      node.type === "VariableDeclarator" &&
      node.id.type === "Identifier" &&
      node.init &&
      isRegexLiteral(node.init)
    ) {
      constants.set(node.id.name, node.init);
    }
    for (const [, child] of childEntries(node)) {
      visit(child);
    }
  }
  visit(program);
  return constants;
}

function regexText(node, constants) {
  if (!node) {
    return null;
  }
  const literal = node.type === "Identifier" ? constants.get(node.name) : node;
  if (literal && isRegexLiteral(literal)) {
    return `/${literal.regex.pattern}/${literal.regex.flags}`;
  }
  if (
    node.type === "NewExpression" &&
    node.callee.type === "Identifier" &&
    node.callee.name === "RegExp"
  ) {
    return "new RegExp(…)";
  }
  return null;
}

function isStringRaw(tag) {
  return (
    tag.type === "MemberExpression" &&
    !tag.computed &&
    tag.object.type === "Identifier" &&
    tag.object.name === "String" &&
    tag.property.name === "raw"
  );
}

function plusOperands(node) {
  if (node.type === "BinaryExpression" && node.operator === "+") {
    return [...plusOperands(node.left), ...plusOperands(node.right)];
  }
  return [node];
}

// 値を区切りでつないで文字列を組み立てる箇所と、区切りで文字列を読む箇所。同じ形の知識が
// どれだけ散っているかを見るための一覧。区切りに空白を含むもの (文や行) は数えない。
function stringFormats(program, starts) {
  const formats = [];
  const constants = regexConstants(program);
  const add = (kind, node, separator, form) => {
    formats.push({ kind, separator, form, line: lineOf(starts, node.start) });
  };

  function visitTemplate(node) {
    const texts = node.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw);
    // 値と値の間にある記号を区切りとみなす。数字に単位を付けるだけのもの ({}h{}m) は数えない。
    const separator = firstSymbol(texts.slice(1, -1).join(""));
    if (node.expressions.length >= 2 && !texts.some(hasWhitespace) && separator !== null) {
      add("組み立て", node, separator, texts.map(visible).join("{}"));
    }
  }

  function visitCall(node) {
    const name = calleeName(node.callee);
    const [argument] = node.arguments;
    const literal = argument && isStringLiteral(argument) ? argument.value : null;
    const regex = regexText(argument, constants);
    if (name === "join" && literal && !hasWhitespace(literal)) {
      add("組み立て", node, literal, `join(${JSON.stringify(literal)})`);
    } else if (name === "concat" && node.callee.type === "MemberExpression") {
      const literals = node.arguments.filter(isStringLiteral).map((arg) => arg.value);
      const separator = firstSymbol(literals.join(""));
      if (separator !== null && !literals.some(hasWhitespace)) {
        add(
          "組み立て",
          node,
          separator,
          `concat(${node.arguments.map((arg) => (isStringLiteral(arg) ? JSON.stringify(arg.value) : "{}")).join(", ")})`,
        );
      }
    } else if (SEPARATOR_METHODS.has(name) && literal !== null && SEPARATOR_PATTERN.test(literal)) {
      add("分解", node, literal, `${name}(${JSON.stringify(literal)})`);
    } else if (REGEX_ARGUMENT_METHODS.has(name) && regex !== null) {
      add("分解", node, REGEX_GROUP, `${name}(${regex})`);
    } else if (
      AFFIX_METHODS.has(name) &&
      literal !== null &&
      literal.length >= 2 &&
      !hasWhitespace(literal) &&
      firstSymbol(literal) !== null
    ) {
      // 接頭辞は最後の記号、接尾辞は最初の記号が、残りの部分との区切り。
      const symbols = literal.match(/[^A-Za-z0-9]/g);
      const separator = name === "startsWith" ? symbols[symbols.length - 1] : symbols[0];
      add("分解", node, separator, `${name}(${JSON.stringify(literal)})`);
    } else if (REGEX_RECEIVER_METHODS.has(name) && node.callee.type === "MemberExpression") {
      const receiver = regexText(node.callee.object, constants);
      if (receiver !== null) {
        add("分解", node, REGEX_GROUP, `${receiver}.${name}()`);
      }
    }
  }

  function visit(node) {
    if (node.type === "TaggedTemplateExpression") {
      // タグ付きテンプレートはタグが意味を決める。String.raw だけは普通の組み立てと同じ。
      if (isStringRaw(node.tag)) {
        visitTemplate(node.quasi);
      }
      visit(node.tag);
      for (const expression of node.quasi.expressions) {
        visit(expression);
      }
      return;
    }
    if (node.type === "TemplateLiteral") {
      visitTemplate(node);
    } else if (node.type === "BinaryExpression" && node.operator === "+") {
      const operands = plusOperands(node);
      const literals = operands.filter(isStringLiteral);
      const firstValue = operands.findIndex((operand) => !isStringLiteral(operand));
      const lastValue = operands.findLastIndex((operand) => !isStringLiteral(operand));
      const separator = firstSymbol(
        operands
          .slice(firstValue + 1, lastValue)
          .filter(isStringLiteral)
          .map((literal) => literal.value)
          .join(""),
      );
      if (
        operands.length - literals.length >= 2 &&
        !literals.some((literal) => hasWhitespace(literal.value)) &&
        separator !== null
      ) {
        add(
          "組み立て",
          node,
          separator,
          operands
            .map((operand) => (isStringLiteral(operand) ? visible(operand.value) : "{}"))
            .join(""),
        );
      }
      for (const operand of operands) {
        visit(operand);
      }
      return;
    } else if (
      node.type === "AssignmentExpression" &&
      node.operator === "+=" &&
      isStringLiteral(node.right) &&
      !hasWhitespace(node.right.value) &&
      firstSymbol(node.right.value) !== null
    ) {
      add(
        "組み立て",
        node,
        firstSymbol(node.right.value),
        `+= ${JSON.stringify(node.right.value)}`,
      );
    } else if (node.type === "CallExpression") {
      visitCall(node);
    } else if (node.type === "NewExpression" && regexText(node, constants) !== null) {
      add("分解", node, REGEX_GROUP, "new RegExp(…)");
    }
    for (const [, child] of childEntries(node)) {
      visit(child);
    }
  }

  visit(program);
  return formats;
}

function isNode(value) {
  return value !== null && typeof value === "object" && typeof value.type === "string";
}

function childEntries(node) {
  const entries = [];
  for (const [key, value] of Object.entries(node)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        if (isNode(item)) {
          entries.push([key, item]);
        }
      }
    } else if (isNode(value)) {
      entries.push([key, value]);
    }
  }
  return entries;
}

function lineStarts(text) {
  const starts = [0];
  for (let index = 0; index < text.length; index++) {
    if (text[index] === "\n") {
      starts.push(index + 1);
    }
  }
  return starts;
}

function lineOf(starts, offset) {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (starts[middle] <= offset) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  return low + 1;
}

function propertyKeyName(key) {
  if (!key) {
    return null;
  }
  return key.name ?? (typeof key.value === "string" ? key.value : null);
}

function calleeName(callee) {
  if (callee.type === "Identifier") {
    return callee.name;
  }
  if (callee.type === "MemberExpression" && !callee.computed) {
    return callee.property.name;
  }
  return null;
}

// 同じファイルのトップレベルにある interface と type の定義。引数のオブジェクト型を展開し、
// コールバックの数（関数型のプロパティ・メソッド）を数えるのに使う。
function collectLocalTypeDefs(program) {
  const defs = new Map();
  for (const statement of program.body) {
    const declaration = declarationOf(statement);
    if (declaration?.type === "TSInterfaceDeclaration" && declaration.id) {
      defs.set(declaration.id.name, declaration);
    } else if (declaration?.type === "TSTypeAliasDeclaration" && declaration.id) {
      defs.set(declaration.id.name, declaration);
    }
  }
  return defs;
}

function isFunctionTypeNode(node, typeDefs, seen = new Set()) {
  if (!node) {
    return false;
  }
  if (node.type === "TSFunctionType") {
    return true;
  }
  if (node.type === "TSParenthesizedType") {
    return isFunctionTypeNode(node.typeAnnotation, typeDefs, seen);
  }
  if (node.type === "TSUnionType") {
    return node.types.some((member) => isFunctionTypeNode(member, typeDefs, seen));
  }
  if (node.type === "TSTypeReference" && node.typeName?.type === "Identifier") {
    const name = node.typeName.name;
    if (name === "Dispatch") {
      return true;
    }
    if (seen.has(name)) {
      return false;
    }
    const def = typeDefs.get(name);
    if (def?.type === "TSTypeAliasDeclaration") {
      return isFunctionTypeNode(def.typeAnnotation, typeDefs, new Set([...seen, name]));
    }
  }
  return false;
}

function countMemberCallbacks(members, typeDefs, seen) {
  let count = 0;
  for (const member of members) {
    if (member.type === "TSMethodSignature") {
      count += 1;
    } else if (
      member.type === "TSPropertySignature" &&
      isFunctionTypeNode(member.typeAnnotation?.typeAnnotation, typeDefs, seen)
    ) {
      count += 1;
    }
  }
  return count;
}

function countTypeCallbacks(node, typeDefs, seen = new Set()) {
  if (!node) {
    return 0;
  }
  if (isFunctionTypeNode(node, typeDefs, seen)) {
    return 1;
  }
  if (node.type === "TSParenthesizedType") {
    return countTypeCallbacks(node.typeAnnotation, typeDefs, seen);
  }
  if (node.type === "TSIntersectionType") {
    return sum(node.types.map((member) => countTypeCallbacks(member, typeDefs, seen)));
  }
  if (node.type === "TSTypeLiteral") {
    return countMemberCallbacks(node.members, typeDefs, seen);
  }
  if (node.type === "TSTypeReference" && node.typeName?.type === "Identifier") {
    const name = node.typeName.name;
    if (seen.has(name)) {
      return 0;
    }
    const def = typeDefs.get(name);
    if (!def) {
      return 0;
    }
    const nextSeen = new Set([...seen, name]);
    if (def.type === "TSInterfaceDeclaration") {
      let count = countMemberCallbacks(def.body.body, typeDefs, nextSeen);
      for (const heritage of def.extends ?? []) {
        if (heritage.expression?.type === "Identifier") {
          const base = typeDefs.get(heritage.expression.name);
          if (base?.type === "TSInterfaceDeclaration" && !nextSeen.has(heritage.expression.name)) {
            count += countTypeCallbacks(
              { type: "TSTypeReference", typeName: heritage.expression },
              typeDefs,
              nextSeen,
            );
          }
        }
      }
      return count;
    }
    if (def.type === "TSTypeAliasDeclaration") {
      return countTypeCallbacks(def.typeAnnotation, typeDefs, nextSeen);
    }
  }
  return 0;
}

function countCallbackParams(params, typeDefs) {
  let count = 0;
  for (const param of params ?? []) {
    const pattern =
      param.type === "AssignmentPattern"
        ? param.left
        : param.type === "TSParameterProperty"
          ? param.parameter
          : param;
    count += countTypeCallbacks(pattern?.typeAnnotation?.typeAnnotation, typeDefs);
  }
  return count;
}

const TRANSPARENT_TYPE_WRAPPERS = new Set(["Readonly", "Partial", "Required"]);

function collectMemberPropertyNames(members, out) {
  for (const member of members ?? []) {
    if (
      (member.type === "TSPropertySignature" || member.type === "TSMethodSignature") &&
      !member.computed
    ) {
      const name = propertyKeyName(member.key);
      if (name) {
        out.add(name);
      }
    }
  }
}

// 型ノードが表すオブジェクトのプロパティ名集合を、ユニオンの枝ごとに返す。
function collectTypePropertyNameBranches(node, typeDefs, seen = new Set()) {
  if (!node) {
    return [new Set()];
  }
  if (node.type === "TSParenthesizedType") {
    return collectTypePropertyNameBranches(node.typeAnnotation, typeDefs, seen);
  }
  if (node.type === "TSUnionType") {
    return node.types.flatMap((member) => collectTypePropertyNameBranches(member, typeDefs, seen));
  }
  if (node.type === "TSIntersectionType") {
    const combined = new Set();
    for (const member of node.types) {
      for (const branch of collectTypePropertyNameBranches(member, typeDefs, seen)) {
        for (const name of branch) {
          combined.add(name);
        }
      }
    }
    return [combined];
  }
  if (node.type === "TSTypeLiteral") {
    const names = new Set();
    collectMemberPropertyNames(node.members, names);
    return [names];
  }
  if (node.type === "TSTypeReference" && node.typeName?.type === "Identifier") {
    const name = node.typeName.name;
    if (TRANSPARENT_TYPE_WRAPPERS.has(name)) {
      const inner = node.typeArguments?.params?.[0] ?? node.typeParameters?.params?.[0];
      return collectTypePropertyNameBranches(inner, typeDefs, seen);
    }
    if (seen.has(name)) {
      return [new Set()];
    }
    const def = typeDefs.get(name);
    if (!def) {
      return [new Set()];
    }
    const nextSeen = new Set([...seen, name]);
    if (def.type === "TSInterfaceDeclaration") {
      const names = new Set();
      collectMemberPropertyNames(def.body?.body, names);
      for (const heritage of def.extends ?? []) {
        if (heritage.expression?.type === "Identifier") {
          for (const branch of collectTypePropertyNameBranches(
            { type: "TSTypeReference", typeName: heritage.expression },
            typeDefs,
            nextSeen,
          )) {
            for (const inheritedName of branch) {
              names.add(inheritedName);
            }
          }
        }
      }
      return [names];
    }
    if (def.type === "TSTypeAliasDeclaration") {
      return collectTypePropertyNameBranches(def.typeAnnotation, typeDefs, nextSeen);
    }
  }
  return [new Set()];
}

function findIdAttributePairsInNames(names) {
  const list = [...names];
  const pairs = [];
  for (const name of list) {
    if (!name.endsWith("Id") || name.length <= 2) {
      continue;
    }
    const prefix = name.slice(0, -2);
    const attributes = list
      .filter(
        (other) =>
          other !== name &&
          (other === prefix ||
            (other.startsWith(prefix) &&
              other.length > prefix.length &&
              /[A-Z]/.test(other[prefix.length]))) &&
          !other.endsWith("Id") &&
          !other.endsWith("Ids"),
      )
      .sort();
    if (attributes.length > 0) {
      pairs.push(`${name} + ${attributes.join(", ")}`);
    }
  }
  return pairs;
}

// 関数・コンポーネントの引数全体（複数引数・引数オブジェクト内・混在）から、
// 同じ対象の xxxxId と xxxx / xxxxYyy を同時に受け取っている組を集める。
function measureIdWithAttributeParams(params, typeDefs) {
  const sharedNames = new Set();
  const unionBranchesList = [];

  for (const param of params ?? []) {
    let pattern = param;
    if (pattern.type === "AssignmentPattern") {
      pattern = pattern.left;
    }
    if (pattern.type === "TSParameterProperty") {
      pattern = pattern.parameter;
    }
    if (pattern.type === "RestElement") {
      pattern = pattern.argument;
    }
    if (!pattern) {
      continue;
    }
    if (pattern.type === "Identifier") {
      sharedNames.add(pattern.name);
    } else if (pattern.type === "ObjectPattern") {
      for (const prop of pattern.properties ?? []) {
        if (prop.type === "Property" && !prop.computed) {
          const name = propertyKeyName(prop.key);
          if (name) {
            sharedNames.add(name);
          }
        }
      }
    }
    const branches = collectTypePropertyNameBranches(
      pattern.typeAnnotation?.typeAnnotation,
      typeDefs,
    );
    if (branches.length <= 1) {
      for (const name of branches[0] ?? []) {
        sharedNames.add(name);
      }
    } else {
      unionBranchesList.push(branches);
    }
  }

  const found = new Set();
  if (unionBranchesList.length === 0) {
    for (const pair of findIdAttributePairsInNames(sharedNames)) {
      found.add(pair);
    }
  } else {
    for (const branches of unionBranchesList) {
      for (const branch of branches) {
        const merged = new Set([...sharedNames, ...branch]);
        for (const pair of findIdAttributePairsInNames(merged)) {
          found.add(pair);
        }
      }
    }
  }
  return [...found].sort();
}

function collectPatternBindings(pattern, names) {
  if (!pattern) {
    return;
  }
  if (pattern.type === "Identifier") {
    names.add(pattern.name);
    return;
  }
  if (pattern.type === "AssignmentPattern") {
    collectPatternBindings(pattern.left, names);
    return;
  }
  if (pattern.type === "RestElement") {
    collectPatternBindings(pattern.argument, names);
    return;
  }
  if (pattern.type === "TSParameterProperty") {
    collectPatternBindings(pattern.parameter, names);
    return;
  }
  if (pattern.type === "ObjectPattern") {
    for (const prop of pattern.properties ?? []) {
      collectPatternBindings(prop.type === "Property" ? prop.value : prop.argument, names);
    }
    return;
  }
  if (pattern.type === "ArrayPattern") {
    for (const element of pattern.elements ?? []) {
      collectPatternBindings(element, names);
    }
  }
}

function resolveParamKey(expr, paramNames, aliases, shadowed) {
  if (!expr) {
    return null;
  }
  if (expr.type === "ChainExpression") {
    return resolveParamKey(expr.expression, paramNames, aliases, shadowed);
  }
  if (expr.type === "Identifier") {
    if (shadowed.has(expr.name)) {
      return null;
    }
    if (paramNames.has(expr.name)) {
      return expr.name;
    }
    return aliases.get(expr.name) ?? null;
  }
  if (expr.type === "MemberExpression" && !expr.computed && expr.property?.type === "Identifier") {
    const base = resolveParamKey(expr.object, paramNames, aliases, shadowed);
    return base ? `${base}.${expr.property.name}` : null;
  }
  return null;
}

// 1 つの引数・prop だけに依存する単純な判定・別名式なら、その引数キーを返す。
function singleParamKeyOf(expr, paramNames, aliases) {
  const keys = new Set();
  const emptyShadow = new Set();
  let impure = false;

  function scan(node) {
    if (!node || impure) {
      return;
    }
    if (
      node.type === "Literal" ||
      (node.type === "TemplateLiteral" && (node.expressions?.length ?? 0) === 0)
    ) {
      return;
    }
    if (node.type === "ChainExpression") {
      scan(node.expression);
      return;
    }
    if (node.type === "UnaryExpression" && ["!", "typeof"].includes(node.operator)) {
      scan(node.argument);
      return;
    }
    if (node.type === "BinaryExpression" && ["===", "!==", "==", "!="].includes(node.operator)) {
      scan(node.left);
      scan(node.right);
      return;
    }
    if (node.type === "LogicalExpression" && ["&&", "||"].includes(node.operator)) {
      scan(node.left);
      scan(node.right);
      return;
    }
    if (node.type === "Identifier" && node.name === "undefined") {
      return;
    }
    const key = resolveParamKey(node, paramNames, aliases, emptyShadow);
    if (key) {
      keys.add(key);
      return;
    }
    impure = true;
  }

  scan(expr);
  return !impure && keys.size === 1 ? [...keys][0] : null;
}

// 関数・コンポーネント本体のトップレベル const で作った 1 段エイリアス（分割代入や
// `const isClose = action.kind === "close"` 等）を元の引数・prop キーへ対応付ける。
function collectParamAliases(body, paramNames) {
  const aliases = new Map();
  if (body?.type !== "BlockStatement") {
    return aliases;
  }
  const emptyShadow = new Set();
  for (const stmt of body.body) {
    if (stmt.type !== "VariableDeclaration" || stmt.kind !== "const") {
      continue;
    }
    for (const decl of stmt.declarations) {
      if (!decl.init) {
        continue;
      }
      if (decl.id?.type === "ObjectPattern") {
        const base = resolveParamKey(decl.init, paramNames, aliases, emptyShadow);
        if (!base) {
          continue;
        }
        for (const prop of decl.id.properties ?? []) {
          if (
            prop.type === "Property" &&
            !prop.computed &&
            prop.key?.type === "Identifier" &&
            prop.value?.type === "Identifier"
          ) {
            aliases.set(prop.value.name, `${base}.${prop.key.name}`);
          }
        }
      } else if (decl.id?.type === "Identifier") {
        const key = singleParamKeyOf(decl.init, paramNames, aliases);
        if (key) {
          aliases.set(decl.id.name, key);
        }
      }
    }
  }
  return aliases;
}

function collectConditionParamKeys(expr, paramNames, aliases, shadowed, out) {
  if (!expr) {
    return;
  }
  if (expr.type === "ChainExpression") {
    collectConditionParamKeys(expr.expression, paramNames, aliases, shadowed, out);
    return;
  }
  if (expr.type === "UnaryExpression" && ["!", "typeof"].includes(expr.operator)) {
    collectConditionParamKeys(expr.argument, paramNames, aliases, shadowed, out);
    return;
  }
  if (expr.type === "BinaryExpression" && ["===", "!==", "==", "!="].includes(expr.operator)) {
    collectConditionParamKeys(expr.left, paramNames, aliases, shadowed, out);
    collectConditionParamKeys(expr.right, paramNames, aliases, shadowed, out);
    return;
  }
  if (expr.type === "LogicalExpression" && ["&&", "||"].includes(expr.operator)) {
    collectConditionParamKeys(expr.left, paramNames, aliases, shadowed, out);
    collectConditionParamKeys(expr.right, paramNames, aliases, shadowed, out);
    return;
  }
  const key = resolveParamKey(expr, paramNames, aliases, shadowed);
  if (key) {
    out.add(key);
  }
}

// 1 つの関数・コンポーネントの中で、同じ引数・prop（とその 1 段エイリアス）が条件分岐に
// 使われる最大回数と、その引数キーを返す。責務の異なる処理をフラグ引数やモード prop で
// 無理に 1 箇所へ押し込む臭い（制御結合）を捉える。
function measureParamBranches(fnNode) {
  const paramNames = new Set();
  for (const param of fnNode.params ?? []) {
    collectPatternBindings(param, paramNames);
  }
  if (paramNames.size === 0 || !fnNode.body) {
    return { count: 0, param: null };
  }

  const aliases = collectParamAliases(fnNode.body, paramNames);
  const counts = new Map();

  function recordCondition(expr, shadowed) {
    const keys = new Set();
    collectConditionParamKeys(expr, paramNames, aliases, shadowed, keys);
    for (const key of keys) {
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }

  function walk(node, shadowed, inCondition) {
    if (!node || typeof node !== "object") {
      return;
    }
    if (FUNCTION_TYPES.has(node.type)) {
      const nextShadowed = new Set(shadowed);
      for (const param of node.params ?? []) {
        collectPatternBindings(param, nextShadowed);
      }
      walk(node.body, nextShadowed, false);
      return;
    }
    if (node.type === "IfStatement" || node.type === "ConditionalExpression") {
      recordCondition(node.test, shadowed);
      walk(node.test, shadowed, true);
      walk(node.consequent, shadowed, false);
      walk(node.alternate, shadowed, false);
      return;
    }
    if (node.type === "SwitchStatement") {
      recordCondition(node.discriminant, shadowed);
      walk(node.discriminant, shadowed, true);
      for (const switchCase of node.cases ?? []) {
        walk(switchCase, shadowed, false);
      }
      return;
    }
    if (node.type === "LogicalExpression" && node.operator === "&&") {
      if (!inCondition) {
        recordCondition(node.left, shadowed);
      }
      walk(node.left, shadowed, true);
      walk(node.right, shadowed, false);
      return;
    }
    for (const [, child] of childEntries(node)) {
      walk(child, shadowed, inCondition);
    }
  }

  walk(fnNode.body, new Set(), false);

  let maxCount = 0;
  let maxParam = null;
  for (const [param, count] of counts) {
    if (count > maxCount || (count === maxCount && maxParam !== null && param < maxParam)) {
      maxCount = count;
      maxParam = param;
    }
  }
  return { count: maxCount, param: maxParam };
}

// 認知的複雑度（SonarSource の定義を簡略化したもの）と循環的複雑度を、関数を単位に数える。
// 関数の中で定義された関数（コールバックなど）は、外側の関数の一部として深さを 1 つ増やして数える。
function measureFunctions(program, starts) {
  const functions = [];
  const typeDefs = collectLocalTypeDefs(program);

  function addStructure(context, increment) {
    context.unit.cognitive += increment;
    context.unit.cyclomatic += 1;
    context.unit.maxNesting = Math.max(context.unit.maxNesting, context.nesting + 1);
  }

  function visitChildren(node, context, nestedKeys = new Set()) {
    for (const [key, child] of childEntries(node)) {
      const nesting = context.unit && nestedKeys.has(key) ? context.nesting + 1 : context.nesting;
      visit(child, node, { ...context, nesting });
    }
  }

  function visitIf(node, parent, context) {
    const isElseIf = parent?.type === "IfStatement" && parent.alternate === node;
    addStructure(context, isElseIf ? 1 : 1 + context.nesting);
    visit(node.test, node, context);
    visit(node.consequent, node, { ...context, nesting: context.nesting + 1 });
    if (!node.alternate) {
      return;
    }
    if (node.alternate.type === "IfStatement") {
      visit(node.alternate, node, context);
      return;
    }
    context.unit.cognitive += 1;
    visit(node.alternate, node, { ...context, nesting: context.nesting + 1 });
  }

  function visit(node, parent, context) {
    if (FUNCTION_TYPES.has(node.type)) {
      if (!context.unit) {
        const name = node.id?.name ?? context.nameHint ?? "(anonymous)";
        const paramBranch = measureParamBranches(node);
        const unit = {
          name: context.className ? `${context.className}.${name}` : name,
          // React は大文字で始まる名前をコンポーネントとして扱う (小文字は DOM の要素になる)。
          component: !context.className && /^[A-Z]/.test(name),
          startLine: lineOf(starts, node.start),
          endLine: lineOf(starts, node.end),
          cognitive: 0,
          cyclomatic: 1,
          maxNesting: 0,
          callbacks: countCallbackParams(node.params, typeDefs),
          paramBranches: paramBranch.count,
          paramBranchName: paramBranch.param,
          idWithAttributePairs: measureIdWithAttributeParams(node.params, typeDefs),
        };
        unit.lines = unit.endLine - unit.startLine + 1;
        functions.push(unit);
        visitChildren(node, { unit, nesting: 0 });
        return;
      }
      visitChildren(node, { ...context, nesting: context.nesting + 1 });
      return;
    }

    if (!context.unit) {
      if (node.type === "ClassDeclaration" || node.type === "ClassExpression") {
        visitChildren(node, { ...context, className: node.id?.name ?? context.nameHint });
        return;
      }
      if (node.type === "VariableDeclarator") {
        visitChildren(node, { ...context, nameHint: node.id?.name ?? null });
        return;
      }
      if (["MethodDefinition", "PropertyDefinition", "Property"].includes(node.type)) {
        visitChildren(node, { ...context, nameHint: propertyKeyName(node.key) });
        return;
      }
      visitChildren(node, context);
      return;
    }

    if (node.type === "IfStatement") {
      visitIf(node, parent, context);
      return;
    }
    if (node.type === "ConditionalExpression") {
      addStructure(context, 1 + context.nesting);
      visitChildren(node, context, new Set(["consequent", "alternate"]));
      return;
    }
    if (node.type === "SwitchStatement") {
      context.unit.cognitive += 1 + context.nesting;
      context.unit.maxNesting = Math.max(context.unit.maxNesting, context.nesting + 1);
      context.unit.cyclomatic += node.cases.filter((switchCase) => switchCase.test).length;
      visitChildren(node, context, new Set(["cases"]));
      return;
    }
    if (LOOP_TYPES.has(node.type)) {
      addStructure(context, 1 + context.nesting);
      visitChildren(node, context, new Set(["body"]));
      return;
    }
    if (node.type === "CatchClause") {
      addStructure(context, 1 + context.nesting);
      visitChildren(node, context, new Set(["body"]));
      return;
    }
    if (node.type === "LogicalExpression") {
      context.unit.cyclomatic += 1;
      const continuesSequence =
        parent?.type === "LogicalExpression" && parent.operator === node.operator;
      if (!continuesSequence) {
        context.unit.cognitive += 1;
      }
    }
    visitChildren(node, context);
  }

  visit(program, null, { unit: null, nesting: 0 });
  return functions;
}

function measureNodes(program) {
  const hooks = Object.fromEntries(REACT_HOOKS.map((name) => [name, 0]));
  const looseness = { any: 0, asAssertion: 0, nonNullAssertion: 0, tsSuppression: 0 };

  function visit(node) {
    if (node.type === "CallExpression") {
      const name = calleeName(node.callee);
      if (Object.hasOwn(hooks, name)) {
        hooks[name] += 1;
      }
    } else if (node.type === "TSAnyKeyword") {
      looseness.any += 1;
    } else if (node.type === "TSAsExpression" || node.type === "TSTypeAssertion") {
      const isConstAssertion =
        node.typeAnnotation.type === "TSTypeReference" &&
        node.typeAnnotation.typeName.name === "const";
      if (!isConstAssertion) {
        looseness.asAssertion += 1;
      }
    } else if (node.type === "TSNonNullExpression") {
      looseness.nonNullAssertion += 1;
    }
    for (const [, child] of childEntries(node)) {
      visit(child);
    }
  }

  visit(program);
  return { hooks, looseness };
}

function exportedNames(parseResult) {
  const names = [];
  for (const declaration of parseResult.module.staticExports) {
    for (const entry of declaration.entries) {
      if (entry.exportName.kind === "Name") {
        names.push(entry.exportName.name);
      } else if (entry.exportName.kind === "Default") {
        names.push("default");
      }
    }
  }
  return names;
}

// 型の位置。関数の名前が出てきても、値として使ってはいない。
const TYPE_KEYS = new Set([
  "typeAnnotation",
  "returnType",
  "typeParameters",
  "typeArguments",
  "superTypeArguments",
  "superTypeParameters",
  "implements",
]);

// 分割代入を含む、束縛を作る位置にある名前。
function patternNames(pattern, names = []) {
  if (!pattern) {
    return names;
  }
  if (pattern.type === "Identifier") {
    names.push(pattern.name);
  } else if (pattern.type === "ObjectPattern") {
    for (const property of pattern.properties) {
      patternNames(property.type === "RestElement" ? property.argument : property.value, names);
    }
  } else if (pattern.type === "ArrayPattern") {
    for (const element of pattern.elements) {
      patternNames(element, names);
    }
  } else if (pattern.type === "AssignmentPattern") {
    patternNames(pattern.left, names);
  } else if (pattern.type === "RestElement") {
    patternNames(pattern.argument, names);
  } else if (pattern.type === "TSParameterProperty") {
    patternNames(pattern.parameter, names);
  }
  return names;
}

function declarationOf(statement) {
  return statement.type === "ExportNamedDeclaration" ||
    statement.type === "ExportDefaultDeclaration"
    ? statement.declaration
    : statement;
}

// ブロックの直下で宣言された名前。var は関数の単位で数える (varNames)。
function blockNames(statements) {
  const names = [];
  for (const statement of statements) {
    const declaration = declarationOf(statement);
    if (declaration?.type === "VariableDeclaration" && declaration.kind !== "var") {
      for (const declarator of declaration.declarations) {
        patternNames(declarator.id, names);
      }
    } else if (
      (declaration?.type === "FunctionDeclaration" || declaration?.type === "ClassDeclaration") &&
      declaration.id
    ) {
      names.push(declaration.id.name);
    }
  }
  return names;
}

// 関数の中で var で宣言された名前。中の関数には入らない。
function varNames(node, names = []) {
  for (const [, child] of childEntries(node)) {
    if (FUNCTION_TYPES.has(child.type)) {
      continue;
    }
    if (child.type === "VariableDeclaration" && child.kind === "var") {
      for (const declarator of child.declarations) {
        patternNames(declarator.id, names);
      }
    }
    varNames(child, names);
  }
  return names;
}

// export された関数のうち、同じファイルの中で使われているもの。外に使わせているかは呼び出し側
// (measure) が絞る。自分の中での再帰と、型の位置 (typeof f など) は使っているとみなさない。
function exportedFunctionsUsedInFile(program) {
  const functions = new Map();
  for (const statement of program.body) {
    const declaration = declarationOf(statement);
    if (declaration?.type === "FunctionDeclaration" && declaration.id) {
      functions.set(declaration.id.name, declaration);
    } else if (declaration?.type === "VariableDeclaration") {
      for (const declarator of declaration.declarations) {
        if (declarator.id.type === "Identifier" && FUNCTION_TYPES.has(declarator.init?.type)) {
          functions.set(declarator.id.name, declarator.init);
        }
      }
    }
  }

  const exported = new Set();
  for (const statement of program.body) {
    if (statement.type === "ExportNamedDeclaration" && !statement.source) {
      if (statement.exportKind === "type") {
        continue;
      }
      const declaration = statement.declaration;
      if (declaration?.type === "FunctionDeclaration" && declaration.id) {
        exported.add(declaration.id.name);
      } else if (declaration?.type === "VariableDeclaration") {
        for (const declarator of declaration.declarations) {
          patternNames(declarator.id).forEach((name) => exported.add(name));
        }
      }
      for (const specifier of statement.specifiers) {
        if (specifier.exportKind !== "type" && specifier.local.type === "Identifier") {
          exported.add(specifier.local.name);
        }
      }
    } else if (statement.type === "ExportDefaultDeclaration") {
      const declaration = statement.declaration;
      if (declaration.type === "FunctionDeclaration" && declaration.id) {
        exported.add(declaration.id.name);
      } else if (declaration.type === "Identifier") {
        exported.add(declaration.name);
      }
    }
  }
  const targets = [...exported].filter((name) => functions.has(name));
  if (targets.length === 0) {
    return [];
  }

  const used = new Set();
  // module 直下より内側のスコープ。ここで同じ名前を宣言していれば、別のものを指す。
  const scopes = [];

  function reference(name, node) {
    const fn = functions.get(name);
    if (
      fn &&
      !scopes.some((scope) => scope.has(name)) &&
      (node.start < fn.start || node.start >= fn.end)
    ) {
      used.add(name);
    }
  }

  function withScope(names, callback) {
    scopes.push(new Set(names));
    callback();
    scopes.pop();
  }

  // 束縛される名前は飛ばし、既定値と計算されたキーだけを見る。
  function visitPattern(pattern) {
    if (!pattern || pattern.type === "Identifier") {
      return;
    }
    if (pattern.type === "AssignmentPattern") {
      visitPattern(pattern.left);
      visit(pattern.right);
    } else if (pattern.type === "ObjectPattern") {
      for (const property of pattern.properties) {
        if (property.type === "RestElement") {
          visitPattern(property.argument);
        } else {
          if (property.computed) {
            visit(property.key);
          }
          visitPattern(property.value);
        }
      }
    } else if (pattern.type === "ArrayPattern") {
      pattern.elements.forEach(visitPattern);
    } else if (pattern.type === "RestElement") {
      visitPattern(pattern.argument);
    } else if (pattern.type === "TSParameterProperty") {
      visitPattern(pattern.parameter);
    } else {
      visit(pattern);
    }
  }

  function visitFunction(node) {
    const names = node.params.flatMap((param) => patternNames(param));
    if (node.type === "FunctionExpression" && node.id) {
      names.push(node.id.name);
    }
    if (node.body) {
      names.push(...varNames(node.body));
    }
    withScope(names, () => {
      node.params.forEach(visitPattern);
      if (node.body?.type === "BlockStatement") {
        visitBlock(node.body.body);
      } else if (node.body) {
        visit(node.body);
      }
    });
  }

  function visitBlock(statements) {
    withScope(blockNames(statements), () => {
      statements.forEach(visit);
    });
  }

  function visitJsxName(name) {
    if (name.type === "JSXIdentifier") {
      reference(name.name, name);
    } else if (name.type === "JSXMemberExpression") {
      visitJsxName(name.object);
    }
  }

  function visitChildren(node) {
    for (const [key, child] of childEntries(node)) {
      if (!TYPE_KEYS.has(key)) {
        visit(child);
      }
    }
  }

  function visit(node) {
    switch (node.type) {
      case "ImportDeclaration":
      case "ExportAllDeclaration":
      case "BreakStatement":
      case "ContinueStatement":
      case "JSXClosingElement":
        return;
      case "ExportNamedDeclaration":
        // export { f } は使っているのではなく、出しているだけ。
        if (node.declaration) {
          visit(node.declaration);
        }
        return;
      case "ExportDefaultDeclaration":
        if (node.declaration.type !== "Identifier") {
          visit(node.declaration);
        }
        return;
      case "Identifier":
        reference(node.name, node);
        return;
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression":
        visitFunction(node);
        return;
      case "BlockStatement":
      case "StaticBlock":
        visitBlock(node.body);
        return;
      case "SwitchStatement":
        visit(node.discriminant);
        withScope(blockNames(node.cases.flatMap((switchCase) => switchCase.consequent)), () => {
          for (const switchCase of node.cases) {
            if (switchCase.test) {
              visit(switchCase.test);
            }
            switchCase.consequent.forEach(visit);
          }
        });
        return;
      case "ForStatement":
      case "ForInStatement":
      case "ForOfStatement": {
        const head = node.type === "ForStatement" ? node.init : node.left;
        const names =
          head?.type === "VariableDeclaration" && head.kind !== "var"
            ? head.declarations.flatMap((declarator) => patternNames(declarator.id))
            : [];
        withScope(names, () => {
          visitChildren(node);
        });
        return;
      }
      case "CatchClause":
        withScope(patternNames(node.param), () => {
          visitPattern(node.param);
          visit(node.body);
        });
        return;
      case "VariableDeclarator":
        visitPattern(node.id);
        if (node.init) {
          visit(node.init);
        }
        return;
      case "ClassDeclaration":
      case "ClassExpression":
        withScope(node.id ? [node.id.name] : [], () => {
          if (node.superClass) {
            visit(node.superClass);
          }
          visit(node.body);
        });
        return;
      case "MemberExpression":
        visit(node.object);
        if (node.computed) {
          visit(node.property);
        }
        return;
      case "Property":
      case "MethodDefinition":
      case "PropertyDefinition":
      case "AccessorProperty":
        if (node.computed) {
          visit(node.key);
        }
        if (node.value) {
          visit(node.value);
        }
        return;
      case "LabeledStatement":
        visit(node.body);
        return;
      case "JSXOpeningElement":
        visitJsxName(node.name);
        node.attributes.forEach(visit);
        return;
      case "JSXAttribute":
        if (node.value) {
          visit(node.value);
        }
        return;
    }
    if (node.type.startsWith("TS")) {
      // 型は数えない。as・satisfies・! などが包む式だけを見る。
      if (isNode(node.expression)) {
        visit(node.expression);
      }
      return;
    }
    visitChildren(node);
  }

  visit(program);
  return targets.filter((name) => used.has(name));
}

// 他のモジュールがどの名前を import しているか。名前空間 import と export *、分割代入しない import() は「全部使う」とみなす。
function importedNamesByModule(parsedFiles, sourceFiles) {
  const usage = new Map();

  function use(modulePath, name) {
    if (!modulePath) {
      return;
    }
    if (!usage.has(modulePath)) {
      usage.set(modulePath, new Set());
    }
    usage.get(modulePath).add(name);
  }

  for (const { filePath, parseResult } of parsedFiles) {
    for (const declaration of parseResult.module.staticImports) {
      const target = resolveRelativeModule(filePath, declaration.moduleRequest.value, sourceFiles);
      for (const entry of declaration.entries) {
        const kind = entry.importName.kind;
        use(target, kind === "Name" ? entry.importName.name : kind === "Default" ? "default" : "*");
      }
    }
    for (const declaration of parseResult.module.staticExports) {
      for (const entry of declaration.entries) {
        if (!entry.moduleRequest) {
          continue;
        }
        const target = resolveRelativeModule(filePath, entry.moduleRequest.value, sourceFiles);
        const kind = entry.importName.kind;
        use(target, kind === "Name" ? entry.importName.name : "*");
      }
    }
    const dynamic = dynamicImports(parseResult);
    for (const { specifier, names } of dynamic) {
      for (const name of names) {
        use(resolveRelativeModule(filePath, specifier, sourceFiles), name);
      }
    }
    // 残りは型の位置の import("x")。
    for (const specifier of moduleSpecifiers(parseResult)) {
      const isListed =
        parseResult.module.staticImports.some((item) => item.moduleRequest.value === specifier) ||
        parseResult.module.staticExports.some((item) =>
          item.entries.some((entry) => entry.moduleRequest?.value === specifier),
        ) ||
        dynamic.some((item) => item.specifier === specifier);
      if (!isListed) {
        use(resolveRelativeModule(filePath, specifier, sourceFiles), "*");
      }
    }
  }

  return usage;
}

// 公開メソッドのうち、自分のクラスの中でも this から使われているもの（自分の中からの呼び出しは
// 除く）。テストからしか使われていないものは偽の公開メソッドなので数えない。どこからも使われて
// いないものは、公開ではあるので数える。
function publicMethodsUsedInClass(filePath, program, accessesInMeasured, accessesInImporters) {
  const ownAccesses =
    accessesInMeasured.find((entry) => entry.filePath === filePath)?.accesses ?? [];
  const names = [];
  for (const classNode of namedClasses(program)) {
    const className = classNode.id.name;
    const isOutside = (accessFile, start) =>
      accessFile !== filePath || start < classNode.start || start >= classNode.end;
    const isUsedFrom = (accessesByFile, name) =>
      accessesByFile.some(({ filePath: accessFile, accesses }) =>
        accesses.some(
          (access) =>
            access.name === name &&
            isReceiverOf(access.receiver, className) &&
            isOutside(accessFile, access.start),
        ),
      );
    for (const method of publicMethods(classNode)) {
      const name = method.key.name;
      const isUsedInClass = ownAccesses.some(
        (access) =>
          access.name === name &&
          access.receiver === "this" &&
          access.start >= classNode.start &&
          access.start < classNode.end &&
          (access.start < method.start || access.start >= method.end),
      );
      const isTestOnly =
        !isUsedFrom(accessesInMeasured, name) && isUsedFrom(accessesInImporters, name);
      if (isUsedInClass && !isTestOnly) {
        names.push(`${className}.${name}`);
      }
    }
  }
  return names;
}

// 共通基盤とプロセス直下の入口（機能間のモジュール性を測るときに除外するまとまり）。
const NON_FEATURE_UNITS = new Set([
  "main",
  "main/infra",
  "preload",
  "renderer",
  "renderer/lib",
  "shared",
]);

// ファイルが属する機能・基盤のまとまりを返す。
// main/services/<service>/... → "main/services/<service>"、main/infra/... → "main/infra"、
// renderer/components/<Component>/... → "renderer/components/<Component>"、
// shared/... → "shared"、preload/... → "preload"。
function unitOf(relativePath) {
  const parts = relativePath.split(path.sep);
  if (
    ((parts[0] === "main" && parts[1] === "services") ||
      (parts[0] === "renderer" && parts[1] === "components")) &&
    parts.length >= 4
  ) {
    return `${parts[0]}/${parts[1]}/${parts[2]}`;
  }
  if (parts[0] === "main" && parts[1] === "infra") {
    return "main/infra";
  }
  if (parts[0] === "shared" || parts[0] === "preload") {
    return parts[0];
  }
  return parts.length > 2 ? `${parts[0]}/${parts[1]}` : parts[0];
}

// Newman のモジュール性。import のつながりを向きを見ずに数え、同じグループの中に収まる割合から、
// 同じ数のつながりを偶然に結んだ場合に収まる割合を引いたもの。-0.5 以上 1 未満で、0 は偶然と同じ程度。
function computeModularity(links, groupOf) {
  const degree = new Map();
  const inside = new Map();
  for (const [a, b] of links) {
    degree.set(a, (degree.get(a) ?? 0) + 1);
    degree.set(b, (degree.get(b) ?? 0) + 1);
    const groupA = groupOf(a);
    if (groupA === groupOf(b)) {
      inside.set(groupA, (inside.get(groupA) ?? 0) + 1);
    }
  }
  const groupDegree = new Map();
  for (const [file, count] of degree) {
    const group = groupOf(file);
    groupDegree.set(group, (groupDegree.get(group) ?? 0) + count);
  }
  const total = links.length;
  if (total === 0) {
    return 0;
  }
  let modularity = 0;
  for (const [group, count] of groupDegree) {
    modularity += (inside.get(group) ?? 0) / total - (count / (2 * total)) ** 2;
  }
  return modularity;
}

function directoryModularity(links) {
  return computeModularity(links, (file) => path.dirname(file));
}

function unitModularity(links) {
  return computeModularity(links, unitOf);
}

function featureModularity(links) {
  const featureLinks = links.filter(
    ([a, b]) => !NON_FEATURE_UNITS.has(unitOf(a)) && !NON_FEATURE_UNITS.has(unitOf(b)),
  );
  return computeModularity(featureLinks, unitOf);
}

// 自分のディレクトリの中より、ほかの 1 つのディレクトリとの import のつながりが多いファイル。
// 置き場所を見直す候補。
function filesPulledElsewhere(links) {
  const byFile = new Map();
  const add = (file, other) => {
    const counts = byFile.get(file) ?? new Map();
    counts.set(path.dirname(other), (counts.get(path.dirname(other)) ?? 0) + 1);
    byFile.set(file, counts);
  };
  for (const [a, b] of links) {
    add(a, b);
    add(b, a);
  }
  const pulled = [];
  for (const [file, counts] of byFile) {
    const ownDirectory = path.dirname(file);
    const ownLinks = counts.get(ownDirectory) ?? 0;
    const [otherDirectory, otherLinks] = [...counts]
      .filter(([directory]) => directory !== ownDirectory)
      .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))[0] ?? [null, 0];
    if (otherDirectory !== null && otherLinks > ownLinks) {
      pulled.push({ path: file, ownLinks, otherDirectory, otherLinks });
    }
  }
  return pulled;
}

// renderer の画面のまとまり (lib を除く) どうしで、import をたどると互いに相手へ
// 届く組。コンポーネントの依存は一方向なので、組があれば階層が崩れている。
function rendererFolderCycles(links) {
  const isScreenUnit = (unit) =>
    (unit === "renderer" || unit.startsWith("renderer/")) && unit !== "renderer/lib";
  const next = new Map();
  for (const [a, b] of links) {
    const from = unitOf(a);
    const to = unitOf(b);
    if (from !== to && isScreenUnit(from) && isScreenUnit(to)) {
      const targets = next.get(from) ?? new Set();
      targets.add(to);
      next.set(from, targets);
    }
  }
  const reachable = (start) => {
    const seen = new Set();
    const stack = [...(next.get(start) ?? [])];
    while (stack.length > 0) {
      const area = stack.pop();
      if (!seen.has(area)) {
        seen.add(area);
        stack.push(...(next.get(area) ?? []));
      }
    }
    return seen;
  };
  const areas = [...next.keys()].sort();
  const reach = new Map(areas.map((area) => [area, reachable(area)]));
  const cycles = [];
  for (const [index, a] of areas.entries()) {
    for (const b of areas.slice(index + 1)) {
      if (reach.get(a).has(b) && reach.get(b)?.has(a)) {
        cycles.push([a, b]);
      }
    }
  }
  return cycles;
}

export function measure(rootDirectory, importerDirectories = []) {
  const root = path.resolve(rootDirectory);
  const measuredFiles = listSourceFiles(root);
  const importerFiles = importerDirectories
    .filter((directory) => fs.existsSync(directory))
    .flatMap((directory) => listSourceFiles(path.resolve(directory)));
  const allFiles = [...measuredFiles, ...importerFiles];
  const sourceFiles = new Set(allFiles);
  const measured = new Set(measuredFiles);

  const parsedFiles = allFiles.map((filePath) => {
    const text = fs.readFileSync(filePath, "utf8");
    return { filePath, text, parseResult: parseSourceFile(filePath, text) };
  });
  const usage = importedNamesByModule(parsedFiles, sourceFiles);
  // テストを除いた、測るディレクトリの中からの import だけ。
  const usageInMeasured = importedNamesByModule(
    parsedFiles.filter(({ filePath }) => measured.has(filePath)),
    sourceFiles,
  );

  const accessesInMeasured = [];
  const accessesInImporters = [];
  for (const { filePath, parseResult } of parsedFiles) {
    (measured.has(filePath) ? accessesInMeasured : accessesInImporters).push({
      filePath,
      accesses: memberAccesses(parseResult.program),
    });
  }

  const files = [];
  const fanIn = new Map();
  const areaEdges = new Map();
  const links = [];
  for (const { filePath, text, parseResult } of parsedFiles) {
    if (!measured.has(filePath)) {
      continue;
    }
    const relativePath = path.relative(root, filePath);
    const starts = lineStarts(text);
    const specifiers = moduleSpecifiers(parseResult);
    const imports = new Set(
      specifiers
        .map((specifier) => resolveRelativeModule(filePath, specifier, sourceFiles))
        .filter((target) => target && measured.has(target)),
    );
    for (const target of imports) {
      fanIn.set(target, (fanIn.get(target) ?? 0) + 1);
      const targetRelativePath = path.relative(root, target);
      links.push([relativePath, targetRelativePath]);
      const from = unitOf(relativePath);
      const to = unitOf(targetRelativePath);
      if (from !== to) {
        const key = `${from}\0${to}`;
        const edge = areaEdges.get(key) ?? { from, to, imports: 0 };
        edge.imports += 1;
        areaEdges.set(key, edge);
      }
    }
    const used = usage.get(filePath) ?? new Set();
    const usedInMeasured = usageInMeasured.get(filePath) ?? new Set();
    const isTestOnly = (name) =>
      (used.has("*") || used.has(name)) && !(usedInMeasured.has("*") || usedInMeasured.has(name));
    const exports = exportedNames(parseResult);
    const { hooks, looseness } = measureNodes(parseResult.program);
    looseness.tsSuppression = parseResult.comments.filter((comment) =>
      TS_SUPPRESSION_PATTERN.test(comment.value),
    ).length;
    files.push({
      path: relativePath,
      lines: starts.length - (text.endsWith("\n") ? 1 : 0),
      functions: measureFunctions(parseResult.program, starts),
      fanOut: imports.size,
      exports: exports.length,
      unusedExports: used.has("*") ? [] : exports.filter((name) => !used.has(name)),
      // 外向けと中向けの 2 つの層の入口を同時に出していて、責務がはっきりしなくなっている
      // かもしれないもの。テストからしか import されていないものは偽の export なので、export
      // として数えない。
      exportedFunctionsUsedInFile: exportedFunctionsUsedInFile(parseResult.program).filter(
        (name) => !isTestOnly(name),
      ),
      // 外向けと中向けの 2 つの層の入口を同じクラスが出しているかもしれないもの。
      publicMethodsUsedInClass: publicMethodsUsedInClass(
        filePath,
        parseResult.program,
        accessesInMeasured,
        accessesInImporters,
      ),
      // クラスごとのフィールドの数。多いクラスは、1 つにまとめるべき状態がばらばらに並んでいるかもしれない。
      classFields: namedClasses(parseResult.program).map((classNode) => ({
        name: classNode.id.name,
        fields: instanceFields(classNode).length,
      })),
      hooks,
      looseness,
      reactLintDisables: reactLintDisables(parseResult.comments),
      stringFormats: stringFormats(parseResult.program, starts),
      // ほかのファイルから import される数。全ファイルを見終えてから数える。
      fanIn: 0,
    });
  }
  for (const file of files) {
    file.fanIn = fanIn.get(path.join(root, file.path)) ?? 0;
  }

  return {
    files,
    areaEdges: [...areaEdges.values()],
    rendererFolderCycles: rendererFolderCycles(links),
    directoryModularity: directoryModularity(links),
    unitModularity: unitModularity(links),
    featureModularity: featureModularity(links),
    filesPulledElsewhere: filesPulledElsewhere(links),
    lintRules: lintRuleCount(root),
    structureTodos: structureTodos(root),
    backlogItems: backlogItems(root),
  };
}

function percentile(values, ratio) {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(ratio * (sorted.length - 1))];
}

function distribution(values, threshold) {
  return {
    max: Math.max(0, ...values),
    p90: percentile(values, 0.9),
    overThreshold: values.filter((value) => value > threshold).length,
  };
}

function sum(values) {
  return values.reduce((total, value) => total + value, 0);
}

export function summarize(metrics) {
  const { files } = metrics;
  const functions = files.flatMap((file) => file.functions);
  return {
    files: files.length,
    lines: sum(files.map((file) => file.lines)),
    // 関数を分けただけで 1 関数あたりの値は下がる。個数と合計を並べて、分けただけかを見分ける。
    functions: functions.length,
    cognitiveTotal: sum(functions.map((fn) => fn.cognitive)),
    cyclomaticTotal: sum(functions.map((fn) => fn.cyclomatic)),
    fileLines: distribution(
      files.map((file) => file.lines),
      300,
    ),
    functionLines: distribution(
      functions.filter((fn) => !fn.component).map((fn) => fn.lines),
      FUNCTION_LINES_THRESHOLD,
    ),
    componentLines: distribution(
      functions.filter((fn) => fn.component).map((fn) => fn.lines),
      COMPONENT_LINES_THRESHOLD,
    ),
    functionCallbacks: distribution(
      functions.filter((fn) => !fn.component).map((fn) => fn.callbacks),
      FUNCTION_CALLBACKS_THRESHOLD,
    ),
    componentCallbacks: distribution(
      functions.filter((fn) => fn.component).map((fn) => fn.callbacks),
      COMPONENT_CALLBACKS_THRESHOLD,
    ),
    paramBranches: distribution(
      functions.map((fn) => fn.paramBranches),
      PARAM_BRANCHES_THRESHOLD,
    ),
    functionIdWithAttribute: functions.filter(
      (fn) => !fn.component && fn.idWithAttributePairs.length > 0,
    ).length,
    componentIdWithAttribute: functions.filter(
      (fn) => fn.component && fn.idWithAttributePairs.length > 0,
    ).length,
    cognitive: distribution(
      functions.filter((fn) => !fn.component).map((fn) => fn.cognitive),
      COGNITIVE_THRESHOLD,
    ),
    componentCognitive: distribution(
      functions.filter((fn) => fn.component).map((fn) => fn.cognitive),
      COMPONENT_COGNITIVE_THRESHOLD,
    ),
    cyclomatic: distribution(
      functions.map((fn) => fn.cyclomatic),
      10,
    ),
    nesting: distribution(
      functions.map((fn) => fn.maxNesting),
      4,
    ),
    fanOut: distribution(
      files.map((file) => file.fanOut),
      15,
    ),
    classFields: distribution(
      files.flatMap((file) => file.classFields.map((entry) => entry.fields)),
      CLASS_FIELDS_THRESHOLD,
    ),
    areaEdges: metrics.areaEdges.length,
    rendererFolderCycles: metrics.rendererFolderCycles.length,
    directoryModularity: Number(metrics.directoryModularity.toFixed(4)),
    unitModularity: Number(metrics.unitModularity.toFixed(4)),
    featureModularity: Number(metrics.featureModularity.toFixed(4)),
    exports: sum(files.map((file) => file.exports)),
    unusedExports: sum(files.map((file) => file.unusedExports.length)),
    exportedFunctionsUsedInFile: sum(files.map((file) => file.exportedFunctionsUsedInFile.length)),
    publicMethodsUsedInClass: sum(files.map((file) => file.publicMethodsUsedInClass.length)),
    hooks: Object.fromEntries(
      REACT_HOOKS.map((name) => [name, sum(files.map((file) => file.hooks[name]))]),
    ),
    looseness: Object.fromEntries(
      Object.keys(files[0]?.looseness ?? {}).map((name) => [
        name,
        sum(files.map((file) => file.looseness[name])),
      ]),
    ),
    reactLintDisables: sum(files.map((file) => file.reactLintDisables)),
    lintRules: metrics.lintRules,
    structureTodos: metrics.structureTodos,
    backlogItems: metrics.backlogItems,
    stringFormats: stringFormatCounts(files),
  };
}

// 区切りで文字列を組み立てる・読む箇所の数と、それがあるファイルの数。
function stringFormatCounts(files) {
  const formats = files.flatMap((file) => file.stringFormats);
  const parses = formats.filter((format) => format.kind === "分解");
  const regexParses = parses.filter((format) => format.separator === REGEX_GROUP);
  return {
    builds: formats.length - parses.length,
    separatorParses: parses.length - regexParses.length,
    regexParses: regexParses.length,
    files: files.filter((file) => file.stringFormats.length > 0).length,
  };
}

function top(items, score, count = 10) {
  return [...items].sort((a, b) => score(b) - score(a)).slice(0, count);
}

function printReport(metrics) {
  const summary = summarize(metrics);
  const functions = metrics.files.flatMap((file) =>
    file.functions.map((fn) => ({ ...fn, file: file.path })),
  );
  const lines = [];
  const section = (title, rows) => {
    lines.push("", `## ${title}`, ...rows);
  };
  const where = (fn) => `${fn.file}:${fn.startLine} ${fn.name}`;
  const dist = (value) =>
    `最大 ${value.max} / 上位10% ${value.p90} / 基準超え ${value.overThreshold}`;

  section("概要", [
    `ファイル ${summary.files} / 行 ${summary.lines} / 関数 ${summary.functions}`,
    `複雑度の合計: 認知的 ${summary.cognitiveTotal} / 循環的 ${summary.cyclomaticTotal}`,
    `ファイルの行数（基準 300）: ${dist(summary.fileLines)}`,
    `関数の行数（コンポーネント以外、基準 ${FUNCTION_LINES_THRESHOLD}）: ${dist(summary.functionLines)}`,
    `コンポーネントの行数（基準 ${COMPONENT_LINES_THRESHOLD}）: ${dist(summary.componentLines)}`,
    `関数のコールバック引数の数（コンポーネント以外、基準 ${FUNCTION_CALLBACKS_THRESHOLD}）: ${dist(summary.functionCallbacks)}`,
    `コンポーネントのコールバック props の数（基準 ${COMPONENT_CALLBACKS_THRESHOLD}）: ${dist(summary.componentCallbacks)}`,
    `同一引数・prop の分岐回数（基準 ${PARAM_BRANCHES_THRESHOLD}）: ${dist(summary.paramBranches)}`,
    `ID と同じ対象の属性を同時に受け取る関数（コンポーネント以外）: ${summary.functionIdWithAttribute} 件`,
    `ID と同じ対象の属性を同時に受け取るコンポーネント: ${summary.componentIdWithAttribute} 件`,
    `認知的複雑度（コンポーネント以外、基準 ${COGNITIVE_THRESHOLD}）: ${dist(summary.cognitive)}`,
    `コンポーネントの認知的複雑度（基準 ${COMPONENT_COGNITIVE_THRESHOLD}）: ${dist(summary.componentCognitive)}`,
    `循環的複雑度（基準 10）: ${dist(summary.cyclomatic)}`,
    `ネストの深さ（基準 4）: ${dist(summary.nesting)}`,
    `import 先の数（基準 15）: ${dist(summary.fanOut)}`,
    `クラスのフィールドの数（基準 ${CLASS_FIELDS_THRESHOLD}）: ${dist(summary.classFields)}`,
    `機能・基盤間の依存の数: ${summary.areaEdges} 件`,
    `renderer のフォルダどうしで、import をたどると互いに届く組: ${summary.rendererFolderCycles}`,
    `ディレクトリのモジュール性（-0.5〜1、高いほど import し合うファイルが同じディレクトリにある）: ${summary.directoryModularity}`,
    `機能・基盤単位のモジュール性（全辺、-0.5〜1）: ${summary.unitModularity}`,
    `機能間のモジュール性（共通基盤・入口を除く、-0.5〜1）: ${summary.featureModularity}`,
    `export ${summary.exports} / 使われていない export ${summary.unusedExports} / 同じファイルでも使われている export された関数 ${summary.exportedFunctionsUsedInFile}`,
    `自分のクラスでも使われている公開メソッド ${summary.publicMethodsUsedInClass}`,
    `フック: ${Object.entries(summary.hooks)
      .map(([name, count]) => `${name} ${count}`)
      .join(" / ")}`,
    `型のゆるさ: ${Object.entries(summary.looseness)
      .map(([name, count]) => `${name} ${count}`)
      .join(" / ")}`,
    `独自 lint ルール: ${summary.lintRules} 件`,
    `無効化 / TODO: React のルールを止めるコメント ${summary.reactLintDisables} / 独自 lint の TODO ${summary.structureTodos}`,
    `バックログ: ${summary.backlogItems} 件`,
    `文字列: 区切りで組み立てる ${summary.stringFormats.builds} / 区切りで読む ${summary.stringFormats.separatorParses} / 正規表現で読む ${summary.stringFormats.regexParses} / それがあるファイル ${summary.stringFormats.files}`,
  ]);
  section(
    "長いファイル",
    top(metrics.files, (file) => file.lines).map((file) => `${file.lines}\t${file.path}`),
  );
  section(
    "フィールドの多いクラス",
    top(
      metrics.files.flatMap((file) =>
        file.classFields.map((entry) => ({ ...entry, path: file.path })),
      ),
      (entry) => entry.fields,
    ).map((entry) => `${entry.fields}\t${entry.path} ${entry.name}`),
  );
  section(
    "長い関数",
    top(functions, (fn) => fn.lines).map((fn) => `${fn.lines}\t${where(fn)}`),
  );
  section(
    "コールバック引数の多い関数（コンポーネント以外）",
    top(
      functions.filter((fn) => !fn.component && fn.callbacks > 0),
      (fn) => fn.callbacks,
    ).map((fn) => `${fn.callbacks}\t${where(fn)}`),
  );
  section(
    "コールバック props の多いコンポーネント",
    top(
      functions.filter((fn) => fn.component && fn.callbacks > 0),
      (fn) => fn.callbacks,
    ).map((fn) => `${fn.callbacks}\t${where(fn)}`),
  );
  section(
    "同じ引数・prop で分岐が多い関数・コンポーネント",
    top(
      functions.filter((fn) => fn.paramBranches > PARAM_BRANCHES_THRESHOLD),
      (fn) => fn.paramBranches,
    ).map((fn) => `${fn.paramBranches}\t${fn.paramBranchName}\t${where(fn)}`),
  );
  section(
    "ID と同じ対象の属性を同時に受け取る関数（コンポーネント以外）",
    functions
      .filter((fn) => !fn.component && fn.idWithAttributePairs.length > 0)
      .map((fn) => `${fn.idWithAttributePairs.join("; ")}\t${where(fn)}`),
  );
  section(
    "ID と同じ対象の属性を同時に受け取るコンポーネント",
    functions
      .filter((fn) => fn.component && fn.idWithAttributePairs.length > 0)
      .map((fn) => `${fn.idWithAttributePairs.join("; ")}\t${where(fn)}`),
  );
  section(
    "認知的複雑度の高い関数（循環的複雑度・ネスト）",
    top(functions, (fn) => fn.cognitive).map(
      (fn) => `${fn.cognitive}\t(${fn.cyclomatic}, ${fn.maxNesting})\t${where(fn)}`,
    ),
  );
  section(
    "import 先の多いモジュール",
    top(metrics.files, (file) => file.fanOut).map((file) => `${file.fanOut}\t${file.path}`),
  );
  section(
    "import 元の多いモジュール",
    top(metrics.files, (file) => file.fanIn).map((file) => `${file.fanIn}\t${file.path}`),
  );
  section(
    "機能・基盤間の import の多い組",
    top(metrics.areaEdges, (edge) => edge.imports).map(
      (edge) => `${edge.imports}\t${edge.from} -> ${edge.to}`,
    ),
  );
  section(
    "自分のディレクトリより、ほかのディレクトリとの import が多いファイル（自分のディレクトリ・ほかのディレクトリ）",
    top(metrics.filesPulledElsewhere, (file) => file.otherLinks - file.ownLinks).map(
      (file) => `${file.ownLinks}\t${file.otherLinks}\t${file.path} -> ${file.otherDirectory}`,
    ),
  );
  section(
    "useEffect の多いファイル（useState・useRef）",
    top(metrics.files, (file) => file.hooks.useEffect)
      .filter((file) => file.hooks.useEffect > 0)
      .map(
        (file) =>
          `${file.hooks.useEffect}\t(${file.hooks.useState}, ${file.hooks.useRef})\t${file.path}`,
      ),
  );
  section(
    "型のゆるさの多いファイル（any・as・!・ts-ignore）",
    top(metrics.files, (file) => sum(Object.values(file.looseness)))
      .filter((file) => sum(Object.values(file.looseness)) > 0)
      .map(
        (file) =>
          `${sum(Object.values(file.looseness))}\t(${Object.values(file.looseness).join(", ")})\t${file.path}`,
      ),
  );
  section(
    "使われていない export の多いファイル",
    top(metrics.files, (file) => file.unusedExports.length)
      .filter((file) => file.unusedExports.length > 0)
      .map(
        (file) => `${file.unusedExports.length}\t${file.path}: ${file.unusedExports.join(", ")}`,
      ),
  );
  section(
    "同じファイルの中でも使われている、export された関数の多いファイル",
    top(metrics.files, (file) => file.exportedFunctionsUsedInFile.length)
      .filter((file) => file.exportedFunctionsUsedInFile.length > 0)
      .map(
        (file) =>
          `${file.exportedFunctionsUsedInFile.length}\t${file.path}: ${file.exportedFunctionsUsedInFile.join(", ")}`,
      ),
  );
  section(
    "自分のクラスの中でも使われている、公開メソッドの多いファイル",
    top(metrics.files, (file) => file.publicMethodsUsedInClass.length)
      .filter((file) => file.publicMethodsUsedInClass.length > 0)
      .map(
        (file) =>
          `${file.publicMethodsUsedInClass.length}\t${file.path}: ${file.publicMethodsUsedInClass.join(", ")}`,
      ),
  );
  section(
    "区切りで組み立てる・読む文字列（区切りの記号ごと）",
    metrics.files
      .flatMap((file) =>
        file.stringFormats.map((format) => ({
          ...format,
          path: file.path,
        })),
      )
      .sort(
        (a, b) =>
          a.separator.localeCompare(b.separator) ||
          a.kind.localeCompare(b.kind) ||
          a.form.localeCompare(b.form) ||
          a.path.localeCompare(b.path),
      )
      .map(
        (format) =>
          `${JSON.stringify(format.separator)}\t${format.kind}\t${format.form}\t${format.path}:${format.line}`,
      ),
  );
  console.log(lines.join("\n").trimStart());
}

// 各指標の定義と意図。スナップショットの差分表示とダッシュボードの正になる。
export const METRIC_DEFINITIONS = [
  {
    key: "directoryModularity",
    label: "ディレクトリのモジュール性（-0.5〜1、高いほど良い）",
    intent: "import し合うファイルが同じディレクトリにまとまっている度合い。",
    higherIsBetter: true,
    read: (s) => s.directoryModularity,
  },
  {
    key: "unitModularity",
    label: "機能・基盤単位のモジュール性（全辺、-0.5〜1、高いほど良い）",
    intent:
      "サブディレクトリを service・画面フォルダ・基盤のまとまりに統合した Newman モジュール性。ディレクトリ分割による誤減点を除いて見る。",
    higherIsBetter: true,
    read: (s) => s.unitModularity,
  },
  {
    key: "featureModularity",
    label: "機能間のモジュール性（共通基盤・入口を除く、-0.5〜1、高いほど良い）",
    intent:
      "shared・main/infra・renderer/lib とプロセス直下の入口を除き、機能どうしの import のまとまり具合だけを見る。",
    higherIsBetter: true,
    read: (s) => s.featureModularity,
  },
  {
    key: "files",
    label: "ファイル数",
    intent: "ソースファイルの総数。",
    read: (s) => s.files,
  },
  {
    key: "lines",
    label: "src の行数",
    intent: "src 全体の行数。",
    read: (s) => s.lines,
  },
  {
    key: "functions",
    label: "関数の数",
    intent: "関数の総数。",
    read: (s) => s.functions,
  },
  {
    key: "cognitiveTotal",
    label: "認知的複雑度の合計",
    intent: "コード全体で読むときに追う分岐と入れ子の総量。",
    read: (s) => s.cognitiveTotal,
  },
  {
    key: "cyclomaticTotal",
    label: "循環的複雑度の合計",
    intent: "コード全体の分岐の総数。",
    read: (s) => s.cyclomaticTotal,
  },
  {
    key: "fileLinesMax",
    label: "いちばん長いファイルの行数",
    intent: "極端に肥大化したファイルを見つける。",
    read: (s) => s.fileLines.max,
  },
  {
    key: "fileLinesOver",
    label: "300 行を超えるファイル",
    intent: "責務が多すぎるファイルを見つける。",
    read: (s) => s.fileLines.overThreshold,
  },
  {
    key: "functionLinesMax",
    label: "いちばん長い関数の行数（React コンポーネント以外）",
    intent: "処理が集中しすぎた関数を見つける。",
    read: (s) => s.functionLines.max,
  },
  {
    key: "functionLinesOver",
    label: "50 行を超える関数（React コンポーネント以外）",
    intent: "長すぎる関数を見つける。",
    read: (s) => s.functionLines.overThreshold,
  },
  {
    key: "componentLinesMax",
    label: "いちばん長い React コンポーネントの行数",
    intent: "責務が集中しすぎた React コンポーネントを見つける。",
    read: (s) => s.componentLines.max,
  },
  {
    key: "componentLinesOver",
    label: "150 行を超える React コンポーネント",
    intent: "大きすぎる React コンポーネントを見つける。",
    read: (s) => s.componentLines.overThreshold,
  },
  {
    key: "cognitiveMax",
    label: "認知的複雑度の最大",
    intent: "もっとも読みにくい 1 箇所の分岐・入れ子の重さを見つける。",
    read: (s) => Math.max(s.cognitive.max, s.componentCognitive.max),
  },
  {
    key: "cognitiveOver",
    label: "認知的複雑度が 15 を超える関数（React コンポーネント以外）",
    intent: "分岐や入れ子が重く読みにくい関数を見つける。",
    read: (s) => s.cognitive.overThreshold,
  },
  {
    key: "componentCognitiveOver",
    label: "認知的複雑度が 30 を超える React コンポーネント",
    intent: "分岐やハンドラが込み入った React コンポーネントを見つける。",
    read: (s) => s.componentCognitive.overThreshold,
  },
  {
    key: "nestingOver",
    label: "ネストが 4 を超える関数",
    intent: "条件の前提を追いにくい深い入れ子を見つける。",
    read: (s) => s.nesting.overThreshold,
  },
  {
    key: "functionCallbacksMax",
    label: "コールバック引数がいちばん多い関数の数（React コンポーネント以外）",
    intent: "コールバック引数がもっとも多い関数の引数数。",
    read: (s) => s.functionCallbacks.max,
  },
  {
    key: "functionCallbacksOver",
    label: "コールバック引数が 3 を超える関数（React コンポーネント以外）",
    intent: "処理を外部へ丸投げしている関数を見つける。",
    read: (s) => s.functionCallbacks.overThreshold,
  },
  {
    key: "componentCallbacksMax",
    label: "コールバック props がいちばん多い React コンポーネントの数",
    intent: "コールバック props がもっとも多い React コンポーネントの props 数。",
    read: (s) => s.componentCallbacks.max,
  },
  {
    key: "componentCallbacksOver",
    label: "コールバック props が 3 を超える React コンポーネント",
    intent: "親へのコールバックのバケツリレーを見つける。",
    read: (s) => s.componentCallbacks.overThreshold,
  },
  {
    key: "paramBranchesMax",
    label: "同じ引数・prop で分岐がいちばん多い関数・コンポーネントの分岐数",
    intent: "1 つの引数・prop によるモード分岐が最も集中している箇所の分岐数。",
    read: (s) => s.paramBranches.max,
  },
  {
    key: "paramBranchesOver",
    label: "同じ引数・prop での分岐が 3 を超える関数・コンポーネント",
    intent:
      "責務の異なる処理をフラグ引数やモード prop で無理に 1 箇所へまとめている箇所（制御結合）を見つける。",
    read: (s) => s.paramBranches.overThreshold,
  },
  {
    key: "functionIdWithAttribute",
    label: "ID と同じ対象の属性を同時に受け取る関数（React コンポーネント以外）",
    intent:
      "worktreeId と worktree / worktreePath のように、同じ対象の ID と実体・導出属性を別々に受け取っている関数（SSoT の崩れや責務の漏れ）を見つける。",
    read: (s) => s.functionIdWithAttribute,
  },
  {
    key: "componentIdWithAttribute",
    label: "ID と同じ対象の属性を同時に受け取る React コンポーネント",
    intent:
      "worktreeId と worktree / worktreeBadge のように、同じ対象の ID と実体・表示用属性を別々に受け取っているコンポーネント（表示と操作の責務混在・SSoT の崩れ）を見つける。",
    read: (s) => s.componentIdWithAttribute,
  },
  {
    key: "fanOutMax",
    label: "import 先がいちばん多いファイルの import 数",
    intent: "依存が集中したファイルを見つける。",
    read: (s) => s.fanOut.max,
  },
  {
    key: "fanOutOver",
    label: "import 先が 15 を超えるファイル",
    intent: "依存先が多すぎるファイルを見つける。",
    read: (s) => s.fanOut.overThreshold,
  },
  {
    key: "classFieldsMax",
    label: "フィールドがいちばん多いクラスのフィールド数",
    intent: "状態や依存を最も多く抱えているクラスのフィールド数。",
    read: (s) => s.classFields.max,
  },
  {
    key: "classFieldsOver",
    label: "フィールドが 7 を超えるクラス",
    intent: "状態や依存を抱え込みすぎたクラスを見つける。",
    read: (s) => s.classFields.overThreshold,
  },
  {
    key: "areaEdges",
    label: "機能・基盤間の依存の数",
    intent: "機能・基盤のまとまりをまたぐ依存（A → B）の数。機能間の結合度を見る。",
    read: (s) => s.areaEdges,
  },
  {
    key: "exportedFunctionsUsedInFile",
    label: "同じファイルでも使われている export された関数",
    intent:
      "複数レイヤーの関数を同時に公開していることを示す。責務の曖昧なモジュールで増えやすい。",
    read: (s) => s.exportedFunctionsUsedInFile,
  },
  {
    key: "publicMethodsUsedInClass",
    label: "自分のクラスでも使われている公開メソッド",
    intent:
      "複数レイヤーのメソッドを同時に公開していることを示す。責務の曖昧なクラスで増えやすい。",
    read: (s) => s.publicMethodsUsedInClass,
  },
  {
    key: "useEffect",
    label: "useEffect の数",
    intent: "useEffect の総数。扱いが難しいため少ない方が良い。",
    read: (s) => s.hooks.useEffect,
  },
  {
    key: "useState",
    label: "useState の数",
    intent: "useState の総数。なるべく状態は少ない方が良い。",
    read: (s) => s.hooks.useState,
  },
  {
    key: "useRef",
    label: "useRef の数",
    intent: "useRef の総数。React のデータフロー外に逃がした可変参照が増えていないかを見る。",
    read: (s) => s.hooks.useRef,
  },
  {
    key: "asAssertion",
    label: "as による型の断定",
    intent: "TypeScript の型検査をバイパスしている箇所を見つける。",
    read: (s) => s.looseness.asAssertion ?? 0,
  },
  {
    key: "reactLintDisables",
    label: "React のルールを止めるコメント",
    intent: "React の lint ルールを無効化しているコメントの数。0 件を目指す。",
    read: (s) => s.reactLintDisables,
  },
  {
    key: "lintRules",
    label: "独自 lint ルールの数",
    intent: "scripts/quality/lint/rules.mjs に定義している独自 lint ルールの総数。",
    higherIsBetter: true,
    read: (s) => s.lintRules,
  },
  {
    key: "structureTodos",
    label: "独自 lint の TODO",
    intent: "scripts/quality/lint/todo.json に残っている未修正の独自 lint 違反の数。0 件を目指す。",
    read: (s) => s.structureTodos,
  },
  {
    key: "backlogItems",
    label: "バックログアイテムの数",
    intent: "docs/backlog.md に積まれている未完了タスクの総数。溜まりすぎていないかを見る。",
    read: (s) => s.backlogItems,
  },
  {
    key: "stringBuilds",
    label: "区切りで文字列を組み立てる箇所",
    intent: "型やデータ構造で持つべき値を文字列結合で扱っている箇所を見つける。",
    read: (s) => s.stringFormats.builds,
  },
  {
    key: "stringSeparatorParses",
    label: "区切りで文字列を読む箇所",
    intent: "暗黙の文字列フォーマットを区切り文字で分解している箇所を見つける。",
    read: (s) => s.stringFormats.separatorParses,
  },
  {
    key: "stringRegexParses",
    label: "正規表現で文字列を読む箇所",
    intent: "正規表現による文字列パースの広がりを見る。",
    read: (s) => s.stringFormats.regexParses,
  },
  {
    key: "stringFormatFiles",
    label: "文字列を組み立てる・読む箇所があるファイル",
    intent: "文字列フォーマットの処理が散らばっていないかを見る。",
    read: (s) => s.stringFormats.files,
  },
];

export function toSnapshot(summary) {
  return Object.fromEntries(METRIC_DEFINITIONS.map((def) => [def.key, def.read(summary)]));
}

export function diffSnapshots(previous, current) {
  const diffs = [];
  for (const definition of METRIC_DEFINITIONS) {
    const before = previous?.[definition.key];
    const after = current[definition.key];
    if (before === after) {
      continue;
    }
    const delta = typeof before === "number" ? Number((after - before).toFixed(4)) : null;
    diffs.push({ definition, before: before ?? null, after, delta });
  }
  return diffs;
}

export function formatSnapshotDiff(diffs) {
  if (diffs.length === 0) {
    return "コード品質指標に変化はありません。";
  }
  const lines = [`コード品質指標の変化 (${diffs.length} 件):`];
  for (const { definition, before, after, delta } of diffs) {
    if (before === null) {
      lines.push(`  ${definition.label}: (新規) ${after}`);
    } else {
      const signed = delta > 0 ? `+${delta}` : `${delta}`;
      lines.push(`  ${definition.label}: ${before} -> ${after} (${signed})`);
    }
    if (definition.intent) {
      lines.push(`    意図: ${definition.intent}`);
    }
  }
  return lines.join("\n");
}

function readSnapshotFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    return null;
  }
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function parseCliArgs(args) {
  const options = {
    rootDirectory: "src",
    jsonPath: null,
    snapshotPath: null,
    checkPath: null,
  };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--json") {
      options.jsonPath = args[++index];
    } else if (arg === "--snapshot") {
      options.snapshotPath = args[++index];
    } else if (arg === "--check") {
      options.checkPath = args[++index];
    } else {
      options.rootDirectory = arg;
    }
  }
  return options;
}

const invokedUrl = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : null;
if (invokedUrl === import.meta.url) {
  const { rootDirectory, jsonPath, snapshotPath, checkPath } = parseCliArgs(process.argv.slice(2));
  const measured = measure(rootDirectory, ["test"]);
  // 表示するパスは、カレントディレクトリ（worktree のルート）からの相対パスにする。
  const prefix = path.relative(process.cwd(), path.resolve(rootDirectory));
  const metrics = {
    files: measured.files.map((file) => ({ ...file, path: path.join(prefix, file.path) })),
    areaEdges: measured.areaEdges.map((edge) => ({
      ...edge,
      from: path.join(prefix, edge.from),
      to: path.join(prefix, edge.to),
    })),
    rendererFolderCycles: measured.rendererFolderCycles.map((pair) =>
      pair.map((area) => path.join(prefix, area)),
    ),
    directoryModularity: measured.directoryModularity,
    unitModularity: measured.unitModularity,
    featureModularity: measured.featureModularity,
    filesPulledElsewhere: measured.filesPulledElsewhere.map((file) => ({
      ...file,
      path: path.join(prefix, file.path),
      otherDirectory: path.join(prefix, file.otherDirectory),
    })),
    lintRules: measured.lintRules,
    structureTodos: measured.structureTodos,
    backlogItems: measured.backlogItems,
  };
  const summary = summarize(metrics);
  if (jsonPath) {
    fs.writeFileSync(jsonPath, `${JSON.stringify({ summary, ...metrics }, null, 2)}\n`);
  }
  if (snapshotPath) {
    const current = toSnapshot(summary);
    const previous = readSnapshotFile(snapshotPath);
    const diffs = diffSnapshots(previous, current);
    fs.writeFileSync(snapshotPath, `${JSON.stringify(current, null, 2)}\n`);
    console.log(formatSnapshotDiff(diffs));
  } else if (checkPath) {
    const current = toSnapshot(summary);
    const previous = readSnapshotFile(checkPath);
    const diffs = diffSnapshots(previous, current);
    if (diffs.length > 0) {
      console.error(formatSnapshotDiff(diffs));
      console.error(`\n${checkPath} が最新と一致しません。npm run metrics で更新してください。`);
      process.exitCode = 1;
    }
  } else {
    printReport(metrics);
  }
}
