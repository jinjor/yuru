import type { Bookmark } from "../../../shared/bookmarks.js";
import type { Result } from "../../../shared/ipc.js";
import { toAppError } from "../../errors/app-error.js";
import { recordAppWarning } from "../../errors/center.js";
import { failAndReport, ok } from "../../errors/result.js";
import { isExternalUrlProtocol } from "../../external-url.js";
import { parseGitHubItemUrl, type FetchedGitHubItem, type GitHubTarget } from "../github/index.js";
import { resolveWorktreeRoot } from "../worktrees/index.js";
import {
  bookmarkImagePath,
  deleteBookmarkImage,
  saveBookmarkImage,
  unsupportedImageMessage,
} from "./image.js";
import {
  addBookmarks,
  addImageBookmark,
  loadBookmarks,
  removeBookmark,
  removeBookmarks,
  updateBookmarkTitle,
} from "./store.js";
import { resolveUrlTitle } from "./title.js";

export interface BookmarksDependencies {
  // ブックマークした GitHub の Issue / PR について、最後に取得した状態。
  getGitHubItem(target: GitHubTarget): FetchedGitHubItem | null | undefined;
  // ブックマークが増えたので、GitHub の状態を取り直す。
  refreshGitHubItems(): void;
  // その worktree のブックマークが変わったことを画面に知らせる。
  notifyChanged(worktreeId: string): void;
}

const worktreeUnavailable = {
  code: "invalid_path",
  message: "Selected worktree is no longer available.",
} as const;

// worktree ごとのブックマーク。
export class Bookmarks {
  private readonly dependencies: BookmarksDependencies;

  constructor(dependencies: BookmarksDependencies) {
    this.dependencies = dependencies;
  }

  async list(worktreeId: string): Promise<Result<Bookmark[]>> {
    const worktreePath = await resolveWorktreeRoot(worktreeId);
    if (!worktreePath) {
      return ok([]);
    }
    try {
      return ok(loadBookmarks(worktreePath).map((bookmark) => this.toView(bookmark)));
    } catch (error) {
      return failAndReport(toAppError(error));
    }
  }

  // ターミナルやメッセージ表示でクリックされた URL をブックマークに登録する。
  async add(worktreeId: string, url: string): Promise<Result<void>> {
    const parsedUrl = URL.canParse(url) ? new URL(url) : null;
    if (!parsedUrl || !isExternalUrlProtocol(parsedUrl.protocol)) {
      return failAndReport({
        code: "invalid_path",
        message: "Only http/https/chrome URLs can be bookmarked.",
        detail: url,
      });
    }
    const worktreePath = await resolveWorktreeRoot(worktreeId);
    if (!worktreePath) {
      return failAndReport(worktreeUnavailable);
    }
    let added: Bookmark[];
    try {
      added = addBookmarks(worktreePath, [url]);
    } catch (error) {
      return failAndReport(toAppError(error));
    }
    if (added.length === 0) {
      return ok(undefined);
    }
    this.dependencies.notifyChanged(worktreeId);
    this.dependencies.refreshGitHubItems();
    this.resolveTitles(worktreeId, worktreePath, added);
    return ok(undefined);
  }

  // ブックマークの入力欄に貼り付けられた画像。実体をファイルに保存し、その file:// URL で登録する。
  async addImage(worktreeId: string, dataUrl: string): Promise<Result<void>> {
    const worktreePath = await resolveWorktreeRoot(worktreeId);
    if (!worktreePath) {
      return failAndReport(worktreeUnavailable);
    }
    let url: string | null;
    try {
      url = saveBookmarkImage(dataUrl);
    } catch (error) {
      return failAndReport(toAppError(error));
    }
    if (!url) {
      return failAndReport({ code: "invalid_path", message: unsupportedImageMessage });
    }
    try {
      addImageBookmark(worktreePath, url, "Pasted image");
    } catch (error) {
      // 一覧に載らなかった画像をファイルだけ残さない。
      deleteBookmarkImage(url);
      return failAndReport(toAppError(error));
    }
    this.dependencies.notifyChanged(worktreeId);
    return ok(undefined);
  }

  async remove(worktreeId: string, url: string): Promise<Result<void>> {
    const worktreePath = await resolveWorktreeRoot(worktreeId);
    if (!worktreePath) {
      return failAndReport(worktreeUnavailable);
    }
    try {
      const removed = removeBookmark(worktreePath, url);
      deleteImages(removed ? [removed] : []);
    } catch (error) {
      return failAndReport(toAppError(error));
    }
    this.dependencies.notifyChanged(worktreeId);
    return ok(undefined);
  }

  async rename(worktreeId: string, url: string, title: string): Promise<Result<void>> {
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      return failAndReport({ code: "invalid_path", message: "Bookmark title can't be empty." });
    }
    if (parseGitHubItemUrl(url)) {
      return failAndReport({
        code: "invalid_path",
        message: "GitHub bookmarks follow the GitHub title and can't be renamed.",
        detail: url,
      });
    }
    const worktreePath = await resolveWorktreeRoot(worktreeId);
    if (!worktreePath) {
      return failAndReport(worktreeUnavailable);
    }
    let changed: boolean;
    try {
      changed = updateBookmarkTitle(worktreePath, url, trimmedTitle);
    } catch (error) {
      return failAndReport(toAppError(error));
    }
    if (changed) {
      this.dependencies.notifyChanged(worktreeId);
    }
    return ok(undefined);
  }

  // 保存されている Bookmark に、main 側だけで分かる揮発値 (GitHub の状態、リネーム可否、
  // 画像の実体パス) を載せて renderer に渡す形にする。
  private toView(bookmark: Bookmark): Bookmark {
    const target = parseGitHubItemUrl(bookmark.url);
    const fetched = target ? this.dependencies.getGitHubItem(target) : null;
    const imagePath = bookmark.kind === "image" ? bookmarkImagePath(bookmark.url) : null;
    return {
      ...bookmark,
      ...(fetched ? { status: fetched.status } : {}),
      ...(imagePath ? { imagePath } : {}),
      renamable: !target,
    };
  }

  private resolveTitles(worktreeId: string, worktreePath: string, added: Bookmark[]): void {
    void Promise.all(
      added.map(async (bookmark) => {
        const title = await resolveUrlTitle(bookmark.url);
        if (!title) {
          return;
        }
        try {
          if (updateBookmarkTitle(worktreePath, bookmark.url, title)) {
            this.dependencies.notifyChanged(worktreeId);
          }
        } catch (error) {
          recordAppWarning(toAppError(error));
        }
      }),
    );
  }
}

// 削除する worktree のブックマークを、画像の実体ごと消す。
export function removeWorktreeBookmarks(worktreePath: string): void {
  deleteImages(removeBookmarks(worktreePath));
}

// ブックマークが一覧から消えたら、それが抱えていた実体ファイルも残さない。
function deleteImages(removed: readonly Bookmark[]): void {
  for (const bookmark of removed) {
    if (bookmark.kind === "image") {
      deleteBookmarkImage(bookmark.url);
    }
  }
}
