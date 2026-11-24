import assert from "node:assert/strict";
import { test } from "vitest";
import { GitHubStatus } from "../../../../src/main/features/github/github-status.ts";
import { gitHubTargetKey } from "../../../../src/main/features/github/api.ts";
import { Errors } from "../../../../src/main/features/errors/errors.ts";
import type {
  FetchedGitHubItem,
  GitHubTarget,
} from "../../../../src/main/features/github/github-status.ts";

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

// 呼ばれるたびに、頼まれた対象すべてに titles の値を返す。
function createFetch(titles: { current: string }) {
  const requested: string[][] = [];
  const fetchItems = async (targetsByRepoSlug: ReadonlyMap<string, readonly GitHubTarget[]>) => {
    const targets = [...targetsByRepoSlug.values()].flat();
    requested.push(targets.map(gitHubTargetKey));
    return new Map(
      targets.map((target): [string, FetchedGitHubItem] => [
        gitHubTargetKey(target),
        item(titles.current),
      ]),
    );
  };
  return { fetchItems, requested };
}

test("頼んだ対象のうち変わったものだけを、頼んだものに知らせる", async (t) => {
  const titles = { current: "a" };
  const { fetchItems } = createFetch(titles);
  const gitHubStatus = new GitHubStatus(
    { errors: new Errors({ noticesChanged: () => {} }) },
    fetchItems,
  );
  t.onTestFinished(() => gitHubStatus.stop());
  const branchChanges: GitHubTarget[][] = [];
  const numberChanges: GitHubTarget[][] = [];
  gitHubStatus
    .subscribe(10_000, (targets) => branchChanges.push(targets))
    .setTargets([branchTarget("main")]);
  gitHubStatus
    .subscribe(10_000, (targets) => numberChanges.push(targets))
    .setTargets([numberTarget(1)]);

  gitHubStatus.start();
  await waitFor(() => branchChanges.length === 1 && numberChanges.length === 1);

  assert.deepEqual(branchChanges, [[branchTarget("main")]]);
  assert.deepEqual(numberChanges, [[numberTarget(1)]]);
  assert.equal(gitHubStatus.get(numberTarget(1))?.title, "a");
});

test("まだ取っていない対象を頼まれたら、次の巡回を待たずに取りに行く", async (t) => {
  const { fetchItems, requested } = createFetch({ current: "a" });
  const gitHubStatus = new GitHubStatus(
    { errors: new Errors({ noticesChanged: () => {} }) },
    fetchItems,
  );
  t.onTestFinished(() => gitHubStatus.stop());
  const subscription = gitHubStatus.subscribe(10_000, () => {});
  subscription.setTargets([numberTarget(1)]);
  gitHubStatus.start();
  await waitFor(() => requested.length === 1);

  subscription.setTargets([numberTarget(1)]);
  subscription.setTargets([numberTarget(1), numberTarget(2)]);
  await waitFor(() => requested.length === 2);

  assert.deepEqual(requested[1], [
    gitHubTargetKey(numberTarget(1)),
    gitHubTargetKey(numberTarget(2)),
  ]);
});

test("どの頼みにも入っていない対象は巡回から外し、手元の値も捨てる", async (t) => {
  const { fetchItems, requested } = createFetch({ current: "a" });
  const gitHubStatus = new GitHubStatus(
    { errors: new Errors({ noticesChanged: () => {} }) },
    fetchItems,
  );
  t.onTestFinished(() => gitHubStatus.stop());
  const subscription = gitHubStatus.subscribe(10_000, () => {});
  subscription.setTargets([numberTarget(1)]);
  gitHubStatus.start();
  await waitFor(() => gitHubStatus.get(numberTarget(1)) !== undefined);

  subscription.dispose();
  gitHubStatus.subscribe(10_000, () => {}).setTargets([numberTarget(2)]);
  await waitFor(() => requested.length === 2);

  assert.deepEqual(requested[1], [gitHubTargetKey(numberTarget(2))]);
  assert.equal(gitHubStatus.get(numberTarget(1)), undefined);
});
