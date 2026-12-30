# プロジェクトの指針

## 開発環境

- 普段使いの Yuru（`~/Applications/Yuru.app`・`~/.yuru/bin/yuru`）と開発用の Yuru を区別する。普段使いの Yuru は、変更を `main` に push した後、Actions が Release を公開してからアプリ上の更新機能で取り込むサイクルで運用している。
- エージェントはインストール済みの `yuru` コマンド（`yuru latest` 含む）・`install.sh`・`npm run package:local` を実行しない。
- git のフックは `.githooks` に置く。clone したら 1 回だけ `git config core.hooksPath .githooks` を実行して有効にする。
- 開発中の動作確認は、リポジトリのルートではなく作業中のタスク用ワークツリーで実行する:

```sh
npm run build
npm run app:restart
```

- メタデータの保存先（`~/.yuru`）はマシン全体で 1 箇所を普段使いと共有している点に注意する。

## 開発フロー

- タスクは `docs/backlog.md` で管理し、PR を作らず `main` に直接 push する。GitHub の Issue・PR は使わない（CI を待つぶんフィードバックが遅くなるため）。チェックは手元で済ませ、Actions はリリースの照合と公開（`release.yml`）と指標の記録（`code-metrics.yml`）にだけ使う。
- 配布する `Yuru.app` は、pre-push フックが手元でビルドして下書きの Release に置く（`scripts/release/draft-release.mjs`）。Actions は、それが push されたコミットから作ったものかを確かめて公開する。Release を手元から公開しない。
- コミット前に人間のレビューを通す（指示があるまでコミットしない）。
- コード品質指標（`npm run metrics`）とパフォーマンス指標（`test/e2e/exec-counts.json`・`test/e2e/render-counts.json`）を継続的にトラックし、変更後に `npm run metrics:report` で差分を報告する。
- 完了の定義:
  - `npm run format`・`npm run lint`・`npm run build`・`npm test` が通っていること
  - 挙動に影響する変更は関連する `npm run test:e2e` が通っていること
  - 動作確認が完了していること（軽微な変更の場合は AI による確認も可）

## バックログの運用

- 人間の指示があるまで `docs/backlog.md` に勝手に書かない。作業中に見つけた課題はその場で報告するだけにとどめる。
- ただし、lint の例外（`scripts/quality/structure-todo.json` や lint 無効化コメントなど）を追加したときは忘れ防止のため `docs/backlog.md` の `Now` に入れ、その旨を人間に報告する。
- 優先度は人間が決めるため、勝手に決めない（上記の lint 例外を除く）。
- `docs/backlog.md` には簡潔に書く。`docs/backlog-details/` に書くのはタイトルだけでは情報が漏れる場合に限り、思い出すために必要な最小限の情報だけを書き、人間のレビューと承認を得る。
- 書くのは背景・解決すべき問題・事実にとどめ、解決手段は書かない。
- 終わったタスクは `docs/backlog.md` から消し、対応する `docs/backlog-details/` のドキュメントも消す。
- バックログから新規トピックを立てるとき、明示的に作業委譲の指示がない限り相手のセッションに作業を開始させずユーザーの指示を待たせる。

## 指標のトラッキング

- lint（`scripts/quality/structure-rules.mjs`・`scripts/quality/scripts-rules.mjs`）と指標（`scripts/quality/code-metrics.mjs`）でコード品質を継続的に管理する。原則と詳細は `docs/code-quality.md` を参照する。
- 変更後は `npm run metrics` で `scripts/quality/code-metrics-snapshot.json` を更新し、表示される差分と意図を確認する（更新漏れは `npm test` で検出される）。全履歴の推移は `npm run metrics:dashboard` で `.yuru/metrics/dashboard.html` に出力できる。
- E2E 実行時は外部コマンド実行数（`test/e2e/exec-counts.json`）と React の描画数（`test/e2e/render-counts.json`: `commits` はコミット回数、`renders` は実際に再実行されたコンポーネントの延べ回数）が自動で記録・更新され、`HEAD` と比較される。差分が出たら意図しない増加がないか確認してから変更と一緒にコミットする（許容幅を超える増加はテスト失敗で通知されるが、正当な増加なら更新後のファイルをそのままコミットしてよい）。
- 変更後の指標の報告は `npm run metrics:report` を使う。出力されるテーブル（区分・指標・変化・備考、日本語、左詰め縦揃え）をそのまま使い、悪化した指標にだけ備考欄へ理由を記入して報告する。

## E2E テスト

- Electron の GUI アプリを起動するため、サンドボックス外で `npm run test:e2e` を実行する（macOS のサンドボックス内では異常終了してクラッシュ報告ダイアログが残る）。
- 既定ではウィンドウを非表示（`YURU_E2E_HIDE_WINDOW=1`）。画面を見てデバッグするときだけ `YURU_E2E_SHOW_WINDOW=1` を使う。
- 失敗時は 1 回再試行（`retries: 1`）される。機能開発中は flaky テストを深追いせず、テスト名を報告して作業を続ける。
- 実エージェント（Claude）を使うテストは macOS キーチェーンのログイン情報を借りる。`Login expired` / `401` が出たら、自分でログインやキーチェーンを触らず人間に `/login` を依頼する。

## その他の注意

- 基本的に作者本人しか使わないアプリのため、互換性を気にしすぎる必要はない。
- リポジトリ全体が作者個人の所有物であり、システム変更への制約はない。改善提案は自由にしてよい。
- コーディングは AI が行うため、作者はコードの詳細を隅々まで把握していない前提でコミュニケーションを取る。
- ユーザーから仕事の進め方の問題を指摘されたときは、「以降気をつけます」で済ませず恒久的な解決策を考える。
- `src/` にコメントは書かない（`scripts/quality/structure-rules.mjs` の `no-comments` で禁止）。意図は命名・型・構造で表現し、壊れては困る外部仕様や罠はテストとテスト名で守る。
- `scripts/` のカテゴリを勝手に追加しない。どのカテゴリにも当てはまらないスクリプトが出てきた場合は、既存カテゴリへ無理に入れずユーザーに相談する。
- あえて直さないと決めた挙動は `docs/wontfix.md` に記録する。バグを疑ったときやエッジケースを指摘する前に確認する。
- `docs/adr/`・`docs/backlog.md`・`docs/backlog-details/`・`docs/wontfix.md` は書かれた時点から古くなる前提の記録であり、実装や前提条件が変わっても整合性を取るために更新しない。
- モックアップを作る場合は、現物のスタイルを尊重して作る。
