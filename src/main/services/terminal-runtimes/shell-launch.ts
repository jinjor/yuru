import os from "os";

interface ShellLaunchCommand {
  command: string;
  args: string[];
}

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

function buildShellExecCommand(command: string, args: readonly string[]): string {
  return `exec ${[command, ...args].map(quoteShellArgument).join(" ")}`;
}

function quoteShellArgument(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function resolveUserShell(baseEnv: Record<string, string | undefined>): string | null {
  return baseEnv.SHELL || os.userInfo().shell || null;
}
