import type { ReactNode, Ref } from "react";
import styles from "./PanelHeader.module.css";

interface PanelHeaderProps {
  children: ReactNode;
  className?: string;
  ref?: Ref<HTMLDivElement>;
}

export function PanelHeader({ children, className, ref }: PanelHeaderProps) {
  return (
    <div
      ref={ref}
      className={className ? `${styles.panelHeader} ${className}` : styles.panelHeader}
    >
      {children}
    </div>
  );
}
