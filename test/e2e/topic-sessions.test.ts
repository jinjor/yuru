import { expect, test, type ElectronApplication, type Locator, type Page } from "playwright/test";
import {
  createFakeAgentBin,
  fakeAgentEnv,
  fakeYuruCommand,
  readFakeAgentLaunches,
  type FakeAgentLaunch,
} from "./fake-agents";
import type { TopicSessions } from "../../src/shared/sessions";
import {
  closeYuru,
  createCommittedRepo,
  createE2eContext,
  launchWindow,
  mainCard,
  newSessionButton,
  pushLiveValue,
  readLiveValue,
  readTopics,
  recordLiveSubscriptions,
  registerRepo,
  seedTopics,
  sessionButton,
  sessionHome,
  sessionRows,
  sidebar,
  terminalHomeTab,
  terminalRuntimeTabs,
  topicCard,
  visibleWorktreeView,
  type E2eContext,
} from "./helpers";

interface SessionsFixture {
  context: E2eContext;
  app: ElectronApplication;
  window: Page;
  repoDir: string;
  topicId: string;
}

// fake の agent CLI を PATH に置き、空の topic を 1 つ選んだ状態で起動する。
async function launchWithTopic(context: E2eContext, topicName = "Sessions"): Promise<SessionsFixture> {
  const repoDir = await createCommittedRepo(context);
  const repoId = await registerRepo(context, repoDir);
  const [topicId] = await seedTopics(context, [{ repoId, name: topicName }]);
  const binDir = await createFakeAgentBin(context.tmpHome);
  const { app, window } = await launchWindow(context, { env: fakeAgentEnv(binDir) });
  await topicCard(window, topicName).click();
  return { context, app, window, repoDir, topicId };
}

function terminal(window: Page): Locator {
  return visibleWorktreeView(window).locator(".xterm");
}

// 表示中のターミナルに 1 行入力する。fake の agent はこれを命令として受ける。
async function typeLine(window: Page, line: string): Promise<void> {
  await terminal(window).click();
  await window.keyboard.type(line);
  await window.keyboard.press("Enter");
}

async function startSession(window: Page, provider: "Codex" | "Claude"): Promise<void> {
  const before = await terminalRuntimeTabs(window).count();
  if (before > 0) {
    await terminalHomeTab(window).click();
  }
  await newSessionButton(window, provider).click();
  await expect(terminalRuntimeTabs(window)).toHaveCount(before + 1);
  await expect(terminal(window)).toContainText(`FAKE_${provider.toUpperCase()} started`, {
    timeout: 10_000,
  });
}

async function waitForLaunches(home: string, count: number): Promise<FakeAgentLaunch[]> {
  await expect.poll(async () => (await readFakeAgentLaunches(home)).length).toBe(count);
  return readFakeAgentLaunches(home);
}

// session の ID が agent から分かるまで待つ。分かるまでは resume できない。
async function waitForResolvedSessions(context: E2eContext, count: number): Promise<void> {
  await expect
    .poll(async () =>
      (await readTopics(context)).topics[0].sessions.filter(
        (session) => session.agentSessionId !== null,
      ),
    )
    .toHaveLength(count);
}

function cardSessionRows(window: Page, topicName: string): Locator {
  return topicCard(window, topicName).getByRole("list", { name: "Sessions" }).getByRole("listitem");
}

test("Home から別々の provider の session を作って並べて動かせ、repo のルートで topic の案内付きで起動する", async () => {
  const context = await createE2eContext();
  let fixture: SessionsFixture | null = null;
  try {
    fixture = await launchWithTopic(context);
    const { window, repoDir, topicId } = fixture;
    await expect(sessionHome(window).getByRole("heading")).toHaveText(["New session"]);

    await startSession(window, "Codex");
    await startSession(window, "Claude");

    await expect(terminalRuntimeTabs(window)).toHaveCount(2);
    await expect(cardSessionRows(window, "Sessions")).toHaveCount(2);
    await expect(
      cardSessionRows(window, "Sessions").getByLabel(/session active/),
    ).toHaveCount(2);
    await terminalHomeTab(window).click();
    await expect(sessionRows(window)).toHaveCount(2);

    const launches = await waitForLaunches(context.tmpHome, 2);
    expect(launches.map((entry) => entry.provider)).toEqual(["codex", "claude"]);
    for (const entry of launches) {
      expect(entry.cwd).toBe(repoDir);
      expect(entry.topicId).toBe(topicId);
      // 競合しうる変更や PR では専用の worktree を切るように案内する。
      expect(entry.args.join(" ")).toContain("create a dedicated worktree with `git worktree add`");
    }
  } finally {
    await closeYuru(fixture?.app ?? null);
    await context.cleanup();
  }
});

test("session の最新メッセージと活動状態がカードとタブに同期し、× で inactive になり Home から resume できる", async () => {
  test.setTimeout(60_000);
  const context = await createE2eContext();
  let fixture: SessionsFixture | null = null;
  try {
    fixture = await launchWithTopic(context);
    const { window } = fixture;
    await startSession(window, "Codex");
    await waitForResolvedSessions(context, 1);

    await typeLine(window, "say Hello from the fake agent");
    const row = cardSessionRows(window, "Sessions");
    await expect(row).toHaveText("Hello from the fake agent", { timeout: 10_000 });
    const tab = window.getByRole("main").getByRole("tab", { name: "Hello from the fake agent" });
    await expect(tab).toBeVisible();
    await expect(row.getByLabel("Codex session active · working")).toBeVisible();
    await expect(tab.getByLabel("Codex session active · working")).toBeVisible();
    await expect(row.getByLabel("Codex session active · waiting")).toBeVisible({ timeout: 10_000 });

    // × で runtime を止めると、タブから消えて inactive になり、Home に戻る。
    await window
      .getByRole("main")
      .getByRole("button", { name: "Kill runtime: Hello from the fake agent" })
      .click();
    await expect(terminalRuntimeTabs(window)).toHaveCount(0);
    await expect(terminalHomeTab(window)).toHaveAttribute("aria-selected", "true");
    await expect(row.getByLabel("Codex session inactive")).toBeVisible();
    await expect(sessionRows(window)).toHaveText([/Hello from the fake agent.*inactive/]);

    // Home の行を押すと resume してタブに戻る。
    await sessionButton(window, /Hello from the fake agent/).click();
    await expect(terminalRuntimeTabs(window)).toHaveCount(1);
    await expect(terminal(window)).toContainText("FAKE_CODEX resumed", { timeout: 10_000 });
    await expect(row.getByLabel(/Codex session active/)).toBeVisible();
    const launches = await waitForLaunches(context.tmpHome, 2);
    expect(launches[1]).toMatchObject({ kind: "resume", sessionId: launches[0].sessionId });
  } finally {
    await closeYuru(fixture?.app ?? null);
    await context.cleanup();
  }
});

test("同じ inactive session を同時に resume しても runtime は 1 つだけ起動する", async () => {
  test.setTimeout(60_000);
  const context = await createE2eContext();
  let fixture: SessionsFixture | null = null;
  try {
    fixture = await launchWithTopic(context);
    const { window, topicId } = fixture;
    await startSession(window, "Codex");
    await waitForResolvedSessions(context, 1);
    await window.getByRole("main").getByRole("button", { name: /^Kill runtime: / }).click();
    await expect(terminalRuntimeTabs(window)).toHaveCount(0);
    const [{ sessionId }] = (await readTopics(context)).topics[0].sessions;

    const results = await window.evaluate(
      ({ targetTopicId, targetSessionId }) =>
        Promise.all([
          window.yuru.invoke("sessions:resume", targetTopicId, targetSessionId),
          window.yuru.invoke("sessions:resume", targetTopicId, targetSessionId),
        ]),
      { targetTopicId: topicId, targetSessionId: sessionId },
    );

    const started = results.flatMap((result) => (result.ok ? [result.data] : []));
    const rejected = results.flatMap((result) => (result.ok ? [] : [result.error]));
    expect(started.length).toBeGreaterThan(0);
    expect(new Set(started.map((data) => data.terminalRuntimeId)).size).toBe(1);
    for (const error of rejected) {
      expect(error).toEqual({ kind: "already-starting" });
    }
    await expect(terminalRuntimeTabs(window)).toHaveCount(1);
    const sessions = await readLiveValue<TopicSessions>(window, "sessions:topicSessions", [topicId]);
    expect(sessions.sessions.map((session) => session.terminalRuntimeId)).toEqual([
      started[0].terminalRuntimeId,
    ]);
    const launches = await waitForLaunches(context.tmpHome, 2);
    expect(launches.map((entry) => entry.kind)).toEqual(["start", "resume"]);
  } finally {
    await closeYuru(fixture?.app ?? null);
    await context.cleanup();
  }
});

test("session のプロセスが自分で終わると inactive になり、全部止まると Home が選ばれる", async () => {
  const context = await createE2eContext();
  let fixture: SessionsFixture | null = null;
  try {
    fixture = await launchWithTopic(context);
    const { window } = fixture;
    await startSession(window, "Codex");
    await waitForResolvedSessions(context, 1);

    await typeLine(window, "exit");

    await expect(terminalRuntimeTabs(window)).toHaveCount(0, { timeout: 10_000 });
    await expect(terminalHomeTab(window)).toHaveAttribute("aria-selected", "true");
    await expect(
      cardSessionRows(window, "Sessions").getByLabel("Codex session inactive"),
    ).toBeVisible();
  } finally {
    await closeYuru(fixture?.app ?? null);
    await context.cleanup();
  }
});

test("止まっている session だけを Home から topic の外へ detach できる", async () => {
  const context = await createE2eContext();
  let fixture: SessionsFixture | null = null;
  try {
    fixture = await launchWithTopic(context);
    const { window } = fixture;
    await startSession(window, "Codex");
    await startSession(window, "Codex");
    await waitForResolvedSessions(context, 2);
    await window.getByRole("main").getByRole("button", { name: /^Kill runtime: / }).first().click();
    await expect(terminalRuntimeTabs(window)).toHaveCount(1);

    await terminalHomeTab(window).click();
    const detachButtons = sessionRows(window).getByRole("button", { name: "Detach" });
    // 動いている session には Detach を出さない。
    await expect(detachButtons).toHaveCount(1);
    await detachButtons.click();

    await expect(sessionRows(window)).toHaveCount(1);
    await expect(cardSessionRows(window, "Sessions")).toHaveCount(1);
    await expect.poll(async () => (await readTopics(context)).topics[0].sessions).toHaveLength(1);
    // agent の会話履歴は残る。
    const launches = await readFakeAgentLaunches(context.tmpHome);
    expect(launches).toHaveLength(2);
  } finally {
    await closeYuru(fixture?.app ?? null);
    await context.cleanup();
  }
});

test("タブをドラッグすると Home とカードの session の並びも変わり、topics.json に残る", async () => {
  test.setTimeout(60_000);
  const context = await createE2eContext();
  let fixture: SessionsFixture | null = null;
  try {
    fixture = await launchWithTopic(context);
    const { window } = fixture;
    await startSession(window, "Codex");
    await waitForResolvedSessions(context, 1);
    await typeLine(window, "say first session");
    await startSession(window, "Codex");
    await waitForResolvedSessions(context, 2);
    await typeLine(window, "say second session");
    const tabs = terminalRuntimeTabs(window);
    await expect(tabs).toHaveText(["first session", "second session"], { timeout: 10_000 });
    const sessionIdsBefore = (await readTopics(context)).topics[0].sessions.map(
      (session) => session.sessionId,
    );

    const firstBox = await tabs.nth(0).boundingBox();
    const secondBox = await tabs.nth(1).boundingBox();
    const y = secondBox!.y + secondBox!.height / 2;
    await window.mouse.move(secondBox!.x + secondBox!.width / 2, y);
    await window.mouse.down();
    await window.mouse.move(firstBox!.x + firstBox!.width / 2, y, { steps: 8 });
    await window.mouse.up();

    await expect(tabs).toHaveText(["second session", "first session"]);
    await expect(cardSessionRows(window, "Sessions")).toHaveText(["second session", "first session"]);
    await terminalHomeTab(window).click();
    await expect(sessionRows(window)).toHaveText([/^second session/, /^first session/]);
    await expect
      .poll(async () =>
        (await readTopics(context)).topics[0].sessions.map((session) => session.sessionId),
      )
      .toEqual([...sessionIdsBefore].reverse());
  } finally {
    await closeYuru(fixture?.app ?? null);
    await context.cleanup();
  }
});

test("yuru CLI で始めた子 session は同じ topic に加わり、yuru を通さない起動は session にならない", async () => {
  test.setTimeout(60_000);
  const context = await createE2eContext();
  let fixture: SessionsFixture | null = null;
  try {
    fixture = await launchWithTopic(context);
    const { window, topicId } = fixture;
    await startSession(window, "Codex");
    await waitForResolvedSessions(context, 1);

    await typeLine(window, "child codex Write the release notes");
    await expect(terminal(window)).toContainText(`Created codex session in topic ${topicId}`, {
      timeout: 10_000,
    });
    await expect(cardSessionRows(window, "Sessions")).toHaveCount(2);
    // 子 session のタブは増えるが、表示中のタブは変わらない。
    await expect(terminalRuntimeTabs(window)).toHaveCount(2);
    await expect(terminalRuntimeTabs(window).first()).toHaveAttribute("aria-selected", "true");
    await expect(sidebar(window).getByRole("option")).toHaveCount(2);
    const launches = await waitForLaunches(context.tmpHome, 2);
    expect(launches[1]).toMatchObject({ kind: "start", topicId });
    expect(launches[1].args).toContain("Write the release notes");

    // --new-topic を付けると、同じ topic には加えず、指定した名前で新しい topic を作って始める。
    await typeLine(
      window,
      fakeYuruCommand([
        "session",
        "create",
        "--provider",
        "claude",
        "--new-topic",
        "Follow-up task",
        "--prompt",
        "Investigate the failure",
      ]),
    );
    await expect(topicCard(window, "Follow-up task")).toBeVisible({ timeout: 10_000 });
    await expect(cardSessionRows(window, "Follow-up task")).toHaveCount(1);
    await expect(cardSessionRows(window, "Sessions")).toHaveCount(2);
    const afterNewTopicLaunches = await waitForLaunches(context.tmpHome, 3);
    const createdTopic = (await readTopics(context)).topics.find(
      (topic) => topic.name === "Follow-up task",
    );
    expect(createdTopic).toBeDefined();
    expect(afterNewTopicLaunches[2]).toMatchObject({
      kind: "start",
      provider: "claude",
      topicId: createdTopic!.id,
    });
    expect(afterNewTopicLaunches[2].args.at(-1)?.trim()).toBe("Investigate the failure");

    // CLI から作成した新規 topic を開くと、Home ではなくその session タブが最初から選ばれる。
    await topicCard(window, "Follow-up task").click();
    await expect(terminalRuntimeTabs(window)).toHaveCount(1);
    await expect(terminalRuntimeTabs(window).first()).toHaveAttribute("aria-selected", "true");
    await expect(terminalHomeTab(window)).toHaveAttribute("aria-selected", "false");
    await expect(terminal(window)).toContainText("FAKE_CLAUDE started", { timeout: 10_000 });

    // main の素のターミナルで agent の CLI を直接起動しても、どの topic の session にもならない。
    await mainCard(window).click();
    await expect(terminal(window)).toBeVisible({ timeout: 10_000 });
    await typeLine(window, "codex");
    await waitForLaunches(context.tmpHome, 4);
    await topicCard(window, "Sessions").click();
    await expect(cardSessionRows(window, "Sessions")).toHaveCount(2);
    await expect(terminalRuntimeTabs(window)).toHaveCount(2);
    expect((await readTopics(context)).topics).toHaveLength(2);
  } finally {
    await closeYuru(fixture?.app ?? null);
    await context.cleanup();
  }
});

test("rate limit で止まった session にはバーを出し、解除されると消える", async () => {
  const context = await createE2eContext();
  let fixture: SessionsFixture | null = null;
  try {
    fixture = await launchWithTopic(context);
    const { app, window, topicId } = fixture;
    await recordLiveSubscriptions(app, window);
    await startSession(window, "Codex");
    const sessions = await readLiveValue<TopicSessions>(window, "sessions:topicSessions", [topicId]);
    const runtimeId = sessions.sessions[0].terminalRuntimeId;

    const bar = window.getByRole("main").getByText("Codex limit reached", { exact: false });
    await expect(async () => {
      await pushLiveValue(app, "rateLimit:stop", [runtimeId], {
        provider: "codex",
        resetsAt: null,
        continueWhenReset: false,
      });
      await expect(bar).toBeVisible({ timeout: 1000 });
    }).toPass();
    await expect(window.getByRole("main")).toContainText("Reset time unavailable");

    await pushLiveValue(app, "rateLimit:stop", [runtimeId], null);
    await expect(bar).toHaveCount(0);
  } finally {
    await closeYuru(fixture?.app ?? null);
    await context.cleanup();
  }
});
