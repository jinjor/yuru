import { expect, test, type ElectronApplication, type Page } from "playwright/test";
import {
  closeYuru,
  createCommittedRepo,
  createE2eContext,
  errorLog,
  errorsRow,
  launchWindow,
  newSessionButton,
  registerRepo,
  seedTopics,
  sessionHome,
  topicCard,
} from "./helpers";

test("App の無関係な state 更新では TopicView を再描画しない", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    const repoId = await registerRepo(context, repoDir);
    const [topicId] = await seedTopics(context, [{ repoId, name: "Memo" }]);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;

    await topicCard(window, "Memo").click();
    await expect(sessionHome(window)).toBeVisible();
    // providers の非同期取得が props に反映された後を基準にする。
    await expect(newSessionButton(window, "Claude")).toBeVisible();
    // mount 直後の git state 取得が render count に混ざらないよう、初回取得の完了を待つ。
    await window.waitForTimeout(500);

    const before = await topicViewRenderCount(window, topicId);
    await errorsRow(window).click();
    await expect(errorLog(window)).toBeVisible();
    const after = await topicViewRenderCount(window, topicId);

    expect(after).toBe(before);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

function topicViewRenderCount(window: Page, topicId: string): Promise<number> {
  return window.evaluate((id) => window.__yuruTopicViewRenderCounts?.[id] ?? 0, topicId);
}
