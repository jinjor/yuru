import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { TopicListItem, SidebarSelection } from "../../src/shared/topics.ts";
import type { RepoListItem } from "../../src/shared/worktrees.ts";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

interface ActiveWatch {
  channel: string;
  params: unknown[];
  listener: (event: { kind: "value"; value: unknown } | { kind: "failed" }) => void;
  stopped: boolean;
}

const watches: ActiveWatch[] = [];
let latestRepoListProps: {
  selection: SidebarSelection | null;
  onSelectMain: (repoId: string) => void;
  onSelectTopic: (topicId: string) => void;
  onTopicClosing: (topic: TopicListItem) => void;
} | null = null;

const { invoke } = vi.hoisted(() => ({
  invoke: vi.fn(async (..._args: unknown[]) => ({ ok: true, data: undefined })),
}));

vi.mock("../../src/renderer/lib/ipc.ts", () => ({
  invoke,
  watch: (
    channel: string,
    params: unknown[],
    listener: (event: { kind: "value"; value: unknown } | { kind: "failed" }) => void,
  ) => {
    const entry: ActiveWatch = { channel, params, listener, stopped: false };
    watches.push(entry);
    return {
      stop: () => {
        entry.stopped = true;
      },
    };
  },
}));

vi.mock("../../src/renderer/components/RepoList/index.ts", () => ({
  RepoList: (props: NonNullable<typeof latestRepoListProps>) => {
    latestRepoListProps = props;
    return h("div", { "data-testid": "repo-list" });
  },
}));

vi.mock("../../src/renderer/components/MainView/index.ts", () => ({
  MainView: ({ repoId }: { repoId: string }) =>
    h("div", { "data-testid": `main-view-${repoId}` }, repoId),
}));

vi.mock("../../src/renderer/components/TopicView/index.ts", () => ({
  TopicView: ({ topicId }: { topicId: string }) =>
    h("div", { "data-testid": `topic-view-${topicId}` }, topicId),
}));

vi.mock("../../src/renderer/components/ErrorsRow/index.ts", () => ({ ErrorsRow: () => null }));
vi.mock("../../src/renderer/components/ProviderPlanUsageRows/index.ts", () => ({
  ProviderPlanUsageRows: () => null,
}));
vi.mock("../../src/renderer/components/YuruUpdateRow/index.ts", () => ({
  YuruUpdateRow: () => null,
}));

const { App } = await import("../../src/renderer/App.tsx");

function latestWatch(channel: string): ActiveWatch {
  const entry = [...watches].reverse().find((item) => item.channel === channel && !item.stopped);
  if (!entry) {
    throw new Error(`No active watch for ${channel}`);
  }
  return entry;
}

function makeRepo(id: string): RepoListItem {
  return {
    id,
    repoPath: `/${id}`,
    mainWorktree: {
      worktreeId: `worktree:${id}:/${id}`,
      worktreePath: `/${id}`,
      name: id,
      branch: "main",
      headSha: "a".repeat(40),
      isMainWorktree: true,
    },
    taskWorktrees: [],
  };
}

function makeTopic(topicId: string, repoId: string): TopicListItem {
  return { topicId, repoId, name: topicId, selectedWorktreeId: null };
}

async function deliver(
  repos: RepoListItem[],
  topics: TopicListItem[],
  selection: SidebarSelection | null,
): Promise<void> {
  await act(async () => {
    latestWatch("worktrees:repoList").listener({ kind: "value", value: repos });
    latestWatch("topics:state").listener({ kind: "value", value: { topics, selection } });
    latestWatch("layout:state").listener({ kind: "value", value: null });
  });
}

function view(testId: string): HTMLElement | null {
  return host?.querySelector<HTMLElement>(`[data-testid="${testId}"]`) ?? null;
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;

beforeEach(() => {
  watches.length = 0;
  latestRepoListProps = null;
  invoke.mockClear();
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

test("App は保存してあった選択を選び直し、選んだ topic の画面だけを見せる", async () => {
  await act(async () => {
    root?.render(h(App));
  });
  await deliver(
    [makeRepo("repo-1")],
    [makeTopic("topic-a", "repo-1"), makeTopic("topic-b", "repo-1")],
    { kind: "topic", topicId: "topic-b" },
  );

  expect(latestRepoListProps?.selection).toEqual({ kind: "topic", topicId: "topic-b" });
  expect(view("topic-view-topic-b")?.style.display).not.toBe("none");
  expect(view("topic-view-topic-a")?.style.display).toBe("none");
  expect(view("main-view-repo-1")?.style.display).toBe("none");

  await act(async () => {
    latestRepoListProps?.onSelectMain("repo-1");
  });
  expect(view("main-view-repo-1")?.style.display).not.toBe("none");
  expect(view("topic-view-topic-b")?.style.display).toBe("none");
  expect(invoke).toHaveBeenCalledWith("topics:saveSelection", { kind: "main", repoId: "repo-1" });
});

test("App は保存してあった選択が無くなっていれば何も選ばない", async () => {
  await act(async () => {
    root?.render(h(App));
  });
  await deliver([makeRepo("repo-1")], [makeTopic("topic-a", "repo-1")], {
    kind: "topic",
    topicId: "gone",
  });

  expect(latestRepoListProps?.selection).toBeNull();
  expect(host?.textContent).toContain("Select a topic");
});

test("App は選んでいる topic を閉じる前に、同じ repo の topic、無ければ別の repo の topic、無ければ main へ移る", async () => {
  const repos = [makeRepo("repo-1"), makeRepo("repo-2")];
  await act(async () => {
    root?.render(h(App));
  });
  await deliver(
    repos,
    [makeTopic("a1", "repo-1"), makeTopic("b1", "repo-2"), makeTopic("a2", "repo-1")],
    { kind: "topic", topicId: "a1" },
  );

  await act(async () => {
    latestRepoListProps?.onTopicClosing(makeTopic("a1", "repo-1"));
  });
  expect(latestRepoListProps?.selection).toEqual({ kind: "topic", topicId: "a2" });

  await deliver(repos, [makeTopic("b1", "repo-2"), makeTopic("a2", "repo-1")], null);
  await act(async () => {
    latestRepoListProps?.onTopicClosing(makeTopic("a2", "repo-1"));
  });
  expect(latestRepoListProps?.selection).toEqual({ kind: "topic", topicId: "b1" });

  await deliver(repos, [makeTopic("b1", "repo-2")], null);
  await act(async () => {
    latestRepoListProps?.onTopicClosing(makeTopic("b1", "repo-2"));
  });
  expect(latestRepoListProps?.selection).toEqual({ kind: "main", repoId: "repo-2" });
});

test("App は選んでいた topic が外から消えたら、残っているものへ移る", async () => {
  await act(async () => {
    root?.render(h(App));
  });
  await deliver([makeRepo("repo-1")], [makeTopic("topic-a", "repo-1")], {
    kind: "topic",
    topicId: "topic-a",
  });

  // 一時的な一覧取得の失敗では選択を変えない。
  await act(async () => {
    latestWatch("topics:state").listener({ kind: "failed" });
  });
  expect(latestRepoListProps?.selection).toEqual({ kind: "topic", topicId: "topic-a" });

  await deliver([makeRepo("repo-1")], [], null);
  expect(latestRepoListProps?.selection).toEqual({ kind: "main", repoId: "repo-1" });
  expect(view("topic-view-topic-a")).toBeNull();
});
