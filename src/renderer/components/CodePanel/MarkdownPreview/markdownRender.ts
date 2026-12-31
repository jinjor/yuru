import MarkdownIt from "markdown-it";
import type { Highlighter, ThemedToken } from "shiki";
import { tokenizeFence } from "../highlight";
import { extendMarkdownItWithFrontmatter } from "./markdownFrontmatter";

const md = new MarkdownIt({ html: false, linkify: true });
extendMarkdownItWithFrontmatter(md);

function highlightFence(highlighter: Highlighter) {
  return (code: string, lang: string): string => {
    const lines = tokenizeFence(highlighter, code, lang);
    if (lines === null) {
      return "";
    }
    return lines.map((tokens) => tokens.map(renderToken).join("")).join("\n");
  };
}

function renderToken(token: ThemedToken): string {
  const content = md.utils.escapeHtml(token.content);
  return token.color ? `<span style="color:${token.color}">${content}</span>` : content;
}

export function renderMarkdown(content: string, highlighter: Highlighter | null = null): string {
  if (highlighter === null) {
    return md.render(content);
  }
  const env = {};
  const options = { ...md.options, highlight: highlightFence(highlighter) };
  return md.renderer.render(md.parse(content, env), options, env);
}
