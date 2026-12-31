# Backlog

## How to read this

- `Type`: `bug`, `polish`, `feature`, `investigate`
- `Now`: 今のテンションや作業効率に直結するもの
- `Next`: その次に効きそうなもの
- `Later`: 欲しいが、今すぐでなくてよいもの
- 詳細メモが必要な item は `docs/backlog-details/<ID>-*.md` に置く

## Now

| ID | Type | Area | Item |
|---|---|---|---|
| P35 | polish | Files / Preview | 変更ファイルの表示中の読み直しを、ファイル単位の git 呼び出しで済ませる |
| F87 | feature | App / Notifications | `yuru://` のリンクと Yuru 自身の通知から、Yuru の特定の場所を開く |
| F88 | feature | Browser | Web ブラウジング |
| F90 | feature | Files / Code | ファイル名がルートからの相対パスでなくても一つに絞れたらジャンプする |
| F97 | feature | Worktrees | worktree 一覧の項目に、マージされているかどうか・changes の数などの情報を表示する |
| F99 | feature | Files / Code | コードパネルで開いた場所の履歴を戻れるようにする |
| P46 | polish | Terminal | 左ペインのターミナルのカードが嵩張らないようにする |
| P36 | polish | Lint | `no-unused-public-methods` の例外（`PtyTerminal.hasExited`）を解消するため、呼び出し側を名前ではなく型で判定する |
| I31 | investigate | Code / Lint | renderer の構造ルールを再考する |
| P48 | polish | Code / Lint | `scripts`, `src/mobile` のルールを作る |
| P50 | polish | API / Sessions | CLI から作成した新規 topic のセッションを最初から primary にする |
| P52 | polish | Code / Metrics | パフォーマンス指標の差分を % で表示 |
| P53 | polish | Code / Lint | `src` 以外もコードコメントを全て消す |
| P54 | polish | Code / Lint | `component-exports` の例外（`isExternalPath`・`findGitHubIssueOrPrLinks`・`getWorktreeLabelText`）を解消する |

## Next

| ID | Type | Area | Item |
|---|---|---|---|
| F74 | feature | Dependencies | ライブラリの GitHub Issue / PR を長期にわたって監視する |
| P41 | investigate | Code / Types | brand type の導入を検討する |
| I24 | investigate | App / Live | 画面への更新の知らせを、操作の返事の前に待つかのポリシーを決める |
| I26 | investigate | Code / Metrics | renderer のディレクトリの分け方と、ディレクトリのモジュール性の測り方を考え直す |
| F91 | feature | Sessions / Rate Limits | Antigravity の session も、rate limit で止まったら解除時に続けられるようにする |
| B20 | bug | API / Sessions | `yuru session create` が成功したか頼んだ側がわからない |
| F86 | feature | Sessions / Usage | モデルグループ（Antigravity の Argon / Claude・GPT 枠や Claude のモデル別枠など）別の usage 枠を表示する |
| F78 | feature | Changes / Review | コミット単位でレビュー |
| F79 | feature | Skills / Sessions | 作業終了を明示的に通知するスキル |
| F80 | feature | Changes / Git | git reset ボタン |
| F81 | feature | Changes / Diff | 差分以外を折りたたんで表示 |
| B18 | bug | Files / Edit | 編集モードで閲覧中に更新された内容が反映されない |
| P18 | polish | Changes | Changes のファイル表示順を最適化する |
| P25 | polish | Home | ホーム画面のスタイルを改善する |
| F69 | feature | API / Sessions | API でセッション作成時に effort レベルを設定できるようにする |
| F68 | feature | Sessions / Rate Limits | もうすぐ 100% になる時にあらかじめ rate limit 解除を予約したい |
| F54 | feature | Changes | ショートカットキーでレビュー済みにできるようにする |
| F50 | feature | Files | 変更ファイルだけをツリー表示できるようにする |
| F46 | feature | Repos | リポジトリを管理対象から削除できるようにする |
| F57 | feature | Files / Preview | HTML プレビューを手動でリロードできるようにする |
| F12 | feature | Diff | Split mode |
| I28 | investigate | Code / Test | プロパティテストの導入を検討する |
| I29 | investigate | Code / Lint | service の代表クラス・handler・channel 以外のファイルから shared を import してよいか方針を決める |
| I30 | investigate | Code / Lint | service から別 service の shared ファイルを直接 import してよいか方針を決める |
| P47 | polish | Skills | `yuru` スキルを用途別に分割する |
| P23 | polish | Files / Preview | diff パネルが表示している内容を 1 つの取得経路にまとめる |
| P51 | polish | Worktrees | 右ペインで用のない main にフォーカスが当たっていて不便 |
| F101 | feature | Dependencies | 依存の自動アップデート |

## Later

| ID | Type | Area | Item |
|---|---|---|---|
| F92 | feature | Sessions / Rate Limits | Devin の session も、rate limit で止まったら解除時に続けられるようにする |
| F10 | feature | Terminal | ターミナル内文字列検索 |
| F85 | feature | Bookmarks | worktree 内のファイル・ディレクトリのブックマーク |
| F93 | feature | Sessions / Providers | Kimi を session provider として戻す |
| P38 | polish | Sessions / Providers | `~/.yuru/plugin` が claude 専用であることが名前からわからない |
| I25 | investigate | Sessions | `yuru` CLI 経由以外で起動された子セッションを Topic へ自動紐づけする必要があるか検討する |
| I27 | investigate | Code / Verification | TLA+ の導入を検討する |
| B22 | bug | Changes / Review | 同じファイルの staged と unstaged を同時に Reviewed にできない |
| B23 | bug | Worktrees / Git | `git worktree add` の Trace2 監視で完了通知（`onAddFinished`）が取りこぼされることがある |
| F25 | feature | Updates | Yuru の更新通知を出す |
