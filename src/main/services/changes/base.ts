import {
  countCommitsBetween,
  getHeadSha,
  getMergeBase,
  isAncestor,
  readGitRefs,
} from "../../infra/git/repo.js";

export interface GitBaseBranch {
  branch: string;
  mergeBase: string;
}

interface BranchRef {
  name: string;
  sha: string;
}

interface DefaultBranchPair {
  local: BranchRef | null;
  remote: BranchRef | null;
}

const ORIGIN_HEAD_REF = "refs/remotes/origin/HEAD";
const ORIGIN_REF_PREFIX = "refs/remotes/origin/";
const LOCAL_REF_PREFIX = "refs/heads/";
const DEFAULT_BRANCH_CANDIDATES = ["main", "master"] as const;
const INITIAL_REF_NAMES = [
  ORIGIN_HEAD_REF,
  ...DEFAULT_BRANCH_CANDIDATES.flatMap((branch) => [
    `${LOCAL_REF_PREFIX}${branch}`,
    `${ORIGIN_REF_PREFIX}${branch}`,
  ]),
];

function buildBranchPair(
  branch: string,
  localSha: string | null,
  remoteSha: string | null,
): DefaultBranchPair | null {
  if (!localSha && !remoteSha) {
    return null;
  }
  return {
    local: localSha ? { name: branch, sha: localSha } : null,
    remote: remoteSha ? { name: `origin/${branch}`, sha: remoteSha } : null,
  };
}

async function resolveOriginHeadPair(
  cwd: string,
  refs: ReadonlyMap<string, { sha: string; symref: string | null }>,
): Promise<DefaultBranchPair | null> {
  const originHead = refs.get(ORIGIN_HEAD_REF);
  if (!originHead?.symref?.startsWith(ORIGIN_REF_PREFIX)) {
    return null;
  }
  const branch = originHead.symref.slice(ORIGIN_REF_PREFIX.length);
  if (!branch) {
    return null;
  }
  const localRefName = `${LOCAL_REF_PREFIX}${branch}`;
  const localSha = INITIAL_REF_NAMES.includes(localRefName)
    ? (refs.get(localRefName)?.sha ?? null)
    : ((await readGitRefs(cwd, [localRefName])).get(localRefName)?.sha ?? null);
  return buildBranchPair(branch, localSha, originHead.sha);
}

async function resolveDefaultBranchPair(cwd: string): Promise<DefaultBranchPair | null> {
  const refs = await readGitRefs(cwd, INITIAL_REF_NAMES);
  const originHeadPair = await resolveOriginHeadPair(cwd, refs);
  if (originHeadPair) {
    return originHeadPair;
  }

  for (const branch of DEFAULT_BRANCH_CANDIDATES) {
    const pair = buildBranchPair(
      branch,
      refs.get(`${LOCAL_REF_PREFIX}${branch}`)?.sha ?? null,
      refs.get(`${ORIGIN_REF_PREFIX}${branch}`)?.sha ?? null,
    );
    if (pair) {
      return pair;
    }
  }
  return null;
}

async function resolveMergeBaseForRef(
  cwd: string,
  ref: BranchRef,
  head: string,
): Promise<GitBaseBranch | null> {
  const mergeBase = await getMergeBase(cwd, ref.sha, head);
  return mergeBase ? { branch: ref.name, mergeBase } : null;
}

async function resolveDivergedBase(
  cwd: string,
  local: BranchRef,
  remote: BranchRef,
  head: string,
): Promise<GitBaseBranch | null> {
  const [localBase, remoteBase] = await Promise.all([
    resolveMergeBaseForRef(cwd, local, head),
    resolveMergeBaseForRef(cwd, remote, head),
  ]);
  if (!localBase || !remoteBase) {
    return localBase ?? remoteBase;
  }
  if (localBase.mergeBase === remoteBase.mergeBase) {
    return localBase;
  }
  if (await isAncestor(cwd, localBase.mergeBase, remoteBase.mergeBase)) {
    return remoteBase;
  }
  if (await isAncestor(cwd, remoteBase.mergeBase, localBase.mergeBase)) {
    return localBase;
  }
  const [localDistance, remoteDistance] = await Promise.all([
    countCommitsBetween(cwd, localBase.mergeBase, head),
    countCommitsBetween(cwd, remoteBase.mergeBase, head),
  ]);
  return remoteDistance < localDistance ? remoteBase : localBase;
}

// default branch は origin/HEAD を優先し、無ければ main / master へフォールバックする。
// local と origin の両方があるときは進んでいる方 (分岐していれば merge-base が HEAD に近い方)
// を基準にし、origin/<branch> を選んだときはそのまま表示名にも使う。stacked branch でも
// parent は推測せず、default branch からの全差分として表示する。
export async function resolveGitBaseBranch(cwd: string): Promise<GitBaseBranch | null> {
  const [head, pair] = await Promise.all([getHeadSha(cwd), resolveDefaultBranchPair(cwd)]);
  if (!head || !pair) {
    return null;
  }

  const { local, remote } = pair;
  if (!local) {
    return remote ? resolveMergeBaseForRef(cwd, remote, head) : null;
  }
  if (!remote || local.sha === remote.sha) {
    return resolveMergeBaseForRef(cwd, local, head);
  }
  if (await isAncestor(cwd, local.sha, remote.sha)) {
    return resolveMergeBaseForRef(cwd, remote, head);
  }
  if (await isAncestor(cwd, remote.sha, local.sha)) {
    return resolveMergeBaseForRef(cwd, local, head);
  }
  return resolveDivergedBase(cwd, local, remote, head);
}
