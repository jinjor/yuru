import type { ExtraTerminalLink } from "../terminal-runtimes/TerminalHost";

const gitHubIssueOrPrReferencePattern =
  /(^|[^\w./-])((?:[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)?#([1-9]\d*))(?![A-Za-z0-9_])/g;

export function findGitHubIssueOrPrLinks(
  lineText: string,
  currentGitHubRepoSlug: string | null,
): ExtraTerminalLink[] {
  const links: ExtraTerminalLink[] = [];
  let match: RegExpExecArray | null;

  gitHubIssueOrPrReferencePattern.lastIndex = 0;
  while ((match = gitHubIssueOrPrReferencePattern.exec(lineText)) !== null) {
    const text = match[2];
    const startIndex = match.index + match[1].length;
    const hashIndex = text.lastIndexOf("#");
    const repoSlug = hashIndex === 0 ? currentGitHubRepoSlug : text.slice(0, hashIndex);
    if (!repoSlug) {
      continue;
    }
    const issueOrPrNumber = text.slice(hashIndex + 1);
    links.push({
      text,
      startIndex,
      // Issue の番号であっても GitHub が /issues/NNNN へリダイレクトしてくれる。
      url: `https://github.com/${repoSlug}/pull/${issueOrPrNumber}`,
    });
  }
  return links;
}
