# I23: Yuru v2 受け入れテスト・リグレッションテスト

設計仕様: `docs/backlog-details/I23-session-first.md`  
UI モックアップ: `docs/mockups/I23-session-first.html`

Yuru v2（Session-first / `Topic` 起点）の完了条件となる受け入れテストと、v1 から引き継ぐ既存機能のリグレッションテストを定義する。

---

## Part A: Yuru v2 新機能・構造変更の受け入れテスト

### 1. Topic の作成・編集・並び替え

- [ ] Repo ヘッダの `+` を押すと `Create Topic` モーダルが開き、入力欄にフォーカスが当たる
- [ ] Topic 名を入力して `Create`（または `Enter`）を押すと新しい Topic が該当 Repo の一覧に追加され、選択状態になる
- [ ] 空白のみの Topic 名では作成できない
- [ ] `Create Topic` モーダルを `Cancel` / `Esc` / 背景クリックで閉じると Topic は作成されない
- [ ] 作成直後の Topic には `main` worktree のみが紐づき、セッションは 0 件（カード上は `no session` 表示）で `TerminalHome`（`New session`）が開く
- [ ] Topic カードの `⋮` → `Rename topic…` から現在の名前が選択されたモーダルが開き、新しい名前を保存すると左カード・モーダル見出し・Bookmarks 見出しに即反映される
- [ ] リネーム時に空白のみでは保存できない
- [ ] リネームをキャンセルすると元の名前のままになる
- [ ] 同一 Repo 内で Topic カードをドラッグ＆ドロップで並び替えできる
- [ ] Topic カードを `main` カードより上へは並び替えできない（`main` は常に先頭固定）
- [ ] Topic カードを別の Repo グループへ跨いでドロップできない
- [ ] 複数 Repo それぞれに独立した Topic を作成・管理できる

### 2. Topic の削除と後始末

- [ ] Topic カードの `⋮` → `Close topic…` を選ぶと、この Topic 内のセッションが作成した worktree（`main` を除く）が一覧表示された確認モーダルが開く（チェックボックスによる個別選択はない）
- [ ] 削除対象に含まれる worktree に未コミット変更（dirty）がある場合、モーダル内に警告が表示され、確認の上で強制削除（`--force`）できる
- [ ] Topic を削除すると、その Topic 内のセッションが作成した worktree（`main` 除く）がすべて削除される
- [ ] Topic に `main` 以外の自前作成 worktree が 0 件のときは、確認モーダルで不要な worktree 削除リストを出さずに Topic を閉じられる
- [ ] Topic を削除しても、`main` worktree は絶対に削除されない
- [ ] Topic を削除しても、外で作成されて後から紐づいた worktree は削除されず、紐づけのみ解除される
- [ ] 別の Topic でも参照されている worktree がある場合、誤って別 Topic の作業中の worktree を消さない
- [ ] Topic を削除すると、その Topic の Bookmarks は削除される
- [ ] Topic を削除すると、その Topic 内で実行中だったセッションの PTY プロセス（runtime）は終了する
- [ ] Topic を削除しても、エージェント側のセッション履歴ファイル（Claude / Codex 等の会話ログ）自体は削除されない
- [ ] 選択中の Topic を削除すると、同じ Repo の別 Topic、または他 Repo の Topic、それらがなければ `main` へ選択が移る
- [ ] 非選択の Topic を削除したときは、現在選択中の Topic や作業中の画面が切り替わらない
- [ ] 削除確認モーダルをキャンセルすると、Topic も worktree も runtime も一切消えない

### 3. `main`（Repo ルート）

- [ ] 各 Repo の先頭に `main` カードが固定表示され、最新コミットの最終更新時刻と `terminal` ヒントが表示される
- [ ] `main` カードには `⋮` メニューが出ず、削除や並び替えの対象にならない
- [ ] `main` を選択すると他の Topic カードの選択が外れ、`main` カードが選択状態になる
- [ ] `main` を選択すると、中央下ペインに `Home`（`Open Terminal` のみ）と `Terminal` タブが表示され、`Bookmarks` ボタンは表示されない
- [ ] `main` の `Open Terminal` から Repo ルートを cwd とする素のターミナルを 1 つ以上開ける
- [ ] `main` で開いた複数 `Terminal` タブを切り替えたり、`×` で個別に終了したりできる
- [ ] `main` で全 `Terminal` タブを閉じると `Home`（`Open Terminal`）に戻る
- [ ] `main` を選択すると、右ペインに `WORKTREES` セクションは表示されず、Repo ルートの `Changes` / `Files` / `Search` のみ表示される
- [ ] `main` を選択した状態で中央上にファイルを開くと、コードヘッダの worktree バッジが `main` になる
- [ ] 別 Repo の `main` を選択すると、その Repo のルートターミナルとルート Explorer に切り替わる

### 4. セッション管理と同期

- [ ] Topic の `TerminalHome`（`New session`）から、インストール済みエージェントを選んで最初のセッションを作成できる
- [ ] 既存セッションがある Topic でも、`Home` タブ → `New session` から 2 つ目以降のセッションを追加できる
- [ ] 同一 Topic 内に異なるプロバイダ（例：Claude と Antigravity、Claude と Codex）のセッションを並べて同時に動かせる
- [ ] Topic 内のセッションが `yuru` CLI（スキル）経由で子セッションを起動したとき、`YURU_TOPIC_ID` により親セッションが属する Topic に自動で紐づく
- [ ] `yuru` CLI を経由しない直接のサブプロセス実行や各エージェント純正サブエージェントは、別セッションタブとして増えない
- [ ] Topic 内のセッションタブをドラッグ＆ドロップで並び替えでき、`TerminalHome` の `Sessions` 順序および左カード内のセッション行順序にも反映される
- [ ] セッションの活動状態（working / waiting / inactive）と最新メッセージが、左ペインの Topic カード内の各セッション行にリアルタイム同期される
- [ ] 同一 Topic に複数セッションがあるとき、左カードにはセッション数ぶんの「ステータスドット＋最新メッセージ」行が並ぶ
- [ ] セッションの活動状態と最新メッセージが、中央下のセッションタブにもリアルタイム同期される
- [ ] セッションタブの `×` を押すと、そのセッションの runtime が終了して `inactive` 状態になりタブから消える（左カード上でも `inactive` 表示になる）
- [ ] `inactive` になったセッションは `TerminalHome` の `Sessions` 一覧に残っており、クリックすると `active`（resume）としてタブに復帰する
- [ ] Topic 内の全セッションを `inactive` にすると、`Home` タブが選択状態になる
- [ ] `TerminalHome` からセッションを detach（紐づけ解除）できる（現行の detach 挙動を維持）
- [ ] Topic から開始したセッションに対し、競合しうる変更や PR 運用では専用 worktree を切るよう促すプロンプトが渡される
- [ ] セッションの起動 cwd は、Topic が属する Repo のルートになる（スキル・ハーネスが正しく読み込まれる）

### 5. Worktree の自動紐づけ・表示・操作

- [ ] 作成直後の Topic の右ペイン `WORKTREES` には `main` が 1 件表示され、選択状態になっている
- [ ] Topic 内のセッションが新しい worktree を作成すると、そのセッションが属する Topic の `WORKTREES` に自動で追加される
- [ ] 1 つのセッションが短時間に 2〜3 個の worktree を続けて作成しても、すべて漏れなく該当 Topic に紐づく
- [ ] 同じ Topic に属する 2 つ目のセッション（別プロバイダ含む）が作成した worktree も、同じ Topic の `WORKTREES` に自動で紐づく
- [ ] Topic 内のセッションが別リポジトリ（登録済み Repo）に worktree を作成したとき、`WORKTREES` に `{repo}/{worktree}` 表記で表示される
- [ ] Topic 内のセッションが metadata 管理外リポジトリに worktree を作成したとき、左ペイン `REPOS` には自動登録せず、該当 Topic の `WORKTREES` に `{repo}/{worktree}` として表示・閲覧・削除できる（※実装が過度に複雑になる場合は仕様どおり管理対象 repo に限定してよい）
- [ ] どの Topic にも紐づかず余っている非 main worktree が存在するとき、専用 UI は出さず左ペイン下部の `Errors`（エラーセンター）に通知される
- [ ] 右ペイン `WORKTREES` の `main` 以外の行でホバー時の `⋮` → `Remove worktree…` から個別に削除できる
- [ ] 右ペイン `WORKTREES` の `main` 行には削除メニューが出ず、削除できない
- [ ] 個別削除対象の worktree に未コミット変更がある場合は確認モーダルで警告が出て、`--force` で削除できる
- [ ] 現在選択中の worktree を個別削除したとき、残っている worktree（例：`main`）へ選択とコード表示がフォールバックする
- [ ] 非選択の worktree を個別削除したとき、現在の選択 worktree とコード表示は維持される
- [ ] worktree を削除した際、左カードの PR 集計と `WORKTREES` 件数も即座に更新される

### 6. GitHub PR ステータス同期

- [ ] worktree のブランチに紐づく GitHub PR の状態が変わったとき、右ペイン `WORKTREES` の `GitHubBadge` が更新される
- [ ] 右ペイン `WORKTREES` の `GitHubBadge` は現行どおり `Open #N` / `Approved #N` / `Draft #N` / `Merged #N` / `Closed #N` を区別して表示する
- [ ] 右ペインの `GitHubBadge` をクリックすると、外部ブラウザで PR URL が開き、同時にその Topic の Bookmarks へ登録される
- [ ] GitHub PR の状態が変わったとき、左ペインの Topic カードの PR 集計が更新される
- [ ] 左ペインの Topic カードの PR 集計は、`open` / `draft` / `merged` / `closed` を PR 状態アイコン＋色＋件数で表示する
- [ ] 左ペインの Topic カードでは、従来の `Approved` PR が `Open`（緑）に合算される（例：`Open` 1 件＋`Approved` 1 件なら緑アイコンで `2`）
- [ ] 同一 Topic 配下に複数状態の PR（例：`Approved`・`Draft`・`Merged`）があるとき、0 件の状態は表示されず、該当する状態のみ並んで表示される
- [ ] Topic 配下に PR が 1 件もないとき、左カードに PR 集計行は表示されない

### 7. ペイン間の連動・独立性とコード表示ヘッダ

- [ ] 左ペインで Topic を切り替えると、中央下（セッションタブ・Bookmarks）と右ペイン（`WORKTREES`・Explorer）がその Topic の状態に切り替わる
- [ ] Topic ごとに「最後に選択していた worktree」「最後に選択していたセッションタブ」が記憶され、別の Topic から戻ったときに復元される
- [ ] 中央下でセッションタブを切り替えても、右ペインの選択中 worktree・Explorer・中央上のコード表示は一切変わらない
- [ ] 右ペインで worktree を切り替えると、Explorer（`Changes` / `Files` / `Search`）と中央上のコード表示が切り替わるが、**中央下のセッションタブと Bookmarks は一切変わらない**
- [ ] 中央上のコード表示ヘッダ左端に、開いているファイルの worktree バッジ（`main` / `ci-perms` / `{repo}/{worktree}` / `External`）が表示される
- [ ] 中央上で外部ファイル（`External`）を開いている状態で右ペインの worktree を切り替えても、外部ファイル表示が意図せず潰れない（または明示的に worktree 内ファイルを開いたときだけ切り替わる）
- [ ] 中央上のコードパネルを開いたり閉じたりしても、中央下のターミナルの横幅は変わらない（折り返しが崩れない）

### 8. ターミナル内リンク解決と Topic Bookmarks

- [ ] ターミナル内の worktree 付き相対パス（例：`.yuru/worktrees/ci-perms/ci/e2e-autofix.yml`）をクリックすると、該当 worktree に切り替わり、そのファイルが中央上に開く
- [ ] ターミナル内の絶対パス（worktree 内）をクリックすると、該当 worktree に切り替わり、そのファイルが中央上に開く
- [ ] ターミナル内の行番号付きパス（例：`.yuru/worktrees/e2e-retry/scripts/retry.ts:9`）をクリックすると、該当 worktree の該当行にスクロール・ハイライトされて開く
- [ ] ターミナル内の worktree 外ファイルパス（例：`/tmp/e2e-ci-notes.md`）をクリックすると、`External` バッジ付きで中央上に開く
- [ ] ターミナル内の裸の相対パス（例：`index.ts`）をクリックしたとき、Topic 内でそのファイルを持つ worktree が 1 つだけ（または Topic の worktree が `main` のみ）なら即座に開く
- [ ] ターミナル内の裸の相対パスをクリックしたとき、Topic 内の複数 worktree に候補がある場合はクリック位置に worktree 選択ポップオーバーが出て、選択中 worktree が先頭に並ぶ
- [ ] ポップオーバーから worktree を選ぶと、その worktree に切り替わって該当ファイルが開く
- [ ] ターミナル内の URL をクリックすると、外部ブラウザで開くと同時に、現在選択中 Topic の Bookmarks に自動登録される
- [ ] ターミナル内の GitHub Issue / PR 参照（`#123` / `owner/repo#123`）をクリックすると、対応する GitHub URL が開き Topic の Bookmarks に登録される
- [ ] ターミナルバー右端の `Bookmarks` ボタンをクリックするとポップオーバーが開き、件数バッジが実件数と一致する（0 件時はバッジ非表示）
- [ ] `Bookmarks` ポップオーバーから URL や worktree 外ファイル（`/tmp/...`）を手動追加・削除できる
- [ ] `Bookmarks` の GitHub Issue / PR 項目には現行 `GitHubBadge` でステータスが表示される
- [ ] `Bookmarks` の worktree 外ファイル項目をクリックすると、中央上に `External` として開く
- [ ] 同じ Topic 内でセッションタブや worktree を切り替えても、`Bookmarks` の一覧と件数は共有されたまま変わらない
- [ ] 別の Topic へ切り替えると、`Bookmarks` はその Topic 固有のものに切り替わる

### 9. 永続化・v1 機能の廃止確認

- [ ] アプリを再起動しても、Topic 一覧（名前・並び順）が復元される
- [ ] アプリを再起動しても、各 Topic に紐づくセッション一覧（並び順・inactive 状態含む）が復元される
- [ ] アプリを再起動しても、各 Topic に紐づく worktree 一覧（作成元フラグ含む）と選択中 worktree が復元される
- [ ] アプリを再起動しても、各 Topic の Bookmarks が復元される
- [ ] アプリを再起動しても、最後に選択していた Topic（または `main`）が復元される
- [ ] v1 の `from origin` による worktree 作成 UI・機能が削除されている
- [ ] v1 の `TerminalHome` の `Suggested` セクションが削除されている
- [ ] worktree の非表示（hide）機能、`Files` の `Pinned` 機能、`Unassigned worktrees` 専用 UI が存在しない

---

## Part B: v1 既存機能のリグレッションテスト

v2 の構造変更により既存の E2E テスト（`test/e2e/*.test.ts`）はそのままでは通らなくなるため、E2E を v2 構造へ作り直す際の抜け漏れ防止チェックリストとして使う。

### 10. 左ペイン・Repo 管理

- [ ] 登録済み Repo が 0 件のとき、空状態（`No repositories`）が正しく表示される
- [ ] 複数 Repo があるとき、Repo ヘッダのドラッグ＆ドロップで Repo の並び順を変更でき、再起動後も維持される
- [ ] Repo のドラッグ中は配下のカードが不透明度低下し、意図せず他要素の操作が発火しない
- [ ] キーボード（`Enter` / `Space`）でカードを選択できる
- [ ] 長い Repo パスや Topic 名が省略（`ellipsis`）され、サイドバーの横スクロールやレイアウト崩れを起こさない

### 11. レイアウト・リサイズ・Keep-Alive

- [ ] 左ペインと中央ペインの境界、中央ペインと右ペインの境界をドラッグして幅を調整でき、再起動後も維持される
- [ ] 中央上（Code）と中央下（Terminal）の境界をドラッグして高さ比率を調整でき、再起動後も維持される
- [ ] 右ペインの幅を狭めたとき、`Changes` / `Files` / `Search` のタブ表示が `label` → `count`（アイコン＋件数）→ `icon`（アイコンのみ）の 3 段階で崩れずに切り替わる
- [ ] 実行中のセッションがある状態で別の Topic や別のセッションタブに切り替えて戻ったとき、PTY プロセスと表示バッファが生き続けており再起動されない（Keep-Alive）
- [ ] `main` の実行中 `Terminal` から別 Topic へ切り替えて戻ったときも、PTY プロセスと表示バッファが維持される

### 12. ターミナル PTY・プロバイダ・D&D

- [ ] ターミナル上でテキストのマウスドラッグ選択・コピー・ホイールスクロールが正常に動作する
- [ ] ターミナルのペーストおよび日本語 IME 入力が正常に動作する
- [ ] Claude / Codex / Antigravity / Devin / Kimi の各プロバイダでセッション起動・入出力・activity 状態（working / waiting）の検知が正常に動作する
- [ ] `Changes` または `Files` のファイル行をターミナルへドラッグ＆ドロップすると、ファイルパスがターミナル入力に差し込まれる
- [ ] コードパネルの行番号クリック（または範囲選択）で、該当ファイル＋行番号の参照がターミナルに差し込まれる
- [ ] ターミナルでセッションプロセスが自然終了（exit）したとき、タブ・左カードの状態が正しく `inactive` に更新される

### 13. Explorer（`Changes` / `Files` / `Search`）

- [ ] 右ペインのタブ順が現行どおり `Changes` / `Files` / `Search` になっている
- [ ] `Changes` タブに変更ファイル数のバッジが表示され、0 件のときはバッジが非表示になる
- [ ] `Changes` タブで `Conflicted` / `Committed`（ベースブランチ名付き）/ `Staged` / `Unstaged` が層別に表示され、各層および各ファイルの `+add -del` 行増減数が正しく出る
- [ ] Git の stage / unstage / commit / ファイル編集に応じて、選択中 worktree の `Changes` が自動更新される
- [ ] `Files` タブで選択中 worktree のディレクトリツリーを展開・折りたたみでき、クリックしたファイルが中央上に開く
- [ ] `Files` タブで worktree 外ディレクトリの一時ツリー表示（`ExternalDirectoryTree`）が引き続き機能する
- [ ] クイックオープン（`Cmd+P`）で選択中 worktree 内のファイルをインクリメンタル検索して開ける
- [ ] コード検索（`Cmd+Shift+F` または `Search` タブ）で選択中 worktree 内の全文検索ができ、結果行をクリックすると該当ファイル・該当行が開く
- [ ] worktree を切り替えたあと、`Changes` / `Files` / `Search` の対象が確実に新しい worktree に切り替わる（前 worktree の結果が混ざらない）

### 14. Code パネル・レビュー・編集・プレビュー

- [ ] `CodePanelHeader` のモード切替が現行どおりアイコンセグメント（`Preview`（対応形式のみ）/ `View` / `Edit`）で機能する
- [ ] `CodePanelHeader` の並び順が「worktree バッジ → ファイル名・ディレクトリ → `from <base>`（Committed 時）→ モード切替 → `Reviewed` → `+add -del` → `×`」になっている
- [ ] テキストファイルの差分（追加行・削除行・行番号ガター・シンタックスハイライト・OverviewRuler）が正しく描画される
- [ ] `Unstaged` または `Files` から開いたテキストファイルで `Edit` モードに入り、編集・保存するとディスクおよび `Changes` に反映される
- [ ] `Staged` 差分・`Committed` 差分・`External` ファイル・バイナリファイルでは `Edit` ボタンが無効化され、理由がツールチップで表示される
- [ ] Markdown ファイルを開くと既定で `Preview` モードになり、見出し・コードブロック・差分ハイライトが描画され、`View` / `Edit` へ切り替えられる
- [ ] HTML ファイルの `Preview` が正常に表示される
- [ ] 画像ファイル（PNG / JPEG 等）の `Preview` および Diff 表示（Before / After）が正常に動作する
- [ ] PDF ファイルの `Preview` および Diff 表示が正常に動作する
- [ ] 音声・動画ファイル（`MediaPreview`）の再生および Diff 表示が正常に動作する
- [ ] コードパネル内検索（`Cmd+F`）でマッチ箇所のハイライトと次／前移動が動作する
- [ ] `Reviewed` トグルを ON にすると、`Changes` 一覧の該当行に取り消し線等のレビュー済みスタイルが付く
- [ ] レビュー済みにしたファイルを stage または commit して層が移動しても、内容ハッシュが同じなら `Reviewed` 状態が維持される
- [ ] レビュー済みにしたファイルの内容を変更すると、`Reviewed` 状態が自動で解除される
- [ ] Git Blame 表示が選択中 worktree のファイルに対して正常に動作する

### 15. システム・運用機能

- [ ] `Errors` 行に未読・発生件数が表示され、クリックするとエラーログモーダルが開いて内容を確認・クリアできる
- [ ] サイドバーのプロバイダ利用枠表示（`ProviderPlanUsageRows`）が正常に表示され、アプリ終了時のクリーンアップ（シャットダウン）に問題がない
- [ ] プロバイダのレートリミット検知時、`RateLimitStopBar` が正常に表示・動作する
- [ ] Yuru 本体の更新通知行（`YuruUpdateRow`）および再起動モーダルが正常に動作する
- [ ] パフォーマンス指標（`exec-counts.json` / `render-counts.json`）に意図しない悪化がない
- [ ] 複数 Topic・複数 worktree を開いた状態でメモリリークや購読リーク（Live subscription の解除漏れ）が起きない
