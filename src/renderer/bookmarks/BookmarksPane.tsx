import { useEffect, useRef, useState } from "react";
import { Pencil, X } from "lucide-react";
import { type ShowErrorToast, useErrorToast } from "../lib/ErrorToast";
import type { Bookmark, BookmarkError } from "../../shared/bookmarks";
import type { UnexpectedError } from "../../shared/result";
import type { PreviewSelection } from "../preview/previewSelection";
import { EmptyState } from "../lib/EmptyState";
import { GitHubBadge } from "../github/GitHubBadge";
import { IconButton } from "../lib/IconButton";
import { TextInput } from "../lib/TextInput";
import { invoke } from "../lib/ipc";
import styles from "./BookmarksPane.module.css";

interface BookmarksPaneProps {
  // 一覧はタブのカウントにも要るので、取得と購読は ExplorerPanel が持つ。
  bookmarks: readonly Bookmark[];
  onPreviewSelectionChange: (selection: PreviewSelection | null) => void;
  worktreeId: string;
}

interface BookmarkRowProps {
  bookmark: Bookmark;
  onOpen: () => void;
  onRemove: () => void;
  onStartRename: () => void;
}

function notifyBookmarkError(
  showErrorToast: ShowErrorToast,
  error: BookmarkError | UnexpectedError,
): void {
  switch (error.kind) {
    case "invalid-url":
      showErrorToast("Only http/https/chrome URLs can be bookmarked.", error.url);
      return;
    case "unsupported-image":
      showErrorToast(`Only ${error.supportedFormats.join(", ")} images can be bookmarked.`);
      return;
    case "empty-title":
      showErrorToast("Bookmark title can't be empty.");
      return;
    case "github-title-managed":
      showErrorToast("GitHub bookmarks follow the GitHub title and can't be renamed.", error.url);
      return;
    case "worktree-unavailable":
      showErrorToast("Selected worktree is no longer available.");
      return;
    case "unexpected":
      showErrorToast(error.message, error.detail);
      return;
  }
}

// 一覧の 1 行。画像はサムネイルとタイトルを横に並べ、リンクはタイトルの下に
// ステータスバッジと URL のメタ行を出す。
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

// worktree に紐づくブックマークの一覧と、その下の入力欄。入力欄には URL を入れるか、
// 画像を貼り付けて Enter で登録する。ターミナルの URL クリックでも登録できる。
// クリックすると、リンクは既定ブラウザ、画像はプレビューで開く。
export function BookmarksPane({
  bookmarks,
  onPreviewSelectionChange,
  worktreeId,
}: BookmarksPaneProps) {
  const showErrorToast = useErrorToast();
  const [editingUrl, setEditingUrl] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const [composeUrl, setComposeUrl] = useState("");
  // 貼り付けた画像。Enter で登録するまではここに留めておく。
  const [attachedImage, setAttachedImage] = useState<string | null>(null);
  // Escape で編集を閉じると、input が外れる際に blur も発火する。その blur で
  // 保存が走ってしまわないようにするための一時的なフラグ。
  const cancellingRef = useRef(false);
  const listRef = useRef<HTMLDivElement>(null);
  // 追加したものは末尾に入るので、一覧が届いたら末尾まで送って結果を見せる。
  const scrollToEndRef = useRef(false);

  const [previousWorktreeId, setPreviousWorktreeId] = useState(worktreeId);
  if (previousWorktreeId !== worktreeId) {
    setPreviousWorktreeId(worktreeId);
    setEditingUrl(null);
    setComposeUrl("");
    setAttachedImage(null);
  }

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

  // 画像は保存した実体をプレビューで開く。リンクは既定ブラウザ。
  const openBookmark = (bookmark: Bookmark): void => {
    if (bookmark.kind === "image") {
      if (bookmark.imagePath) {
        onPreviewSelectionChange({ path: bookmark.imagePath });
      }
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
    void invoke("bookmarks:rename", worktreeId, bookmark.url, title).then((result) => {
      if (!result.ok) {
        notifyBookmarkError(showErrorToast, result.error);
      }
    });
  };

  // 入力は成功したときだけ空にする。失敗しても入れ直さずに直せるようにしておく。
  const submitCompose = (): void => {
    if (attachedImage) {
      void invoke("bookmarks:addImage", worktreeId, attachedImage).then((result) => {
        if (!result.ok) {
          notifyBookmarkError(showErrorToast, result.error);
          return;
        }
        setAttachedImage(null);
        scrollToEndRef.current = true;
      });
      return;
    }
    const url = composeUrl.trim();
    if (!url) {
      return;
    }
    void invoke("bookmarks:add", worktreeId, url).then((result) => {
      if (!result.ok) {
        notifyBookmarkError(showErrorToast, result.error);
        return;
      }
      setComposeUrl("");
      scrollToEndRef.current = true;
    });
  };

  const handleComposePaste = (event: React.ClipboardEvent<HTMLDivElement>): void => {
    const image = Array.from(event.clipboardData.items)
      .find((item) => item.type.startsWith("image/"))
      ?.getAsFile();
    if (!image) {
      // 画像以外の貼り付けは、そのまま入力欄のテキストとして入る。
      return;
    }
    event.preventDefault();
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setAttachedImage(reader.result);
      }
    };
    reader.readAsDataURL(image);
  };

  return (
    <div className={styles.bookmarksPane}>
      <div ref={listRef} className={styles.bookmarksList} role="list" aria-label="Bookmarks">
        {bookmarks.length === 0 ? (
          <EmptyState>No bookmarks</EmptyState>
        ) : (
          bookmarks.map((bookmark) =>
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
                  void invoke("bookmarks:remove", worktreeId, bookmark.url);
                }}
                onStartRename={() => {
                  cancellingRef.current = false;
                  setEditingUrl(bookmark.url);
                  setEditingTitle(bookmark.title);
                }}
              />
            ),
          )
        )}
      </div>
      <div
        className={`${styles.bookmarkCompose}${attachedImage ? ` ${styles.attached}` : ""}`}
        onPaste={handleComposePaste}
      >
        {attachedImage && (
          <div className={styles.bookmarkComposeAttachment}>
            <img className={styles.bookmarkComposeThumbnail} src={attachedImage} alt="" />
            <span className={styles.bookmarkComposeLabel}>Pasted image</span>
            <IconButton
              label="Discard image"
              size="sm"
              onClick={() => {
                setAttachedImage(null);
              }}
            >
              <X size={12} />
            </IconButton>
          </div>
        )}
        <TextInput
          className={styles.bookmarkComposeInput}
          value={composeUrl}
          onChange={setComposeUrl}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              submitCompose();
            } else if (event.key === "Escape") {
              setAttachedImage(null);
              setComposeUrl("");
            }
          }}
          placeholder="Paste a URL or image"
        />
      </div>
    </div>
  );
}
