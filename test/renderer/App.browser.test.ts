import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { RepoListItem } from "../../src/shared/worktrees.ts";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

interface ActiveWatch {
  topic: string;
  params: unknown[];
  listener: (event: { kind: "value"; value: unknown } | { kind: "failed" }) => void;
  stopped: boolean;
}

const watches: ActiveWatch[] = [];
let latestRepoListProps: {
  selectedWorktreeId: string | null;
  onSelectWorktree: (worktreeId: string) => void;
} | null = null;

vi.mock("../../src/renderer/lib/ipc.ts", () => ({
  invoke: vi.fn(async () => ({ ok: true, data: undefined })),
  watch: (
    topic: string,
    params: unknown[],
    listener: (event: { kind: "value"; value: unknown } | { kind: "failed" }) => void,
  ) => {
    const entry: ActiveWatch = { topic, params, listener, stopped: false };
    watches.push(entry);
    return {
      stop: () => {
        entry.stopped = true;
      },
    };
  },
}));

vi.mock("../../src/renderer/worktrees/RepoList.tsx", () => ({
  RepoList: (props: {
    selectedWorktreeId: string | null;
    onSelectWorktree: (worktreeId: string) => void;
  }) => {
    latestRepoListProps = props;
    return h("div", { "data-testid": "repo-list" }, props.selectedWorktreeId ?? "none");
  },
}));

vi.mock("../../src/renderer/worktrees/WorktreeView.tsx", () => ({
  WorktreeView: ({ worktree }: { worktree: { worktreeId: string } }) =>
    h("div", { "data-testid": `worktree-view-${worktree.worktreeId}` }, worktree.worktreeId),
}));

vi.mock("../../src/renderer/errors/ErrorsRow.tsx", () => ({ ErrorsRow: () => null }));
vi.mock("../../src/renderer/usage/ProviderPlanUsageRows.tsx", () => ({
  ProviderPlanUsageRows: () => null,
}));
vi.mock("../../src/renderer/yuru-update/YuruUpdateRow.tsx", () => ({
  YuruUpdateRow: () => null,
}));

const { App } = await import("../../src/renderer/App.tsx");

function latestWatch(topic: string): ActiveWatch {
  const entry = [...watches].reverse().find((item) => item.topic === topic && !item.stopped);
  if (!entry) {
    throw new Error(`No active watch for ${topic}`);
  }
  return entry;
}

function makeRepos(taskWorktreeIds: string[]): RepoListItem[] {
  return [
    {
      id: "repo-1",
      repoPath: "/repo",
      mainWorktree: {
        worktreeId: "worktree:repo-1:/repo",
        worktreePath: "/repo",
        name: "repo",
        branch: "main",
        headSha: "a".repeat(40),
        isMainWorktree: true,
      },
      taskWorktrees: taskWorktreeIds.map((worktreeId) => ({
        worktreeId,
        worktreePath: "/repo/.yuru/worktrees/feat",
        name: "feat",
        branch: "feat",
        headSha: "b".repeat(40),
      })),
    },
  ];
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;

beforeEach(() => {
  watches.length = 0;
  latestRepoListProps = null;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  host?.remove();
  root = null;
  host = null;
});

test("App は外部削除で一覧から消えた選択を解除し、同パス再作成でも勝手に選択せず新しい view を用意する", async () => {
  const taskId = "worktree:repo-1:/repo/.yuru/worktrees/feat";
  await act(async () => {
    root?.render(h(App));
  });
  await act(async () => {
    latestWatch("worktrees:repoList").listener({ kind: "value", value: makeRepos([taskId]) });
  });
  await act(async () => {
    latestRepoListProps?.onSelectWorktree(taskId);
  });
  expect(latestRepoListProps?.selectedWorktreeId).toBe(taskId);
  const firstView = host?.querySelector<HTMLElement>(`[data-testid="worktree-view-${taskId}"]`);
  expect(firstView).not.toBeNull();
  expect(firstView?.style.display).not.toBe("none");

  // 一時的な一覧取得失敗では選択を消さない。
  await act(async () => {
    latestWatch("worktrees:repoList").listener({ kind: "failed" });
  });
  expect(latestRepoListProps?.selectedWorktreeId).toBe(taskId);

  // 外部で削除されて一覧から消えたら選択が外れ、view もアンマウントされる。
  await act(async () => {
    latestWatch("worktrees:repoList").listener({ kind: "value", value: makeRepos([]) });
  });
  expect(latestRepoListProps?.selectedWorktreeId).toBeNull();
  expect(host?.textContent).toContain("Select a worktree");
  expect(host?.querySelector(`[data-testid="worktree-view-${taskId}"]`)).toBeNull();

  // 同じパス (同じ ID) で作り直されて一覧に戻っても勝手に選択されず、前の DOM は引き継がない。
  await act(async () => {
    latestWatch("worktrees:repoList").listener({ kind: "value", value: makeRepos([taskId]) });
  });
  expect(latestRepoListProps?.selectedWorktreeId).toBeNull();
  expect(host?.textContent).toContain("Select a worktree");
  const recreatedView = host?.querySelector<HTMLElement>(
    `[data-testid="worktree-view-${taskId}"]`,
  );
  expect(recreatedView).not.toBe(firstView);
  expect(recreatedView?.style.display).toBe("none");
});

test("App は新規作成で最新一覧が届いた後の選択をそのまま保つ", async () => {
  const newTaskId = "worktree:repo-1:/repo/.yuru/worktrees/new-feat";
  await act(async () => {
    root?.render(h(App));
  });
  await act(async () => {
    latestWatch("worktrees:repoList").listener({ kind: "value", value: makeRepos([]) });
  });

  // Live の契約どおり、作成の返答より先に新しい worktree を含む一覧が届いてから選択される。
  await act(async () => {
    latestWatch("worktrees:repoList").listener({ kind: "value", value: makeRepos([newTaskId]) });
    latestRepoListProps?.onSelectWorktree(newTaskId);
  });
  expect(latestRepoListProps?.selectedWorktreeId).toBe(newTaskId);
});
