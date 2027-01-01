import Type from "typebox";
import { FilePath, Oid, Url, WorktreeId } from "./arg-names.js";
import { GitChangeScope } from "./changes.js";
import type { PullRequestSummary } from "./github.js";

export interface GitDiffDocument {
  path: string;
  originalContent: string | null;
  currentContent: string | null;
  isBinary: boolean;
  size: number;
}

export interface GitBlameCommit {
  oid: string;
  author: string;
  authorTimeMs: number;
  summary: string;
  historyTruncated: boolean;
}

export interface GitBlame {
  commitIndexByLine: (number | null)[];
  commits: GitBlameCommit[];
}

export interface PreviewSide {
  absolutePath: string;
  byteLength: number;
  contentId: string;
}

export interface PreviewDiffDocument {
  path: string;
  original: PreviewSide | null;
  current: PreviewSide | null;
}

export interface HtmlPreviewGrant {
  id: string;
  url: string;
}

interface PdfPreviewGrant {
  id: string;
  url: string;
}

export type PdfPreviewOutcome =
  | { kind: "ready"; grant: PdfPreviewGrant }
  | { kind: "too-large"; maxBytes: number }
  | { kind: "unavailable" };

const NullableScope = Type.Union([GitChangeScope, Type.Null()]);

export const previewContract = {
  invokes: {
    "preview:readDiffDocument": {
      args: Type.Tuple([WorktreeId, FilePath, NullableScope]),
      result: Type.Unsafe<GitDiffDocument | null>({}),
    },
    "preview:commitMessage": {
      args: Type.Tuple([WorktreeId, Oid]),
      result: Type.Unsafe<string | null>({}),
    },
    "preview:findPullRequestsContainingCommit": {
      args: Type.Tuple([WorktreeId, Oid]),
      result: Type.Unsafe<PullRequestSummary[] | null>({}),
    },
    "preview:openHtmlInBrowser": {
      args: Type.Tuple([WorktreeId, FilePath]),
      result: Type.Unsafe<void>({}),
    },
  },
  sends: {
    "preview:openExternal": {
      args: Type.Tuple([Url]),
    },
  },
  channels: {
    "preview:diffDocument": {
      params: Type.Tuple([WorktreeId, FilePath, NullableScope]),
      value: Type.Unsafe<GitDiffDocument | null>({}),
    },
    "preview:blame": {
      params: Type.Tuple([WorktreeId, FilePath, NullableScope]),
      value: Type.Unsafe<GitBlame | null>({}),
    },
    "preview:mediaDocument": {
      params: Type.Tuple([WorktreeId, FilePath, NullableScope]),
      value: Type.Unsafe<PreviewDiffDocument | null>({}),
    },
    "preview:html": {
      params: Type.Tuple([WorktreeId, FilePath, NullableScope]),
      value: Type.Unsafe<HtmlPreviewGrant | null>({}),
    },
    "preview:pdf": {
      params: Type.Tuple([WorktreeId, FilePath, NullableScope]),
      value: Type.Unsafe<PdfPreviewOutcome>({}),
    },
  },
};
