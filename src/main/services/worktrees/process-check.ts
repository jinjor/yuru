import { exec, isExitCode } from "../../infra/exec.js";
import { isPathWithin } from "../../infra/path.js";
import type { WorktreeProcessInfo } from "../../../shared/worktrees.js";

interface LsofCwdProcess {
  pid: number;
  cwd: string;
}

export async function listLiveProcessesInWorktree(
  worktreePath: string,
  repoPath: string,
): Promise<WorktreeProcessInfo[]> {
  const output = await exec("lsof", ["-w", "-d", "cwd", "-F", "pn"], repoPath);
  const allProcesses = parseLsofCwdProcesses(output);
  const matchingProcesses = allProcesses.filter((processInfo) =>
    isPathWithin(worktreePath, processInfo.cwd),
  );

  const inspected = await Promise.all(
    matchingProcesses.map(async (processInfo): Promise<WorktreeProcessInfo | null> => {
      try {
        const commandOutput = await exec(
          "ps",
          ["-p", String(processInfo.pid), "-ww", "-o", "command="],
          repoPath,
        );
        return {
          pid: processInfo.pid,
          command: commandOutput.trim(),
        };
      } catch (error) {
        if (isExitCode(error, 1)) {
          return null;
        }
        throw error;
      }
    }),
  );

  return inspected.filter(
    (processInfo): processInfo is WorktreeProcessInfo => processInfo !== null,
  );
}

export async function hasLiveProcessInWorktree(
  worktreePath: string,
  repoPath: string,
): Promise<boolean> {
  const output = await exec("lsof", ["-w", "-d", "cwd", "-F", "pn"], repoPath);
  return parseLsofCwdPaths(output).some((cwd) => isPathWithin(worktreePath, cwd));
}

function parseLsofCwdProcesses(output: string): LsofCwdProcess[] {
  const processes: LsofCwdProcess[] = [];
  let pid: number | null = null;
  let cwd: string | null = null;

  const pushCurrent = (): void => {
    if (pid !== null && cwd !== null) {
      processes.push({ pid, cwd });
    }
  };

  for (const line of output.split("\n")) {
    if (line.startsWith("p")) {
      pushCurrent();
      const parsedPid = Number(line.slice(1));
      pid = Number.isInteger(parsedPid) ? parsedPid : null;
      cwd = null;
      continue;
    }
    if (line.startsWith("n")) {
      cwd = line.slice(1);
    }
  }
  pushCurrent();

  return processes;
}

function parseLsofCwdPaths(output: string): string[] {
  return output
    .split("\n")
    .filter((line) => line.startsWith("n"))
    .map((line) => line.slice(1));
}
