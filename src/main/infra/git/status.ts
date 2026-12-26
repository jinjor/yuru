import { exec } from "../exec.js";

interface GitStatusEntry {
  path: string;
  indexStatus: string;
  worktreeStatus: string;
  // merge conflict などで unmerged な path。この場合 indexStatus / worktreeStatus は空
  // (porcelain の XY は staged/unstaged ではなく衝突の種類を表すため、そのまま入れない)
  conflicted: boolean;
  ignored: boolean;
}

function normalizePorcelainStatus(status: string): string {
  return status === " " ? "" : status;
}

// git-status(1) の仕様で unmerged と定義されている XY の組み合わせ
const UNMERGED_STATUSES = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);

function parsePorcelainEntry(rawStatus: string, path: string): GitStatusEntry {
  const filePath = path.replace(/\/$/, "");

  if (rawStatus === "!!") {
    return {
      path: filePath,
      indexStatus: "",
      worktreeStatus: "",
      conflicted: false,
      ignored: true,
    };
  }

  if (rawStatus === "??") {
    return {
      path: filePath,
      indexStatus: "",
      worktreeStatus: "??",
      conflicted: false,
      ignored: false,
    };
  }

  if (UNMERGED_STATUSES.has(rawStatus)) {
    return {
      path: filePath,
      indexStatus: "",
      worktreeStatus: "",
      conflicted: true,
      ignored: false,
    };
  }

  return {
    path: filePath,
    indexStatus: normalizePorcelainStatus(rawStatus[0] ?? ""),
    worktreeStatus: normalizePorcelainStatus(rawStatus[1] ?? ""),
    conflicted: false,
    ignored: false,
  };
}

// `git status --porcelain -z` の出力を解釈する。-z ではパスがクォートされず、
// rename/copy は "XY 移動先\0移動元\0" の形になる
function parsePorcelainZ(output: string): GitStatusEntry[] {
  const fields = output.split("\0");
  const entries: GitStatusEntry[] = [];
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i] ?? "";
    if (field.length < 4) {
      continue;
    }
    const rawStatus = field.substring(0, 2);
    entries.push(parsePorcelainEntry(rawStatus, field.substring(3)));
    if (rawStatus.includes("R") || rawStatus.includes("C")) {
      i++;
    }
  }
  return entries;
}

export async function readGitStatus(cwd: string): Promise<GitStatusEntry[]> {
  const output = await exec(
    "git",
    ["status", "--porcelain", "-z", "-uall", "--ignored=matching"],
    cwd,
  );
  return parsePorcelainZ(output);
}
