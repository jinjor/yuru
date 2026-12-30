import { randomUUID } from "node:crypto";
import { chmodSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { createInterface } from "node:readline";
import Type from "typebox";
import { Compile } from "typebox/compile";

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

const WORKTREE_CHECKOUT_HIERARCHY = "worktree/reset";

interface WorktreeAddListener {
  onCheckoutStarted(worktreePath: string): void;
  onAddFinished(worktreePath: string): void;
  onError(error: unknown): void;
}

export interface WorktreeAddWatcher {
  endpoint: string;
  stop(): void;
}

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

function getParentSid(sid: string): string | null {
  const separator = sid.lastIndexOf("/");
  return separator === -1 ? null : sid.slice(0, separator);
}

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
    const parent = gitProcess.sid === null ? null : getParentSid(gitProcess.sid);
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
      server.close();
    },
  };
}
