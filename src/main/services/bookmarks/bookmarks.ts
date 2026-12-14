import type { Bookmark, BookmarkError } from "../../../shared/bookmarks.js";
import type { Result } from "../../../shared/result.js";
import type { ExternalUrl } from "../external-url/index.js";
import type { GitHub, GitHubStatus, GitHubSubscription } from "../github/index.js";
import type { Worktrees } from "../worktrees/index.js";
import {
  bookmarkImagePath,
  deleteBookmarkImage,
  saveBookmarkImage,
  supportedImageFormatLabels,
} from "./image.js";
import {
  addBookmarks,
  addImageBookmark,
  loadAllBookmarks,
  loadBookmarks,
  removeBookmark,
  removeBookmarks,
  updateBookmarkTitle,
} from "./store.js";
import { resolveUrlTitle } from "./title.js";
import { fail, ok } from "../../result.js";
import type { Errors } from "../errors/index.js";

interface BookmarksDependencies {
  // その worktree のブックマークが変わったことを画面に知らせる。
  notifyChanged(worktreePath: string): void;
  // どの worktree のブックマークも変わったかもしれないことを画面に知らせる。
  notifyAllChanged(): void;
}

// worktree ごとのブックマーク。
export class Bookmarks {
  private readonly dependencies: BookmarksDependencies;
  private readonly gitHub: GitHub;
  private readonly gitHubStatus: GitHubStatus;
  private readonly errors: Errors;
  private readonly externalUrl: ExternalUrl;
  private readonly worktrees: Worktrees;
  private readonly gitHubItems: GitHubSubscription;

  constructor(
    dependencies: BookmarksDependencies,
    services: {
      gitHub: GitHub;
      errors: Errors;
      externalUrl: ExternalUrl;
      worktrees: Worktrees;
    },
  ) {
    this.dependencies = dependencies;
    this.errors = services.errors;
    this.gitHub = services.gitHub;
    this.gitHubStatus = services.gitHub.getGitHubStatus();
    this.externalUrl = services.externalUrl;
    this.worktrees = services.worktrees;
    // GitHub の Issue / PR の状態とタイトルは一覧を出すときに載せるので、変わったら読み直させる。
    this.gitHubItems = this.gitHubStatus.subscribe(() => {
      this.dependencies.notifyAllChanged();
    });
    this.watchGitHubItems();
    this.worktrees.addRemovalListener({
      onRemoved: (_worktreeId, worktreePath) => {
        this.removeWorktree(worktreePath);
      },
    });
  }

  async listWorktreeBookmarks(worktreeId: string): Promise<Bookmark[]> {
    const worktreePath = await this.worktrees.resolveRoot(worktreeId);
    if (!worktreePath) {
      return [];
    }
    return loadBookmarks(worktreePath).map((bookmark) => this.toView(bookmark));
  }

  // ターミナルやメッセージ表示でクリックされた URL をブックマークに登録する。
  async addBookmark(worktreeId: string, url: string): Promise<Result<void, BookmarkError>> {
    const parsedUrl = URL.canParse(url) ? new URL(url) : null;
    if (!parsedUrl || !this.externalUrl.isExternalUrlProtocol(parsedUrl.protocol)) {
      return fail({ kind: "invalid-url", url });
    }
    const worktreePath = await this.worktrees.resolveRoot(worktreeId);
    if (!worktreePath) {
      return fail({ kind: "worktree-unavailable" });
    }
    const added = addBookmarks(worktreePath, [url]);
    if (added.length === 0) {
      return ok(undefined);
    }
    this.dependencies.notifyChanged(worktreePath);
    this.watchGitHubItems();
    this.resolveTitles(worktreePath, added);
    return ok(undefined);
  }

  // ブックマークの入力欄に貼り付けられた画像。実体をファイルに保存し、その file:// URL で登録する。
  async addImage(worktreeId: string, dataUrl: string): Promise<Result<void, BookmarkError>> {
    const worktreePath = await this.worktrees.resolveRoot(worktreeId);
    if (!worktreePath) {
      return fail({ kind: "worktree-unavailable" });
    }
    const url = saveBookmarkImage(dataUrl);
    if (!url) {
      return fail({ kind: "unsupported-image", supportedFormats: supportedImageFormatLabels });
    }
    try {
      addImageBookmark(worktreePath, url, "Pasted image");
    } catch (error) {
      // 一覧に載らなかった画像をファイルだけ残さない。
      deleteImageFile(url, this.errors);
      throw error;
    }
    this.dependencies.notifyChanged(worktreePath);
    return ok(undefined);
  }

  async removeBookmark(worktreeId: string, url: string): Promise<void> {
    const worktreePath = await this.worktrees.resolveRoot(worktreeId);
    if (!worktreePath) {
      throw new Error("Selected worktree is no longer available.");
    }
    const removed = removeBookmark(worktreePath, url);
    deleteImages(removed ? [removed] : [], this.errors);
    this.dependencies.notifyChanged(worktreePath);
    this.watchGitHubItems();
  }

  async renameBookmark(
    worktreeId: string,
    url: string,
    title: string,
  ): Promise<Result<void, BookmarkError>> {
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      return fail({ kind: "empty-title" });
    }
    if (this.gitHub.parseItemUrl(url)) {
      return fail({ kind: "github-title-managed", url });
    }
    const worktreePath = await this.worktrees.resolveRoot(worktreeId);
    if (!worktreePath) {
      return fail({ kind: "worktree-unavailable" });
    }
    const changed = updateBookmarkTitle(worktreePath, url, trimmedTitle);
    if (changed) {
      this.dependencies.notifyChanged(worktreePath);
    }
    return ok(undefined);
  }

  // 削除した worktree のブックマークを、画像の実体ごと消す。
  private removeWorktree(worktreePath: string): void {
    deleteImages(removeBookmarks(worktreePath), this.errors);
    this.watchGitHubItems();
  }

  // 全 worktree のブックマークのうち GitHub の Issue / PR を、巡回してもらう対象にそろえる。
  private watchGitHubItems(): void {
    let bookmarksByWorktreePath: Map<string, Bookmark[]>;
    try {
      bookmarksByWorktreePath = loadAllBookmarks();
    } catch (error) {
      this.errors.recordAppWarning(this.errors.toAppError(error));
      return;
    }
    this.gitHubItems.setTargets(
      [...bookmarksByWorktreePath.values()]
        .flat()
        .flatMap((bookmark) => this.gitHub.parseItemUrl(bookmark.url) ?? []),
    );
  }

  // 保存されている Bookmark に、main 側だけで分かる揮発値 (GitHub の状態とタイトル、リネーム
  // 可否、画像の実体パス) を載せて renderer に渡す形にする。GitHub の Issue / PR のタイトルは
  // 保存せず、まだ取れていなければ URL を出す。
  private toView(bookmark: Bookmark): Bookmark {
    const target = this.gitHub.parseItemUrl(bookmark.url);
    const fetched = target ? this.gitHubStatus.get(target) : null;
    const imagePath = bookmark.kind === "image" ? bookmarkImagePath(bookmark.url) : null;
    return {
      ...bookmark,
      ...(target ? { title: fetched?.title ?? bookmark.url } : {}),
      ...(fetched ? { status: fetched.status } : {}),
      ...(imagePath ? { imagePath } : {}),
      renamable: !target,
    };
  }

  private resolveTitles(worktreePath: string, added: Bookmark[]): void {
    void Promise.all(
      added
        // GitHub の Issue / PR のタイトルは保存しない。一覧を出すときに GitHub の値を載せる。
        .filter((bookmark) => !this.gitHub.parseItemUrl(bookmark.url))
        .map(async (bookmark) => {
          const title = await resolveUrlTitle(bookmark.url);
          if (!title) {
            return;
          }
          try {
            if (updateBookmarkTitle(worktreePath, bookmark.url, title)) {
              this.dependencies.notifyChanged(worktreePath);
            }
          } catch (error) {
            this.errors.recordAppWarning(this.errors.toAppError(error));
          }
        }),
    );
  }
}

// 画像の実体を消す。消せなくてもブックマークの操作自体は成立させ、警告に残す。
function deleteImageFile(url: string, errors: Errors): void {
  try {
    deleteBookmarkImage(url);
  } catch (error) {
    errors.recordAppWarning(errors.toAppError(error));
  }
}

// ブックマークが一覧から消えたら、それが抱えていた実体ファイルも残さない。
function deleteImages(removed: readonly Bookmark[], errors: Errors): void {
  for (const bookmark of removed) {
    if (bookmark.kind === "image") {
      deleteImageFile(bookmark.url, errors);
    }
  }
}
