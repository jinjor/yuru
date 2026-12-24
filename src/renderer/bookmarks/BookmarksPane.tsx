import { memo, useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Pencil, Plus, X } from "lucide-react";
import { useErrorToast } from "../lib/ErrorToast";
import type { Bookmark } from "../../shared/bookmarks";
import { GitHubBadge } from "../github/GitHubBadge";
import { IconButton } from "../lib/IconButton";
import { TextInput } from "../lib/TextInput";
import { invoke } from "../lib/ipc";
import { useLive } from "../lib/useLive";
import { AddBookmarkModal } from "./AddBookmarkModal";
import { formatBookmarkError } from "./bookmarkError";
import styles from "./BookmarksPane.module.css";

const noBookmarks: Bookmark[] = [];

interface BookmarksPaneProps {
  // 画像とファイルのブックマークを開く。path は絶対パス。
  onOpenPath: (path: string) => void;
  topicId: string;
}

interface BookmarkRowProps {
  bookmark: Bookmark;
  onOpen: () => void;
  onRemove: () => void;
  onStartRename: () => void;
}

// 一覧の 1 行。画像はサムネイルとタイトルを横に並べ、リンクとファイルはタイトルの下に
// ステータスバッジと URL (ファイルはパス) のメタ行を出す。
function BookmarkRow({ bookmark, onOpen, onRemove, onStartRename }: BookmarkRowProps) {
  const isImage = bookmark.kind === "image";
  return (
    <div className={styles.bookmarkRow} role="listitem">
      <button
        type="button"
        className={`${styles.bookmarkOpen}${isImage ? ` ${styles.hasThumbnail}` : ""}`}
        title={isImage ? bookmark.imagePath : bookmark.url}
        onClick={onOpen}
      >
        {isImage && <img className={styles.bookmarkThumbnail} src={bookmark.url} alt="" />}
        <span className={styles.bookmarkTitle}>{bookmark.title}</span>
        {!isImage && (bookmark.status || bookmark.title !== bookmark.url) && (
          <span className={styles.bookmarkMeta}>
            {bookmark.status && <GitHubBadge item={bookmark.status} />}
            {bookmark.title !== bookmark.url && (
              <span className={styles.bookmarkUrl}>{bookmark.url}</span>
            )}
          </span>
        )}
      </button>
      {bookmark.renamable && (
        <IconButton label="Rename bookmark" size="sm" onClick={onStartRename}>
          <Pencil size={12} />
        </IconButton>
      )}
      <IconButton label="Remove bookmark" size="sm" onClick={onRemove}>
        <X size={12} />
      </IconButton>
    </div>
  );
}

// 右ペインのいちばん上に置く、topic に紐づくブックマークの欄。1 件以上あるときは
// 見出しのクリックでたためる。追加は + からダイアログを開いて行う (ターミナルの
// URL クリックでも登録できる)。クリックすると、リンクは既定ブラウザ、画像とファイルは
// コードパネルで開く。
export const BookmarksPane = memo(function BookmarksPane({
  onOpenPath,
  topicId,
}: BookmarksPaneProps) {
  const showErrorToast = useErrorToast();
  const bookmarksLive = useLive("bookmarks", topicId);
  const loadedBookmarks = bookmarksLive.failed ? noBookmarks : bookmarksLive.value;
  const bookmarks = loadedBookmarks ?? noBookmarks;
  const [expanded, setExpanded] = useState(true);
  const [adding, setAdding] = useState(false);
  const [editingUrl, setEditingUrl] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  // Escape で編集を閉じると、input が外れる際に blur も発火する。その blur で
  // 保存が走ってしまわないようにするための一時的なフラグ。
  const cancellingRef = useRef(false);
  const listRef = useRef<HTMLDivElement>(null);
  // 追加したものは末尾に入るので、一覧が届いたら末尾まで送って結果を見せる。
  const scrollToEndRef = useRef(false);

  useEffect(() => {
    if (!scrollToEndRef.current) {
      return;
    }
    scrollToEndRef.current = false;
    const list = listRef.current;
    if (list) {
      list.scrollTop = list.scrollHeight;
    }
  }, [bookmarks]);

  const handleAdded = useCallback(() => {
    setAdding(false);
    setExpanded(true);
    scrollToEndRef.current = true;
  }, []);

  const handleCloseAdd = useCallback(() => {
    setAdding(false);
  }, []);

  // 画像は保存した実体を、ファイルはそのパスをコードパネルで開く。リンクは既定ブラウザ。
  const openBookmark = (bookmark: Bookmark): void => {
    if (bookmark.kind === "image") {
      if (bookmark.imagePath) {
        onOpenPath(bookmark.imagePath);
      }
      return;
    }
    if (bookmark.kind === "file") {
      onOpenPath(bookmark.url);
      return;
    }
    void invoke("externalUrl:open", bookmark.url).then((result) => {
      if (!result.ok) {
        showErrorToast(
          "Failed to open bookmark.",
          `${bookmark.url}\n${result.error.detail ?? result.error.message}`,
        );
      }
    });
  };

  const submitEditing = (bookmark: Bookmark): void => {
    const title = editingTitle.trim();
    setEditingUrl(null);
    if (!title || title === bookmark.title) {
      return;
    }
    void invoke("bookmarks:rename", topicId, bookmark.url, title).then((result) => {
      if (!result.ok) {
        const formatted = formatBookmarkError(result.error);
        showErrorToast(formatted.message, formatted.detail);
      }
    });
  };

  const showList = expanded && bookmarks.length > 0;

  return (
    <section className={styles.bookmarksPane} aria-label="Bookmarks">
      <div className={`${styles.bookmarksHeader}${showList ? "" : ` ${styles.collapsed}`}`}>
        {bookmarks.length > 0 ? (
          <button
            type="button"
            className={styles.bookmarksToggle}
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
          >
            <h2 className={styles.bookmarksHeadingLabel}>Bookmarks</h2>
            <span className={styles.bookmarksCount} aria-label={`${bookmarks.length} bookmarks`}>
              {bookmarks.length}
            </span>
          </button>
        ) : (
          <div className={styles.bookmarksTitleGroup}>
            <h2 className={styles.bookmarksHeadingLabel}>Bookmarks</h2>
            {loadedBookmarks && (
              <span className={styles.bookmarksCount} aria-label="0 bookmarks">
                0
              </span>
            )}
          </div>
        )}
        <div className={styles.bookmarksHeaderActions}>
          <IconButton label="Add bookmark" size="sm" onClick={() => setAdding(true)}>
            <Plus size={13} strokeWidth={2} aria-hidden="true" />
          </IconButton>
          {bookmarks.length > 0 && (
            <button
              type="button"
              className={styles.bookmarksChevronButton}
              aria-hidden="true"
              tabIndex={-1}
              onClick={() => setExpanded((prev) => !prev)}
            >
              {expanded ? (
                <ChevronDown size={14} strokeWidth={2} />
              ) : (
                <ChevronRight size={14} strokeWidth={2} />
              )}
            </button>
          )}
        </div>
      </div>
      {showList && (
        <div ref={listRef} className={styles.bookmarksList} role="list" aria-label="Bookmarks">
          {bookmarks.map((bookmark) =>
            editingUrl === bookmark.url ? (
              <div
                className={`${styles.bookmarkRow} ${styles.bookmarkRowEditing}`}
                key={bookmark.url}
                role="listitem"
              >
                <TextInput
                  value={editingTitle}
                  onChange={setEditingTitle}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      submitEditing(bookmark);
                    } else if (event.key === "Escape") {
                      cancellingRef.current = true;
                      setEditingUrl(null);
                    }
                  }}
                  onBlur={() => {
                    if (cancellingRef.current) {
                      cancellingRef.current = false;
                      return;
                    }
                    submitEditing(bookmark);
                  }}
                  autoFocus
                />
              </div>
            ) : (
              <BookmarkRow
                key={bookmark.url}
                bookmark={bookmark}
                onOpen={() => openBookmark(bookmark)}
                onRemove={() => {
                  void invoke("bookmarks:remove", topicId, bookmark.url);
                }}
                onStartRename={() => {
                  cancellingRef.current = false;
                  setEditingUrl(bookmark.url);
                  setEditingTitle(bookmark.title);
                }}
              />
            ),
          )}
        </div>
      )}
      {adding && (
        <AddBookmarkModal topicId={topicId} onAdded={handleAdded} onClose={handleCloseAdd} />
      )}
    </section>
  );
});
