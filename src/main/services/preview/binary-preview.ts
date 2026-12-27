import { randomUUID } from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import type { PreviewDiffDocument, PreviewSide } from "../../../shared/preview.js";
import { execToFile } from "../../infra/exec.js";
import { statRegularFile } from "../../infra/fs.js";
import { statDiffSource, type DiffSource } from "../../infra/git/diff.js";
import type { DiffSources } from "../changes/index.js";

const blobCacheDirectory = path.join(os.tmpdir(), "yuru-blob-cache");

export async function getPreviewDiffDocument(
  cwd: string,
  filePath: string,
  sources: DiffSources,
): Promise<PreviewDiffDocument> {
  const [originalSide, currentSide] = await Promise.all([
    buildPreviewSide(cwd, sources.original),
    buildPreviewSide(cwd, sources.current),
  ]);
  return { path: filePath, original: originalSide, current: currentSide };
}

export async function getPreviewFileDocument(
  absolutePath: string,
): Promise<PreviewDiffDocument | null> {
  const stat = await statRegularFile(absolutePath);
  if (stat === null) {
    return null;
  }
  const side = {
    absolutePath,
    byteLength: stat.size,
    contentId: `${stat.size}:${stat.mtimeMs}`,
  };
  return { path: absolutePath, original: side, current: side };
}

async function buildPreviewSide(
  cwd: string,
  source: DiffSource | null,
): Promise<PreviewSide | null> {
  const stat = await statDiffSource(cwd, source);
  if (source === null || stat === null) {
    return null;
  }
  const absolutePath =
    source.kind === "worktree"
      ? path.join(cwd, source.path)
      : await cacheGitBlob(cwd, stat.contentId, source.path);
  return { absolutePath, byteLength: stat.byteLength, contentId: stat.contentId };
}

async function cacheGitBlob(cwd: string, oid: string, filePath: string): Promise<string> {
  const cachePath = path.join(blobCacheDirectory, `${oid}${path.extname(filePath).toLowerCase()}`);
  if ((await statRegularFile(cachePath)) !== null) {
    return cachePath;
  }

  await fs.promises.mkdir(blobCacheDirectory, { recursive: true });
  const pendingPath = `${cachePath}.${randomUUID()}`;
  try {
    await execToFile("git", ["cat-file", "blob", oid], cwd, pendingPath);
    await fs.promises.rename(pendingPath, cachePath);
  } catch (error) {
    await fs.promises.rm(pendingPath, { force: true });
    throw error;
  }
  return cachePath;
}
