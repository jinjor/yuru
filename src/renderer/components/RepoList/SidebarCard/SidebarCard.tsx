import type { KeyboardEvent, MouseEvent, ReactNode } from "react";
import { ReorderItem } from "../../../lib/Reorder";
import styles from "./SidebarCard.module.css";

interface SidebarCardProps {
  name: string;
  selected: boolean;
  busy: boolean;
  menuOpen: boolean;
  reorderId: string;
  overflow: ReactNode;
  menu: ReactNode;
  onSelect: () => void;
  children: ReactNode;
}

export function SidebarCard({
  name,
  selected,
  busy,
  menuOpen,
  reorderId,
  overflow,
  menu,
  onSelect,
  children,
}: SidebarCardProps) {
  const select = (): void => {
    if (!busy) {
      onSelect();
    }
  };
  return (
    <ReorderItem id={reorderId} draggingClassName={styles.cardDragging}>
      <div
        className={[
          styles.sidebarCard,
          selected ? styles.selected : "",
          menuOpen ? styles.actionOpen : "",
          busy ? styles.busy : "",
        ].join(" ")}
        title={name}
        role="option"
        aria-label={name}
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
          <span className={styles.cardName}>{name}</span>
          {children}
        </div>
      </div>
    </ReorderItem>
  );
}
