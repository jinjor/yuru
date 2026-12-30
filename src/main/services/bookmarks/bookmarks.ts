import path from "path";
import type { Bookmark, BookmarkError } from "../../../shared/bookmarks.js";
import type { Result } from "../../../shared/result.js";
import type { ExternalUrl } from "../external-url/index.js";
import type { GitHub, GitHubStatus, GitHubSubscription } from "../github/index.js";
import type { Topics } from "../topics/index.js";
import {
  getBookmarkImagePath,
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
  onBookmarksChanged(topicId: string): void;
  onAllBookmarksChanged(): void;
}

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
    this.gitHubItems = this.gitHubStatus.subscribe(() => {
      this.dependencies.onAllBookmarksChanged();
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
    this.dependencies.onBookmarksChanged(topicId);
    this.watchGitHubItems();
    this.resolveTitles(topicId, added);
    return ok(undefined);
  }

  private createBookmark(urlOrPath: string): Bookmark | null {
    const expanded = expandHomePath(urlOrPath);
    if (path.isAbsolute(expanded)) {
      const filePath = path.resolve(expanded);
      return { url: filePath, title: path.basename(filePath) || filePath, kind: "file" };
    }
    const parsedUrl = URL.canParse(urlOrPath) ? new URL(urlOrPath) : null;
    return parsedUrl && this.externalUrl.isExternalUrlProtocol(parsedUrl.protocol)
      ? { url: urlOrPath, title: urlOrPath }
      : null;
  }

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
      deleteImageFile(url, this.errors);
      throw error;
    }
    this.dependencies.onBookmarksChanged(topicId);
    return ok(undefined);
  }

  removeBookmark(topicId: string, url: string): void {
    const removed = removeBookmark(topicId, url);
    deleteImages(removed ? [removed] : [], this.errors);
    this.dependencies.onBookmarksChanged(topicId);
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
      this.dependencies.onBookmarksChanged(topicId);
    }
    return ok(undefined);
  }

  private removeTopic(topicId: string): void {
    deleteImages(removeBookmarks(topicId), this.errors);
    this.dependencies.onBookmarksChanged(topicId);
    this.watchGitHubItems();
  }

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

  private buildBookmarkView(bookmark: Bookmark): Bookmark {
    const target = this.gitHub.parseItemUrl(bookmark.url);
    const entry = target ? this.gitHubStatus.get(target) : null;
    const fetched = entry?.kind === "found" ? entry.item : null;
    const imagePath = bookmark.kind === "image" ? getBookmarkImagePath(bookmark.url) : null;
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
        .filter((bookmark) => bookmark.kind !== "file" && !this.gitHub.parseItemUrl(bookmark.url))
        .map(async (bookmark) => {
          const title = await resolveUrlTitle(bookmark.url);
          if (!title) {
            return;
          }
          try {
            if (updateBookmarkTitle(topicId, bookmark.url, title)) {
              this.dependencies.onBookmarksChanged(topicId);
            }
          } catch (error) {
            this.errors.recordAppWarning(this.errors.formatAppError(error));
          }
        }),
    );
  }
}

function deleteImageFile(url: string, errors: Errors): void {
  try {
    deleteBookmarkImage(url);
  } catch (error) {
    errors.recordAppWarning(errors.formatAppError(error));
  }
}

function deleteImages(removed: readonly Bookmark[], errors: Errors): void {
  for (const bookmark of removed) {
    if (bookmark.kind === "image") {
      deleteImageFile(bookmark.url, errors);
    }
  }
}
