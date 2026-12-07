# F93 Kimi を session provider として戻す

Last updated: 2026-12-08

## 経緯

2026-12 に Kimi への対応を一旦削除した。

- 解約して、本物の CLI で動作を確認できなくなった
- 対話の TUI に、起動時に最初のメッセージを渡す手段がない
  ([MoonshotAI/kimi-code#2507](https://github.com/MoonshotAI/kimi-code/issues/2507))。
  そのため Kimi だけ、起動後に端末へ打ち込む専用の手順を sessions に持っていた

削除したコミットは `feat(agents): drop Kimi support for now`。rebase でハッシュが変わるので、件名で探す。

```sh
git log --grep "drop Kimi support"
git show <commit>^:src/main/services/agents/kimi/index.ts   # 削除前のコード
```

戻すときは、このコミットの revert から始める。
削除後に他の agent の起動の形が変わっていれば、kimi も合わせる。
前回対応したときの設計と調査は `F52-kimi-support.md`、使用量は `F59-provider-usage.md` にある。

## 戻す条件

- kimi-code が、起動時に最初のメッセージ（または system prompt）を受け取れるようになる (#2507)
- 動作を確認できる環境（契約）がある

1 つ目が満たされれば、devin / antigravity と同じく「起動の引数で文脈と作業内容を渡し、記録された文脈で自分の session を見分ける」形にでき、下の打ち込みの手順は要らなくなる。

## kimi CLI の事実

括弧内は確認したバージョン。

- **保存場所:** データは `~/.kimi-code`。`KIMI_CODE_HOME` で丸ごと置き換わる (0.26.0)
- **session の一覧:** `session_index.jsonl` に 1 行ずつ `{sessionId, sessionDir, workDir}`。
  workDir は realpath 済み（macOS で `/tmp` → `/private/tmp`）なので、比べるときは正規化する
- **session ごとのファイル:** `<sessionDir>/` の下にある
  - `state.json`: `title` / `lastPrompt` / `createdAt` / `updatedAt` / `workDir`。
    preview は `lastPrompt`、空なら `title`
  - `agents/main/wire.jsonl`: 会話の記録。メッセージは JSON 文字列として入る
  - `logs/kimi-code.log`: 動作ログ
- **session ができる時:** 最初のメッセージを受け取るまで作らない (0.40.1)
- **入力の準備:** session のない入力欄ができると
  `No session yet — one will be created on your first message.` を表示する。
  端末の幅で折り返されるので、先頭の `No session yet` だけで判定していた。
  trust / login の画面はこれより前に出る
- **入力の送信:** 送信時に入力欄の値を trim する。
  まとめて届いた入力は貼り付け扱いになり、中の Enter が飲まれる（約 120ms の窓）。
  本文を bracketed paste で書き、間を空けて Enter を別に送る（`infra/terminal/terminal-input.ts` の `submitTerminalInput`。今も残っている）
- **起動の引数:**
  - `--append-system-prompt` に当たるものがない
  - model は `--model <id>`
  - 再開は `kimi --session <id>`。プロセスの cwd が、session に記録された workDir と同じでないと再開を断る
- **親 session の印:** 子プロセスに環境変数を設定しない
  （`parentSessionEnvNames` は空。Claude の `CLAUDECODE` に当たるものがない）
- **rate limit で止まったこと:**
  - 断られたリクエストは wire.jsonl に残らず、`logs/kimi-code.log` にだけ書かれる
  - 断られた行は `WARN  llm request failed ... statusCode=403` で、本文ではなく statusCode で判定する
  - ` agentId=` を含む行はサブエージェントのもので、本体が止まったことにはならない
  - `INFO  llm request` は、次のリクエストに進んだ印

    ```
    2026-08-15T15:15:49.889Z WARN  llm request failed  turnStep=0.4 attempt=1/10 model=k3 errorName=APIStatusError errorMessage="403 You've reached your usage limit for this billing cycle." statusCode=403
    2026-08-15T15:38:54.880Z INFO  llm request  turnStep=1.1
    ```
- **使用量:** `kimi web --no-open --port 0 --log-level error` でローカルサーバを立てて聞く
  - 標準出力に `http://127.0.0.1:<port>/#token=<token>` が出る。token は kimi が初回に自動生成する
  - `GET /api/v1/auth`（`Authorization: Bearer <token>`）の `data.managed_provider` が null なら未ログイン
  - `GET /api/v1/oauth/usage` の `data.kind === "ok"` のとき、`data.summary` が週の枠になる。
    5 時間枠は、`data.limits[]` のうち `window: {duration: 5, unit: "hour"}` の行。
    各行は `used` / `limit` / `reset_at`（ISO 8601）を持つ
  - 成否は HTTP の status ではなく、本体の `code` / `data` で返る
  - サーバは自分では終わらない。取得の途中で Yuru が終わると残り続け、37 個たまっていたことがある。
    これをきっかけに、Yuru の終了時に、取得中の CLI をどれも止めて終わるのを待つようになった（`f0b0b00`, `826752b`）。
    E2E の `plan-usage-shutdown` は、今は偽の codex で確かめている

## 削除時点の Yuru の実装

- **worktree との結びつき（suggested session）:**
  - workDir が worktree の中なら rank 0。Yuru の外で worktree を cwd にして起動した session
  - wire.jsonl の中で、注入した文脈の目印（`WORKTREE_CONTEXT_PROMPT_MARKER`）を含む行が worktree path に触れていれば rank 1。
    ripgrep で `sessions/` の下の `wire.jsonl` を探す。目印のない行の path は数えない
- **新しい session の起動:** cwd は repo root で、引数は `--model` だけ
  1. 起動の前に、`session_index.jsonl` の ID を控える
  2. 起動したら `No session yet` が出るまで待つ。期限は設けず、プロセスが終わったときだけやめる
  3. worktree の文脈を、最初のメッセージとして打ち込む
  4. launch の cwd（realpath）の session のうち、控えた ID になく、wire.jsonl に文脈が記録されたものを自分の session とする。
     記録は生の文字列と JSON エスケープした形の両方で探す。500ms 間隔で 10 秒まで確かめる
  5. 見つからなければエラーにして、端末を終わらせる。
     repo root で起動しているので、文脈の届いていない session を残すと、repo root を作業場所だと思い込んで動く
  6. session ID が分かった後、sessions が作業内容を `User request:\n\n<task>` として打ち込む。
     wire.jsonl に記録されたかを確かめ、されなければ警告を出す。
     タブと改行以外の制御文字を含む作業内容は、起動の前に断る
- **端末:** 2〜4 のため、agent に渡す端末（`AgentTerminal`）は `serializeScreen`（画面を読む）と、
  届いたかを確かめられる `submitInput` を持っていた

6 の手順が sessions にあることが、構造上の問題だった。
#2507 が解決しないまま戻すなら、次のどちらかにする。

- 文脈と作業内容を 1 つの最初のメッセージにまとめて打ち込む。kimi の挙動は変わる
- 打ち込みを kimi の起動（`WorktreeLaunch.waitForSessionId` の側）に移し、sessions には「届いたか」だけを返す
