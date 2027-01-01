export const DEFAULT_EXEC_COUNT_TOLERANCE = {
  totalRelativeMargin: 0.03,
  totalMinMargin: 15,
  commandRelativeMargin: 0.05,
  commandMinMargin: 5,
};

export const DEFAULT_RENDER_COUNT_TOLERANCE = {
  commitsRelativeMargin: 0.08,
  commitsMinMargin: 15,
  rendersRelativeMargin: 0.08,
  rendersMinMargin: 120,
};

export function allowedMax(baseline, relativeMargin, minMargin) {
  return baseline + Math.max(minMargin, Math.ceil(baseline * relativeMargin));
}
