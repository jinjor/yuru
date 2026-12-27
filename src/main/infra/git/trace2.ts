import { randomUUID } from "node:crypto";
import { chmodSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { createInterface } from "node:readline";
import Type from "typebox";
import { Compile } from "typebox/compile";

// Git の Trace2 のイベント (https://git-scm.com/docs/api-trace2) を Unix ソケットで受け、
// `git worktree add` が作る worktree を知らせる。
//
// 仕様で決まっているのは、git のプロセスごとにイベントが届くこと、イベントの形 (def_repo の
// worktree、cmd_name の hierarchy、exit の code)、子プロセスの sid が「親の sid/子の ID」になる
// ことまで。`git worktree add` が新しい worktree への checkout を `git reset` の子プロセスに任せ、
// その子の def_repo が新しい worktree になるのは、Git の実装から分かること (git 2.45 で確認)。
// この知識に頼るのはこのファイルだけにする。`--no-checkout` で作ると子が走らないので知らせない。
// コマンドライン (argv) は秘密を含みうるので読まない。

const DefRepoEvent = Type.Object({
  event: Type.Literal("def_repo"),
  sid: Type.String(),
  worktree: Type.String(),
});
const CmdNameEvent = Type.Object({
  event: Type.Literal("cmd_name"),
  sid: Type.String(),
  hierarchy: Type.String(),
});
const ExitEvent = Type.Object({
  event: Type.Literal("exit"),
  sid: Type.String(),
  code: Type.Integer(),
});
const isDefRepoEvent = Compile(DefRepoEvent);
const isCmdNameEvent = Compile(CmdNameEvent);
const isExitEvent = Compile(ExitEvent);

// `git worktree add` が新しい worktree に checkout する子プロセスの cmd_name の hierarchy。
// alias などから呼ばれると、前に親のコマンド名が付く。
const WORKTREE_CHECKOUT_HIERARCHY = "worktree/reset";

interface WorktreeAddListener {
  // checkout を始めた。worktree はもう Git に登録されている。worktreePath は Git が報告した
  // 絶対パス。
  onCheckoutStarted(worktreePath: string): void;
  // その `git worktree add` が終わった。失敗していれば、Git は作りかけの worktree を消している
  // (post-checkout hook の失敗では消さない)。
  onAddFinished(worktreePath: string): void;
  onError(error: unknown): void;
}

export interface WorktreeAddWatcher {
  // GIT_TRACE2_EVENT に渡す値。
  endpoint: string;
  stop(): void;
}

// 1 つの接続で届く、git のプロセス 1 つのイベントから分かったこと。
interface GitProcess {
  sid: string | null;
  worktree: string | null;
  hierarchy: string | null;
  exited: boolean;
}

function isWorktreeCheckout(gitProcess: GitProcess): boolean {
  return (
    gitProcess.hierarchy === WORKTREE_CHECKOUT_HIERARCHY ||
    gitProcess.hierarchy?.endsWith(`/${WORKTREE_CHECKOUT_HIERARCHY}`) === true
  );
}

function parentSid(sid: string): string | null {
  const separator = sid.lastIndexOf("/");
  return separator === -1 ? null : sid.slice(0, separator);
}

// 返す endpoint を GIT_TRACE2_EVENT に渡したプロセス (とその子) の `git worktree add` を見張る。
// ソケットは自分しか読み書きできない権限で /tmp に置く (macOS の一時ディレクトリはソケットの
// パスの長さの上限を超えうる)。
export async function watchWorktreeAdds(
  listener: WorktreeAddListener,
): Promise<WorktreeAddWatcher> {
  const socketPath = `/tmp/yuru-git-trace-${randomUUID()}.sock`;
  const worktreePathByAddSid = new Map<string, string>();
  const connections = new Set<Socket>();

  function finishAdd(sid: string | null): void {
    const worktreePath = sid === null ? undefined : worktreePathByAddSid.get(sid);
    if (sid !== null && worktreePath !== undefined) {
      worktreePathByAddSid.delete(sid);
      listener.onAddFinished(worktreePath);
    }
  }

  function handleEvent(gitProcess: GitProcess, event: unknown): void {
    if (isDefRepoEvent.Check(event)) {
      gitProcess.sid = event.sid;
      gitProcess.worktree = event.worktree;
    } else if (isCmdNameEvent.Check(event)) {
      gitProcess.sid = event.sid;
      gitProcess.hierarchy = event.hierarchy;
    } else if (isExitEvent.Check(event)) {
      gitProcess.exited = true;
      finishAdd(event.sid);
      return;
    } else {
      return;
    }
    const parent = gitProcess.sid === null ? null : parentSid(gitProcess.sid);
    if (parent !== null && gitProcess.worktree !== null && isWorktreeCheckout(gitProcess)) {
      if (!worktreePathByAddSid.has(parent)) {
        worktreePathByAddSid.set(parent, gitProcess.worktree);
        listener.onCheckoutStarted(gitProcess.worktree);
      }
    }
  }

  const server = createServer((connection) => {
    connections.add(connection);
    const gitProcess: GitProcess = { sid: null, worktree: null, hierarchy: null, exited: false };
    connection.on("error", listener.onError);
    connection.on("close", () => {
      connections.delete(connection);
      // exit を送らずに終わった (シグナルで止まった) プロセスも、終わったものとして扱う。
      if (!gitProcess.exited) {
        finishAdd(gitProcess.sid);
      }
    });
    const lines = createInterface({ input: connection });
    lines.on("line", (line) => {
      let event: unknown;
      try {
        event = JSON.parse(line);
      } catch (error) {
        if (!(error instanceof SyntaxError)) {
          throw error;
        }
        // 行の中身はコマンドラインを含みうるので、記録に残さない。
        listener.onError(new Error("Git Trace2 sent a line that is not JSON."));
        return;
      }
      handleEvent(gitProcess, event);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => {
      server.off("error", reject);
      resolve();
    });
  });
  server.on("error", listener.onError);
  chmodSync(socketPath, 0o600);
  return {
    endpoint: `af_unix:stream:${socketPath}`,
    stop: () => {
      worktreePathByAddSid.clear();
      for (const connection of connections) {
        connection.destroy();
      }
      // Unix ソケットのファイルは、閉じると Node が消す。
      server.close();
    },
  };
}
