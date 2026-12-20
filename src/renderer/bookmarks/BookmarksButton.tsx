import { Bookmark as BookmarkIcon } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import type { Bookmark } from "../../shared/bookmarks";
import { Popover, type PopoverAnchor } from "../lib/Popover";
import { useLive } from "../lib/useLive";
import { BookmarksPane } from "./BookmarksPane";
import styles from "./BookmarksButton.module.css";

const noBookmarks: Bookmark[] = [];

interface BookmarksButtonProps {
  topicId: string;
  topicName: string;
  // 画像とファイルのブックマークを開く。path は絶対パス。
  onOpenPath: (path: string) => void;
}

// ターミナルの欄の右端に置く、topic の Bookmarks の浮き窓を開くボタン。件数をバッジで出す。
export function BookmarksButton({ topicId, topicName, onOpenPath }: BookmarksButtonProps) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<PopoverAnchor | null>(null);
  const bookmarksLive = useLive("bookmarks", topicId);
  const bookmarks = bookmarksLive.failed ? noBookmarks : (bookmarksLive.value ?? noBookmarks);
  const close = useCallback(() => setAnchor(null), []);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={`${styles.bookmarksButton}${anchor ? ` ${styles.open}` : ""}`}
        aria-expanded={anchor !== null}
        aria-label="Bookmarks"
        title="Bookmarks"
        onClick={(event) => {
          if (anchor) {
            setAnchor(null);
            return;
          }
          const rect = event.currentTarget.getBoundingClientRect();
          setAnchor({ x: rect.right, y: rect.bottom + 4, align: "end" });
        }}
      >
        <BookmarkIcon size={13} strokeWidth={2} aria-hidden="true" />
        Bookmarks
        {bookmarks.length > 0 && (
          <span className={styles.bookmarksCount} aria-label={`${bookmarks.length} bookmarks`}>
            {bookmarks.length}
          </span>
        )}
      </button>
      {anchor && (
        <Popover
          anchor={anchor}
          heading={`Bookmarks · ${topicName}`}
          ignoreOutsideRef={buttonRef}
          onClose={close}
          width={360}
        >
          <BookmarksPane
            bookmarks={bookmarks}
            topicId={topicId}
            onOpenPath={(path) => {
              setAnchor(null);
              onOpenPath(path);
            }}
          />
        </Popover>
      )}
    </>
  );
}
