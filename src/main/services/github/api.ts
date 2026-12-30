import os from "os";
import type { GitHubItem, GitHubPullRequest, PullRequestSummary } from "../../../shared/github.js";
import { exec, execAllowingFailure } from "../../infra/exec.js";

export type GitHubTarget =
  | { kind: "branch"; repoSlug: string; branch: string }
  | { kind: "number"; repoSlug: string; number: number };

export interface FetchedGitHubItem {
  status: GitHubItem;
  title: string;
  headRefOid: string | null;
}

class GitHubApiError extends Error {
  constructor(message: string, detail: string) {
    super(message, { cause: detail });
    this.name = "GitHubApiError";
  }
}

interface FetchedGitHubItems {
  items: ReadonlyMap<string, FetchedGitHubItem | null>;
  partialGitHubApiError: GitHubApiError | null;
}

interface TimedValue<T> {
  expiresAt: number;
  value: T;
}

const GH_STATUS_TTL_MS = 5 * 60_000;

let ghAvailableCache: TimedValue<boolean> | null = null;
let ghAuthenticatedCache: TimedValue<boolean> | null = null;
const repoSlugCache = new Map<string, string | null>();

function getCachedValue<T>(entry: TimedValue<T> | null): T | null {
  if (!entry || entry.expiresAt <= Date.now()) {
    return null;
  }
  return entry.value;
}

async function hasGhAvailable(): Promise<boolean> {
  const cached = getCachedValue(ghAvailableCache);
  if (cached !== null) {
    return cached;
  }

  let value = false;
  try {
    await exec("gh", ["--version"], os.homedir());
    value = true;
  } catch {
    value = false;
  }

  ghAvailableCache = {
    value,
    expiresAt: Date.now() + GH_STATUS_TTL_MS,
  };
  return value;
}

async function hasGhAuthenticated(): Promise<boolean> {
  const cached = getCachedValue(ghAuthenticatedCache);
  if (cached !== null) {
    return cached;
  }

  if (!(await hasGhAvailable())) {
    ghAuthenticatedCache = {
      value: false,
      expiresAt: Date.now() + GH_STATUS_TTL_MS,
    };
    return false;
  }

  let value = false;
  try {
    await exec("gh", ["auth", "status"], os.homedir());
    value = true;
  } catch {
    value = false;
  }

  ghAuthenticatedCache = {
    value,
    expiresAt: Date.now() + GH_STATUS_TTL_MS,
  };
  return value;
}

function parseGitHubRepoSlug(remoteUrl: string): string | null {
  const trimmed = remoteUrl.trim();
  const patterns = [
    /^git@github\.com:([^/]+\/[^/]+?)(?:\.git)?$/,
    /^https:\/\/github\.com\/([^/]+\/[^/]+?)(?:\.git)?$/,
    /^ssh:\/\/git@github\.com\/([^/]+\/[^/]+?)(?:\.git)?$/,
  ];

  for (const pattern of patterns) {
    const match = trimmed.match(pattern);
    if (match?.[1]) {
      return match[1];
    }
  }

  return null;
}

export async function getGitHubRepoSlug(repoPath: string): Promise<string | null> {
  if (repoSlugCache.has(repoPath)) {
    return repoSlugCache.get(repoPath) ?? null;
  }

  let slug: string | null = null;
  try {
    const remoteUrl = await exec("git", ["remote", "get-url", "origin"], repoPath);
    slug = parseGitHubRepoSlug(remoteUrl);
  } catch {
    slug = null;
  }

  repoSlugCache.set(repoPath, slug);
  return slug;
}

export function parseGitHubItemUrl(url: string): GitHubTarget | null {
  const parsed = URL.parse(url);
  if (parsed?.hostname !== "github.com") {
    return null;
  }
  const match = parsed.pathname.match(/^\/([^/]+\/[^/]+)\/(?:issues|pull)\/(\d+)\/?$/);
  return match ? { kind: "number", repoSlug: match[1], number: Number(match[2]) } : null;
}

export function buildGitHubTargetKey(target: GitHubTarget): string {
  const repoSlug = target.repoSlug.toLowerCase();
  return target.kind === "branch" ? `${repoSlug}@${target.branch}` : `${repoSlug}#${target.number}`;
}

const ISSUE_FIELDS = "__typename number state title url";
const PULL_REQUEST_FIELDS = "__typename number state isDraft reviewDecision title url headRefOid";

function buildTargetAlias(alias: string, target: GitHubTarget): string {
  if (target.kind === "branch") {
    return (
      `${alias}: pullRequests(headRefName: ${JSON.stringify(target.branch)}, first: 1, ` +
      `orderBy: {field: CREATED_AT, direction: DESC}) ` +
      `{ nodes { ${PULL_REQUEST_FIELDS} } }`
    );
  }
  return (
    `${alias}: issueOrPullRequest(number: ${target.number}) ` +
    `{ ... on Issue { ${ISSUE_FIELDS} } ... on PullRequest { ${PULL_REQUEST_FIELDS} } }`
  );
}

function buildGitHubItemsQuery(
  targetsByRepoSlug: ReadonlyMap<string, readonly GitHubTarget[]>,
): string {
  const repositories = [...targetsByRepoSlug].map(([repoSlug, targets], repoIndex) => {
    const [owner, name] = repoSlug.split("/");
    const aliases = targets.map((target, index) => buildTargetAlias(`t${index}`, target));
    return (
      `r${repoIndex}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) ` +
      `{ ${aliases.join(" ")} }`
    );
  });
  return `query { ${repositories.join(" ")} }`;
}

function parseFetchedGitHubItem(node: unknown): FetchedGitHubItem | null {
  if (typeof node !== "object" || node === null) {
    return null;
  }
  const item = node as {
    __typename?: unknown;
    number?: unknown;
    state?: unknown;
    isDraft?: unknown;
    reviewDecision?: unknown;
    title?: unknown;
    url?: unknown;
    headRefOid?: unknown;
  };
  if (
    typeof item.number !== "number" ||
    typeof item.title !== "string" ||
    typeof item.url !== "string"
  ) {
    return null;
  }

  if (item.__typename === "Issue") {
    if (item.state !== "OPEN" && item.state !== "CLOSED") {
      return null;
    }
    return {
      status: {
        kind: "issue",
        number: item.number,
        state: item.state === "OPEN" ? "open" : "closed",
        url: item.url,
      },
      title: item.title,
      headRefOid: null,
    };
  }

  if (item.__typename !== "PullRequest" || typeof item.headRefOid !== "string") {
    return null;
  }
  let state: GitHubPullRequest["state"];
  if (item.state === "MERGED") {
    state = "merged";
  } else if (item.state === "CLOSED") {
    state = "closed";
  } else if (item.state === "OPEN") {
    state = item.isDraft === true ? "draft" : "open";
  } else {
    return null;
  }

  return {
    status: {
      kind: "pr",
      number: item.number,
      state,
      isApproved: item.reviewDecision === "APPROVED",
      url: item.url,
    },
    title: item.title,
    headRefOid: item.headRefOid,
  };
}

function parseGitHubItemsResponse(
  raw: string,
  targetsByRepoSlug: ReadonlyMap<string, readonly GitHubTarget[]>,
): Map<string, FetchedGitHubItem | null> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  const data = (parsed as { data?: unknown })?.data;
  if (typeof data !== "object" || data === null) {
    return null;
  }

  const result = new Map<string, FetchedGitHubItem | null>();
  for (const [repoIndex, targets] of [...targetsByRepoSlug.values()].entries()) {
    const repository = (data as Record<string, unknown>)[`r${repoIndex}`];
    if (typeof repository !== "object" || repository === null) {
      continue;
    }
    for (const [index, target] of targets.entries()) {
      const alias = (repository as Record<string, unknown>)[`t${index}`];
      const node =
        target.kind === "branch"
          ? ((alias as { nodes?: unknown })?.nodes as unknown[] | undefined)?.[0]
          : alias;
      result.set(buildGitHubTargetKey(target), parseFetchedGitHubItem(node ?? null));
    }
  }
  return result;
}

export async function fetchGitHubItems(
  targetsByRepoSlug: ReadonlyMap<string, readonly GitHubTarget[]>,
): Promise<FetchedGitHubItems | null> {
  if (targetsByRepoSlug.size === 0 || !(await hasGhAuthenticated())) {
    return null;
  }

  const { stdout, error } = await execAllowingFailure(
    "gh",
    ["api", "graphql", "-f", `query=${buildGitHubItemsQuery(targetsByRepoSlug)}`],
    os.homedir(),
  );

  const items = parseGitHubItemsResponse(stdout, targetsByRepoSlug);
  if (!items) {
    throw createGraphqlError(error);
  }
  return {
    items,
    partialGitHubApiError: error
      ? new GitHubApiError("Some GitHub repositories could not be read.", error.message)
      : null,
  };
}

const PULL_REQUESTS_CONTAINING_COMMIT_QUERY =
  "query($owner: String!, $name: String!, $oid: GitObjectID!) { " +
  "repository(owner: $owner, name: $name) { object(oid: $oid) { ... on Commit { " +
  `associatedPullRequests(first: 100) { nodes { ${PULL_REQUEST_FIELDS} bodyText } } } } } }`;

function parsePullRequestsContainingCommitResponse(raw: string): PullRequestSummary[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    if (error instanceof SyntaxError) {
      return null;
    }
    throw error;
  }

  const repository = (parsed as { data?: { repository?: unknown } })?.data?.repository;
  if (typeof repository !== "object" || repository === null) {
    return null;
  }
  const object = (repository as { object?: unknown }).object;
  if (object === null) {
    return [];
  }
  const nodes = (object as { associatedPullRequests?: { nodes?: unknown } } | undefined)
    ?.associatedPullRequests?.nodes;
  if (!Array.isArray(nodes)) {
    return null;
  }

  const pullRequests: PullRequestSummary[] = [];
  for (const node of nodes) {
    const fetched = parseFetchedGitHubItem(node);
    if (fetched?.status.kind !== "pr") {
      continue;
    }
    const bodyText = (node as { bodyText?: unknown }).bodyText;
    pullRequests.push({
      status: fetched.status,
      title: fetched.title,
      bodyText: typeof bodyText === "string" ? bodyText : "",
    });
  }
  return pullRequests;
}

export async function findPullRequestsContainingCommit(
  repoPath: string,
  oid: string,
): Promise<PullRequestSummary[] | null> {
  const repoSlug = await getGitHubRepoSlug(repoPath);
  if (!repoSlug) {
    return null;
  }
  return await fetchPullRequestsContainingCommit(repoSlug, oid);
}

async function fetchPullRequestsContainingCommit(
  repoSlug: string,
  oid: string,
): Promise<PullRequestSummary[] | null> {
  if (!(await hasGhAuthenticated())) {
    return null;
  }

  const [owner, name] = repoSlug.split("/");
  const { stdout, error } = await execAllowingFailure(
    "gh",
    [
      "api",
      "graphql",
      "-f",
      `query=${PULL_REQUESTS_CONTAINING_COMMIT_QUERY}`,
      "-f",
      `owner=${owner}`,
      "-f",
      `name=${name}`,
      "-f",
      `oid=${oid}`,
    ],
    os.homedir(),
  );

  const result = parsePullRequestsContainingCommitResponse(stdout);
  if (!result) {
    throw createGraphqlError(error);
  }
  return result;
}

function createGraphqlError(error: Error | null): GitHubApiError {
  if (error) {
    return new GitHubApiError("Could not query GitHub.", error.message);
  }
  return new GitHubApiError(
    "Could not read the GitHub response.",
    "gh api graphql returned an unexpected shape.",
  );
}

export function selectBranchPullRequest(
  fetched: FetchedGitHubItem | null,
  headSha: string,
): GitHubPullRequest | null {
  if (!fetched || fetched.status.kind !== "pr") {
    return null;
  }
  const { status, headRefOid } = fetched;
  if (status.state === "merged" || status.state === "closed") {
    return headRefOid === headSha ? status : null;
  }
  return status;
}
