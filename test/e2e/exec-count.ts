import path from "node:path";

export interface ExecLogEntry {
  cmd: string;
  args: string[];
}

export interface ExecCountSummary {
  total: number;
  commands: Record<string, number>;
}

const GIT_OPTIONS_WITH_VALUE = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--config-env",
  "--exec-path",
]);

function nextNonOption(
  args: readonly string[],
  startIndex: number,
  optionsWithValue: ReadonlySet<string>,
): { value: string; nextIndex: number } | null {
  for (let i = startIndex; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--") {
      return null;
    }
    if (optionsWithValue.has(arg)) {
      i += 1;
      continue;
    }
    if (arg.startsWith("-")) {
      continue;
    }
    return { value: arg, nextIndex: i + 1 };
  }
  return null;
}

// コマンドと引数を集計しやすいラベルに丸める。パスや SHA は落とし、
// git / gh はサブコマンド（git worktree は第 2 サブコマンドまで）を残す。
export function normalizeExecCommand(cmd: string, args: readonly string[]): string {
  const base = path.basename(cmd);
  if (base === "git") {
    const sub = nextNonOption(args, 0, GIT_OPTIONS_WITH_VALUE);
    if (!sub) {
      return "git";
    }
    if (sub.value === "worktree") {
      const action = nextNonOption(args, sub.nextIndex, new Set());
      if (action) {
        return `git worktree ${action.value}`;
      }
    }
    return `git ${sub.value}`;
  }
  if (base === "gh") {
    const sub = nextNonOption(args, 0, new Set());
    return sub ? `gh ${sub.value}` : "gh";
  }
  return base;
}

export function summarizeExecLog(jsonlContents: readonly string[]): ExecCountSummary {
  const counts = new Map<string, number>();
  let total = 0;

  for (const content of jsonlContents) {
    for (const line of content.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) {
        continue;
      }
      const entry = JSON.parse(trimmed) as ExecLogEntry;
      const key = normalizeExecCommand(entry.cmd, entry.args);
      counts.set(key, (counts.get(key) ?? 0) + 1);
      total += 1;
    }
  }

  const sortedEntries = [...counts.entries()].sort((a, b) => {
    if (b[1] !== a[1]) {
      return b[1] - a[1];
    }
    return a[0].localeCompare(b[0]);
  });

  return {
    total,
    commands: Object.fromEntries(sortedEntries),
  };
}

function formatDelta(delta: number): string {
  if (delta > 0) {
    return `+${delta}`;
  }
  return String(delta);
}

export function formatExecCountReport(
  actual: ExecCountSummary,
  baseline: ExecCountSummary | null,
  options: { heading: string },
): string {
  const lines = [`\n${options.heading}`];
  if (!baseline) {
    lines.push(`  total: ${actual.total}`);
    for (const [command, count] of Object.entries(actual.commands)) {
      lines.push(`  ${command}: ${count}`);
    }
    return lines.join("\n");
  }

  const totalDelta = actual.total - baseline.total;
  const totalSuffix = totalDelta === 0 ? "" : ` (${formatDelta(totalDelta)})`;
  lines.push(`  total: ${baseline.total} -> ${actual.total}${totalSuffix}`);

  const allCommands = new Set([...Object.keys(actual.commands), ...Object.keys(baseline.commands)]);
  const rows = [...allCommands]
    .map((command) => {
      const prev = baseline.commands[command] ?? 0;
      const curr = actual.commands[command] ?? 0;
      return { command, prev, curr, delta: curr - prev };
    })
    .sort((a, b) => {
      if (b.curr !== a.curr) {
        return b.curr - a.curr;
      }
      return a.command.localeCompare(b.command);
    });

  for (const row of rows) {
    const suffix = row.delta === 0 ? "" : ` (${formatDelta(row.delta)})`;
    lines.push(`  ${row.command}: ${row.prev} -> ${row.curr}${suffix}`);
  }
  return lines.join("\n");
}
