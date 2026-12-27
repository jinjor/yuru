import type { ReactNode } from "react";
import styles from "./Tab.module.css";

interface TabProps {
  children: ReactNode;
  className?: string;
  compact?: boolean;
  label?: string;
  onSelect: () => void;
  selected: boolean;
  trailing?: ReactNode;
}

export function Tab({
  children,
  className,
  compact = false,
  label,
  onSelect,
  selected,
  trailing,
}: TabProps) {
  return (
    <div
      className={[
        styles.tab,
        selected ? styles.selected : "",
        compact ? styles.compact : "",
        className ?? "",
      ]
        .filter((name) => name !== "")
        .join(" ")}
    >
      <button
        type="button"
        className={styles.tabSelect}
        role="tab"
        aria-selected={selected}
        aria-label={label}
        title={label}
        onClick={onSelect}
      >
        {children}
      </button>
      {trailing}
    </div>
  );
}
