import { useRef, useState } from "react";
import { X } from "lucide-react";
import { Button } from "../lib/Button";
import { IconButton } from "../lib/IconButton";
import { Modal } from "../lib/Modal";
import { TextInput } from "../lib/TextInput";
import { invoke } from "../lib/ipc";
import { formatBookmarkError } from "./bookmarkError";
import styles from "./BookmarksPane.module.css";

interface AddBookmarkModalProps {
  onAdded: () => void;
  onClose: () => void;
  topicId: string;
}

// ブックマーク追加ダイアログ。URL か絶対パスを入れるか、画像を貼り付けて追加する。
export function AddBookmarkModal({ onAdded, onClose, topicId }: AddBookmarkModalProps) {
  const [url, setUrl] = useState("");
  // 貼り付けた画像。Add (または Enter) で登録するまではここに留めておく。
  const [attachedImage, setAttachedImage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const closedRef = useRef(false);
  const canSubmit = !submitting && (attachedImage !== null || url.trim() !== "");

  const close = (): void => {
    closedRef.current = true;
    onClose();
  };

  const submit = async (): Promise<void> => {
    if (!canSubmit) {
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const result = attachedImage
        ? await invoke("bookmarks:addImage", topicId, attachedImage)
        : await invoke("bookmarks:add", topicId, url.trim());
      if (closedRef.current) {
        return;
      }
      if (!result.ok) {
        setError(formatBookmarkError(result.error).message);
        return;
      }
      onAdded();
    } finally {
      if (!closedRef.current) {
        setSubmitting(false);
      }
    }
  };

  const handlePaste = (event: React.ClipboardEvent<HTMLDivElement>): void => {
    const image = Array.from(event.clipboardData.items)
      .find((item) => item.type.startsWith("image/"))
      ?.getAsFile();
    if (!image) {
      return;
    }
    event.preventDefault();
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setAttachedImage(reader.result);
        setError(null);
      }
    };
    reader.readAsDataURL(image);
  };

  return (
    <Modal label="Add Bookmark" onClose={close} topOffset={120}>
      <div className={styles.bookmarkDialog}>
        <div className={styles.bookmarkDialogHeader}>Add Bookmark</div>
        <div className={styles.bookmarkDialogInputRow} onPaste={handlePaste}>
          <div
            className={`${styles.bookmarkDialogInputWrap}${attachedImage ? ` ${styles.attached}` : ""}`}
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
                    setError(null);
                  }}
                >
                  <X size={12} />
                </IconButton>
              </div>
            )}
            <TextInput
              className={styles.bookmarkComposeInput}
              value={url}
              label="Bookmark URL or path"
              placeholder="Add URL or /tmp/file.md"
              disabled={submitting}
              onChange={(value) => {
                setUrl(value);
                setError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  void submit();
                }
              }}
              autoFocus
            />
          </div>
        </div>
        {error && (
          <div className={styles.bookmarkDialogError} role="alert">
            {error}
          </div>
        )}
        <div className={styles.bookmarkDialogActions}>
          <Button onClick={close} disabled={submitting}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={!canSubmit}>
            Add
          </Button>
        </div>
      </div>
    </Modal>
  );
}
