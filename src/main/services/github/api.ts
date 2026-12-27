import os from "os";
import type { GitHubItem, GitHubPullRequest, PullRequestSummary } from "../../../shared/github.js";
import { exec, execAllowingFailure } from "../../infra/exec.js";

// 問い合わせる単位。branch は「その branch の最新 PR」、number は「その番号の Issue か PR」。
// どちらも 1 回の問い合わせにまとめて取る。
export type GitHubTarget =
  | { kind: "branch"; repoSlug: string; branch: string }
  | { kind: "number"; repoSlug: string; number: number };

// GitHub から取れた 1 件。status は renderer にそのまま渡す分で、残りは main だけが使う。
export interface FetchedGitHubItem {
  status: GitHubItem;
  title: string;
  // PR の head コミット。その branch の PR かどうかの判定に使う。
  // issue は null。
  headRefOid: string | null;
}

// gh で GitHub に問い合わせたが、答えを得られなかった。message は何が起きたかの要約で、
// cause は gh が出した理由。
class GitHubApiError extends Error {
  constructor(message: string, detail: string) {
    super(message, { cause: detail });
    this.name = "GitHubApiError";
  }
}

// まとめて問い合わせた結果。
interface FetchedGitHubItems {
  // 解決できた対象の値。キーは gitHubTargetKey。
  items: ReadonlyMap<string, FetchedGitHubItem | null>;
  // 一部の repository を解決できなかったときの理由。全部解決できたら null。
  partialGitHubApiError: GitHubApiError | null;
}

interface TimedValue<T> {
  expiresAt: number;
  value: T;
}

// gh の存在・認証は滅多に変わらないので長めに覚える。gh auth status は
// GitHub API を叩くため、ポーリングのたびに確認するとそれ自体がリクエストになる。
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

// GitHub の Issue / PR の URL を監視対象に変える。GitHub は issue と PR で番号の
// 名前空間が 1 つなので、/issues/ と /pull/ のどちらの URL でも同じ 1 件を指す。
// 種別は URL からは決められず、GitHub の応答で決まる。
export function parseGitHubItemUrl(url: string): GitHubTarget | null {
  const parsed = URL.parse(url);
  if (parsed?.hostname !== "github.com") {
    return null;
  }
  const match = parsed.pathname.match(/^\/([^/]+\/[^/]+)\/(?:issues|pull)\/(\d+)\/?$/);
  return match ? { kind: "number", repoSlug: match[1], number: Number(match[2]) } : null;
}

// 同じ対象を 1 回だけ取るためのキー。repo 名の大小は GitHub 上で区別されないので揃える。
export function gitHubTargetKey(target: GitHubTarget): string {
  const repoSlug = target.repoSlug.toLowerCase();
  return target.kind === "branch" ? `${repoSlug}@${target.branch}` : `${repoSlug}#${target.number}`;
}

const ISSUE_FIELDS = "__typename number state title url";
const PULL_REQUEST_FIELDS = "__typename number state isDraft reviewDecision title url headRefOid";

function targetAlias(alias: string, target: GitHubTarget): string {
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

// 全 repository の全対象を 1 クエリに束ねる。repository をエイリアスで並べ、その中に
// 対象 1 件を 1 エイリアスで入れる。何件載せてもレート消費は 1 クエリ分
// (実測で 2 repository x 20 エイリアスでも cost 1)。
function buildGitHubItemsQuery(
  targetsByRepoSlug: ReadonlyMap<string, readonly GitHubTarget[]>,
): string {
  const repositories = [...targetsByRepoSlug].map(([repoSlug, targets], repoIndex) => {
    const [owner, name] = repoSlug.split("/");
    const aliases = targets.map((target, index) => targetAlias(`t${index}`, target));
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

// 解決できた対象だけを返す。ある repository が解決できなかった (削除された・権限が
// 無くなったなど) 場合、その repository のエイリアスは null になるので、その分の対象は
// 結果に入らない = 今回は取得しなかった扱いになる。クエリ全体が失敗して data すら
// 取れないときは null。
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
      // branch は「最新の 1 件」の配列で、number は対象そのものが返る。
      const node =
        target.kind === "branch"
          ? ((alias as { nodes?: unknown })?.nodes as unknown[] | undefined)?.[0]
          : alias;
      result.set(gitHubTargetKey(target), parseFetchedGitHubItem(node ?? null));
    }
  }
  return result;
}

// 全 repository の対象をまとめて 1 回で取る。返るのは解決できた対象だけで、
// 取れなかった分は前回値をそのまま使う。null は gh が無いかログインしていないので、
// 問い合わせなかったこと。1 件も取れなければ GitHubApiError を投げる (通信失敗・応答が想定外)。
export async function fetchGitHubItems(
  targetsByRepoSlug: ReadonlyMap<string, readonly GitHubTarget[]>,
): Promise<FetchedGitHubItems | null> {
  if (targetsByRepoSlug.size === 0 || !(await hasGhAuthenticated())) {
    return null;
  }

  // gh api graphql は errors が 1 件でもあると非ゼロで終了するが、GraphQL は解決できた
  // 分を stdout に返す。1 つの repository が解決不能でも他のステータスは出したいので、
  // 終了コードではなく stdout の中身で成否を判断する。
  const { stdout, error } = await execAllowingFailure(
    "gh",
    ["api", "graphql", "-f", `query=${buildGitHubItemsQuery(targetsByRepoSlug)}`],
    os.homedir(),
  );

  const items = parseGitHubItemsResponse(stdout, targetsByRepoSlug);
  if (!items) {
    // 通信断や認証切れなど、クエリ全体の失敗。
    throw graphqlFailure(error);
  }
  return {
    items,
    // 一部の repository だけが解決できなかった。取れた分と一緒に理由を返す。
    partialGitHubApiError: error
      ? new GitHubApiError("Some GitHub repositories could not be read.", error.message)
      : null,
  };
}

// first は GitHub の 1 ページの上限。返るのは merged PR 1 件と open な PR だけなので、実際には届かない。
const PULL_REQUESTS_CONTAINING_COMMIT_QUERY =
  "query($owner: String!, $name: String!, $oid: GitObjectID!) { " +
  "repository(owner: $owner, name: $name) { object(oid: $oid) { ... on Commit { " +
  `associatedPullRequests(first: 100) { nodes { ${PULL_REQUEST_FIELDS} bodyText } } } } } }`;

// 応答が想定外なら null。commit が GitHub に無い (まだ push していない) ときは空配列。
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

// commit に紐づく PR。GitHub のスキーマの説明では、その commit を入れた merged PR と、
// commit がまだ default branch に無いときはそれを含む open な PR が返る。
// blame のカードに出す、その commit を含む PR。repo が GitHub に無いか、gh が無いか
// ログインしていなければ null。問い合わせて答えを得られなければ GitHubApiError を投げる。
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
    throw graphqlFailure(error);
  }
  return result;
}

// gh api graphql の応答から結果を取り出せなかったときの例外。gh が失敗していればその理由、
// 失敗していなければ応答の形が想定外だったことを添える。
function graphqlFailure(error: Error | null): GitHubApiError {
  if (error) {
    return new GitHubApiError("Could not query GitHub.", error.message);
  }
  return new GitHubApiError(
    "Could not read the GitHub response.",
    "gh api graphql returned an unexpected shape.",
  );
}

// branch 名で聞いた PR のうち、その branch の今の head の PR とみなせるもの。GitHub は branch 名で
// 最後に作られた PR を返すが、branch 名は使い回されるので、昔の同名 branch の PR が返ることがある。
// open / draft は同じ branch への push で更新されるので名前が同じなら十分。merged / closed は、
// PR の head が branch の今の head と同じときだけ、その branch の PR とみなす。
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
