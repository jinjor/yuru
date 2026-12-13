import { expect, test, type ElectronApplication, type Page } from "playwright/test";
import {
  closeYuru,
  createCommittedRepo,
  createE2eContext,
  createGitWorktree,
  errorLog,
  errorsRow,
  findTaskWorktreeId,
  homeSection,
  launchWindow,
  registerRepo,
  sessionHome,
  worktreeCard,
} from "./helpers";

test("App の無関係な state 更新では WorktreeView を再描画しない", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    const worktreePath = await createGitWorktree(context, repoDir, "memo-task");
    await registerRepo(context, repoDir, [{ worktreePath }]);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;

    await worktreeCard(window, "memo-task").click();
    await expect(sessionHome(window)).toBeVisible();
    // providers の非同期取得が props に反映された後を基準にする。
    await expect(homeSection(window, "New session").getByRole("button").first()).toBeVisible();
    // mount 直後の git state 取得が render count に混ざらないよう、初回取得の完了を待つ。
    await window.waitForTimeout(500);
    const worktreeId = await findTaskWorktreeId(window, "memo-task");

    const before = await worktreeViewRenderCount(window, worktreeId);
    await errorsRow(window).click();
    await expect(errorLog(window)).toBeVisible();
    const after = await worktreeViewRenderCount(window, worktreeId);

    expect(after).toBe(before);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

function worktreeViewRenderCount(window: Page, worktreeId: string): Promise<number> {
  return window.evaluate(
    (id) =>
      (
        globalThis as typeof globalThis & {
          __yuruWorktreeViewRenderCounts?: Record<string, number>;
        }
      ).__yuruWorktreeViewRenderCounts?.[id] ?? 0,
    worktreeId,
  );
}
