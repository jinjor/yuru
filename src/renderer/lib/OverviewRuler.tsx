import type { CSSProperties } from "react";
import styles from "./OverviewRuler.module.css";

export interface OverviewRulerMark {
  kind: "added" | "deleted";
  start: number;
  count: number;
}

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
          style={getMarkStyle(mark, totalLines)}
        />
      ))}
    </div>
  );
}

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
          Object.assign(markElement.style, getMarkStyle(mark, totalLines));
          return markElement;
        }),
      );
    },
  };
}

function getMarkStyle(mark: OverviewRulerMark, totalLines: number): CSSProperties {
  return {
    top: `${(mark.start / totalLines) * 100}%`,
    height: `${(mark.count / totalLines) * 100}%`,
  };
}
