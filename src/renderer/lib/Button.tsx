import type { ReactNode } from "react";
import styles from "./Button.module.css";

type ButtonVariant = "primary" | "neutral" | "danger";

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary: styles.primary,
  neutral: styles.neutral,
  danger: styles.danger,
};

interface ButtonProps {
  children: ReactNode;
  className?: string;
  disabled?: boolean;
  onClick: () => void;
  title?: string;
  variant?: ButtonVariant;
}

export function Button({
  children,
  className,
  disabled,
  onClick,
  title,
  variant = "neutral",
}: ButtonProps) {
  return (
    <button
      type="button"
      className={[styles.button, VARIANT_CLASSES[variant], className ?? ""]
        .filter((name) => name !== "")
        .join(" ")}
      disabled={disabled}
      onClick={onClick}
      title={title}
    >
      {children}
    </button>
  );
}
