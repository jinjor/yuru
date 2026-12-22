import os from "os";

interface ShellLaunchCommand {
  command: string;
  args: string[];
}

// 起動コマンドは端末にタイプするのではなくシェル引数として渡す。シェルの行エディタが
// 端末を引き継ぐ前は 1 入力行の 1024 バイト超が黙って切り捨てられ、worktree コンテキストの
// プロンプトを含む起動フラグは容易にそれを超えるため。
export function createInteractiveShellLaunchCommand(
  baseEnv: Record<string, string | undefined> = process.env,
  startupCommand?: { command: string; args: readonly string[] },
): ShellLaunchCommand {
  const args = ["-i", "-l"];
  if (startupCommand) {
    args.push("-c", buildShellExecCommand(startupCommand.command, startupCommand.args));
  }
  return {
    command: resolveUserShell(baseEnv) ?? "sh",
    args,
  };
}

// `exec` でシェルを置き換え、agent が端末を直接所有するようにする。`-c` で起動したシェルは
// exec に失敗するとその終了コードを呼び出し元へ返して自ら終了する。
function buildShellExecCommand(command: string, args: readonly string[]): string {
  return `exec ${[command, ...args].map(shellQuote).join(" ")}`;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function resolveUserShell(baseEnv: Record<string, string | undefined>): string | null {
  return baseEnv.SHELL || os.userInfo().shell || null;
}
