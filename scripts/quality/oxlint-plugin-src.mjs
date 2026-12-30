// src・scripts 用の oxlint ルール。test/e2e には test/e2e/.oxlintrc.json の設定だけが効く。

export default {
  meta: { name: "yuru-src" },
  rules: {
    "no-in-operator": {
      meta: {
        type: "problem",
        docs: {
          description:
            '`"x" in y` で値の種類を見分けない。union は kind や ok のような区別するための値を' +
            "明示的に持たせ、それで見分ける。",
        },
      },
      create(context) {
        return {
          BinaryExpression(node) {
            if (node.operator === "in") {
              context.report({
                node,
                message:
                  '`"x" in y` を使わない。union には kind や ok のような区別するための値を' +
                  "明示的に持たせ、その値で見分ける。外から来た値の形を確かめる時は、" +
                  "プロパティを読んで値そのものを確かめる。",
              });
            }
          },
        };
      },
    },
  },
};
