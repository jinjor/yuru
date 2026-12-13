// E2E テスト用の oxlint ルール。.oxlintrc.json の overrides で test/e2e にだけ効かせる。

const COMPUTED_STYLE_NAMES = new Set(["toHaveCSS", "getComputedStyle"]);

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
  },
};
