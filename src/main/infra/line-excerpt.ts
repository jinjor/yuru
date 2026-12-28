const EXCERPT_MAX_CHARS = 160;
const EXCERPT_PREFIX = "...";
const EXCERPT_SUFFIX = "...";

// 行の中の範囲。UTF-16 の文字位置で、end は含まない。
interface LineRange {
  start: number;
  end: number;
}

interface LineExcerpt {
  line: string;
  ranges: LineRange[];
}

// 一覧に 1 行で出せるよう、行を最初の範囲の周辺だけに切り詰める。範囲も切り詰めた後の位置にする。
// contextBefore は、最初の範囲の前に残す文字数。
export function excerptLine(
  line: string,
  ranges: readonly LineRange[],
  contextBefore: number,
): LineExcerpt {
  if (ranges.length === 0) {
    return {
      line: line.trimStart().slice(0, EXCERPT_MAX_CHARS),
      ranges: [],
    };
  }

  const firstRange = ranges[0];
  const sliceStart = Math.max(0, firstRange.start - contextBefore);
  const sliceEnd = Math.min(line.length, Math.max(sliceStart + EXCERPT_MAX_CHARS, firstRange.end));
  const prefix = sliceStart > 0 ? EXCERPT_PREFIX : "";
  const suffix = sliceEnd < line.length ? EXCERPT_SUFFIX : "";
  const excerptText = line.slice(sliceStart, sliceEnd);
  const rawTrimOffset = excerptText.length - excerptText.trimStart().length;
  const trimOffset = Math.min(rawTrimOffset, firstRange.start - sliceStart);
  const excerpt = `${prefix}${excerptText.slice(trimOffset)}${suffix}`;
  const excerptOffset = sliceStart + trimOffset - prefix.length;

  return {
    line: excerpt,
    ranges: ranges
      .filter((range) => range.end > sliceStart && range.start < sliceEnd)
      .map((range) => ({
        start: Math.max(prefix.length, range.start - excerptOffset),
        end: Math.min(excerpt.length - suffix.length, range.end - excerptOffset),
      })),
  };
}
