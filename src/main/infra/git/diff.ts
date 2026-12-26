import path from "path";
import { exec, execBuffer } from "../exec.js";
import { readRegularFile, statRegularFile } from "../fs.js";

interface NameStatusEntry {
  status: string;
  path: string;
  srcPath?: string;
}

interface GitLineStat {
  added: number;
  deleted: number;
}

// 差分の片側がどこにあるか。「読む」側と「大きさだけ見る」側はこの記述を受け取る。
export type DiffSource =
  | { kind: "worktree"; path: string }
  | { kind: "index"; path: string }
  | { kind: "blob"; rev: string; path: string };

interface DiffSourceStat {
  byteLength: number;
  contentId: string;
}

export interface RawDiffEntry {
  status: string;
  path: string;
  srcPath?: string;
  srcOid: string;
  dstOid: string;
}

// `git diff --raw -z --no-abbrev` を、変更先 path と両側の blob OID に分解する。
// header と path はそれぞれ NUL 区切りで、rename/copy だけ path が 2 個続く。
function parseRawDiffZ(output: string): RawDiffEntry[] {
  const entries: RawDiffEntry[] = [];
  const tokens = output.split("\0");

  for (let i = 0; i < tokens.length; i++) {
    const header = tokens[i];
    if (!header) {
      continue;
    }
    if (!header.startsWith(":")) {
      throw new Error(`Unexpected raw diff header: ${JSON.stringify(header)}`);
    }
    const fields = header.slice(1).split(" ");
    if (fields.length !== 5) {
      throw new Error(`Unexpected raw diff header: ${JSON.stringify(header)}`);
    }
    const [, , srcOid, dstOid, status] = fields as [string, string, string, string, string];

    if (status.startsWith("R") || status.startsWith("C")) {
      const srcPath = tokens[i + 1];
      const dstPath = tokens[i + 2];
      if (srcPath === undefined || dstPath === undefined) {
        throw new Error("Unexpected raw diff rename record: missing paths");
      }
      entries.push({ status, path: dstPath, srcPath, srcOid, dstOid });
      i += 2;
      continue;
    }

    const filePath = tokens[i + 1];
    if (filePath === undefined) {
      throw new Error("Unexpected raw diff record: missing path");
    }
    entries.push({ status, path: filePath, srcOid, dstOid });
    i += 1;
  }

  return entries;
}

export type GitRawDiffLayer = "worktree" | "index" | "head";

export async function loadRawDiff(
  cwd: string,
  mergeBase: string,
  layer: GitRawDiffLayer,
): Promise<RawDiffEntry[]> {
  const rangeArgs =
    layer === "head"
      ? [mergeBase, "HEAD"]
      : layer === "index"
        ? ["--cached", mergeBase]
        : [mergeBase];
  const output = await exec(
    "git",
    ["diff", "--raw", "--find-renames", "--no-abbrev", "-z", ...rangeArgs],
    cwd,
  );
  return parseRawDiffZ(output);
}

// `git diff --name-status -z` の出力を解釈する。
// 全 field が NUL 区切りで `<status>\0<path>\0` と並び、
// rename/copy では `<R|C><score>\0<src>\0<dst>\0` になる。
function parseNameStatusZ(output: string): NameStatusEntry[] {
  const entries: NameStatusEntry[] = [];
  const tokens = output.split("\0");

  for (let i = 0; i < tokens.length; i++) {
    const status = tokens[i];
    if (status === "") {
      continue;
    }

    if (status.startsWith("R") || status.startsWith("C")) {
      const src = tokens[i + 1];
      const dst = tokens[i + 2];
      if (src === undefined || dst === undefined) {
        throw new Error("Unexpected name-status rename record: missing paths");
      }
      entries.push({ status, path: dst, srcPath: src });
      i += 2;
      continue;
    }

    const entryPath = tokens[i + 1];
    if (entryPath === undefined) {
      throw new Error(`Unexpected name-status record: ${JSON.stringify(status)}`);
    }
    entries.push({ status, path: entryPath });
    i += 1;
  }

  return entries;
}

// `git diff --numstat -z` の出力を path -> 行数 の Map にする。
// レコードは `<added>\t<deleted>\t<path>\0`、rename/copy では path 部分が空になり
// 続けて `<src>\0<dst>\0` が並ぶ (git-diff の "Other diff formats" 参照)。
// binary file は added/deleted が `-` になるため、行数なしとして Map に含めない。
function parseNumstatZ(output: string): Map<string, GitLineStat> {
  const stats = new Map<string, GitLineStat>();
  const tokens = output.split("\0");

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === "") {
      continue;
    }

    const firstTab = token.indexOf("\t");
    const secondTab = token.indexOf("\t", firstTab + 1);
    if (firstTab < 0 || secondTab < 0) {
      throw new Error(`Unexpected numstat record: ${JSON.stringify(token)}`);
    }

    const addedField = token.substring(0, firstTab);
    const deletedField = token.substring(firstTab + 1, secondTab);
    let entryPath = token.substring(secondTab + 1);

    if (entryPath === "") {
      // rename/copy: 続く 2 token が src と dst
      const dst = tokens[i + 2];
      if (dst === undefined) {
        throw new Error("Unexpected numstat rename record: missing paths");
      }
      entryPath = dst;
      i += 2;
    }

    if (addedField === "-" || deletedField === "-") {
      continue;
    }

    stats.set(entryPath, {
      added: Number.parseInt(addedField, 10),
      deleted: Number.parseInt(deletedField, 10),
    });
  }

  return stats;
}

export async function loadDiffNumstat(
  cwd: string,
  args: readonly string[] = [],
): Promise<Map<string, GitLineStat>> {
  const output = await exec("git", ["diff", "--numstat", "-z", ...args], cwd);
  return parseNumstatZ(output);
}

async function hasHead(cwd: string): Promise<boolean> {
  try {
    await exec("git", ["rev-parse", "--verify", "HEAD"], cwd);
    return true;
  } catch {
    return false;
  }
}

export async function resolveDiffOriginalPath(
  cwd: string,
  filePath: string,
  rangeArgs: readonly string[],
): Promise<string | null> {
  if (!(await hasHead(cwd))) {
    return null;
  }

  // pathspec で対象 file に絞ると rename 元が diff から外れて rename 検出が
  // 効かなくなるため、全体の name-status から対象 file の record を探す
  const output = await exec(
    "git",
    ["diff", "--name-status", "--find-renames", "-z", ...rangeArgs],
    cwd,
  );

  for (const entry of parseNameStatusZ(output)) {
    if (entry.path === filePath) {
      return entry.srcPath ?? filePath;
    }
  }

  return filePath;
}

export async function isGitPathChanged(cwd: string, filePath: string): Promise<boolean> {
  const output = await exec("git", ["status", "--porcelain", "--", filePath], cwd);
  return output.trim().length > 0;
}

async function readGitBlobAt(cwd: string, ref: string, filePath: string): Promise<Buffer | null> {
  try {
    return await execBuffer("git", ["show", `${ref}:${filePath}`], cwd);
  } catch {
    return null;
  }
}

async function readIndexBlob(cwd: string, filePath: string): Promise<Buffer | null> {
  try {
    return await execBuffer("git", ["show", `:0:${filePath}`], cwd);
  } catch {
    return null;
  }
}

async function readWorktreeFile(cwd: string, filePath: string): Promise<Buffer | null> {
  return readRegularFile(path.join(cwd, filePath));
}

// 片側の中身。その側にファイルが無ければ null。
export async function readDiffSource(
  cwd: string,
  source: DiffSource | null,
): Promise<Buffer | null> {
  if (source === null) {
    return null;
  }
  if (source.kind === "worktree") {
    return readWorktreeFile(cwd, source.path);
  }
  if (source.kind === "index") {
    return readIndexBlob(cwd, source.path);
  }
  return readGitBlobAt(cwd, source.rev, source.path);
}

// 片側の大きさと識別子。中身は読まない。その側にファイルが無ければ null。
export async function statDiffSource(
  cwd: string,
  source: DiffSource | null,
): Promise<DiffSourceStat | null> {
  if (source === null) {
    return null;
  }
  if (source.kind === "worktree") {
    const stat = await statRegularFile(path.join(cwd, source.path));
    // git 自身が index で使っているのと同じ stat ベースの判定。
    return stat && { byteLength: stat.size, contentId: `${stat.size}:${stat.mtimeMs}` };
  }
  // index は stage 0、それ以外は rev 指定の blob。
  const objectName = source.kind === "index" ? `:0:${source.path}` : `${source.rev}:${source.path}`;
  return statGitObject(cwd, objectName);
}

async function statGitObject(cwd: string, objectName: string): Promise<DiffSourceStat | null> {
  let oid: string;
  let size: string;
  try {
    [oid, size] = await Promise.all([
      exec("git", ["rev-parse", "--verify", `${objectName}`], cwd),
      exec("git", ["cat-file", "-s", objectName], cwd),
    ]);
  } catch {
    // その名前の object が無い = その側にファイルが無い (readGitBlobAt と同じ扱い)。
    return null;
  }

  const byteLength = Number.parseInt(size.trim(), 10);
  if (!Number.isFinite(byteLength)) {
    throw new Error(`Unexpected git cat-file output: ${JSON.stringify(size)}`);
  }
  return { byteLength, contentId: oid.trim() };
}
