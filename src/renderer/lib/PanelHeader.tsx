import type { ReactNode, Ref } from "react";
import "./PanelHeader.css";

interface PanelHeaderProps {
  children: ReactNode;
  className?: string;
  ref?: Ref<HTMLDivElement>;
}

export function PanelHeader({ children, className, ref }: PanelHeaderProps) {
  return (
    <div ref={ref} className={className ? `panel-header ${className}` : "panel-header"}>
      {children}
    </div>
  );
}
