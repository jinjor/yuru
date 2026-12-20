import { useEffect, useRef, useState } from "react";
import type { Result, UnexpectedError } from "../../shared/result";
import type { TopicNameError } from "../../shared/workspace";
import { Button } from "../lib/Button";
import { Modal } from "../lib/Modal";
import { TextInput } from "../lib/TextInput";
import styles from "./topicModals.module.css";

interface TopicNameModalProps {
  title: string;
  initialName: string;
  submitLabel: string;
  onClose: () => void;
  // 成功したら呼び出し側がダイアログを閉じる。失敗はダイアログの中に出す。
  onSubmit: (name: string) => Promise<Result<unknown, TopicNameError | UnexpectedError>>;
}

function formatTopicNameError(error: TopicNameError | UnexpectedError): string {
  switch (error.kind) {
    case "empty-name":
      return "Topic name can't be empty.";
    case "topic-not-found":
      return "This topic no longer exists.";
    case "unexpected":
      return error.message;
  }
}

// topic の名前を入れるダイアログ。作成と名前の変更で使う。開いたときは今の名前を選択しておく。
export function TopicNameModal({
  title,
  initialName,
  submitLabel,
  onClose,
  onSubmit,
}: TopicNameModalProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(initialName);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const closedRef = useRef(false);
  const canSubmit = name.trim() !== "" && !submitting;

  useEffect(() => {
    inputRef.current?.select();
  }, []);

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
      const result = await onSubmit(name.trim());
      if (!closedRef.current && !result.ok) {
        setError(formatTopicNameError(result.error));
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal label={title} onClose={close} topOffset={120}>
      <div className={styles.topicDialog}>
        <div className={styles.topicDialogHeader}>{title}</div>
        <div className={styles.topicDialogInputRow}>
          <TextInput
            ref={inputRef}
            value={name}
            label="Topic name"
            placeholder="Topic name"
            disabled={submitting}
            onChange={(value) => {
              setName(value);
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
        {error && (
          <div className={styles.topicDialogError} role="alert">
            {error}
          </div>
        )}
        <div className={styles.topicDialogActions}>
          <Button onClick={close} disabled={submitting}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={!canSubmit}>
            {submitLabel}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
