---
name: report-changes
description: 変更後に指標の差分を報告するときに使う。
---

# 変更レポート

`npm run metrics:report` と同じ指標の表をチャットに出し、続けて詳細の HTML のパスを示す。表と HTML は同じデータから作る。

## 手順

対象の worktree に移動して実行する。比較元は `main` との分岐点で、未コミットの変更も含めて比べる。

1. `scripts/quality/code-metrics-snapshot.json` が未更新なら `npm run metrics` を実行する。
2. 指標の差分を確認する。

```sh
npm run metrics:report -- --base "$(git merge-base main HEAD)"
```

3. 悪化した指標の理由と、変更された IPC（`invoke` / `live` / `send`）・重要なライフサイクル処理のシーケンスを実コードから読み取り、`.yuru/report/input.json` に書く。前回のファイルが残っていたら、今回の変更に合わせて書き直す。
4. レポートを作る。備考入りの指標の表と HTML のパスが標準出力に出る。

```sh
node .agents/skills/report-changes/scripts/generate.mjs
```

   - 比較元のブランチは `--base <branch>`、比較先のコミットは `--head <ref>` で変えられる。
5. 標準出力をそのまま報告する。表に `（要記入）` が残っていたら `metricNotes` を補って 4 をやり直す。

```
| 区分 | 指標 | 変化 | 備考 |
| ---- | ---- | ---- | ---- |
| ...  | ...  | ...  | ...  |

詳細: <worktreeの絶対パス>/.yuru/report/changes.html
```

## `input.json` の書き方

```json
{
  "metricNotes": {
    "300 行を超えるファイル": "CodeNavigationSurface.tsx（新規 310 行）",
    "E2E実行 / git show": "worktree 削除のテスト 1 件で 2→3。原因は未確認"
  },
  "sequences": [
    {
      "channel": "codeNavigation:findDefinition",
      "kind": "invoke",
      "status": "added",
      "signature": "(WorktreeId, CodeNavigationOrigin) → CodeLocation | null",
      "summary": "Cmd+hover（100ms 待機後）または Cmd+クリックでシンボルの定義位置を 1 件引く",
      "lanes": ["IPC", "code-navigation", "worktrees", "infra"],
      "steps": [
        {
          "from": "IPC",
          "to": "code-navigation",
          "action": "findDefinition(worktreeId, origin)",
          "note": "進行中の前回定義検索を abort して新しい検索を開始"
        },
        {
          "from": "code-navigation",
          "to": "infra",
          "action": "language-server.stop()",
          "condition": "別 worktree / 別言語へ切替時のみ",
          "note": "常駐 1 プロセス維持のため古い LSP を裏で停止"
        },
        {
          "from": "code-navigation",
          "to": "IPC",
          "kind": "return",
          "action": "CodeLocation | null",
          "note": "定義元自身や worktree 外の定義は null で除外して返す"
        }
      ]
    }
  ]
}
```

### 記述ルール

- **`metricNotes`**: `scripts/quality/report-metrics.mjs` の出力で悪化（`（要記入）`）となった指標にだけ、増えたファイル・関数・テストの名前を挙げて理由を書く。確かめていない理由は書かず「原因は未確認」とする。キーは `"指標名"` または `"区分 / 指標名"`。
- **事実のみ書く**: シーケンスは必ず対象の実装ファイルを読んでから書き、推測で書かない。
- **ノイズを削る**: `fs` / `path` / `errno` のような雑多なユーティリティや、他サービス内部の実装詳細、単純な `catch` 内のエラー整形などは省き、サービス間呼び出しと本質的な `infra` 呼び出し（LSP / git / electron / ripgrep 等）だけを残す。
- **`infra` は 1 レーンにまとめる**: `lanes` には `"infra"` を 1 本だけ置き、`action` に `language-server.findDefinitions(...)` のように対象を明示する。
- **引数を入れる**: `action` には主要な引数を含めてデータの流れが追えるようにする。
- **条件と意図を明示する**: 常時ではなく特定条件でのみ走る処理には `condition` を付け、各ステップの `note` には「なぜ呼ぶか・何をしているか」を 1 行の日本語で書く。
- **種別と状態**: `kind` は `"invoke"` / `"channel"`（UI 上 `live` 表示）/ `"send"` / `"lifecycle"`、`status` は `"added"` / `"modified"` / `"removed"` / `"existing"` を使う。
