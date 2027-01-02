import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { TopicSessionItem, TopicSessions } from "../../../../../src/shared/sessions.ts";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const live = vi.hoisted(() => ({ topicSessions: undefined as unknown }));

vi.mock("../../../../../src/renderer/lib/useLive.ts", () => ({
  useLive: (channel: string) => ({
    value: channel === "sessions:topicSessions" ? live.topicSessions : undefined,
    failed: false,
  }),
}));

const { TopicCard } = await import(
  "../../../../../src/renderer/components/RepoList/TopicCard/TopicCard.tsx"
);
const { ReorderGroup } = await import("../../../../../src/renderer/lib/Reorder.tsx");

const inactiveSession: TopicSessionItem = {
  sessionId: "s1",
  provider: "claude",
  state: "inactive",
  activityState: "waiting",
  preview: "Old session",
  terminalRuntimeId: null,
};

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function renderCard(
  sessions: TopicSessionItem[],
  terminalCount: number,
  { closing = false } = {},
): string {
  const terminals = Array.from({ length: terminalCount }, (_, index) => ({
    terminalRuntimeId: `shell-${index + 1}`,
    number: index + 1,
  }));
  live.topicSessions = {
    topicId: "topic-1",
    sessions,
    terminals,
    tabOrder: [...terminals.map((terminal) => terminal.terminalRuntimeId), "s1"],
  } satisfies TopicSessions;
  const card = h(TopicCard, {
    topic: { topicId: "topic-1", repoId: "repo", name: "Topic", selectedWorktreeId: null },
    selected: false,
    closing,
    menuOpen: false,
    onSelect: () => {},
    onToggleMenu: () => {},
    onRename: () => {},
    onClose: () => {},
  });
  act(() => {
    root?.render(h(ReorderGroup, { itemIds: ["topic-1"], onReorder: () => {}, children: card }));
  });
  return host?.textContent ?? "";
}

beforeEach(() => {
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

test("TopicCard は起動中の素のターミナルの数を session 一覧の下に出す", () => {
  expect(renderCard([inactiveSession], 0)).toBe("TopicOld session");
  expect(renderCard([inactiveSession], 1)).toBe("TopicOld session+ terminal");
  expect(renderCard([inactiveSession], 2)).toBe("TopicOld session+ 2 terminals");
});

test("TopicCard は session が無ければ、素のターミナルだけか何も無いかを出す", () => {
  expect(renderCard([], 0)).toBe("Topicno session");
  expect(renderCard([], 1)).toBe("Topicterminal only");
  expect(renderCard([], 2)).toBe("Topic2 terminals only");
});

test("TopicCard は閉じている間、ターミナルの数より Closing… を優先する", () => {
  expect(renderCard([inactiveSession], 1, { closing: true })).toBe("TopicClosing…");
});
