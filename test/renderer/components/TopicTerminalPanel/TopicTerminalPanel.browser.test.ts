import { act, createElement as h, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type {
  TopicSessionItem,
  TopicSessions,
  TopicTerminalItem,
} from "../../../../src/shared/sessions.ts";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

interface ActiveWatch {
  channel: string;
  params: unknown[];
  listener: (event: { kind: "value"; value: unknown } | { kind: "failed" }) => void;
  stopped: boolean;
}

const watches: ActiveWatch[] = [];
const subscribers = new Map<string, Set<(payload: unknown) => void>>();

const { invoke } = vi.hoisted(() => ({
  invoke: vi.fn(async (channel: string, ..._args: unknown[]) => {
    if (channel === "agents:listInstalled") {
      return { ok: true, data: ["claude", "codex"] };
    }
    if (channel === "sessions:openTerminal") {
      return { ok: true, data: { terminalRuntimeId: "shell-2" } };
    }
    return { ok: true, data: undefined };
  }),
}));

vi.mock("../../../../src/renderer/lib/ipc.ts", () => ({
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
  subscribe: (channel: string, listener: (payload: unknown) => void) => {
    const listeners = subscribers.get(channel) ?? new Set();
    listeners.add(listener);
    subscribers.set(channel, listeners);
    return () => {
      listeners.delete(listener);
    };
  },
}));

vi.mock("../../../../src/renderer/lib/ErrorToast.tsx", () => ({
  useErrorToast: () => vi.fn(),
}));

vi.mock("../../../../src/renderer/components/TerminalHost/index.ts", () => ({
  TerminalHost: ({ terminalRuntimeId }: { terminalRuntimeId: string }) =>
    h("div", { "data-testid": `terminal-${terminalRuntimeId}` }, terminalRuntimeId),
}));

vi.mock("../../../../src/renderer/components/TopicTerminalPanel/MobileControl.tsx", () => ({
  MobileControl: ({ renderTerminal }: { renderTerminal: (remoteSize: null) => ReactNode }) =>
    renderTerminal(null),
}));

vi.mock("../../../../src/renderer/components/TopicTerminalPanel/OpenOnMobileButton.tsx", () => ({
  OpenOnMobileButton: () => null,
}));

vi.mock("../../../../src/renderer/components/TopicTerminalPanel/RateLimitStopBar.tsx", () => ({
  RateLimitStopBar: () => null,
}));

const { TopicTerminalPanel } = await import(
  "../../../../src/renderer/components/TopicTerminalPanel/TopicTerminalPanel.tsx"
);

function makeActiveSession(
  sessionId: string,
  terminalRuntimeId: string,
  preview: string,
): TopicSessionItem {
  return {
    sessionId,
    provider: "claude",
    state: "active",
    activityState: "waiting",
    preview,
    terminalRuntimeId,
  };
}

async function deliverSessions(
  sessions: TopicSessionItem[],
  terminals: TopicTerminalItem[] = [],
  tabRuntimeIds = [
    ...sessions.flatMap((session) =>
      session.state === "active" && session.terminalRuntimeId ? [session.terminalRuntimeId] : [],
    ),
    ...terminals.map((terminal) => terminal.terminalRuntimeId),
  ],
): Promise<void> {
  const entry = [...watches]
    .reverse()
    .find((item) => item.channel === "sessions:topicSessions" && !item.stopped);
  if (!entry) {
    throw new Error("No active watch for sessions:topicSessions");
  }
  const value: TopicSessions = { topicId: "topic-1", sessions, terminals, tabRuntimeIds };
  await act(async () => {
    entry.listener({ kind: "value", value });
  });
}

async function emitExited(terminalRuntimeId: string): Promise<void> {
  await act(async () => {
    for (const listener of subscribers.get("terminalRuntimes:exited") ?? []) {
      listener(terminalRuntimeId);
    }
  });
}

function tab(name: string): HTMLButtonElement {
  const button = [...(host?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [])].find(
    (candidate) =>
      candidate.getAttribute("aria-label") === name || candidate.textContent?.trim() === name,
  );
  if (!button) {
    throw new Error(`Tab not found: ${name}`);
  }
  return button;
}

function tabLabels(): string[] {
  return [...(host?.querySelectorAll('[role="tab"]') ?? [])]
    .map((candidate) => candidate.textContent?.trim() ?? "")
    .filter((label) => label !== "");
}

function homeButton(name: string): HTMLButtonElement {
  const button = [...(homeRegion()?.querySelectorAll("button") ?? [])].find(
    (candidate) => candidate.textContent?.trim() === name,
  );
  if (!button) {
    throw new Error(`Home button not found: ${name}`);
  }
  return button;
}

function terminalView(terminalRuntimeId: string): HTMLElement | null {
  return host?.querySelector<HTMLElement>(`[data-testid="terminal-${terminalRuntimeId}"]`) ?? null;
}

function homeRegion(): HTMLElement | null {
  return host?.querySelector<HTMLElement>('[role="region"][aria-label="Home"]') ?? null;
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;

async function renderPanel(): Promise<void> {
  await act(async () => {
    root?.render(
      h(TopicTerminalPanel, {
        topicId: "topic-1",
        onUrlActivate: () => {},
        onPathLinkActivate: () => {},
        githubRepoSlug: null,
      }),
    );
  });
}

beforeEach(() => {
  watches.length = 0;
  subscribers.clear();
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

test("初期表示で active な session があれば先頭タブを自動で選び、その後の並び替えや追加でも選択を保つ", async () => {
  await renderPanel();
  const first = makeActiveSession("s1", "rt-1", "First session");
  const second = makeActiveSession("s2", "rt-2", "Second session");

  await deliverSessions([first]);
  expect(tab("First session").getAttribute("aria-selected")).toBe("true");
  expect(tab("Home").getAttribute("aria-selected")).toBe("false");
  expect(terminalView("rt-1")).not.toBeNull();
  expect(homeRegion()).toBeNull();

  // 先頭が入れ替わっても、自動選択で確定したタブのまま切り替わらない。
  await deliverSessions([second, first]);
  expect(tab("First session").getAttribute("aria-selected")).toBe("true");
  expect(terminalView("rt-1")).not.toBeNull();
  expect(terminalView("rt-2")).toBeNull();
});

test("初回が空で Home が表示された後は、外から active な session が追加されても Home にとどまる", async () => {
  await renderPanel();
  await deliverSessions([]);
  expect(tab("Home").getAttribute("aria-selected")).toBe("true");
  expect(homeRegion()).not.toBeNull();

  await deliverSessions([makeActiveSession("s1", "rt-1", "CLI session")]);
  expect(tab("Home").getAttribute("aria-selected")).toBe("true");
  expect(tab("CLI session").getAttribute("aria-selected")).toBe("false");
  expect(homeRegion()).not.toBeNull();
  expect(terminalView("rt-1")).toBeNull();
});

test("明示的に Home を選んだ後は、新しい active session が増えても Home にとどまる", async () => {
  await renderPanel();
  const first = makeActiveSession("s1", "rt-1", "First session");
  await deliverSessions([first]);
  expect(terminalView("rt-1")).not.toBeNull();

  await act(async () => {
    tab("Home").click();
  });
  expect(tab("Home").getAttribute("aria-selected")).toBe("true");
  expect(homeRegion()).not.toBeNull();

  await deliverSessions([first, makeActiveSession("s2", "rt-2", "Second session")]);
  expect(tab("Home").getAttribute("aria-selected")).toBe("true");
  expect(homeRegion()).not.toBeNull();
  expect(terminalView("rt-2")).toBeNull();
});

test("自動選択されたタブが終了したら、他の active なタブが残っていても Home に戻る", async () => {
  await renderPanel();
  const first = makeActiveSession("s1", "rt-1", "First session");
  const second = makeActiveSession("s2", "rt-2", "Second session");
  await deliverSessions([first, second]);
  expect(terminalView("rt-1")).not.toBeNull();

  await emitExited("rt-1");
  expect(tab("Home").getAttribute("aria-selected")).toBe("true");
  expect(homeRegion()).not.toBeNull();

  await deliverSessions([second]);
  expect(tab("Home").getAttribute("aria-selected")).toBe("true");
  expect(homeRegion()).not.toBeNull();
});

test("先頭のタブが素のターミナルなら、初期表示でそのターミナルを選ぶ", async () => {
  await renderPanel();
  await deliverSessions(
    [makeActiveSession("s1", "rt-1", "First session")],
    [{ terminalRuntimeId: "shell-1", number: 1 }],
    ["shell-1", "rt-1"],
  );

  expect(tabLabels()).toEqual(["Terminal 1", "First session"]);
  expect(tab("Terminal 1").getAttribute("aria-selected")).toBe("true");
  expect(terminalView("shell-1")).not.toBeNull();
});

test("Home の Open Terminal は素のターミナルを起動してそのタブを選び、Sessions には並べない", async () => {
  await renderPanel();
  const inactive: TopicSessionItem = {
    ...makeActiveSession("s1", "rt-1", "Old session"),
    state: "inactive",
    terminalRuntimeId: null,
  };
  await deliverSessions([inactive]);
  expect(invoke).not.toHaveBeenCalledWith("sessions:openTerminal", "topic-1");

  await act(async () => {
    homeButton("Open Terminal").click();
  });
  expect(invoke).toHaveBeenCalledWith("sessions:openTerminal", "topic-1");
  await deliverSessions([inactive], [{ terminalRuntimeId: "shell-2", number: 2 }]);
  expect(tab("Terminal 2").getAttribute("aria-selected")).toBe("true");
  expect(terminalView("shell-2")).not.toBeNull();

  await act(async () => {
    tab("Home").click();
  });
  expect(
    [...(homeRegion()?.querySelectorAll('[role="listitem"]') ?? [])].map((row) =>
      row.getAttribute("aria-label"),
    ),
  ).toEqual(["Old session"]);
});
