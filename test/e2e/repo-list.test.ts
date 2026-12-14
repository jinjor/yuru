import { expect, test, type ElectronApplication } from "playwright/test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  closeYuru,
  createCommittedRepo,
  createE2eContext,
  createEmptyRepo,
  createGitWorktree,
  errorsRow,
  git,
  gitOutput,
  launchWindow,
  primarySessionButton,
  primarySessionRows,
  readMetadata,
  registerRepo,
  repoGroup,
  repoGroups,
  seedClaudeStoredSession,
  sidebar,
  suggestedSession,
  suggestedSessions,
  worktreeCard,
  worktreeCards,
  writeMetadata,
} from "./helpers";

test("repo 未登録なら空状態とセッション未選択メッセージが出る", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;

    await expect(sidebar(window).getByText("No repositories", { exact: true })).toBeVisible();
    await expect(window.getByRole("main")).toContainText("Select a worktree");
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("登録済み repo は名前と path と main terminal カードを表示する", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;

    await expect(sidebar(window).getByRole("heading", { level: 3 })).toHaveText([
      path.basename(repoDir),
    ]);
    await expect(sidebar(window).getByText(repoDir, { exact: true })).toBeVisible();
    await expect(window.getByRole("button", { name: "New worktree" })).toBeEnabled();

    const mainCard = worktreeCard(window, "terminal");
    await expect(mainCard).toContainText("main");
    await expect(mainCard).toContainText("terminal");
    const headCommittedAt =
      Number(gitOutput(["show", "-s", "--format=%ct", "HEAD"], repoDir).trim()) * 1000;
    await expect(mainCard.getByRole("time")).toHaveText(formatHeadCommittedAt(headCommittedAt));
    await expect(worktreeCards(window)).toHaveCount(1);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

function formatHeadCommittedAt(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(
    date.getMinutes(),
  )}`;
}

test("コミット無し repo は main worktree を no commits 表示にする", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createEmptyRepo(context);
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;

    await expect(sidebar(window).getByRole("heading", { level: 3 })).toHaveText([
      path.basename(repoDir),
    ]);
    await expect(worktreeCard(window, "(no commits)")).toContainText("terminal");
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("複数 repo を登録するとそれぞれの repo 行を表示する", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const firstRepo = await createCommittedRepo(context);
    const secondRepo = await createCommittedRepo(context);
    await writeMetadata(context, {
      repos: [
        { id: "repo-1", repoPath: firstRepo },
        { id: "repo-2", repoPath: secondRepo },
      ],
      taskWorktrees: [],
    });
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;

    await expect(repoGroups(window)).toHaveCount(2);
    await expect(sidebar(window).getByText(firstRepo, { exact: true })).toBeVisible();
    await expect(sidebar(window).getByText(secondRepo, { exact: true })).toBeVisible();
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("branch・detached・metadata 無しの task worktree を一覧表示する", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    const featurePath = await createGitWorktree(context, repoDir, "feature/list-row");
    await createGitWorktree(context, repoDir, "unused-detached-name", {
      detached: true,
      worktreeName: "detached-row",
    });
    const head = gitOutput(["rev-parse", "--short=7", "HEAD"], repoDir).trim();
    await registerRepo(context, repoDir);

    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;

    const featureCard = worktreeCard(window, "feature/list-row");
    await expect(featureCard).toBeVisible();
    await expect(featureCard.locator(".lucide-git-branch")).toBeVisible();
    await expect(featureCard).toContainText("no session");
    await expect(featureCard).toHaveAttribute("title", featurePath);
    await expect(worktreeCard(window, `detached @ ${head}`)).toBeVisible();
    await expect(worktreeCards(window)).toHaveCount(3);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("task worktree を path の辞書順ではなく作成順で表示する", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    const worktreesDir = await mkdtemp(path.join(tmpdir(), "yuru-e2e-ordered-worktrees-"));
    context.addCleanupDir(worktreesDir);
    for (const branch of ["z-created-first", "a-created-second", "m-created-third"]) {
      git(["worktree", "add", "-b", branch, path.join(worktreesDir, branch)], repoDir);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await registerRepo(context, repoDir);

    const launched = await launchWindow(context);
    app = launched.app;

    // カードの文字は worktree 名から始まり、その後に session の状態などが続く。
    await expect(worktreeCards(launched.window)).toHaveText([
      /^main/,
      /^z-created-first/,
      /^a-created-second/,
      /^m-created-third/,
    ]);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("provider store から primary と suggested Claude session の概要を表示する", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    const primaryPath = await createGitWorktree(context, repoDir, "primary-row");
    const suggestedPath = await createGitWorktree(context, repoDir, "suggested-row");
    const primarySessionId = await seedClaudeStoredSession(context.tmpHome, {
      project: primaryPath,
      preview: "Primary preview from store",
    });
    await seedClaudeStoredSession(context.tmpHome, {
      project: suggestedPath,
      preview: "Suggested preview from store",
      cwdEvidence: suggestedPath,
    });
    await registerRepo(context, repoDir, [
      {
        worktreePath: primaryPath,
        primarySessions: [{ provider: "claude", agentSessionId: primarySessionId }],
      },
    ]);

    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;

    const primaryCard = worktreeCard(window, "Primary preview from store");
    await expect(
      primaryCard.getByLabel("Claude primary session inactive", { exact: true }),
    ).toBeVisible();

    const suggestedCard = worktreeCard(window, "suggested-row");
    await expect(suggestedCard).toContainText("no session");
    await suggestedCard.click();
    await expect(suggestedSession(window, "Suggested preview from store")).toBeVisible();
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("suggested session が複数ある worktree はホームに全件を並べる", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    const worktreePath = await createGitWorktree(context, repoDir, "many-suggestions");
    await seedClaudeStoredSession(context.tmpHome, {
      project: worktreePath,
      preview: "First suggested preview",
      cwdEvidence: worktreePath,
    });
    await seedClaudeStoredSession(context.tmpHome, {
      project: worktreePath,
      preview: "Second suggested preview",
      cwdEvidence: worktreePath,
    });
    await registerRepo(context, repoDir);

    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;

    const card = worktreeCard(window, "many-suggestions");
    await card.click();
    await expect(suggestedSessions(window)).toHaveCount(2);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("provider store から消えた primary session は通知して detach される", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    const worktreePath = await createGitWorktree(context, repoDir, "missing-primary");
    await registerRepo(context, repoDir, [
      {
        worktreePath,
        primarySessions: [
          { provider: "claude", agentSessionId: "missing-claude-session" },
          { provider: "codex", agentSessionId: "missing-codex-session" },
        ],
      },
    ]);

    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;

    const card = worktreeCard(window, "(no messages)");
    await expect(card.getByLabel("Claude primary session inactive", { exact: true })).toBeVisible();
    // 選択では resume しないため、detach は Terminal からの明示 resume で起こる。
    await card.click();
    await primarySessionButton(window, "Claude").click();

    const claudeToast = window.getByRole("alert").filter({
      hasText: "claude session missing-claude-session was not found in saved conversations.",
    });
    await expect(claudeToast).toContainText("This session no longer exists.");

    await expect(primarySessionRows(window).filter({ hasText: "Claude" })).toHaveCount(0);
    await expect(primarySessionRows(window).filter({ hasText: "Codex" })).toBeVisible();
    await expect(errorsRow(window).getByLabel(/ errors$/)).toHaveText("1");

    await claudeToast.getByRole("button", { name: "Dismiss notification" }).click();
    await expect(window.getByRole("alert")).toHaveCount(0);

    await primarySessionButton(window, "Codex").click();
    await expect(
      window.getByRole("alert").filter({
        hasText: "codex session missing-codex-session was not found in saved conversations.",
      }),
    ).toBeVisible();
    await expect(window.getByRole("alert")).toHaveCount(0, { timeout: 7_000 });

    await expect(worktreeCard(window, "missing-primary")).toContainText("no session");
    const metadata = await readMetadata(context);
    expect(metadata.taskWorktrees[0].primarySessions).toEqual([]);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("repo 行をドラッグすると並びが変わり metadata にも保存される", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const firstRepo = await createCommittedRepo(context);
    const secondRepo = await createCommittedRepo(context);
    await writeMetadata(context, {
      repos: [
        { id: "repo-1", repoPath: firstRepo },
        { id: "repo-2", repoPath: secondRepo },
      ],
      taskWorktrees: [],
    });
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;

    await expect(repoGroups(window)).toContainText([firstRepo, secondRepo]);

    const secondRow = repoGroup(window, secondRepo).getByRole("heading", {
      name: path.basename(secondRepo),
      exact: true,
    });
    const firstGroupBox = await repoGroup(window, firstRepo).boundingBox();
    const secondRowBox = await secondRow.boundingBox();
    expect(firstGroupBox).not.toBeNull();
    expect(secondRowBox).not.toBeNull();
    const startX = secondRowBox!.x + secondRowBox!.width / 2;
    const startY = secondRowBox!.y + secondRowBox!.height / 2;
    await window.mouse.move(startX, startY);
    await window.mouse.down();
    // 1 つ目の repo group の高さの分だけ上へ動かすと、先頭に落ちる。
    await window.mouse.move(startX, startY - firstGroupBox!.height, { steps: 8 });
    await window.mouse.up();

    await expect(repoGroups(window)).toContainText([secondRepo, firstRepo]);
    await expect
      .poll(async () => (await readMetadata(context)).repos.map((repo) => repo.id))
      .toEqual(["repo-2", "repo-1"]);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("repo 行を HTML プレビューの上までドラッグして離しても並び替わる", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const firstRepo = await createCommittedRepo(context, {
      "index.html": "<!doctype html>\n<html><body><p>mock</p></body></html>\n",
    });
    const secondRepo = await createCommittedRepo(context);
    await writeMetadata(context, {
      repos: [
        { id: "repo-1", repoPath: firstRepo },
        { id: "repo-2", repoPath: secondRepo },
      ],
      taskWorktrees: [],
    });
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;

    await repoGroup(window, firstRepo).getByRole("option", { name: "main" }).click();
    await window.getByRole("tab", { name: "Files", exact: true }).click();
    await window.getByRole("treeitem", { name: "index.html", exact: true }).click();
    const preview = window.getByTitle(/^Preview of /);
    await expect(preview).toBeVisible();

    const firstRowBox = await repoGroup(window, firstRepo)
      .getByRole("heading", { name: path.basename(firstRepo), exact: true })
      .boundingBox();
    const secondGroupBox = await repoGroup(window, secondRepo).boundingBox();
    const previewBox = await preview.boundingBox();
    expect(firstRowBox).not.toBeNull();
    expect(secondGroupBox).not.toBeNull();
    expect(previewBox).not.toBeNull();
    const startX = firstRowBox!.x + firstRowBox!.width / 2;
    const startY = firstRowBox!.y + firstRowBox!.height / 2;
    // 2 つ目の repo group の高さの分だけ下へ動かすと末尾に落ちる。離す位置は横にずらして
    // プレビューの iframe の上にする。
    const dropX = previewBox!.x + previewBox!.width / 2;
    const dropY = startY + secondGroupBox!.height;
    expect(dropY).toBeGreaterThan(previewBox!.y);
    expect(dropY).toBeLessThan(previewBox!.y + previewBox!.height);

    await window.mouse.move(startX, startY);
    await window.mouse.down();
    await window.mouse.move(startX, startY + 10, { steps: 2 });
    await window.mouse.move(dropX, dropY, { steps: 8 });
    await window.mouse.up();

    await expect(repoGroups(window)).toContainText([secondRepo, firstRepo]);
    await expect
      .poll(async () => (await readMetadata(context)).repos.map((repo) => repo.id))
      .toEqual(["repo-2", "repo-1"]);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("最後の移動と同じフレームで離しても離した位置に並び替わる", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const firstRepo = await createCommittedRepo(context);
    const secondRepo = await createCommittedRepo(context);
    await writeMetadata(context, {
      repos: [
        { id: "repo-1", repoPath: firstRepo },
        { id: "repo-2", repoPath: secondRepo },
      ],
      taskWorktrees: [],
    });
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;

    await expect(repoGroups(window)).toContainText([firstRepo, secondRepo]);

    const firstGroupBox = await repoGroup(window, firstRepo).boundingBox();
    const secondRowBox = await repoGroup(window, secondRepo)
      .getByRole("heading", { name: path.basename(secondRepo), exact: true })
      .boundingBox();
    expect(firstGroupBox).not.toBeNull();
    expect(secondRowBox).not.toBeNull();

    // pointermove と pointerup を同じフレームで続けて起こす。ドラッグ開始のしきい値を
    // 越えるだけの移動の直後に一気に上まで動かして離しても、離した位置が使われる。
    await repoGroup(window, secondRepo)
      .getByRole("heading", { name: path.basename(secondRepo), exact: true })
      .evaluate(
        (row, { x, startY, thresholdY, endY }) => {
          const pointer = (type: string, clientY: number) =>
            new PointerEvent(type, {
              bubbles: true,
              cancelable: true,
              clientX: x,
              clientY,
              button: 0,
              buttons: type === "pointerup" ? 0 : 1,
              pointerId: 1,
              isPrimary: true,
            });
          row.dispatchEvent(pointer("pointerdown", startY));
          window.dispatchEvent(pointer("pointermove", thresholdY));
          window.dispatchEvent(pointer("pointermove", endY));
          window.dispatchEvent(pointer("pointerup", endY));
        },
        {
          x: secondRowBox!.x + secondRowBox!.width / 2,
          startY: secondRowBox!.y + secondRowBox!.height / 2,
          thresholdY: secondRowBox!.y + secondRowBox!.height / 2 - 6,
          endY: secondRowBox!.y + secondRowBox!.height / 2 - firstGroupBox!.height,
        },
      );

    await expect(repoGroups(window)).toContainText([secondRepo, firstRepo]);
    await expect
      .poll(async () => (await readMetadata(context)).repos.map((repo) => repo.id))
      .toEqual(["repo-2", "repo-1"]);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("worktree カードをドラッグすると並びが変わり metadata にも保存される", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    const worktreesDir = await mkdtemp(path.join(tmpdir(), "yuru-e2e-reorder-worktrees-"));
    context.addCleanupDir(worktreesDir);
    for (const branch of ["first", "second", "third"]) {
      git(["worktree", "add", "-b", branch, path.join(worktreesDir, branch)], repoDir);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await writeMetadata(context, {
      repos: [{ id: "repo-1", repoPath: repoDir }],
      taskWorktrees: [],
    });
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;

    // カードの文字は worktree 名から始まり、その後に session の状態などが続く。
    await expect(worktreeCards(window)).toHaveText([/^main/, /^first/, /^second/, /^third/]);

    const firstCardBox = await worktreeCard(window, "first").boundingBox();
    const thirdCardBox = await worktreeCard(window, "third").boundingBox();
    expect(firstCardBox).not.toBeNull();
    expect(thirdCardBox).not.toBeNull();
    const startX = thirdCardBox!.x + thirdCardBox!.width / 2;
    await window.mouse.move(startX, thirdCardBox!.y + thirdCardBox!.height / 2);
    await window.mouse.down();
    // 先頭の task worktree カードの位置まで上げると、その手前に落ちる。
    await window.mouse.move(startX, firstCardBox!.y + firstCardBox!.height / 2, { steps: 8 });
    await window.mouse.up();

    await expect(worktreeCards(window)).toHaveText([/^main/, /^third/, /^first/, /^second/]);
    // 並び替えは選択を変えない。
    await expect(sidebar(window).getByRole("option", { selected: true })).toHaveCount(0);
    await expect
      .poll(async () =>
        (await readMetadata(context)).repos[0].worktreeOrder?.map((worktreePath) =>
          path.basename(worktreePath),
        ),
      )
      .toEqual(["third", "first", "second"]);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});
