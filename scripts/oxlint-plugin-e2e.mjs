// E2E テスト用の oxlint ルール。.oxlintrc.json の overrides で test/e2e にだけ効かせる。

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

export default {
  meta: { name: "yuru-e2e" },
  rules: {
    "no-computed-style": {
      meta: {
        type: "problem",
        docs: {
          description:
            "E2E で計算後の CSS の値を確かめない。配色やレイアウトを変えただけでテストが壊れ、" +
            "状態を見た目でしか表していないことも隠れる。",
        },
      },
      create(context) {
        return {
          Identifier(node) {
            if (COMPUTED_STYLE_NAMES.has(node.name)) {
              context.report({
                node,
                message:
                  `E2E で ${node.name} を使わない。見た目の値は配色やレイアウトの変更で変わる。` +
                  "状態は役割・名前・説明 (aria-*) で表し、getByRole や toHaveAccessibleDescription で確かめる。",
              });
            }
          },
        };
      },
    },
    "no-role-selector": {
      meta: {
        type: "problem",
        docs: {
          description:
            "E2E で locator() のセレクタにロールを書かない。getByRole の決まり (名前で絞る) を迂回できてしまう。",
        },
      },
      create(context) {
        return {
          CallExpression(node) {
            const callee = node.callee;
            if (
              callee.type !== "MemberExpression" ||
              callee.computed ||
              callee.property.name !== "locator"
            ) {
              return;
            }
            const selector = stringValue(node.arguments[0]);
            if (selector !== null && ROLE_IN_SELECTOR.test(selector)) {
              context.report({
                node: node.arguments[0],
                message:
                  "locator() のセレクタでロールを指定しない。getByRole でロールと名前を指定して取る。" +
                  "aria-* の状態は toHaveAttribute などで確かめる。",
              });
            }
          },
        };
      },
    },
  },
};
