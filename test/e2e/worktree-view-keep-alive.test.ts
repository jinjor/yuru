import { expect, test, type ElectronApplication, type Page } from "playwright/test";
import { execFile } from "node:child_process";
import { readdir, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import path from "node:path";
import type { WorktreeSessions } from "../../src/shared/sessions";
import type { RepoListItem } from "../../src/shared/worktrees";
import {
  closeYuru,
  createCommittedRepo,
  createE2eContext,
  createGitWorktree,
  expectPreviewPath,
  git,
  launchWindow,
  openMainTerminal,
  pushLiveValue,
  readLiveValue,
  recordLiveSubscriptions,
  registerRepo,
  seedCodexHome,
  visibleWorktreeView,
  worktreeCard,
} from "./helpers";

const execFileAsync = promisify(execFile);

test("worktree の表示状態は session の有無に関わらず保持され、hidden 中の更新・終了・削除に追従する", async () => {
  test.setTimeout(120_000);
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      "README.md": "# keep alive e2e\n",
      "src/kept.ts": "export const value = 'before';\n",
    });
    const idleWorktreePath = await createGitWorktree(context, repoDir, "keep-alive-idle");
    const activeWorktreePath = await createGitWorktree(context, repoDir, "keep-alive-active");
    await registerRepo(context, repoDir, [
      { worktreePath: idleWorktreePath },
      { worktreePath: activeWorktreePath },
    ]);
    await seedCodexHome(context.tmpHome, repoDir);

    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await recordLiveSubscriptions(app, window);
    const sessionView = visibleWorktreeView(window);

    await worktreeCard(window, "keep-alive-active").click();
    await sessionView.locator(".new-session-action", { hasText: "Codex" }).click();
    await expect(sessionView.locator(".xterm")).toContainText("OpenAI Codex", {
      timeout: 30_000,
    });
    await window.waitForTimeout(1_000);
    await expect(
      worktreeCard(window, "keep-alive-active").locator(
        '[aria-label="Codex primary session active · waiting"]',
      ),
    ).toBeVisible({ timeout: 15_000 });

    await sessionView.locator(".panel-tabs .tab", { hasText: "Files" }).click();
    await sessionView.locator(".file-tree-row", { hasText: "src" }).click();
    await sessionView.locator(".file-tree-row", { hasText: "kept.ts" }).click();
    await expectPreviewPath(window, "src/kept.ts");

    await worktreeCard(window, "keep-alive-idle").click();
    await expect(sessionView.locator(".terminal-session-start")).toBeVisible();
    // ExplorerPanel の Changes/Files/Search は常に同時に mount されているため、
    // FilesPane の "No files" 空状態と .empty-state クラスが衝突する。ChangesPane 側に絞る。
    await expect(sessionView.locator(".changes-list .empty-state")).toBeVisible();
    // mount 直後の git state 取得が render count に混ざらないよう完了を待つ。
    await window.waitForTimeout(500);

    const ids = await readKeepAliveIds(window);
    await resetRenderCounts(window, [ids.main, ids.idle, ids.active]);
    const marker = "HIDDEN_PUSH_REACHED_SIDEBAR";
    const worktreeSessions = await readLiveValue<WorktreeSessions>(
      window,
      "sessions:worktreeSessions",
      [ids.active],
    );
    await pushLiveValue(app, "sessions:worktreeSessions", [ids.active], {
      ...worktreeSessions,
      primarySessions: worktreeSessions.primarySessions.map((session) => ({
        ...session,
        preview: marker,
      })),
    });

    // 値は購読している active worktree のカードにだけ届く。WorktreeView は表示中の
    // idle も、購読が止まっている hidden の active / main も再描画されない。
    await expect(
      worktreeCard(window, "keep-alive-active").locator(".task-worktree-session-preview"),
    ).toContainText(marker);
    expect(await readRenderCount(window, ids.active)).toBe(0);
    expect(await readRenderCount(window, ids.idle)).toBe(0);
    expect(await readRenderCount(window, ids.main)).toBe(0);

    await writeFile(
      path.join(activeWorktreePath, "src/kept.ts"),
      "export const value = 'changed while hidden';\n",
    );
    await worktreeCard(window, "keep-alive-active").click();

    // preview・Files tab・展開済み directory は同じ instance の local state のまま残る。
    await expectPreviewPath(window, "src/kept.ts");
    await expect(
      sessionView.locator(".panel-tabs .tab.selected", { hasText: "Files" }),
    ).toBeVisible();
    await expect(sessionView.locator(".file-tree-name", { hasText: "kept.ts" })).toBeVisible();

    // 復帰時に購読し直して今の値が届き、hidden 中の変更へ 1 周期以内に追いつく。
    await sessionView.locator(".panel-tabs .tab", { hasText: "Changes" }).click();
    const changedFile = sessionView.locator(".change-item", { hasText: "kept.ts" });
    await expect(changedFile).toBeVisible({ timeout: 4_000 });
    await changedFile.click();
    await expect(sessionView.locator(".source-line.diff-added")).toContainText(
      "changed while hidden",
    );

    // session の無い worktree でも、切り替えて戻ると Files の展開・preview が残る
    // (keep-alive の単位は worktree であって session ではない)。
    await worktreeCard(window, "keep-alive-idle").click();
    await sessionView.locator(".panel-tabs .tab", { hasText: "Files" }).click();
    await sessionView.locator(".file-tree-row", { hasText: "src" }).click();
    await sessionView.locator(".file-tree-row", { hasText: "kept.ts" }).click();
    await expectPreviewPath(window, "src/kept.ts");
    await worktreeCard(window, "keep-alive-active").click();
    await worktreeCard(window, "keep-alive-idle").click();
    await expect(
      sessionView.locator(".panel-tabs .tab.selected", { hasText: "Files" }),
    ).toBeVisible();
    await expectPreviewPath(window, "src/kept.ts");

    // session が hidden 中に終了しても、worktree は訪問済みとして生き続けるので instance は
    // 破棄されない。terminal だけ死んだ runtime を指さず start surface に戻るが、
    // Explorer 側の状態 (active worktree の Changes タブ・開いていた diff) は残る。
    const preparation = await window.evaluate((worktreeId) => {
      return window.yuru.invoke("worktrees:prepareRemoval", worktreeId, true);
    }, ids.active);
    expect(preparation.ok).toBe(true);
    const stoppedCard = worktreeCard(window, "keep-alive-active");
    await expect(stoppedCard.locator('[aria-label^="Codex primary session active"]')).toHaveCount(
      0,
    );
    await expect(stoppedCard).toContainText("no session");
    await stoppedCard.click();
    await expect(sessionView.locator(".terminal-session-start")).toBeVisible();
    await expect(sessionView.locator(".new-session-action", { hasText: "Codex" })).toBeVisible();
    await expect(sessionView.locator(".xterm")).toHaveCount(0);
    await expect(
      sessionView.locator(".panel-tabs .tab.selected", { hasText: "Changes" }),
    ).toBeVisible();
    await expect(sessionView.locator(".source-line.diff-added")).toContainText(
      "changed while hidden",
    );

    // 削除直前の表示状態を作り、同じ path/name で作り直しても前の instance を引き継がないことを確認する。
    await sessionView.locator(".panel-tabs .tab", { hasText: "Files" }).click();
    await sessionView.locator(".file-tree-row", { hasText: "README.md" }).click();
    await expectPreviewPath(window, "README.md");

    git(["worktree", "remove", "--force", activeWorktreePath], repoDir);
    await expect(worktreeCard(window, "keep-alive-active")).toHaveCount(0);
    git(["branch", "-D", "keep-alive-active"], repoDir);
    git(["worktree", "add", "-b", "keep-alive-active", activeWorktreePath], repoDir);
    await expect(worktreeCard(window, "keep-alive-active")).toBeVisible();
    await worktreeCard(window, "keep-alive-active").click();

    await expect(
      sessionView.locator(".panel-tabs .tab.selected", { hasText: "Changes" }),
    ).toBeVisible();
    await expect(sessionView.locator(".preview-panel")).toHaveCount(0);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("同一 worktree 内で Files ⇄ Changes ⇄ Search を往復しても展開・検索語が残る", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      "README.md": "# tab keep-alive e2e\n",
      "src/needle.ts": "export const YURU_TAB_KEEPALIVE_NEEDLE = true;\n",
    });
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openMainTerminal(window);
    const sessionView = visibleWorktreeView(window);

    // Files: src を展開する
    await sessionView.locator(".panel-tabs .tab", { hasText: "Files" }).click();
    await sessionView.locator(".file-tree-row", { hasText: "src" }).click();
    await expect(sessionView.locator(".file-tree-name", { hasText: "needle.ts" })).toBeVisible();

    // Changes を経由して Search を開き、検索語を入力する
    await sessionView.locator(".panel-tabs .tab", { hasText: "Changes" }).click();
    await sessionView.locator(".panel-tabs .tab", { hasText: "Search" }).click();
    await sessionView
      .locator(".code-search-input-wrap .text-input")
      .fill("YURU_TAB_KEEPALIVE_NEEDLE");
    await expect(sessionView.locator(".code-search-status")).toContainText("1 matches", {
      timeout: 10_000,
    });

    // Files に戻ると展開状態が残っている (unmount されていない)
    await sessionView.locator(".panel-tabs .tab", { hasText: "Files" }).click();
    await expect(sessionView.locator(".file-tree-name", { hasText: "needle.ts" })).toBeVisible();

    // Search に戻ると検索語・結果が残っている (再検索し直しにならない)
    await sessionView.locator(".panel-tabs .tab", { hasText: "Search" }).click();
    await expect(sessionView.locator(".code-search-input-wrap .text-input")).toHaveValue(
      "YURU_TAB_KEEPALIVE_NEEDLE",
    );
    await expect(sessionView.locator(".code-search-status")).toContainText("1 matches");

    // 検索結果は取得した時点のスナップショットとして扱う: 裏でマッチが増えるファイル変更が
    // あっても、query を打ち直さない限りタブに戻っただけでは再検索しない。
    // (再検索すれば "YURU_TAB_KEEPALIVE_NEEDLE" を含む行が2行になり 2 matches になるはず)
    await writeFile(
      path.join(repoDir, "src/needle.ts"),
      "export const YURU_TAB_KEEPALIVE_NEEDLE = true;\nexport const YURU_TAB_KEEPALIVE_NEEDLE_2 = true;\n",
    );
    await sessionView.locator(".panel-tabs .tab", { hasText: "Files" }).click();
    await sessionView.locator(".panel-tabs .tab", { hasText: "Search" }).click();
    await expect(sessionView.locator(".code-search-status")).toContainText("1 matches");
    await expect(sessionView.locator(".code-search-match-row")).toHaveCount(1);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("訪問済み worktree で外部 API から開始した session をタブから表示する", async () => {
  test.setTimeout(60_000);
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    const worktreePath = await createGitWorktree(context, repoDir, "keep-alive-external");
    await registerRepo(context, repoDir, [{ worktreePath }]);
    await seedCodexHome(context.tmpHome, repoDir);

    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    const sessionView = visibleWorktreeView(window);
    const card = worktreeCard(window, "keep-alive-external");

    // session がない状態で一度訪問し、WorktreeView の shell を keep-alive 対象にする。
    await card.click();
    await expect(sessionView.locator(".terminal-session-start")).toBeVisible();
    await openMainTerminal(window);

    const runDir = path.join(context.yuruHome, "run");
    await expect
      .poll(async () => (await readdir(runDir)).filter((name) => name.endsWith(".sock")))
      .toHaveLength(1);
    const socketName = (await readdir(runDir)).find((name) => name.endsWith(".sock"));
    if (!socketName) {
      throw new Error("Yuru API socket was not found");
    }

    await execFileAsync(
      process.execPath,
      [
        path.join(context.repoRoot, "scripts/yuru-cli/index.mjs"),
        "session",
        "create",
        "--worktree",
        worktreePath,
        "--provider",
        "codex",
      ],
      {
        cwd: context.repoRoot,
        env: {
          ...process.env,
          HOME: context.tmpHome,
          YURU_API_SOCKET: path.join(runDir, socketName),
          YURU_HOME: context.yuruHome,
        },
      },
    );
    await expect(card.locator('[aria-label^="Codex primary session active"]')).toBeVisible({
      timeout: 15_000,
    });

    // 外部開始ではこの WorktreeView の startTerminalRuntime を通らないため、現在タブは
    // ホームのまま変えない。runtime は props からタブに追加され、そこから選択できる。
    await card.click();
    await expect(sessionView.locator(".terminal-session-start")).toBeVisible();
    await sessionView.locator(".session-tab:not(.session-tab-home)").click();
    await expect(sessionView.locator(".xterm")).toContainText("OpenAI Codex", {
      timeout: 15_000,
    });
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

async function readKeepAliveIds(window: Page): Promise<{
  main: string;
  idle: string;
  active: string;
}> {
  const repo = (await readLiveValue<RepoListItem[]>(window, "worktrees:repoList", []))[0];
  const idle = repo?.taskWorktrees.find((worktree) => worktree.name === "keep-alive-idle");
  const active = repo?.taskWorktrees.find((worktree) => worktree.name === "keep-alive-active");
  if (!repo || !idle || !active) {
    throw new Error("keep-alive E2E worktrees are not listed");
  }
  return {
    main: repo.mainWorktree.worktreeId,
    idle: idle.worktreeId,
    active: active.worktreeId,
  };
}

function resetRenderCounts(window: Page, worktreeIds: string[]): Promise<void> {
  return window.evaluate((ids) => {
    window.__yuruWorktreeViewRenderCounts ??= {};
    for (const id of ids) {
      window.__yuruWorktreeViewRenderCounts[id] = 0;
    }
  }, worktreeIds);
}

function readRenderCount(window: Page, worktreeId: string): Promise<number> {
  return window.evaluate((id) => window.__yuruWorktreeViewRenderCounts?.[id] ?? 0, worktreeId);
}
