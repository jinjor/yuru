import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { TopicListItem } from "../../src/shared/topics.ts";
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
  selectedTopicId: string | null;
  onSelectTopic: (topicId: string) => void;
  onTopicClosing: (topicId: string) => void;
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
  selectedTopicId: string | null,
): Promise<void> {
  await act(async () => {
    latestWatch("worktrees:repoList").listener({ kind: "value", value: repos });
    latestWatch("topics:state").listener({ kind: "value", value: { topics, selectedTopicId } });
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
    "topic-b",
  );

  expect(latestRepoListProps?.selectedTopicId).toBe("topic-b");
  expect(view("topic-view-topic-b")?.style.display).not.toBe("none");
  expect(view("topic-view-topic-a")?.style.display).toBe("none");

  await act(async () => {
    latestRepoListProps?.onSelectTopic("topic-a");
  });
  expect(view("topic-view-topic-a")?.style.display).not.toBe("none");
  expect(view("topic-view-topic-b")?.style.display).toBe("none");
  expect(invoke).toHaveBeenCalledWith("topics:saveSelectedTopic", "topic-a");
});

test("App は保存してあった選択が無くなっていれば何も選ばない", async () => {
  await act(async () => {
    root?.render(h(App));
  });
  await deliver([makeRepo("repo-1")], [makeTopic("topic-a", "repo-1")], "gone");

  expect(latestRepoListProps?.selectedTopicId).toBeNull();
  expect(host?.textContent).toContain("Select a topic");
});

test("App は選んでいる topic を閉じ始めたら、他の topic があっても未選択にする", async () => {
  await act(async () => {
    root?.render(h(App));
  });
  await deliver(
    [makeRepo("repo-1")],
    [makeTopic("topic-a", "repo-1"), makeTopic("topic-b", "repo-1")],
    "topic-a",
  );

  await act(async () => {
    latestRepoListProps?.onTopicClosing("topic-b");
  });
  expect(latestRepoListProps?.selectedTopicId).toBe("topic-a");

  await act(async () => {
    latestRepoListProps?.onTopicClosing("topic-a");
  });
  expect(latestRepoListProps?.selectedTopicId).toBeNull();
  expect(host?.textContent).toContain("Select a topic");
});

test("App は選んでいた topic が外から消えたら、他の topic があっても未選択にする", async () => {
  await act(async () => {
    root?.render(h(App));
  });
  const topics = [makeTopic("topic-a", "repo-1"), makeTopic("topic-b", "repo-1")];
  await deliver([makeRepo("repo-1")], topics, "topic-a");

  // 一時的な一覧取得の失敗では選択を変えない。
  await act(async () => {
    latestWatch("topics:state").listener({ kind: "failed" });
  });
  expect(latestRepoListProps?.selectedTopicId).toBe("topic-a");

  await deliver([makeRepo("repo-1")], topics.slice(1), null);
  expect(latestRepoListProps?.selectedTopicId).toBeNull();
  expect(view("topic-view-topic-a")).toBeNull();
  expect(host?.textContent).toContain("Select a topic");
});
