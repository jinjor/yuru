# I26 renderer のディレクトリの分け方と、ディレクトリのモジュール性の測り方

Last updated: 2026-12-21

`I26` は、renderer のディレクトリの分け方と、ディレクトリのモジュール性の指標が合っていないことのメモ。
調査時点の記録であり、以後メンテはしない。

## 背景

- renderer のディレクトリ (`changes/`・`files/`・`search/`・`preview/`・`bookmarks/` など) は、main の service と同じ単位・同じ名前で分かれている。
- lint の `renderer-screen-folders` は「renderer 直下のフォルダは画面の場所の名前か lib にする」と定めている。ただし検査するのは、`components`・`hooks` などコードの種類の名前を使っていないことだけ。
- Yuru v2 (I23) の 3 者の実装を指標で比べたとき、ディレクトリのモジュール性の差が `ExplorerPanel` 1 ファイルの置き場所で動いた。

## 解決すべき問題

- バックエンドでは凝集性が低い組み合わせでも、フロントエンドでは凝集性が高いことがある。
  service と同じ分け方では、画面としてまとまっているコードでもディレクトリを横断して import する。
- ディレクトリのモジュール性の指標は、この横断を悪化として数える。
- 決めること: 指標を見直すか、renderer の分け方を service から独立させるか。

## 事実

- `ExplorerPanel` は、1 つの worktree の Changes・Files・Search を 1 つのパネルのタブにまとめる。
  3 つの中身は `renderer/changes/`・`renderer/files/`・`renderer/search/` にあり、`ExplorerPanel` 自身はそのどれでもないディレクトリにある。
- v1 (baa8063) では、`ExplorerPanel` は `renderer/worktrees/` にあり、同じディレクトリの `WorktreeView` が使っていた。
  v2 では使う側が Topic の画面に変わり、`renderer/worktrees/` の中とのつながりが無くなった。
  - v2-claude は `renderer/topics/` に移し、モジュール性は 0.2993 から 0.3015 になった (目安は 0.3)。
  - v2-codex と v2-agy は `renderer/worktrees/` に残している。
- 指標 (`scripts/code-metrics.mjs` の `directoryModularity`) は、import の両端の `path.dirname` が一致するかだけを見る。
  親子のディレクトリも、無関係なディレクトリと同じく別のディレクトリとして数える。
- 指標は main・renderer・shared の import をまとめて 1 つの値にしている。
