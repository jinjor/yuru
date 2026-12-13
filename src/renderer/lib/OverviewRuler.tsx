import type { CSSProperties } from "react";
import styles from "./OverviewRuler.module.css";

// 帯に置く 1 本の印。start は 0 始まりの行の位置、count はその行数。
export interface OverviewRulerMark {
  kind: "added" | "deleted";
  start: number;
  count: number;
}

// スクロールバーの上に、変更のある位置を重ねて見せる帯。置く側は、position を持つ要素の中に置く。
// 印の種類は data-kind で表す。
export function OverviewRuler({
  marks,
  totalLines,
}: {
  marks: readonly OverviewRulerMark[];
  totalLines: number;
}) {
  return (
    <div className={styles.overviewRuler} aria-hidden="true">
      {marks.map((mark, index) => (
        <span
          key={index}
          className={styles.overviewRulerMark}
          data-kind={mark.kind}
          style={markStyle(mark, totalLines)}
        />
      ))}
    </div>
  );
}

// CodeMirror のように React の外で DOM を組む側のための、OverviewRuler と同じ帯。
export function createOverviewRulerElement(): {
  element: HTMLElement;
  render: (marks: readonly OverviewRulerMark[], totalLines: number) => void;
} {
  const element = document.createElement("div");
  element.className = styles.overviewRuler;
  element.setAttribute("aria-hidden", "true");
  return {
    element,
    render(marks, totalLines) {
      element.replaceChildren(
        ...marks.map((mark) => {
          const markElement = document.createElement("span");
          markElement.className = styles.overviewRulerMark;
          markElement.dataset.kind = mark.kind;
          Object.assign(markElement.style, markStyle(mark, totalLines));
          return markElement;
        }),
      );
    },
  };
}

function markStyle(mark: OverviewRulerMark, totalLines: number): CSSProperties {
  return {
    top: `${(mark.start / totalLines) * 100}%`,
    height: `${(mark.count / totalLines) * 100}%`,
  };
}
