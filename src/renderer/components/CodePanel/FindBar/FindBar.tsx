import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { CaseSensitive, ChevronDown, ChevronUp, X } from "lucide-react";
import { IconButton } from "../../../lib/IconButton";
import styles from "./FindBar.module.css";

export interface FindState {
  query: string;
  caseSensitive: boolean;
  activeIndex: number;
}

interface FindBarProps {
  value: FindState | null;
  matchCount: number;
  onChange: (next: FindState | null) => void;
}

export function FindBar({ value, matchCount, onChange }: FindBarProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const lastQueryRef = useRef("");
  const lastCaseSensitiveRef = useRef(false);
  const [focusRequest, setFocusRequest] = useState(0);
  const isOpen = value !== null;

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      const isFindShortcut =
        (event.metaKey || event.ctrlKey) &&
        !event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === "f";
      if (!isFindShortcut) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (!isOpen) {
        onChange({
          query: lastQueryRef.current,
          caseSensitive: lastCaseSensitiveRef.current,
          activeIndex: 0,
        });
      }
      setFocusRequest((prev) => prev + 1);
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [isOpen, onChange]);

  useEffect(() => {
    if (focusRequest === 0) {
      return;
    }
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusRequest]);

  if (value === null) {
    return null;
  }

  const activeIndex = Math.min(value.activeIndex, Math.max(matchCount - 1, 0));

  const goToMatch = (delta: number): void => {
    if (matchCount === 0) {
      return;
    }
    onChange({
      query: value.query,
      caseSensitive: value.caseSensitive,
      activeIndex: (activeIndex + delta + matchCount) % matchCount,
    });
  };

  const toggleCaseSensitive = (): void => {
    const nextCaseSensitive = !value.caseSensitive;
    lastCaseSensitiveRef.current = nextCaseSensitive;
    onChange({
      query: value.query,
      caseSensitive: nextCaseSensitive,
      activeIndex: 0,
    });
    inputRef.current?.focus();
  };

  const handleFindKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) {
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      goToMatch(event.shiftKey ? -1 : 1);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      onChange(null);
    }
  };

  return (
    <div className={styles.findBar}>
      <input
        ref={inputRef}
        autoFocus
        className={styles.findInput}
        onChange={(event) => {
          lastQueryRef.current = event.target.value;
          onChange({
            query: event.target.value,
            caseSensitive: value.caseSensitive,
            activeIndex: 0,
          });
        }}
        onKeyDown={handleFindKeyDown}
        placeholder="Find"
        value={value.query}
      />
      <IconButton
        size="sm"
        pressed={value.caseSensitive}
        onClick={toggleCaseSensitive}
        label="Match case"
      >
        <CaseSensitive size={14} />
      </IconButton>
      <span className={styles.findCount} role="status" aria-label="Find status">
        {value.query.length === 0 ? "" : `${matchCount === 0 ? 0 : activeIndex + 1}/${matchCount}`}
      </span>
      <IconButton
        size="sm"
        onClick={() => goToMatch(-1)}
        disabled={matchCount === 0}
        label="Previous match"
        title="Previous match (Shift+Enter)"
      >
        <ChevronUp size={14} strokeWidth={2.4} />
      </IconButton>
      <IconButton
        size="sm"
        onClick={() => goToMatch(1)}
        disabled={matchCount === 0}
        label="Next match"
        title="Next match (Enter)"
      >
        <ChevronDown size={14} strokeWidth={2.4} />
      </IconButton>
      <IconButton
        size="sm"
        onClick={() => onChange(null)}
        label="Close find"
        title="Close find (Escape)"
      >
        <X size={14} strokeWidth={2.4} />
      </IconButton>
    </div>
  );
}
