import type { ReactNode } from "react";
import styles from "./Button.module.css";

// アプリ全体で使う、ラベル付きの操作ボタン。
// primary は実行、neutral は取り消しや補助操作、danger は破壊的な操作に使う。
type ButtonVariant = "primary" | "neutral" | "danger";

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary: styles.primary,
  neutral: styles.neutral,
  danger: styles.danger,
};

interface ButtonProps {
  children: ReactNode;
  // その場所だけの見た目 (余白など) を足すときに渡す。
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
