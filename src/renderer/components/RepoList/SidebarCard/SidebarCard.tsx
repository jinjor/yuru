import type { KeyboardEvent, MouseEvent, ReactNode } from "react";
import { ReorderItem } from "../../../lib/Reorder";
import styles from "./SidebarCard.module.css";

interface SidebarCardProps {
  label: string;
  title: string;
  selected: boolean;
  busy?: boolean;
  menuOpen?: boolean;
  reorderId?: string;
  name: ReactNode;
  nameTitle?: string;
  headingAside?: ReactNode;
  hasOverflow?: boolean;
  overflow?: ReactNode;
  menu?: ReactNode;
  hint?: ReactNode;
  onSelect: () => void;
  children?: ReactNode;
}

export function SidebarCard({
  label,
  title,
  selected,
  busy = false,
  menuOpen = false,
  reorderId,
  name,
  nameTitle,
  headingAside,
  hasOverflow = false,
  overflow,
  menu,
  hint,
  onSelect,
  children,
}: SidebarCardProps) {
  const select = (): void => {
    if (!busy) {
      onSelect();
    }
  };
  const card = (
    <div
      className={[
        styles.sidebarCard,
        selected ? styles.selected : "",
        menuOpen ? styles.actionOpen : "",
        busy ? styles.busy : "",
      ].join(" ")}
      title={title}
      role="option"
      aria-label={label}
      aria-selected={selected}
      aria-disabled={busy}
      tabIndex={busy ? -1 : 0}
      onClick={(event: MouseEvent<HTMLDivElement>) => {
        event.stopPropagation();
        select();
      }}
      onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
        if (event.key !== "Enter" && event.key !== " ") {
          return;
        }
        event.preventDefault();
        select();
      }}
    >
      {overflow && <div className={styles.cardOverflow}>{overflow}</div>}
      {menu}
      <div className={styles.cardSummary}>
        <span className={`${styles.cardHeading} ${hasOverflow ? styles.hasOverflow : ""}`}>
          <span className={styles.cardName} title={nameTitle}>
            {name}
          </span>
          {headingAside}
        </span>
        {children}
        {hint !== undefined && <span className={styles.cardHint}>{hint}</span>}
      </div>
    </div>
  );

  if (reorderId !== undefined) {
    return (
      <ReorderItem id={reorderId} draggingClassName={styles.cardDragging}>
        {card}
      </ReorderItem>
    );
  }
  return card;
}
