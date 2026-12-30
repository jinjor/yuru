import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { GitHubStatus } from "../../../../src/main/services/github/github-status.ts";

// GitHub への問い合わせは偽物にする。本物は gh で GitHub に問い合わせる。
vi.mock("../../../../src/main/services/github/api.ts", async (importOriginal) => ({
  ...(await importOriginal()),
  fetchGitHubItems: vi.fn(),
}));
import {
  fetchGitHubItems,
  buildGitHubTargetKey,
  type FetchedGitHubItem,
  type GitHubTarget,
} from "../../../../src/main/services/github/api.ts";

const branchTarget = (branch: string): GitHubTarget => ({
  kind: "branch",
  repoSlug: "jinjor/yuru",
  branch,
});
const numberTarget = (number: number): GitHubTarget => ({
  kind: "number",
  repoSlug: "jinjor/yuru",
  number,
});

function item(title: string): FetchedGitHubItem {
  return {
    status: { kind: "issue", number: 1, state: "open", url: "https://example.com/1" },
    title,
    headRefOid: null,
  };
}

async function waitFor(condition: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100 && !condition(); attempt++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.ok(condition());
}

// GitHub に問い合わせるたびに、頼まれた対象すべてに titles の値が返る。
function answerFetch(titles: { current: string }) {
  const requested: string[][] = [];
  vi.mocked(fetchGitHubItems).mockImplementation(async (targetsByRepoSlug) => {
    const targets = [...targetsByRepoSlug.values()].flat();
    requested.push(targets.map(buildGitHubTargetKey));
    return {
      items: new Map(
        targets.map((target): [string, FetchedGitHubItem] => [
          buildGitHubTargetKey(target),
          item(titles.current),
        ]),
      ),
      partialGitHubApiError: null,
    };
  });
  return { requested };
}

test("頼んだ対象のうち変わったものだけを、頼んだものに知らせる", async (t) => {
  const titles = { current: "a" };
  answerFetch(titles);
  const gitHubStatus = new GitHubStatus({ onFailed: () => {} });
  t.onTestFinished(() => gitHubStatus.stop());
  const branchChanges: GitHubTarget[][] = [];
  const numberChanges: GitHubTarget[][] = [];
  gitHubStatus
    .subscribe((targets) => branchChanges.push(targets))
    .setTargets([branchTarget("main")]);
  gitHubStatus.subscribe((targets) => numberChanges.push(targets)).setTargets([numberTarget(1)]);

  gitHubStatus.start();
  await waitFor(() => branchChanges.length === 1 && numberChanges.length === 1);

  assert.deepEqual(branchChanges, [[branchTarget("main")]]);
  assert.deepEqual(numberChanges, [[numberTarget(1)]]);
  const entry = gitHubStatus.get(numberTarget(1));
  assert.equal(entry.kind === "found" ? entry.item.title : null, "a");
});

test("まだ取っていない対象を頼まれたら、次の巡回を待たずに取りに行く", async (t) => {
  const { requested } = answerFetch({ current: "a" });
  const gitHubStatus = new GitHubStatus({ onFailed: () => {} });
  t.onTestFinished(() => gitHubStatus.stop());
  const subscription = gitHubStatus.subscribe(() => {});
  subscription.setTargets([numberTarget(1)]);
  gitHubStatus.start();
  await waitFor(() => requested.length === 1);

  subscription.setTargets([numberTarget(1)]);
  subscription.setTargets([numberTarget(1), numberTarget(2)]);
  await waitFor(() => requested.length === 2);

  assert.deepEqual(requested[1], [
    buildGitHubTargetKey(numberTarget(1)),
    buildGitHubTargetKey(numberTarget(2)),
  ]);
});

test("どの頼みにも入っていない対象は巡回から外し、手元の値も捨てる", async (t) => {
  const { requested } = answerFetch({ current: "a" });
  const gitHubStatus = new GitHubStatus({ onFailed: () => {} });
  t.onTestFinished(() => gitHubStatus.stop());
  const subscription = gitHubStatus.subscribe(() => {});
  subscription.setTargets([numberTarget(1)]);
  gitHubStatus.start();
  await waitFor(() => gitHubStatus.get(numberTarget(1)).kind !== "pending");

  subscription.dispose();
  gitHubStatus.subscribe(() => {}).setTargets([numberTarget(2)]);
  await waitFor(() => requested.length === 2);

  assert.deepEqual(requested[1], [buildGitHubTargetKey(numberTarget(2))]);
  assert.deepEqual(gitHubStatus.get(numberTarget(1)), { kind: "pending" });
});
