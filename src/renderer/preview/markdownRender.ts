import MarkdownIt from "markdown-it";
import type { Highlighter, ThemedToken } from "shiki";
import { tokenizeFence } from "./highlight";
import { extendMarkdownItWithFrontmatter } from "./markdownFrontmatter";

// html: false で生 HTML を埋め込ませない (エスケープする)。出力タグは markdown-it が生成する
// 安全なものだけになるので、renderer に innerHTML で流し込んでよい。
const md = new MarkdownIt({ html: false, linkify: true });
extendMarkdownItWithFrontmatter(md);

// コードフェンスの中身を色付きの HTML にする markdown-it の highlight オプション。
// 空文字を返すと markdown-it が既定のエスケープだけの出力に戻す。
function highlightFence(highlighter: Highlighter) {
  return (code: string, lang: string): string => {
    const lines = tokenizeFence(highlighter, code, lang);
    if (lines === null) {
      return "";
    }
    // shiki は行ごとのトークン列を返すので、改行を挟み直して元のテキストに戻す。
    return lines.map((tokens) => tokens.map(tokenToHtml).join("")).join("\n");
  };
}

function tokenToHtml(token: ThemedToken): string {
  const content = md.utils.escapeHtml(token.content);
  return token.color ? `<span style="color:${token.color}">${content}</span>` : content;
}

// Markdown を HTML にする。highlighter を渡すとコードフェンスに色が付く (読み込みが終わるまでは null)。
export function renderMarkdown(content: string, highlighter: Highlighter | null = null): string {
  if (highlighter === null) {
    return md.render(content);
  }
  const env = {};
  const options = { ...md.options, highlight: highlightFence(highlighter) };
  return md.renderer.render(md.parse(content, env), options, env);
}
