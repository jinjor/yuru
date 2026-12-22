import type { MouseEvent, ReactNode } from "react";
import styles from "./IconButton.module.css";

interface IconButtonProps {
  children: ReactNode;
  // 追加の見た目 (絶対配置やホバーでの出現など) を持たせるときだけ渡す。
  className?: string;
  disabled?: boolean;
  // アイコンしか出ないので、読み上げ用の名前として必ず渡す。
  label: string;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  // トグルボタンとして使うときだけ渡す。渡すと aria-pressed と選択中の見た目が付く。
  pressed?: boolean;
  size?: "sm" | "md";
  // tooltip に label と別の文言 (ショートカットの併記など) を出したいときだけ渡す。
  title?: string;
}

// アプリ全体で使う、アイコンだけのボタン。閉じる・破棄・メニュー・送り・トグルなどに使う。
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
