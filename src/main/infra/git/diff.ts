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

export async function statDiffSource(
  cwd: string,
  source: DiffSource | null,
): Promise<DiffSourceStat | null> {
  if (source === null) {
    return null;
  }
  if (source.kind === "worktree") {
    const stat = await statRegularFile(path.join(cwd, source.path));
    return stat && { byteLength: stat.size, contentId: `${stat.size}:${stat.mtimeMs}` };
  }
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
    return null;
  }

  const byteLength = Number.parseInt(size.trim(), 10);
  if (!Number.isFinite(byteLength)) {
    throw new Error(`Unexpected git cat-file output: ${JSON.stringify(size)}`);
  }
  return { byteLength, contentId: oid.trim() };
}
