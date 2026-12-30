import { createHash } from "crypto";
import type { RawDiffEntry } from "../../infra/git/diff.js";

export const MISSING_BLOB_OID = "-";

export function computeBlobOid(content: Buffer | null): string {
  if (content === null) {
    return MISSING_BLOB_OID;
  }
  return createHash("sha1").update(`blob ${content.byteLength}\0`).update(content).digest("hex");
}

function normalizeOid(oid: string): string {
  return /^0+$/.test(oid) ? MISSING_BLOB_OID : oid;
}

export function getCommittedOids(entry: RawDiffEntry): { baseOid: string; approvedOid: string } {
  return {
    baseOid: normalizeOid(entry.srcOid),
    approvedOid: normalizeOid(entry.dstOid),
  };
}

export function indexRawEntriesByPath(entries: readonly RawDiffEntry[]): Map<string, RawDiffEntry> {
  return new Map(entries.map((entry) => [entry.path, entry]));
}

export function resolveLayerBaseOid(
  filePath: string,
  currentOid: string,
  diffByPath: ReadonlyMap<string, RawDiffEntry>,
  untracked: boolean,
): string {
  const entry = diffByPath.get(filePath);
  if (entry) {
    return normalizeOid(entry.srcOid);
  }
  return untracked ? MISSING_BLOB_OID : currentOid;
}
