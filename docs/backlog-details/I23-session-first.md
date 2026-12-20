# I23: Yuru v2（Session-first）設計仕様

UI モックアップ: `docs/mockups/I23-session-first.html`  
受け入れ・リグレッションテスト: `docs/backlog-details/I23-acceptance-tests.md`

本件は v1 の Worktree-first 構造への継ぎ足しではなく、アプリの中心モデルを **`Worktree` 起点から `Topic` 起点へ組み替える Yuru v2 への大規模な構造変更** である。
v1 はセッション・Bookmarks・状態管理・画面選択のすべてが `worktreeId` を親とする前提で組まれているため、既存の延長で場当たり的に対応すると破綻する。**データモデル・永続化・IPC・状態管理などの構造はゼロベースで設計する** こと。
一方で、構造変更と関係のない部分（見た目・個別 UI コンポーネント・既存機能の挙動など）は現行 Yuru のまま維持し、不要な変更はしない。

---

## 1. 想定する運用（世界観）

エージェントへの相談から始まり、タスク分解や PR レビュー待ちを挟みつつ、**エージェントが自律的に複数の worktree をどんどん作って並行作業する** 運用を前提とする（worktree を切らず `main` のまま相談・調査だけで終えることもある）。

---

## 2. モデル

- **`Repo`**: 起動アンカー（各 CLI が起動ディレクトリのスキル・ハーネスを読み込むため維持）。
- **`main`**: Repo ルートで開く素のターミナル。worktree やブランチとは紐づけない。
- **`Topic`**: 1 つの作業単位。以下を所有する：
  - `name`: トピック名（作成時に入力、後からリネーム可能）
  - `sessions (0..N)`: 共同作業するセッション群（セッション個別の名前は持たない）
  - `worktrees (1..N)`: 関連する worktree 群。**作成時から `main` を登録済み** とし、作業中に作成・紐づけられた worktree を追加する（他 Repo の worktree も含みうる。同じ worktree が複数 Topic に同時に紐づくこともある）
  - `bookmarks`: URL、GitHub Issue / PR、`/tmp/xxx.md` などの worktree 外ファイル
- **`Worktree`**: ブランチ・PR・`Changes` / `Files` / `Search` を持つ。また「どの Topic 内のセッションが作成したか」を保持する（Topic 削除時の後始末判定に使用）。

---

## 3. 画面構成と現行からの変更点

レイアウトは現行の 3 ペイン（左＝一覧、中央上＝Code、中央下＝Terminal、右＝Explorer）を維持する。

### 左ペイン（`REPOS`）
- **Repo ヘッダ**: `+` で `Create Topic` モーダルを開く（v1 の `CreateWorktreeModal` および `from origin` での worktree 作成機能は廃止）。
- **`main` カード**: 現行どおり各 Repo 先頭に固定。最終更新時刻と `terminal` 表示を維持。
- **`Topic` カード**:
  1. トピック名（太字）
  2. 配下の各セッションのステータスドット＋最新メッセージ（0 件時は `no session`）
  3. Topic 配下の全 worktree の PR 集計（`Open` と `Approved` は同じ `Open`（緑）に統合し、PR 状態アイコン＋色＋件数で表示）
  - 並び替え可能。
  - `⋮` メニュー: `Rename topic…` / `Close topic…`
- **フッター**: 現行の `Errors` を維持。どの Topic にも紐づかなかった非 main worktree が残っている場合は専用 UI を作らず `Errors`（エラーセンター）に通知する。

### 中央上ペイン（Code）
- 現行 `CodePanelHeader` の左端に **worktree バッジ**（`ci-perms` / `main` / `{repo}/{worktree}` / `External`）を追加。
- それ以外（ファイル名・パス、`from main`、`Preview` / `View` / `Edit` アイコンセグメント、`Reviewed`、`+add -del`、`×`）は現行部品のまま。

### 中央下ペイン（Terminal）
- **Topic 選択時**:
  - 左側: 現行と同じ `TerminalTabs`（`Home` タブ ＋ 実行中セッションタブ、並び替え可能）と `TerminalHome`（`Sessions` / `New session`。v1 の `Suggested` は廃止）。
  - 右側: Topic の `Bookmarks` ポップオーバーボタン（ブランチ名・PR バッジは置かない）。
- **`main` 選択時**:
  - `Home`（`Open Terminal`）と `Terminal` タブのみ。`Bookmarks` は出さない。
- **本体**: 現行と同じ純正 PTY（自前チャット入力欄は作らない）。

### 右ペイン（Explorer）
- **Topic 選択時**:
  - 上部: `WORKTREES` リスト（`main` を含め全件表示。別リポジトリの worktree は `{repo}/{worktree}` 表記。各行はブランチ名＋現行 `GitHubBadge`（`Approved #412` / `Open #945` / `Draft #418` / `Merged #409` 等）＋ホバー時 `⋮` で `Remove worktree…`）。
  - 下部: 現行と同じ順の `Changes` / `Files` / `Search`。
- **`main` 選択時**:
  - `WORKTREES` 欄を出さず、Repo ルートの `Changes` / `Files` / `Search` のみ表示。

---

## 4. 連動ルール

- **Topic を選択**: 中央下（セッション群・Bookmarks）と右ペイン（`WORKTREES`・Explorer）がその Topic に切り替わる。
- **セッションを切替**: 中央下のターミナルのみ切り替わる。右の `WORKTREES`・Explorer・中央上のコードは変えない。
- **worktree を選択**: 右ペインの Explorer（`Changes` / `Files` / `Search`）と中央上のコードのみ切り替わる。**中央下のセッションタブと Bookmarks は変えない。**
- **`main` を選択**: 他 Topic の選択が外れ、Repo ルートの素のターミナルとルート Explorer が開く。

---

## 5. 主要フロー・境界条件

### Topic の作成・リネーム
- Repo の `+` → `Create Topic` モーダルでトピック名を入力して作成。作成直後は `main` が登録された状態で `TerminalHome`（`New session`）を開く。
- 左カードの `⋮` → `Rename topic…` でいつでも編集可能。

### Topic 終了時の後始末
- 左カードの `⋮` → `Close topic…` を選ぶと、この Topic 内のセッションが作成した worktree（`main` を除く）を一覧表示して確認の上、まとめて削除する（個別選択のチェックボックスは作らない）。未コミット変更がある worktree が含まれる場合は警告を出す。
- `main` worktree および外で作成された worktree は削除せず、紐づけのみ解除する。
- Topic の Bookmarks は削除する。実行中セッションの runtime は終了するが、エージェント側のセッション履歴ファイル自体は削除しない。

### 自動紐づけと環境変数
- **worktree の自動紐づけ**: セッションが新しく worktree を作成したら、そのセッションが属する Topic に自動で紐づける。
- **自律的に作られたセッションの自動紐づけ**: PTY 環境変数に `YURU_TOPIC_ID` を渡し、`yuru` CLI（スキル）経由で起動された子セッションを親の Topic に自動で紐づける（`yuru` CLI を経由しない直接実行や純正サブエージェントは対象外）。
- **metadata 管理外 repo の worktree**: 左ペインの `REPOS` には自動登録せず、該当 Topic の `WORKTREES` に `{repo}/{worktree}` として表示・閲覧・削除する方針とする。ただし、**実装上むずかしいことが出てきた場合は無理して実装せず潔く諦める**（管理対象 repo 内に限定する等、シンプルな境界に落とす）。

### 複数 worktree 間の運用
- **worktree 推奨プロンプト**: 全 Topic が `main` から始まり複数セッションが並行動作するため、競合の可能性がある変更や PR 必須の運用では専用 worktree を切って作業するようセッション開始時のプロンプトで促す。
- **ターミナル内のファイルパス解決**:
  - worktree 付きパス／絶対パス → 該当 worktree（または外部ファイル）で即開く。
  - 裸の相対パス（例: `index.ts`）→ Topic 内の worktree で 1 つに絞れれば即開く。複数 worktree に候補がある場合は、クリック位置に worktree 選択ポップオーバーを出して選ばせる（選択中 worktree を先頭に表示）。

---

## 6. スコープ外（作らないもの）

- 自前チャット UI、1 スレッド内でのモデル往復、オーケストレーション基盤（Task DAG・メールボックス等）
- worktree の自動分類・非表示（hide）機能
- セッション個別の命名機能
- `Files` の worktree ごとの `Pinned` 機能
- Topic 削除時の worktree 個別選択チェックボックス、`Unassigned worktrees` 専用 UI

---

## 7. 未決・後続検討

- **エージェントによるトピック名の自動命名**: 初期は手動入力＋リネームのみ。他ツールの実装方式を調査した上で別途検討する。
- **worktree の手動追加・別 Topic への付け替え導線**: 必要になったタイミングで最小導線を設計する。
