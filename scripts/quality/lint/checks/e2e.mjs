// test/e2e 向け独自 lint ルールの check 実装。メタ情報は ../rules.mjs にある。

import { lineNumberAt, visitNodes } from "../project.mjs";

const COMPUTED_STYLE_NAMES = new Set(["toHaveCSS", "getComputedStyle"]);

// `[role="group"]` や Playwright の `role=button` のように、セレクタの中でロールを指定している所。
// `data-role=` のような別の属性は含めない。
const ROLE_IN_SELECTOR = /(?<![\w-])role\s*=/;

function stringValue(node) {
  if (node?.type === "Literal" && typeof node.value === "string") {
    return node.value;
  }
  if (node?.type === "TemplateLiteral") {
    return node.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw).join("");
  }
  return null;
}

export const e2eChecks = {
  "no-computed-style"(project) {
    const violations = [];
    for (const { file, text, parseResult } of project.files) {
      visitNodes(parseResult.program, (node) => {
        if (node.type === "Identifier" && COMPUTED_STYLE_NAMES.has(node.name)) {
          violations.push({
            file,
            detail: `uses ${node.name} at line ${lineNumberAt(text, node.start)}`,
          });
        }
      });
    }
    return violations;
  },
  "no-role-selector"(project) {
    const violations = [];
    for (const { file, text, parseResult } of project.files) {
      visitNodes(parseResult.program, (node) => {
        if (node.type !== "CallExpression") {
          return;
        }
        const callee = node.callee;
        if (
          callee.type !== "MemberExpression" ||
          callee.computed ||
          callee.property.name !== "locator"
        ) {
          return;
        }
        const firstArg = node.arguments[0];
        const selector = stringValue(firstArg);
        if (selector !== null && ROLE_IN_SELECTOR.test(selector)) {
          violations.push({
            file,
            detail: `passes a role selector to locator() at line ${lineNumberAt(text, firstArg.start)}`,
          });
        }
      });
    }
    return violations;
  },
};
