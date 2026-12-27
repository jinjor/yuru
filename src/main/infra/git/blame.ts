import fs from "fs";
import path from "path";
import { isErrnoException } from "../errno.js";
import { exec, isExitCode } from "../exec.js";
import { getHeadSha } from "./repo.js";

interface GitBlameCommit {
  oid: string;
  author: string;
  authorTimeMs: number;
  summary: string;
  historyTruncated: boolean;
}

interface GitBlame {
  commitIndexByLine: (number | null)[];
  commits: GitBlameCommit[];
}

const PORCELAIN_HEADER_PATTERN = /^([0-9a-f]{40}|[0-9a-f]{64}) \d+ (\d+)(?: \d+)?$/;
const OBJECT_ID_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const UNCOMMITTED_OID_PATTERN = /^0+$/;

type PorcelainCommit = Omit<GitBlameCommit, "historyTruncated">;

function parseBlamePorcelain(output: string): {
  commitIndexByLine: GitBlame["commitIndexByLine"];
  commits: PorcelainCommit[];
} {
  const rows = output.split("\n");
  const commits: PorcelainCommit[] = [];
  const commitIndexByOid = new Map<string, number>();
  const lines: (number | null)[] = [];

  let index = 0;
  while (index < rows.length - 1) {
    const header = rows[index];
    const match = PORCELAIN_HEADER_PATTERN.exec(header);
    if (!match) {
      throw new Error(`Unexpected blame porcelain header: ${JSON.stringify(header)}`);
    }
    const [, oid, finalLine] = match;
    if (Number(finalLine) !== lines.length + 1) {
      throw new Error(
        `Unexpected blame porcelain output: expected line ${lines.length + 1}, got ${finalLine}`,
      );
    }
    index++;

    const fields = new Map<string, string>();
    while (index < rows.length && !rows[index].startsWith("\t")) {
      const row = rows[index];
      const space = row.indexOf(" ");
      fields.set(space < 0 ? row : row.slice(0, space), space < 0 ? "" : row.slice(space + 1));
      index++;
    }
    if (index >= rows.length) {
      throw new Error("Unexpected blame porcelain record: missing line content");
    }
    index++;

    if (UNCOMMITTED_OID_PATTERN.test(oid)) {
      lines.push(null);
      continue;
    }
    let commitIndex = commitIndexByOid.get(oid);
    if (commitIndex === undefined) {
      const authorTime = Number(fields.get("author-time"));
      if (!Number.isFinite(authorTime)) {
        throw new Error(`Unexpected blame porcelain record: missing author-time for ${oid}`);
      }
      commitIndex = commits.length;
      commits.push({
        oid,
        author: fields.get("author") ?? "",
        authorTimeMs: authorTime * 1000,
        summary: fields.get("summary") ?? "",
      });
      commitIndexByOid.set(oid, commitIndex);
    }
    lines.push(commitIndex);
  }
  return { commitIndexByLine: lines, commits };
}

export async function getGitBlame(
  cwd: string,
  filePath: string,
  content: Buffer,
): Promise<GitBlame> {
  if (!(await isBlameTarget(cwd, filePath))) {
    return {
      commitIndexByLine: Array.from({ length: countLines(content) }, () => null),
      commits: [],
    };
  }

  const [output, shallowOids] = await Promise.all([
    exec("git", ["blame", "--porcelain", "--contents", "-", "--", filePath], cwd, {
      input: content,
    }),
    readShallowOids(cwd),
  ]);
  const { commitIndexByLine, commits } = parseBlamePorcelain(output);
  return {
    commitIndexByLine,
    commits: commits.map((commit) => ({
      ...commit,
      historyTruncated: shallowOids.has(commit.oid),
    })),
  };
}

export async function getGitCommitMessage(cwd: string, oid: string): Promise<string> {
  if (!OBJECT_ID_PATTERN.test(oid)) {
    throw new Error(`Invalid commit id: ${JSON.stringify(oid)}`);
  }
  return (await exec("git", ["show", "-s", "--format=%B", oid, "--"], cwd)).trimEnd();
}

async function isBlameTarget(cwd: string, filePath: string): Promise<boolean> {
  if (!(await getHeadSha(cwd))) {
    return false;
  }
  try {
    await exec(
      "git",
      ["--literal-pathspecs", "ls-files", "--error-unmatch", "--with-tree=HEAD", "--", filePath],
      cwd,
    );
    return true;
  } catch (error) {
    if (isExitCode(error, 1)) {
      return false;
    }
    throw error;
  }
}

async function readShallowOids(cwd: string): Promise<Set<string>> {
  const gitPath = (await exec("git", ["rev-parse", "--git-path", "shallow"], cwd)).trim();
  let content: string;
  try {
    content = await fs.promises.readFile(path.resolve(cwd, gitPath), "utf-8");
  } catch (error) {
    if (isErrnoException(error) && error.code === "ENOENT") {
      return new Set();
    }
    throw error;
  }
  return new Set(content.split("\n").filter((line) => line.length > 0));
}

function countLines(content: Buffer): number {
  const lines = content.toString("utf-8").split("\n");
  return lines[lines.length - 1] === "" ? lines.length - 1 : lines.length;
}
