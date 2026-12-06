# Architecture Notes

Last updated: 2026-11-18

この文書は現在の Yuru のアーキテクチャをまとめる。
実装の細部、型定義、処理手順の正確な姿はコードを正とする。

## Core entities

Yuru の中では、Claude Code / Codex CLI / Kimi CLI / Devin CLI / Antigravity CLI そのものを `agent` と呼ぶ。
`provider` は agent の提供元を指し、session store の形式や resume command のように
提供元ごとに処理が分岐する所にだけ現れる。分岐を隠した抽象の側は agent と呼ぶ。

- `repo`
  - Yuru が左ペインの主導線に表示する単位
  - task worktree 群の親になる
- `task worktree`
  - `repo` の main worktree を除いた Git worktree
  - Yuru の中心的な作業単位
  - `Files`, `Changes`, diff, preview の基準になる
  - 現在位置は `worktreePath` で表す
- `primary session`
  - task worktree に attach された session
  - 1 task worktree に複数存在でき、ユーザーが並び替えた順を保持する (新しい session は末尾)
  - 1 agent session は同時に複数 task worktree の primary にはならない
- `suggested session`
  - Yuru 外で作られ、task worktree に紐づいていると推測される session
  - agent store から推測した weak candidate
  - 明示的な昇格操作までは primary として扱わない
- `terminal runtime`
  - Yuru が現在起動している PTY process
  - active / inactive 表示は terminal runtime の有無から導出する
  - provider session ID が判明した runtime は、その session の primary worktree に結びつく
  - provider session ID が未確定の runtime と standalone terminal は、起動対象 worktree に結びつく
  - agent の runtime が 0 以外の終了コードかシグナルで終わったら、直近の出力を添えてエラーを知らせる。
    127 / 126 は agent のコマンドを実行できなかった失敗として知らせる。Yuru が止めた終了と
    standalone terminal の終了は知らせない
  - terminal runtime 自体は永続化しない

## Source of truth

- Git
  - repo が実在する Git repository かどうか
  - worktree path
  - current branch / detached HEAD
  - status, diff, file content
- agent store
  - 各 provider の保存済み session
  - agent session id
  - last message や timestamp
  - worktree session detection 用の path hint
- Yuru metadata
  - どの repo を主導線に表示するか
  - repo と task worktree の path link
  - task worktree と primary session の strong link
  - 一覧の表示順 (repo / task worktree / primary session をユーザーが並び替えた順)
- file review store
  - worktree ごとの、ファイル内容に対するレビュー済み宣言
  - 表示中の checked 状態そのものではなく、fork 元と承認済み内容の blob OID を保存する
- recent file store
  - repo ごとの、プレビューで開いたファイルの新しい順の並び
  - ファイル検索パレット (Cmd+P) の、入力前の候補になる
- process memory
  - active terminal runtime
  - PTY process と scrollback
  - live の購読と、それに伴うファイルの監視

Yuru metadata は source of truth の複製ではない。
Git や agent store が持っている状態を丸ごとコピーせず、Yuru 自身が主導線を組み立てるために必要な最小限の情報だけを持つ。
branch、diff、agent session の本文、terminal runtime は metadata に保存しない。

Claude / Codex / Antigravity の会話ログは、共有の `SessionLogWatcher`
(`src/main/services/agents/session-log-watcher.ts`) が物理ファイルごとに 1 つの
`IncrementalJsonlReader` で増分読み取りする。初回とファイル置換/truncate 後は JSONL の
末尾から最新の assistant message までを読み、以後はその位置から追記された record だけを読む。
preview に不要な過去の tool result などを走査しないため、ログ全体のサイズは初回表示の
読み取り量に影響しない。provider adapter が assistant message を抽出し、watcher が
preview を更新する。Kimi の preview は `state.json` の `lastPrompt` / `title` から読む。

ブックマークの登録経路は、ターミナルで URL または GitHub の Issue / PR 参照をクリックしたとき、
Terminal ヘッダの PR バッジをクリックしたとき、および Bookmarks の入力欄からの手動登録。
Issue / PR 参照は、現在の GitHub repository の `#123` と、外部 repository の
`owner/repository#123` を扱う。どちらも GitHub URL にしてから通常のクリック登録へ流す。

worktree の PR バッジとブックマークの Issue / PR のステータスは、同じ 1 つのポーリングで
まとめて最新に保つ。仕組みは 2 段に分かれる。

`GitHubStatusMonitor` (`src/main/services/github/status-monitor.ts`) は「監視対象の集合を新鮮に保つ」
だけを行う。監視対象は「その branch の最新 PR」か「その番号の Issue / PR」のどちらかで、
`owner/repository` と branch 名または番号でキーを作る。同じ対象を何か所が参照していても
キーが同じなので 1 度しか取りに行かない。取得は全 repository を跨いで GraphQL 1 クエリで、
repository をエイリアスで並べ、その中に対象 1 件を 1 エイリアスで入れる。何件載せても
レート消費は 1 クエリ分なので、tick の間隔は repository の数にもブックマークの数にも
よらない。間隔は頼んだ側が指定したうちで最も短いもの (今はどちらも 10 秒) で、Yuru の
ウィンドウがフォーカスされている間だけ動く。tick の終わりに、値が
変わった対象のキーを呼び出し側に知らせる。

`gh api graphql` は GraphQL の errors が 1 件でもあると非ゼロで終了するが、解決できた
分は stdout に返る。1 つの repository が解決不能でも他のステータスは出したいので、
終了コードではなく stdout の中身で成否を判断し、解決できなかった repository の対象だけを
前回値のままにする。この分岐は `src/main/services/github/api.ts` に閉じ込め、呼び出し側からは
「対象ごとに結果が返るか、返らないか」だけに見えるようにしている。

monitor を持つのは `GitHubStatus` (`src/main/services/github/github-status.ts`) で、何を
巡回するかは頼む側が決める。頼む側は `subscribe(intervalMs, changed)` で頼みを作り、巡回して
ほしい対象の集合を `setTargets` で丸ごと差し替える。`GitHubStatus` はどれかの頼みに入って
いる対象を巡回し、値が変わった対象を、それを頼んだものにだけ知らせる。誰が何のために
頼んだかは知らない。頼むのは次の 2 つ。

- `Worktrees` は、repo の一覧をウィンドウが使われている間 10 秒ごとに読み直し、task
  worktree の branch を頼む。branch の切り替えや commit で一覧が変われば、サイドバーと
  ターミナルの branch の表示を読み直させ、branch か head が動いた worktree の PR バッジも
  見直させる。branch の PR は `GitHubStatus.getPullRequest(repoSlug, branch, headSha)` で
  聞く。GitHub は branch 名で最後に作られた PR を返すので、merged / closed の PR は、その head が
  branch の今の head と同じときだけ返す。
- `Bookmarks` は、全 worktree のブックマークのうち GitHub の Issue / PR を頼み、ブックマークが
  増減するたびに頼み直す。変わったと知らされたら、開いているブックマーク一覧を読み直させる。

Issue と PR は GitHub 上で番号の名前空間が 1 つなので、`/issues/123` と `/pull/123` は
同じ 1 件を指す。URL のパスからは種別を決められず、GraphQL の `__typename` で決まる。

metadata は通常 `~/.yuru/metadata.json` に置く。
テストや開発用に `YURU_METADATA_PATH` で保存先を差し替えられる。

最小 schema は次の形である。

```json
{
  "repos": [
    {
      "id": "uuid",
      "repoPath": "/path/to/repo"
    }
  ],
  "taskWorktrees": [
    {
      "repoId": "uuid",
      "worktreePath": "/path/to/worktree",
      "primarySessions": [
        {
          "provider": "codex",
          "agentSessionId": "..."
        }
      ]
    }
  ]
}
```

`primarySessions` は strong link がなければ空配列になる。
旧 schema の `primarySession` は読み込み時に単要素配列へ変換し、以後の書き込みは
`primarySessions` だけを使う。
旧 schema の `providerSessionId` も同じく読み込み時に `agentSessionId` として扱う。
Git 上には存在するが、まだ Yuru metadata に strong link を持たない worktree もありうる。

ファイルのレビュー記録は metadata とライフサイクル・書き込み頻度が異なるため、
`~/.yuru/file-reviews.json` に分けて保存する。worktree の絶対 path とファイルの相対 path を key にし、
値は「fork 元の blob OID : 承認した内容の blob OID」である。現在の表示がレビュー済みかどうかは、
この記録と Git の各層にある実際の blob OID を比較して毎回導出する。

ブックマークも同じ理由で `~/.yuru/bookmarks.json` に分け、worktree の絶対 path ごとに
URL と title の配列を追加順で保存する。GitHub の Issue / PR は、title もステータス
(open / closed など) も GitHub から導出できる揮発値なので保存せず、GitHub の巡回が持つ
メモリ上の値を一覧を返すたびに載せる。まだ取れていないときは title の代わりに URL を出す。

最近開いたファイルの履歴も同じ理由で `~/.yuru/recent-files.json` に分ける。
こちらは worktree ではなく repo の絶対 path を key にし、値は開いたファイルの相対 path を
新しい順に並べた配列である。同じ repo の worktree は履歴を共有し、候補は選択中 worktree の
ファイルを指す。よく使うファイルは worktree をまたいで必要になるためである。
開いた経路 (ファイルツリー、Changes、ターミナルのリンク、パレット) は区別せず、
プレビューに出たファイルをそのまま記録する。worktree の外を指す絶対 path は、
他の worktree で開き直せないので記録しない。表示時は選択中 worktree のファイル一覧と
突き合わせ、そこに無いファイルは候補から落とす。

## Repo assembly

左ペインの repo 一覧は、まず Yuru metadata の `repos` から組み立てる。
これにより、worktree が 0 件の repo でも Yuru 上で作業開始の起点にできる。

各 repo の task worktree 一覧は、その repo に対して Git から worktree 群を読んで組み立てる。
main worktree は task worktree として表示しない。
task worktree は、ユーザーが並び替えた順に表示する。並びが保存されていない worktree
(新しく作ったものや Git で直接作ったもの) は、その後ろに Git の管理ディレクトリの
作成日時が古い順で並ぶ。
metadata にない Git worktree も task worktree として表示する。

一覧が持つのは、この顔ぶれと並び、それに worktree ごとの `worktreeId` / path / branch /
HEAD までである (P22)。session や PR のように頻繁に変わる表示状態は一覧に載せない。

worktree 1 件ぶんの表示状態は、左ペインのカードと右ペイン (WorktreeView) が `worktreeId`
だけを受け取り、それぞれ worktree ごとに購読する。session の表示状態 (`sessions:worktreeDetail`) は
`Sessions` が持ち、中身は次の 2 つで、どれも Git には行かず main のメモリと agent store から組み立てる。

- metadata の `primarySessions` を、対応する terminal runtime の有無で active / inactive に、
  agent store の保存済み最新メッセージで preview にする
- その worktree に現在結びついている terminal runtime の一覧

その branch の PR バッジ (`worktrees:pullRequest`) は `Worktrees` が持ち、最後に読んだ一覧と、
GitHub の巡回が最後に取った値から決める。`Worktrees` は git とファイルだけを扱い、session の
情報を持たない。

main は、動作中セッションの活動状態や最新メッセージが変わった時、runtime が増減した時、
primary link が変わった時に session の表示状態を、PR バッジが変わった時に PR バッジを、
その worktree の分だけ読み直して送る。届くのはその worktree を購読しているところだけなので、
1 つの session の更新が無関係な worktree の再描画に波及しない。

suggested session (Yuru の外で作られ、その worktree に紐づいていると推測される session) は
この表示状態に含めない。推測には agent store 全体を走査する必要があり、worktree 1 件に
絞っても安くならないためである。購読するのは、選択中 worktree の Terminal ホームが
表示されている間だけで、走査するのは primary session の顔ぶれが変わった時だけ。行の
active・活動状態・preview は、その session が primary になっている worktree の表示状態から
main が写し、どれかの worktree の表示状態が変わるたびに送り直す。
そのため左ペインのカードは suggested session の件数を出さず、primary session がない
worktree は `no session` と表示する。

provider の path hint は candidate 推測にだけ使う。
task worktree と primary session の strong link は、作成・昇格・解除 (detach) の明示操作でだけ変わる。
provider runtime のタブ表示先はこの strong link から導出する。session ID がまだ分からない期間は
runtime の起動対象 worktree に暫定表示し、ID 解決と primary attach 後に strong link へ切り替える。
standalone terminal は session を持たないため、起動対象 worktree に表示する。

worktree の外部 rename は自動追跡しない。
古い path の strong link は起動時 maintenance で削除され、新しい path は primary なしの Git worktree として再発見される。

## Agent sessions

対応 provider は Claude と Codex と Kimi と Devin と Antigravity である。
provider ごとの session store や resume command の違いは agent の実装 (`src/main/services/agents/`) に閉じ込める。

Claude / Codex / Antigravity の session preview は、初回に JSONL の末尾から最新の assistant message までを
読み、以後はその位置から追記された record だけを読む。preview に不要な過去の tool result などを
走査しないため、ログ全体のサイズは初回表示の読み取り量に影響しない。Kimi の preview は
`state.json` の `lastPrompt` / `title` から読む。Devin の store は JSONL ではなく
SQLite (`sessions.db`) なので、session の `message_nodes` から最新の assistant message を
読む。Antigravity は会話一覧を SQLite (`conversation_summaries.db`) で管理し、会話ログを
`brain/<conversationId>/.system_generated/logs/transcript.jsonl` に記録する。どちらの SQLite
読み取りも read-only で開き、store が無い・壊れている・スキーマが違う場合は空として扱う
(内部 store は公開インターフェースではないため)。

worktree session の create / resume は、どの provider も cwd = repo root で起動する。
PTY 内で `cd` しても、`Files`, `Changes`, diff の作業ルートは runtime cwd ではなく選択中 task worktree の `worktreePath` で決まる。

worktree の作成と agent session の開始は別の操作である (F43)。
task worktree に対して新規 session を開始すると、どの provider も session id が分かる前に端末を表示し、
session id が分かった時点で primary の末尾に attach する。
初回起動時だけ worktree context を hidden prompt として注入する。
この prompt は「agent session は repo root で起動しているが、実際の作業場所は task worktree である」ことを明示し、ファイル操作・コマンド実行・build/test は `worktreePath` で行い、回答中のファイルパスは `worktreePath` 基準の相対パスまたは絶対パスで記述するよう指示する。
あわせて、このメッセージは Yuru が注入した環境コンテキストでありユーザーからのタスク指示ではないこと、ユーザーが明示するまで作業を開始しないことも指示する。
GitHub の Issue / PR を参照するときは、現在の repository なら `#123`、外部 repository なら
`owner/repository#123` と書くよう、Yuru 固定の指示も付加する。

- Claude: `--append-system-prompt`
- Codex: `-c developer_instructions=...`
- Kimi: system prompt を起動ごとに追加する CLI option がないため、PTY に最初の user message として入力
- Devin: `-- <prompt>` の positional prompt として最初の user message にする。ユーザーの
  初期依頼があるときは同じ message に `User request:` プレフィックス付きで連結する
- Antigravity: `--prompt-interactive <prompt>` で最初の user message にする。ユーザーの
  初期依頼があるときは Devin と同じく `User request:` プレフィックス付きで連結する

Devin と Antigravity は session 一覧を SQLite に記録する。起動で作られた session は、起動 cwd
に一致し、かつ注入した context (worktree path を含む) を user message として記録したものとして
特定する。同じ repo root での同時起動でも、context が worktree ごとに異なるため取り違えない。
Antigravity ではサブエージェントの会話や終了済み会話 (`parent_conversation_id` / `nesting_depth` / `killed`) を一覧対象から除く。

Kimi は最初の message を受け取るまで session を作らない（CLI 0.40.1 で確認）。
そのため session id 未確定のまま runtime を開始し、editor が入力可能になってからこの message を送り、
それで作られた session id を後から attach する。入力準備・context 送信・保存確認は
provider の `waitForSessionId` 内で完了する。共通の service は返された ID の登録と監視開始を担当し、
その後にユーザーの初期依頼を送る。

初期化中の trust/login 画面を操作できるよう、Kimi の端末は ID 確定前に表示する。
入力可能になるのを待つ間は期限を設けない。この待ちは人間の操作待ちでもあり、
期限で打ち切ると trust/login に答えている最中の端末を消してしまう。
context を送った後に保存を確認できなかったときだけ、エラー通知して起動プロセスを終了する。
Kimi の起動 cwd は worktree ではなく repo root なので、context の届いていない session を
生かしておくと repo root を作業対象だと思い込んだまま動いてしまう。

resume 時には worktree context を再注入しない。
Codex は repo root から保存済み session を再開するため、resume command に `--all` を付ける。

worktree context prompt の worktree 部分は `~/.yuru/worktree-context-prompt.txt` で差し替えられる。
ファイルがない場合は Yuru 組み込みの default template を使う。GitHub 参照の指示は
Yuru の Terminal link 規則なので、custom template にかかわらず末尾へ付加する。

## Operations

- install
  - launcher は `~/.yuru/bin/yuru` に固定し、managed checkout は `~/.yuru/repo` に置く
  - launcher の絶対パスで `yuru latest` を実行して初回の `Yuru.app` を生成した後、shell の設定手順を表示する
  - `~/.yuru/bin` が現在の `PATH` に無い場合は、`$SHELL` に応じた設定手順を表示する。現在は zsh だけに対応し、`.zshrc` を installer 自身では変更しない
- `yuru latest`
  - managed checkout の `main` を fast-forward した直後に `~/.yuru/bin/yuru` を更新する
  - その後、lockfile audit、`npm ci`、build、local packaging の順に実行し、`~/Applications/Yuru.app` を置き換える
- `yuru add <directory>`
  - 指定した directory から Git repo root を解決し、Yuru metadata に repo を登録する
  - すでに登録済みなら重複登録しない
- create task worktree
  - repo row の `+` から branch name だけを入力する。provider は選ばない
  - 作成方法は 2 つあり、モーダルのタブで選ぶ (F42)
    - New branch: HEAD から新しい branch を切る
    - From origin: origin の branch を fetch して同名の local branch で取り込み、
      upstream を `origin/<branch>` にする。PR の head branch 名を貼り付けて、
      その PR を task worktree として開く用途
  - branch name の `/` は worktree name では `-` に置き換える
  - worktree path は provider によらず `<repo>/.yuru/worktrees/<worktreeName>` (Yuru が決める)
  - 既存 directory や既存 branch がある場合は作成しない
  - session は開始せず、作成した worktree を選択した状態にする
  - 過去に provider 別の配置 (`.claude/worktrees` / `.yuru/worktrees`) で作られた worktree は
    移行せず、そのまま Git worktree として扱う
- start session for worktree
  - task worktree の Terminal ホームには、primary session 全件、既存 session (suggested)、
    新規 session (Claude / Codex / Kimi / Devin / Antigravity) の選択肢が常に出る
  - 新規作成した worktree も既存の Git worktree も、この同じ flow で session を開始する
  - session の起動に失敗しても worktree は削除しない
- resume primary session
  - primary session がすでに active terminal runtime を持つ場合は、その terminal runtime を選択する
  - inactive の場合は agent store の session を確認してから resume する
  - 同じ agent session の resume / promote が並行した場合は 1 件の起動処理を共有し、live runtime を 1 件だけ作る
  - agent store から消えている primary は detach する
- promote suggested session
  - suggested session を primary に昇格し、resume / select する
  - 同じ agent session が別 task worktree の primary だった場合は、元の strong link を外す
- detach primary session
  - inactive な primary session の strong link だけを外す。worktree・Git の変更・agent store の session 履歴は消さない
  - active な terminal runtime を持つ間は detach できない。先に terminal 内でセッションを終了する
  - 外した session は agent store の path hint があれば suggested として再発見される
- remove worktree
  - 確認ダイアログ内の準備と、その後のバックグラウンド削除を分ける
  - 準備の最初に dirty と初期化済み submodule を確認し、通常削除に `--force` が必要ならセッションを止める前に理由を示して明示確認へ切り替える
  - 削除が承認されたら、その worktree の primary session に対応する provider runtime、
    ID 未確定中にその worktree 向けに起動した provider runtime、standalone terminal を停止する。
    primary session に対応する provider runtime は、その PTY の実際の cwd にかかわらず停止対象になる
  - その後も worktree を cwd にした生きたプロセスがないか OS に問い合わせる (lsof)。残っていれば command と PID を一覧表示する
  - 別 worktree の primary session に対応する runtime でも、削除対象 worktree を実際の cwd として
    使用中なら lsof の一覧に含め、停止の明示確認なしには worktree を削除しない
  - プロセス停止の明示確認後は、表示時になかったプロセスを止めないよう再照合して全件へ SIGTERM を送り、終了を確認する。終了していなければ最新の一覧を同じダイアログに表示し、削除へ進まない
  - 追加確認が不要になった時点でダイアログを閉じ、カードを操作不能な `Removing…` 表示にして `git worktree remove` (`force` 承認済みなら `--force`) を実行する
  - 実削除の直前にも新しい session / process がないか再確認する
  - 削除が成功したら metadata の task worktree record と file review record も削除する。branch と agent session 履歴は残す
  - 実削除に失敗したら一覧を再取得してカードを実態に合わせ、モーダルは開かない。準備後に dirty / process が発生した場合は warning、その他の失敗は error として Error ログに記録する
- startup maintenance
  - app 起動時に registered repo が Git repository のままかを確認し、そうでない repo record を
    削除する。削除したことは warning として Error ログに残す
  - 残った repo ごとに `git worktree list` を実行する
  - list に成功した repo は、一覧にない worktree の task worktree record を削除する。登録されていない
    repo の task worktree record も削除する。list に失敗した repo の record は残す

## UI structure

左カラムは `repo > task worktree` を基本構造にする。
repo row は task worktree が 0 件でも表示し、新規 worktree session の起点になる。

task worktree row は branch、先頭の primary session の状態、provider、preview を表示する。
primary session がない worktree は `no session` と表示する。
row のクリックは常に worktree の選択で、session やプロセスの起動は行わない (F43)。
row に残る操作は選択と `︙ → Remove worktree` (worktree lifecycle) だけである。

repo 行と task worktree カードは drag & drop で並び替えられる。並び替えは 1 つの入れ物の
中に閉じ (repo をまたいで worktree を動かすことはしない)、選択は変えない。決めた並びは
Yuru metadata に保存する。main worktree は常に先頭で、掴めず落とす先にもならない。

session lifecycle の操作は選択中 worktree の Terminal が担う。Terminal のヘッダは
`[ホーム] [live terminal runtime...]` のタブ列で、runtime の生成・終了から一覧を導出する。
ホームは常設で、session の一覧と開始操作を表示する。

- task worktree: primary session 全件、suggested session 全件、新規 session (Claude / Codex / Kimi / Devin / Antigravity)
  を primary の有無に関わらず表示する
- active な primary 行: 対応する runtime タブを選択する
- inactive な primary 行: agent session を resume する。detach は行の副操作として表示し、
  strong link だけを外す
- suggested session 行: primary へ昇格して resume する
- main worktree: standalone terminal を開く操作

runtime タブは保存された primary session の順 (= ユーザーが並び替えた順) に active なものを
並べ、session id がまだ解決していない runtime と standalone terminal はその後ろに runtime の
起動順で並べる。
対応する primary session があれば preview と provider/activity のドットを表示し、対応が
なければ `Terminal` と表示する。× は terminal runtime だけを kill し、provider session の
履歴と primary link は残す。
active な suggested session を primary に昇格すると、既存 runtime のタブは同じ PTY と
scrollback を保ったまま新しい primary worktree へ移る。

ホームの primary session 行とタブは drag & drop で並び替えられ、metadata の primary session の
並びを書き替える。タブに出るのは runtime を持つ session だけなので、タブでのドラッグは
「落とした場所の左隣のタブの直後へ移す」(左端に落としたら全体の先頭へ) という規則で、
タブに出ていない session も含む全体の並びへ翻訳する。並び替えても表示中のタブは変わらない。

右側の `Terminal`, `Files`, `Changes`, preview は選択中の worktree に連動する。
App が持つ選択状態は `worktreeId` だけである (P20)。右ペイン (WorktreeView) は選択が
変わっても作り直さない。keep-alive の対象は「各 repo の main worktree (常時) ∪
一度でも選択した worktree ∪ 選択中」で、対象外の instance だけが React `<Activity>`
の hidden から実際に破棄される (worktree が repos 一覧から消えた時など)。表示状態は
各コンポーネントの local state が持ち主のまま動かない。ExplorerPanel の `Files` /
`Changes` / `Search` / `Bookmarks` タブも同じ理由で 4 つとも keep-alive し、タブを離れても展開・
検索語は残る。session の開始などの非同期操作が worktree を切り替えた後に完了しても、
結果は操作元の (hidden な) instance にしか反映されず、表示中の worktree を引き戻す
ことはない。

hidden な instance は effect が止まる (live の購読・watcher・イベント購読が止まる)。
visible に戻ると effect は再実行され、大半の state (git status、diff、Files の
ディレクトリ一覧など) はこれで最新化される。新しい state を足す時はこの前提を踏まえる:

- イベントでしか同期しない state は、hidden 中の聞き逃しに個別の対応が要る。
  「その worktree でいま選んでいる terminal runtime」は WorktreeView の local state で
  保持するが、exit イベントを hidden 中に聞き逃し得るため、表示直前に
  `activeTerminalRuntimeIds` (その worktree で今生きている runtime の一覧) と突き合わせる。
  選択先が死んでいればホームを表示する
- code search の結果は「復帰時の再実行で最新化する」の対象に**しない**。取得した
  時点のスナップショットとして扱い、query 文字列が変わらない限り再取得しない
  (一般的なエディタの検索結果と同じ挙動に合わせた設計判断)。query 自体はユーザー
  操作でしか変わらない state として保持する

main が持つ値は、renderer が購読する (`useLive`)。購読を始めると今の値が届き、以後は
値が変わったときだけ届く。何をいつ読み直すかは main (`src/main/infra/live.ts` と、
各 service が `〜Topics` で出す topic ごとの読み方) だけが決める。決まった間隔で読み直す topic は、
画面が見えている間だけ読み直し、次までは間隔と前回かかった時間の長い方だけ待つ。git status /
review state のようにリポジトリの大きさに比例して重くなる topic は、さらにフォーカス中だけに
絞る。フォーカスが戻ったときと見え方が変わったときは、次の予約を待たずにすぐ読み直す。
フォーカスがあるかは main がウィンドウのイベントで知る。画面が見えているかは renderer が
main に知らせる (macOS では、ほかのウィンドウに覆われたときも見えていない扱いになる)。
値が前回と同じなら送らないので、再レンダーも起きない。hidden な画面は effect が止まって
購読をやめるので、その間は読み直さない。表示に戻ると購読し直し、今の値が届く。
この省エネ方針は `YURU_SAVE_ENERGY=0` を付けて起動すると無効になり、すぐの読み直しをやめ、
フォーカスも考慮しなくなる。画面の鮮度への影響を比較するためのスイッチである。
同じ topic・params の購読は 1 つにまとめ、読み直しは 1 回で全員に送る。renderer の操作
(invoke) で値が変わるときは、main はその操作が変えた topic を読み直して送り終えてから返事をする。
値と返事は同じ通り道を順に流れるので、renderer は返事を受けた時点で、操作の結果を反映した値を
受け取っている。renderer は読み直しを頼まず、返事を待つだけでよい。並び替えの結果は、返事が
届くまで先に描いておく。
main から renderer へのイベントとして残るのは、端末の出力と runtime の終了のような、値ではなく
起きたことの知らせだけである。

ホームは複数 primary をすべて表示し、active 行は既存 runtime タブの選択、inactive 行は
resume を行う。fresh mount はホームを表示し、session 操作 (resume / promote / 新規 session /
standalone terminal 開始) が成功した時だけ、その runtime タブを選択する。API など外部から
生まれた runtime はタブだけを増やし、現在タブを変えない。main worktree は初回選択時に standalone terminal を自動で開く
(生きている runtime は IPC 側が再利用する)。session がなくても `Files`, `Changes`, preview
は worktree に対して使える。terminal runtime の exit では worktree の選択を保ち、表示中
runtime が終わった時だけホームへ戻る。main worktree でも自動では開き直さない。

`Files` と `Changes` のファイル行は、表示中の live `Terminal` へ drag & drop できる。
渡す文字列は選択中 worktree を基準にした相対 path (worktree 外のディレクトリのツリーでは絶対 path) で、
Terminal の現在の入力位置へ paste する。
directory 行と、live runtime が選択されていない Terminal ホームは drop の対象にしない。
`Files` のファイル行は、Finder などアプリの外へ drop するとそのファイルのコピーになる。Chromium の
`DownloadURL` によるドラッグダウンロードを使うので、1 ファイルずつで、directory 行は外へ出せない。

`Files`・`Changes`・`Search` のファイル行 (`Files` は directory 行も) の右クリックメニューは main
process の native メニューで、相対・絶対パスのコピーと、OS のファイルマネージャーでの表示
(`shell.showItemInFolder`) を出す。表示の項目名は VS Code に合わせて OS ごとに変え
(macOS は `Reveal in Finder`)、削除済みファイルのように実体がないパスでは無効にする。
worktree 外のファイルには相対パスが無いので、そのコピーは出さない。

`Files` のツリーは、ディスク上のディレクトリ 1 つをツリーとして表示し続ける部品
(`FileTreeList`) の上に組み立てる。開いているディレクトリの行が、そのディレクトリ 1 段ぶんの中身を
購読して子の行を描き、中身が変わると main が送り直す。閉じるか親の中身から消えた行は描かれなくなり、
購読もやめる。renderer が持つのは、どのディレクトリを開いているかと、どの行を見せたいかだけで、
読んだ中身をまとめた写しは持たない。git も worktree も知らず、パスはすべてツリーのルートからの
相対パスで扱う。ヘッダのボタンはツリーごとに違うので、開閉の操作を受け取って描く関数として渡す。`Files` タブは、この部品を使う次の 2 つのツリーのどちらかを表示する。

- worktree のツリー (`WorktreeFileTree`): 名前を git の状態で色分けし、`Changed dirs` を持つ。
- worktree 外のディレクトリのツリー (`ExternalDirectoryTree`): ターミナルで worktree 外のディレクトリの
  パスをクリックしたときに一時的に表示する。worktree ごとに 1 つで、保存しない。表示中のツリーの中の
  ディレクトリがクリックされたらそのツリーの中で開き、そうでなければそれを新しいルートにする。
  ✕ を押すか、表示中のディレクトリが消えたら閉じて worktree のツリーに戻る。worktree のツリーは
  `<Activity>` の hidden で展開状態を保つ。ファイルは絶対パスでプレビューに開く。

右ペインは、worktree 内のパスを worktree 基準の相対パスで、外のパスを絶対パスで持つ
(`PreviewSelection` の `path` と、その区別をする `isExternalPath`)。ターミナルのパスリンクの解決
(`resolvePathTarget`) もこの形で返し、ファイルはプレビューで、ディレクトリは `Files` で開く。

ツリーは、ルートと開いているディレクトリを 1 つずつ購読する (`worktreeFiles:directory`)。購読は
ツリーのルートを絶対パスで伝える。worktree のツリーでも worktree の ID ではなく、renderer が持っている worktree のパスを渡す。
main はそのパスの外に出る相対パスを拒否する。表示中に開いていたディレクトリが消えるのは普通に
起こることなので、そのときは null が届き、Error ログには記録しない。main は購読されている
ディレクトリだけを監視し、変わったら読み直して送る。hidden になる・消える
ツリーは購読をやめ、それで監視も止まる。画面を読み込み直したときは、main がすべての購読をやめる。
パスを見せる (reveal) ときは、親から順に今の中身を読み直してから開く。読んでいる途中の
ディレクトリは、開いていなくても読み終えるまで購読する。

`Changes` は Git の層を `merge-base → HEAD → index → worktree` の重複しない区間に分け、
`Committed → Staged → Unstaged` の順で表示する。merge conflict は例外として `Conflicted` を先頭に置く。
`Committed` の基準は local default branch と HEAD の merge-base に固定し、ヘッダには実際の
branch 名を表示する。default branch は local の `main`、次に `master` を探して最初に見つかった
ものを使う。remote-tracking ref は一切見ないので、clone の仕方や fetch の状況に左右されない。
stacked branch の parent は推測せず、常に default branch からの全差分として見せる。
どちらの branch も無い、または HEAD と履歴が繋がっていない場合は推測不能であることを画面に出す。
PR の base へ暗黙に切り替えることもしない。PR のレビューに使う場合は、利用者が local default
branch を最新にしておく。
レビュー操作は diff ヘッダの `Reviewed` で行い、承認した内容が stage や commit で層を移動しても、
blob OID が同じならレビュー済み表示もその内容について移動する。
`Changes` の各 scope だけでなく、`Files` / `Search` から開く scope なしの
`HEAD ↔ worktree` 合算 diff でも、変更があれば worktree 内容をレビューできる。
`Reviewed` を押すと、押した時点でその層にある内容の blob OID を記録する。表示していた内容とは
照合しない。diff の読み直しの間隔 (3 秒) の内に agent が書き換えていた場合は、画面に出ていた内容
ではなく最新の内容が記録される。この窓を狭めるより、押した操作が必ず結果に反映されることを取る。

diff パネルは Markdown / HTML / 画像 / 音声・動画 / PDF をプレビューとして描画でき、それ以外は差分テキストとして見せる。
拡張子からのプレビュー種類とバイナリ扱い、本文の NUL 判定は `shared/preview.ts` に集約する。
親パネルはその分類結果から表示先を選び、表示モード・Reviewed・更新条件を管理する。本文の取得は
各表示先が行い、画像（SVG を除く）・音声・動画・PDF の表示のためにテキスト差分を取得しない。
テキスト側は本文取得・差分計算・構文ハイライト・blame・編集を担当し、Markdown / HTML の描画にも
取得した本文を使う。ヘッダは親パネルに置き、追加・削除行数は右ペインと同じ Git status / review state の情報から表示する。
staged と unstaged の両方に変更がある場合は、行数を足さず HEAD ↔ 作業ツリーの行数を取得する。
SVG はテキスト側で扱い、プレビュー時には画像用の取得・描画を使う。
PDF は Electron / Chromium 内蔵の PDF ビューアで表示し、ページ移動・拡大縮小・検索なども標準 UI に任せる。
PDF の差分比較は行わず、選択した scope の現在側（削除なら元側）を 1 文書で表示する。
PDF はテキスト差分を作らず、画像等と同じメタデータ取得で更新を検出する。中身が変わった時だけ、
選択された PDF を main で最大 50 MiB まで読み取り、専用の `yuru-preview-pdf://<許可 ID>/document.pdf` から
`application/pdf` 固定で配信する。この許可からディレクトリや他のファイルは読めない。
表示終了・再読み込み・renderer 終了で許可を解放し、文書内容はブラウザのキャッシュに保存させない。
HTML の sandbox 属性は PDF plugin を無効にするため使わず、Electron の process sandbox・context isolation と
専用 origin で隔離する。iframe に Yuru の preload API は公開しない。許可の作成・解放は main frame からのみ受け付ける。
内蔵ビューアの文書内 JavaScript が `block` であることを E2E で検証する。PDF 由来のリクエストは、
有効な PDF と内蔵ビューアのリソースだけを許可し、HTTP(S)・WebSocket・`file:` 等は拒否する。
PDF のリンクによる画面遷移やウィンドウ起動も拒否する。`window.open` による新規ウィンドウは一律拒否し、
既定ブラウザへの転送もしない。本体の通常のリンク操作は既存の外部リンク API を使い、main で送信元が
本体の main frame であることを確認して既定ブラウザで開く。
HTML 内の外部リンクは、隔離された preload が実際のクリック・中クリック・Enter 操作を確認し、
main に URL を渡して既定ブラウザで開く。`target="_blank"` や修飾キー付きのクリックも同様に扱う。
HTML 側には起動用 API を公開せず、main でも送信元が有効な HTML プレビューかと、URL が `http:` /
`https:` かを確認する。iframe は sandbox を維持し、JavaScript の `window.open()` や自動転送から
ブラウザを起動させない。ページ内リンクや相対パスへの移動はプレビュー内で行う。
画像・音声・動画は中身を文字列にできないので、テキストの diff document (path と両側の文字列) には
載せず、別の topic で両側の**実パス・大きさ・版の識別子**を購読する。3 種類とも同じ IPC・同じ枠 (ラベル・中身・
メタ情報の 3 段、両側あれば 2 カラム) を使い、違うのは中身をどの要素で描くかだけである。
読み直しの契機は差分テキストと同じで、変更ありのファイルと worktree 外のファイルは同じ間隔で読み直す。
`Reviewed` は押した時点の内容を記録するので、画面が古いまま取り残されると見ていない内容を承認できて
しまうためである。同じ理由で、ファイルや scope を切り替えた時は前の内容を残さない。
scope の解釈はテキストと同じ差分ローダを使うので、`Committed / Staged / Unstaged` と合算 diff の
どれでも同じように前後を出せる。

中身はアプリのメモリを通さない。画面自体が `file:` オリジンなので、作業ツリーのファイルは `file://`
でそのまま指せて、Chromium が必要なぶんだけディスクから読む。元側だけは作業ツリーに存在しないので、
blob OID をファイル名にして一時ディレクトリへ一度だけ書き出し、そのファイルを指す。OID は不変なので
中身が古くなることはなく、使い回せる。取り出したファイルは自分では消さない (`$TMPDIR` なので macOS が
古いものを掃除する)。Yuru を複数起動しても互いのファイルに触らない。
renderer で実パスを `file://` URL に変換し、中身の識別子 (git の blob なら OID、作業ツリーの
ファイルならサイズと mtime) をクエリとして付ける。Chromium は URL 全体でキャッシュするので、
パスが変わらない作業ツリーのファイルは、これがないと書き換えられても古い内容を表示し続ける。
更新検知と両側が同じ内容かの判定には識別子を使う。PDF の main 内部での読み込みには実パスを直接使う。

画像は両側の最大寸法を共通の座標系として同じ倍率で置くので、寸法が変わったことも見た目の差と一緒に
分かる。重ね合わせや画素差の表示は、フロントエンドの見た目を詰める場面以外では必要にならないため
作っていない。SVG は画像として描画できるテキストなので、プレビューでは描画、閲覧では差分テキストになる。

音声・動画は再生そのものを `<audio>` / `<video>` のコントロールに任せる。前後で時間軸を共有する
プレイヤーは作っていない。比べる手がかりは並んだメタ情報 (長さ、動画は寸法、サイズ) で、サイズは
git から分かる値、長さと寸法は要素に読み込ませて分かる値である。画像が `<img>` の自然サイズを測るのと
同じ位置にあたる。中身が差し替わった時は、再生位置と再生状態を引き継いでから読み直す。
poll で運ぶのはメタデータ (実パス・大きさ・識別子) だけで、識別子が変わると URL も変わり、要素が
読み直す。読み直しでは再生位置と再生状態を保つので、agent が作り直した音を同じ場所から聴き直せる。
形式は拡張子から Chromium が判断するので、対象の拡張子でも再生できないことがある。
その場合はその側だけ理由を出して再生 UI を出さない。

閲覧モードでは、行をクリックするとその行の行末に blame (作者・相対時刻・コミットの要約) を出し、
ホバーでコミットメッセージ全文と、GitHub につながっていればその commit の PR を載せたカードを開く。
blame を出す行 (フォーカス行) は、行指定で開いたときの強調表示とは別に持つ。行指定で開いたときは
指定行から始まり、クリックで動くのはフォーカス行だけなので、「ここだよ」と示された行の印は残る。
編集モードと worktree 外のファイルでは出さない。

blame は、差分の表示側 (右側) の内容を `git blame --contents -` に標準入力で渡して取る。表示側を
どこから読むかは差分と同じ関数が決めるので、Files / Committed / Staged / Unstaged のどこから開いても、
行の内容がコミット済みならそのコミット、未コミットなら「未コミット」になる。どの行が未コミットかは
git が判定する。削除行は表示側に無いので出さない。git blame は HEAD か index にある path しか扱えない
ので、untracked のファイルとコミットの無い repo は blame せずに全行を未コミットとする。

取得するのは最初にフォーカスしたときで、1 回でファイルの全行分を受け取る。結果は diff パネルが表示中の
ファイルの分だけ持ち、ファイルを切り替えたら使わない。パネルと一緒に消えるので、worktree の
ライフサイクルと同期する処理は要らない。表示側の内容、そのファイルの git の状態、HEAD のどれかが
変わったら取り直す (内容が同じでも、commit や stage で未コミットの行が変わり、rebase や amend で
commit が作り直される)。HEAD は Changes の git の状態と同じポーリングで取る。カードの中身はカードを
開いたときに取る。

shallow clone では、境界より古い行がすべて境界の commit のものとして出る。`$GIT_DIR/shallow` に
載っている commit に割り当てられた行は「この clone には履歴が無い」と出し、commit も PR も出さない。

commit の PR は `associatedPullRequests` で取る。GitHub のスキーマの説明では、その commit を入れた
merged PR と、commit がまだ default branch に無いときはそれを含む open な PR が返る。複数あっても
選ばずに全部並べる。PR のポーリング (`GitHubStatusMonitor`) とは別の単発の問い合わせで、gh が
使えないときは PR 欄を出さない。

Terminal の描画には xterm.js を使う。
stable 6.0.0 には IME の変換位置がずれて過去に入力したテキストの断片が再送されるバグがあるため、修正済みの 6.1.0-beta 系(VS Code が本番で使っているのと同じ系列)を使っている。stable 6.0.0 系に戻すと再発する。6.1.0 stable が出たらそちらに移行する。

PTY の出力は main process 側でも headless の xterm.js (`TerminalScreen`) に通し、画面とスクロールバックの状態として保持する。
セッションを切り替えて戻ってきた時は、この状態を serialize addon で復元用シーケンスに変換して renderer の端末に書き込む (VS Code のターミナル復元と同じ方式)。
serialize addon が保存しないマウス入力の送信形式は、headless 端末へのモード問い合わせで読み取り、復元用シーケンスに補う。
renderer は通常の文字入力を UTF-8 に、旧形式のマウス報告を元のバイト列に変換し、IPC から PTY まで `Uint8Array` で送る。TUI による選択・スクロールを保ち、文字入力とマウス報告の変換を入力元で行う。
生の出力ストリームを溜めて再生する方式は、容量制限で先頭を切り落とした時にエスケープシーケンスや TUI の再描画フレームの途中から再生されて表示が壊れるため使わない。

セッションの活動状態は、agent が端末タイトルや現在の画面に出す明示的な状態を優先する。
Codex の新規起動・再開では `tui.terminal_title` に `status` と `activity` を指定し、
`Ready` と `Action Required` を待機、`Starting`・`Thinking`・`Working`・`Waiting`
(バックグラウンド端末待ち) を作業中として扱う。入力待ちの再描画だけでは点滅させない。
Devin は現在の画面にある通常の入力待ちプロンプトと、画面末尾の選択操作の案内を検出し、
返答後の入力待ちや許可・質問・モデル選択などの選択待ちを待機として扱う。
過去のプロンプトやスクロールバックは判定に使わない。
明示的な状態を判定できない場合は、従来どおり直近の PTY 出力から判定する。

## 続いているものの終わらせ方

購読・ファイルの監視・プロセス・検索のように、始めると続くものは、始めた者だけが終わらせる。
ほかの者は、対象が消えたことを知らせるか、知らせが届かなくなるだけにする。対象が消えても、
他人が始めたものをまとめて止めない。始めた者がいなくなったとき（画面の読み込み直しで renderer が
いなくなるなど）は、その者から頼まれて持っている側が、頼まれた分を片付ける。

対象が消えたときに消す「その対象についての記録」（worktree の Reviewed の記録やブックマークなど）は、
続いているものではないので、記録を持つ service が消す。

## ディレクトリの役割

- `src/shared`: main と renderer の間で渡す値の型・定数・スキーマ。関数は置かない
- `src/shared/ipc.ts`: main と renderer の間の IPC の契約。invoke（返事を待つ要求）・send（返事を待たない通知）・event（main からの通知）・購読を channel 名で並べる。各 service の契約は `src/shared/<service>.ts` に書き、ここでは 1 つにまとめる。ここに直接書くのは、どの service のものでもない購読の配管と画面の通知だけ。preload は名前と引数をそのまま渡す汎用の橋（`window.yuru`）だけを持ち、renderer は `renderer/lib/ipc.ts` から呼ぶ。引数は TypeBox のスキーマとして書き、型はスキーマから作る。invoke の返事と購読の値も、型を運ぶだけのスキーマ（`Type.Unsafe`）としてチャンネルごとに引数と並べて書き、型を同じように作る。これらは main が自分で送るものなので検査には使わない。main の IPC と購読の配管（`src/main/infra/ipc.ts`・`src/main/infra/live.ts`）は契約を知らず、組み立て役の `src/main/index.ts` が契約と処理を渡す。配管は渡された処理だけを登録し、受け取った引数を契約のスキーマで検証してから処理に渡す。組み立て役は、契約から型を作った表（`IpcHandlers`）で処理の漏れを確かめる。invoke と send は同じ表に並べ、どちらで登録するかは契約で決まる。処理は引数だけを受け取り、送り元は登録する側が確かめる。HTML プレビューのリンクを開く send 以外は、メインフレームからしか受け付けない。入力の規則（branch 名に使える文字など）もスキーマとして契約に書き、renderer は入力中の表示に同じスキーマを使う
- `src/main/infra`: Yuru の用語が出てこない外部の包み（git、コマンドの実行、ripgrep、ファイルの読み取り、IPC と購読の配管）。Electron の API の包みは `src/main/infra/electron` に置き、Yuru としての判断（メニューに何を並べるか、どのリクエストを止めるかなど）は、それを呼ぶ service・main 直下・組み立て役の `src/main/index.ts` に書く
- `src/renderer/lib`: renderer のうち Yuru の用語が出てこないもの（汎用のコンポーネント、汎用のフック、IPC の呼び出し）
- `src/renderer/<画面の場所>`: 画面のうち Yuru の用語が出てくるもの。フォルダは画面の場所（worktrees・files・search など）で分け、コードの種類（components・hooks など）では分けない。main の service の名前とそろえる必要はない。main の値は `useLive` で購読する
- `src/main` 直下: 複数の service が使う Yuru の値の扱い（worktree ID・session key、Yuru のファイルの置き場所、`metadata.json`）と、どの service のものでもないアプリ全体の決まり（アプリのメニュー、右クリックのメニュー）。`metadata.json` は repos・worktrees・sessions がそれぞれの記録を置く 1 つのファイルで、形とファイル全体の読み書きは `metadata.ts` が持ち、各 service は自分の記録だけを読み書きする
- `src/main/services`: Yuru の main process の処理を、表すものごとに分けた service（worktrees・sessions・repos・agents・changes・worktree-files・code-search・preview・bookmarks・external-url・github・plan-usage・yuru-update・errors）。service のクラスは `src/main/index.ts` が 1 つずつ作り、使う service のクラスをコンストラクタで受け取る。agents は agent CLI ごとの知識を持つ。各 service は、外に出すものを `index.ts` から export する。プロセスの外からの入口（invoke と send の `〜Handlers`、購読の `〜Topics`）もそこから出す。知らせを受けたい service がいる場合は、知らせる側の service が受け方を宣言し、受ける側が自分で頼む（worktree の削除は `Worktrees.addRemovalListener`、GitHub の巡回は `GitHubStatus.subscribe`）。知らせる側は、誰が何のために受けているかを知らない。画面への通知のように service の外へ出る知らせは、`src/main/index.ts` が渡す関数で行う

## 構造の検査

置き場所と依存の決まりは、`npm run lint` が機械的に検査する。決まりの正は
`scripts/structure-rules.mjs` の表で、各決まりは違反したときに理由と直し方を出す。
すでにある違反は `scripts/structure-baseline.json` に載せて見逃し、新しい違反と、直ったのに
載ったままの行の両方で失敗する。baseline は減る一方になる。

コードの指標（`scripts/code-metrics.mjs`）は、GitHub Actions が push のたびに測り、
`metrics` branch の `history.jsonl` に推移を積む。指標は人間が推移を見るためのもので、目標ではない。

## Appendix

2026-05-16 までアーキテクチャ刷新を行なっていたため、このドキュメントに沿わない古い実装が残っている可能性がある。
移行時の判断と checklist は [task-worktree-first ADR](adr/20260516-task-worktree-first-model.md) に残す。
