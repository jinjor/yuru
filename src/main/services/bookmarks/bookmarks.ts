import path from "path";
import type { Bookmark, BookmarkError } from "../../../shared/bookmarks.js";
import type { Result } from "../../../shared/result.js";
import type { ExternalUrl } from "../external-url/index.js";
import type { GitHub, GitHubStatus, GitHubSubscription } from "../github/index.js";
import type { Topics } from "../topics/index.js";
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
import { expandHomePath } from "../../infra/path.js";
import { fail, ok } from "../../result.js";
import type { Errors } from "../errors/index.js";

interface BookmarksDependencies {
  // その topic のブックマークが変わったことを画面に知らせる。
  notifyChanged(topicId: string): void;
  // どの topic のブックマークも変わったかもしれないことを画面に知らせる。
  notifyAllChanged(): void;
}

// topic ごとのブックマーク。
export class Bookmarks {
  private readonly dependencies: BookmarksDependencies;
  private readonly gitHub: GitHub;
  private readonly gitHubStatus: GitHubStatus;
  private readonly errors: Errors;
  private readonly externalUrl: ExternalUrl;
  private readonly topics: Topics;
  private readonly gitHubItems: GitHubSubscription;

  constructor(
    dependencies: BookmarksDependencies,
    services: {
      gitHub: GitHub;
      errors: Errors;
      externalUrl: ExternalUrl;
      topics: Topics;
    },
  ) {
    this.dependencies = dependencies;
    this.errors = services.errors;
    this.gitHub = services.gitHub;
    this.gitHubStatus = services.gitHub.getGitHubStatus();
    this.externalUrl = services.externalUrl;
    this.topics = services.topics;
    // GitHub の Issue / PR の状態とタイトルは一覧を出すときに載せるので、変わったら読み直させる。
    this.gitHubItems = this.gitHubStatus.subscribe(() => {
      this.dependencies.notifyAllChanged();
    });
    this.watchGitHubItems();
    this.topics.addTopicCloseListener({
      onClosed: (topicId) => {
        this.removeTopic(topicId);
      },
    });
  }

  listTopicBookmarks(topicId: string): Bookmark[] {
    return loadBookmarks(topicId).map((bookmark) => this.buildBookmarkView(bookmark));
  }

  // ターミナルでクリックされた URL や、入力欄に入れた URL・worktree の外のファイルの絶対パスを
  // ブックマークに登録する。
  async addBookmark(topicId: string, url: string): Promise<Result<void, BookmarkError>> {
    const bookmark = this.createBookmark(url);
    if (!bookmark) {
      return fail({ kind: "invalid-url", url });
    }
    if (!this.topics.findTopic(topicId)) {
      return fail({ kind: "topic-unavailable" });
    }
    const added = addBookmarks(topicId, [bookmark]);
    if (added.length === 0) {
      return ok(undefined);
    }
    this.dependencies.notifyChanged(topicId);
    this.watchGitHubItems();
    this.resolveTitles(topicId, added);
    return ok(undefined);
  }

  // 絶対パス (先頭の "~/" も含む) はファイル、それ以外は外部ブラウザで開ける URL。どちらでもなければ null。
  private createBookmark(urlOrPath: string): Bookmark | null {
    const expanded = expandHomePath(urlOrPath);
    if (path.isAbsolute(expanded)) {
      const filePath = path.resolve(expanded);
      return { url: filePath, title: path.basename(filePath), kind: "file" };
    }
    const parsedUrl = URL.canParse(urlOrPath) ? new URL(urlOrPath) : null;
    return parsedUrl && this.externalUrl.isExternalUrlProtocol(parsedUrl.protocol)
      ? { url: urlOrPath, title: urlOrPath }
      : null;
  }

  // ブックマークの入力欄に貼り付けられた画像。実体をファイルに保存し、その file:// URL で登録する。
  async addImage(topicId: string, dataUrl: string): Promise<Result<void, BookmarkError>> {
    if (!this.topics.findTopic(topicId)) {
      return fail({ kind: "topic-unavailable" });
    }
    const url = saveBookmarkImage(dataUrl);
    if (!url) {
      return fail({ kind: "unsupported-image", supportedFormats: supportedImageFormatLabels });
    }
    try {
      addImageBookmark(topicId, url, "Pasted image");
    } catch (error) {
      // 一覧に載らなかった画像をファイルだけ残さない。
      deleteImageFile(url, this.errors);
      throw error;
    }
    this.dependencies.notifyChanged(topicId);
    return ok(undefined);
  }

  removeBookmark(topicId: string, url: string): void {
    const removed = removeBookmark(topicId, url);
    deleteImages(removed ? [removed] : [], this.errors);
    this.dependencies.notifyChanged(topicId);
    this.watchGitHubItems();
  }

  async renameBookmark(
    topicId: string,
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
    const changed = updateBookmarkTitle(topicId, url, trimmedTitle);
    if (changed) {
      this.dependencies.notifyChanged(topicId);
    }
    return ok(undefined);
  }

  // 閉じた topic のブックマークを、画像の実体ごと消す。
  private removeTopic(topicId: string): void {
    deleteImages(removeBookmarks(topicId), this.errors);
    this.dependencies.notifyChanged(topicId);
    this.watchGitHubItems();
  }

  // 全 topic のブックマークのうち GitHub の Issue / PR を、巡回してもらう対象にそろえる。
  private watchGitHubItems(): void {
    let bookmarksByTopic: Map<string, Bookmark[]>;
    try {
      bookmarksByTopic = loadAllBookmarks();
    } catch (error) {
      this.errors.recordAppWarning(this.errors.formatAppError(error));
      return;
    }
    this.gitHubItems.setTargets(
      [...bookmarksByTopic.values()]
        .flat()
        .flatMap((bookmark) => this.gitHub.parseItemUrl(bookmark.url) ?? []),
    );
  }

  // 保存されている Bookmark に、main 側だけで分かる揮発値 (GitHub の状態とタイトル、リネーム
  // 可否、画像の実体パス) を載せて renderer に渡す形にする。GitHub の Issue / PR のタイトルは
  // 保存せず、まだ取れていなければ URL を出す。
  private buildBookmarkView(bookmark: Bookmark): Bookmark {
    const target = this.gitHub.parseItemUrl(bookmark.url);
    const entry = target ? this.gitHubStatus.get(target) : null;
    const fetched = entry?.kind === "found" ? entry.item : null;
    const imagePath = bookmark.kind === "image" ? bookmarkImagePath(bookmark.url) : null;
    return {
      ...bookmark,
      ...(target ? { title: fetched?.title ?? bookmark.url } : {}),
      ...(fetched ? { status: fetched.status } : {}),
      ...(imagePath ? { imagePath } : {}),
      renamable: !target,
    };
  }

  private resolveTitles(topicId: string, added: Bookmark[]): void {
    void Promise.all(
      added
        // GitHub の Issue / PR のタイトルは保存しない。一覧を出すときに GitHub の値を載せる。
        // ファイルの名前はファイル名のまま。
        .filter((bookmark) => bookmark.kind !== "file" && !this.gitHub.parseItemUrl(bookmark.url))
        .map(async (bookmark) => {
          const title = await resolveUrlTitle(bookmark.url);
          if (!title) {
            return;
          }
          try {
            if (updateBookmarkTitle(topicId, bookmark.url, title)) {
              this.dependencies.notifyChanged(topicId);
            }
          } catch (error) {
            this.errors.recordAppWarning(this.errors.formatAppError(error));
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
    errors.recordAppWarning(errors.formatAppError(error));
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
