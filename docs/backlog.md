# Backlog

Last updated: 2026-12-21

Yuru の backlog。
UI 改善も機能追加も同じ土俵で扱う。
ここでは「次に何をやるか」を管理し、実装の細部や現状の正しさはコードを読む前提にする。
優先順位は、分類よりも「自分が早く仕事に使えるか」で決める。

## How to read this

- `Type`: `bug`, `polish`, `feature`, `investigate`
- `Now`: 今のテンションや作業効率に直結するもの
- `Next`: その次に効きそうなもの
- `Later`: 欲しいが、今すぐでなくてよいもの
- 詳細メモが必要な item は `docs/backlog-details/<ID>-*.md` に置く

## Priority lens

- バグでも、普段ほぼ触らない機能なら優先度は高くない
- 見た目でも、テンションや使いやすさに効くなら優先して直す
- 機能は、仕事で使う頻度が高いものほど優先する
- 「壊れているか」よりも「早く仕事に使いたいか」を優先軸にする

## Now

| ID | Type | Area | Item | Why now |
|---|---|---|---|---|
| P31 | polish | Changes / Files | Changes からファイルを開くときは preview を開かないようにする | 変更内容を確認したい |
| F76 | feature | Bookmarks | ターミナルでクリックした worktree 外のファイルをブックマークする | 個人用のタスクなど worktree 外のファイルを後から見返したいが、会話が流れたり Yuru を再起動したりすると見失う |
| B12 | bug | Sessions / Worktree Context | Claude の resume で worktree の作業指示が引き継がれない | `--append-system-prompt` の指示が保存されないため、resume すると Claude が repo root で作業してしまう。詳細: docs/backlog-details/B12-resume-worktree-context.md |
| B15 | bug | Terminal | ターミナルにフォーカスできないことがある | キーボード入力を始められないことがある |
| B16 | bug | Changes / Diff | Committed の diff を正確にする | commit 済みの変更を正しい差分でレビューしたい |
| F74 | feature | Dependencies | ライブラリの GitHub Issue / PR を長期にわたって監視する | 依存ライブラリのバグ修正や機能追加を把握したい |
| P35 | polish | Files / Preview | 変更ファイルの表示中の読み直しを、ファイル単位の git 呼び出しで済ませる | 巨大モノレポで変更ファイルを開いている間の負荷を減らしたい。scope なしの表示は 3 秒ごとの読み直しのたびに、rename 元を探すため repo 全体に `git diff --name-status HEAD` をかけている。rename 元が要るのは新規追加 (A) に見えるファイルだけで、変更 (M) なら元の名前は同じ |
| I22 | investigate | Main Worktree | main worktree の UX を考え直す | main worktree の使い方に合う操作と表示を整理したい |
| F87 | feature | App / Notifications | `yuru://` のリンクと Yuru 自身の通知から、Yuru の特定の場所を開く | エージェントからの通知やリンクをクリックして、Yuru の見たい場所をすぐに開きたい。osascript の通知はクリックしてもスクリプトエディタが開くだけ。詳細: docs/backlog-details/F87-open-from-links-and-notifications.md |
| F87 | feature | Search | 文字列検索で大文字と小文字を区別 | |
| F88 | feature | Browser | Web ブラウジング | |
| F89 | feature | Files / Code | TS コードジャンプ | |
| F90 | feature | Files / Code | ファイル名がルートからの相対パスでなくても一つに絞れたらジャンプする | |
| I23 | investigate | Sessions / UI | Session first なビューのデザイン検討 | |
| P40 | polish | Code / Review | 各ファイルに、使う側から何を隠しているかの定義を置き、エージェントが勝手に動かせないようにする | エージェントがモジュールの責務を考えず、lint を避けるためだけに隠すべき詳細を外に出してしまう (例: 1e96eae の前の版で、端末の終了コードの意味と生の出力を Sessions に渡した)。差分を見るレビューでは before と after のどちらが正しいか区別できず、「責務を直した」で通ってしまう。定義を動かすときはエスカレーションして、人か上位の存在が判断する。仕組みは未定 (案: 定義を先頭のコメントに書き、そのハッシュをロックファイルに記録して lint で照らし、ロックファイルへの書き込みを Claude Code と Codex の権限で禁じる) |
| P41 | investigate | Code / Types | brand type の導入を検討する | 対象はコード全域。一番解決したいのは worktree の path: Worktrees が返す正規化済みの path と、外から来た正規化前の path が、どちらも `string` で見分けにくい。sessions は Worktrees が返した path を文字列のまま比べる (4571b92) ので、正規化前の path を渡すと一致しない。案: 外部入力を確かめたら `WorktreePath` 型になる |
| I24 | investigate | App / Live | 画面への更新の知らせを、操作の返事の前に待つかのポリシーを決める | 気持ちとしては「待たないほう」だが、並び替え問題に類する問題の一般解が見つかってから。詳細: docs/backlog-details/I24-live-update-wait-policy.md |
| I26 | investigate | Code / Metrics | renderer のディレクトリの分け方と、ディレクトリのモジュール性の測り方を考え直す | renderer は main の service と同じ単位でディレクトリを分けている。バックエンドでは凝集性が低くても画面としては凝集性が高いコードがあり、見た目がまとまっていてもコード上はディレクトリを横断する。モジュール性の指標はこれを悪化として数える。指標を見直すか、renderer の分け方を service から独立させるかを決めたい。詳細: docs/backlog-details/I26-renderer-folders-and-modularity.md |

## Next

| ID | Type | Area | Item | Notes |
|---|---|---|---|---|
| F91 | feature | Sessions / Rate Limits | Antigravity の session も、rate limit で止まったら解除時に続けられるようにする | 利用状況は読める。agy が断られたことを記録に残すかの確認から |
| B20 | bug | API / Sessions | `yuru session create` が、session ができる前に「作成しました」と返す | agent を起動しただけで返すので、session ができないまま agent が終わっても、頼んだ側の agent に伝わらない。作業を渡せたかどうかを返したい。Claude 以外は今もこの動きで、Claude も仮登録方式に揃えると同じになる |
| P37 | polish | Code / Lint | 名詞で始まる関数・メソッドの名前を lint で禁止する | `commitPullRequests` (commit を含む PR の一覧。c592fed で改名済み) のように、名詞の名前は何をするか分からず、動詞にも読めてしまう。最初の語が動詞の一覧に入っていることを lint で求める。動詞にも名詞にも読める語 (commit など) は一覧に入れない。2026-11-23 時点で 1216 個中 129 個が当たる (P39 の出来事を受け取る関数を含む): 値やパスを返す関数 (`claudeHistoryPath` → `get…`)、真偽を返す関数 (`sameDiffSource` → `is…`)、handlers を作る関数 (`filesHandlers` → `create…`)、その他 (`statExisting`, `withDevinStore` など) |
| P39 | polish | Code / Naming | 出来事を受け取る関数の名前を `on…` に揃える | main の service に出来事を知らせるコールバックは、出来事の名前そのまま (`noticesChanged`, `repoListChanged` など)。renderer の props は `onWorktreeRemoved` のように `on…`。`on` は動詞ではないので、P37 の lint を入れるときは `on…` を通すか、これらを対象から外す |
| F84 | feature | Bookmarks | ターミナルでクリックした worktree 外のディレクトリをブックマークする | ディレクトリとファイル名が別々に表示されるとファイルのパスはクリックできないので、ディレクトリから辿りたい。F76 と F83 が前提 |
| F86 | feature | Sessions / Usage | モデルグループ別の usage 枠を表示する | Antigravity の Argon / Claude・GPT 枠や Claude のモデル別枠など、複数枠を持つ provider の残量を個別に確認したい |
| F78 | feature | Changes / Review | コミット単位でレビュー | |
| F79 | feature | Skills / Sessions | 作業終了を明示的に通知するスキル | |
| F80 | feature | Changes / Git | git reset ボタン | |
| F81 | feature | Changes / Diff | 差分以外を折りたたんで表示 | |
| B18 | bug | Files / Edit | 編集モードで閲覧中に更新された内容が反映されない | 外部で更新されたファイルの最新内容を編集モードでも確認したい |
| P18 | polish | Changes | Changes のファイル表示順を最適化する | 確認したい変更へ素早くたどり着けるようにしたい |
| P25 | polish | Home | ホーム画面のスタイルを改善する | 最初に目に入る画面の見た目を整えたい |
| F69 | feature | API / Sessions | API でセッション作成時に effort レベルを設定できるようにする | セッションの用途に応じて推論量を指定したい |
| F68 | feature | Sessions / Rate Limits | もうすぐ 100% になる時にあらかじめ rate limit 解除を予約したい | rate limit に達した後の待ち時間を減らしたい |
| F54 | feature | Changes | ショートカットキーでレビュー済みにできるようにする | ファイルレビューを素早く進めたい |
| F50 | feature | Files | 変更ファイルだけをツリー表示できるようにする | 変更箇所に絞ってファイルを確認したい |
| F46 | feature | Repos | リポジトリを管理対象から削除できるようにする | `yuru add` と対になる機能として欲しい |
| F9 | feature | Terminal | ウィンドウを広げた時に 1 行の文字数を増やす | xterm fit を調整 |
| F25 | feature | Updates | Yuru の更新通知を出す | ローカル build 運用だと更新に気づきにくい |
| I15 | investigate | IPC | `electronAPI` と IPC channel の対応を追いやすくする | renderer / preload / main で名前がズレていて読みにくいため、channel 名を露出するか shared RPC wrapper に寄せるか決めたい |
| I16 | investigate | Events | backend event の発火ポリシーと購読設計を整理する | frontend 起点 IPC の応答代わりに push すると race しやすいため、外部変化・非同期完了・プロセス終了などに用途を限定したい |
| I11 | investigate | App | モーダルとショートカットの管理設計を決める (詳細: docs/backlog-details/I11-modal-management.md) | FileSearch 導入時に Cmd+P が他モーダル裏で発火する問題が出たため、場当たり対応せず設計として直したい |
| P27 | polish | Sessions / Codex | Codex で削除済みの raw rollout を Yuru の対象から除外する | 現在のデータソースに沿った挙動だが、削除済みセッションを preview・worktree 検出の解析対象から除外すれば不要な解析を減らせる |
| P26 | polish | Files / Search | Preview / View / Edit の切り替えでファイル内検索を引き継ぐ | 同じファイルをモード間で見比べる時、検索バーの開閉状態と検索語が失われないようにしたい |
| P21 | polish | App | UI をクリックした時のインタラクションを全体的に見直す | 詳細: docs/backlog-details/P21-ui-click-interaction.md |
| F57 | feature | Files / Preview | HTML プレビューを手動でリロードできるようにする | CSS/JS 単独の変更は entry の content が変わらないと iframe が再読み込みされず表示に反映されない。現状は表示モードの切り替えで再マウントさせるしかない |
| F12 | feature | Diff | Split mode | 面積と複雑さが増える |

## Later

| ID | Type | Area | Item | Notes |
|---|---|---|---|---|
| F92 | feature | Sessions / Rate Limits | Devin の session も、rate limit で止まったら解除時に続けられるようにする | Devin は利用状況を読む手段がないので、「100% になったら記録を調べる」今の流れに乗らない。リセット時刻も分からない |
| P36 | polish | Lint | 未使用の公開メソッドを検出するルールで、呼び出し側を名前ではなく型で判定する | 呼び出し側の名前がクラス名で終わるかで判定しているので、インターフェイス経由の呼び出しを見落とす。今は `PtyTerminal.hasExited` を例外にしている（agent が `AgentTerminal` として呼ぶ）。TypeScript 7 の型を問い合わせる API は unstable で、オブジェクトの中やジェネリクスを経由する受け渡しまで拾うには、型の中身まで降りて比べる必要がある |
| F10 | feature | Terminal | ターミナル内文字列検索 | 独立機能として実装したい |
| F13 | feature | Files / Code | 選択範囲をターミナルに貼り付ける | editor と terminal の連携が必要 |
| F39 | feature | Search | 検索結果を streaming 表示する | F15 初期実装では検索完了後にまとめて表示する。巨大 repo で初回結果の待ち時間が気になったら欲しい |
| F55 | feature | Mobile | モバイル連携 | モバイルから Yuru を使えるようにしたい |
| P23 | polish | Files / Preview | diff パネルが表示している内容を 1 つの取得経路にまとめる | 差分テキストと画像で loader も state も別々にあり、表示中の内容を指す共通の識別子がない。今は取得契機と間隔をそろえて実害を消しているだけなので、片方だけ追従が漏れると「見ていない内容を Reviewed にできる」形の不整合が再発しうる |
| P24 | polish | Sessions / Providers | Codex CLI 0.147 未満のログ形式 (exec_command function_call / patch_apply_end) 向けの後方互換パーサを削除する | 2026-09-11 以降に `~/.codex/sessions` を再確認し、旧形式が1ヶ月出現していなければ削除可。確認方法込みで詳細: docs/backlog-details/P24-remove-legacy-codex-exec-format.md |
| P33 | polish | Files / Preview | Shiki の言語定義を必要なときだけ読み込む | コード表示の初期読み込みを軽くしたい |
| F62 | feature | Worktrees / Terminal | worktree でターミナルを使えるようにする | エージェントのセッションとは別にコマンドを実行したい |
| F36 | feature | Repos | `yuru add` の結果を実行中の画面に反映する | 詳細: docs/backlog-details/F36-yuru-add-refresh.md |
| F85 | feature | Bookmarks | worktree 内のファイル・ディレクトリのブックマーク | よく確認する実装にすぐたどり着きたい |
| F93 | feature | Sessions / Providers | Kimi を session provider として戻す | 2026-12 に一旦削除した。戻す条件は、kimi-code が起動時に最初のメッセージを受け取れるようになること (MoonshotAI/kimi-code#2507) と、動作を確認できる環境があること。削除のコミットと kimi の知識: docs/backlog-details/F93-kimi-revival.md |
| P38 | polish | Sessions / Providers | Claude 用の plugin の置き場所を、Claude 用と分かる名前にする | `~/.yuru/plugin` は Claude にだけ `--plugin-dir` で渡す plugin だが、名前からは分からない (`claude-plugin` など)。変えると古い `~/.yuru/plugin` が残る。動いている Claude の session が参照しているので自動では消さず、session を閉じた後に手で消す |
| I25 | investigate | Sessions | `yuru` CLI 経由以外で起動された子セッションを Topic へ自動紐づけする必要があるか検討する | Yuru v2 では `yuru` CLI 経由で起動された子セッションのみ Topic に自動紐づけする前提にしている。シェルから直接 `claude` 等を実行して作られたセッションも紐づけたい場面があるか判断したい |

## Open decisions

- (なし)

## Won't support

このツールは作者個人のためのもので、作者の利用範囲から外れる用途はサポートしない。

- macOS 以外のプラットフォーム（Windows / Linux）
- Claude / Codex / Devin / Antigravity 以外のエージェント（Kimi は Later の F93）
- 外付けボリューム上での使用
- bare repository
- UTF-8 以外の文字コードで書かれたファイル
