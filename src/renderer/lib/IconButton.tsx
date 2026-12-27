import type { MouseEvent, ReactNode } from "react";
import styles from "./IconButton.module.css";

interface IconButtonProps {
  children: ReactNode;
  className?: string;
  disabled?: boolean;
  label: string;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  pressed?: boolean;
  size?: "sm" | "md";
  title?: string;
}

const SIZE_CLASSES: Record<"sm" | "md", string> = {
  sm: styles.sm,
  md: styles.md,
};

export function IconButton({
  children,
  className,
  disabled,
  label,
  onClick,
  pressed,
  size = "md",
  title,
}: IconButtonProps) {
  return (
    <button
      type="button"
      className={`${styles.iconButton} ${SIZE_CLASSES[size]}${pressed ? ` ${styles.pressed}` : ""}${className ? ` ${className}` : ""}`}
      disabled={disabled}
      onClick={onClick}
      aria-label={label}
      aria-pressed={pressed}
      title={title ?? label}
    >
      {children}
    </button>
  );
}
