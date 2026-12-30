# B23 `git worktree add` の Trace2 監視で完了通知（`onAddFinished`）が取りこぼされることがある

`src/main/infra/git/trace2.ts` で親（`git worktree add`）と子（`git reset`）が別ソケットでイベントを送るため、高負荷時に親の `exit` が子の `def_repo` / `cmd_name` より先に処理されると `onCheckoutStarted` だけ発火して `onAddFinished` が発火しない。`test/main/infra/git/trace2.test.ts` の 5 秒タイムアウト（flaky）の原因にもなっている
