import type { ReactNode } from "react";
import styles from "./Tab.module.css";

interface TabProps {
  children: ReactNode;
  // その場所だけの見た目 (幅の制限など) を足すときに渡す。
  className?: string;
  // 並ぶ数が多い列で、ピルの内側の余白を詰める。
  compact?: boolean;
  // 中身がアイコンだけのとき、または表示が省略されうるときに、
  // 読み上げ用の名前と tooltip として渡す。
  label?: string;
  onSelect: () => void;
  selected: boolean;
  // タブの右端に置く副操作。閉じるボタンなど。
  trailing?: ReactNode;
}

// アプリ全体で使う、横並びの中から 1 つを選ぶ切り替え。中身は呼び出し側が決める。
// 並べる側は、タブ列の要素に role="tablist" を付ける。
// 見た目は外側の div が持ち、選ぶ操作は中の button が持つ。こうすると副操作の
// ボタンを button の入れ子にせず並べられる。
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
