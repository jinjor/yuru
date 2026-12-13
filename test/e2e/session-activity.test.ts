import { expect, test, type ElectronApplication, type Page } from "playwright/test";
import {
  claudeHasAssistantReply,
  closeYuru,
  codexHasAssistantReply,
  createCommittedRepo,
  createE2eContext,
  createWorktreeDialog,
  launchWindow,
  newSessionButton,
  PROMPT_TYPE_DELAY_MS,
  registerRepo,
  seedClaudeHome,
  seedCodexHome,
  visibleWorktreeView,
  worktreeCard,
  type E2eContext,
} from "./helpers";

interface ProviderActivityE2e {
  id: "claude" | "codex";
  label: "Claude" | "Codex";
  branchName: string;
  modelCommandCompleteText: string;
  seedHome(home: string, trustedRepoPath: string): Promise<void>;
  hasAssistantReply(home: string, cwd: string): boolean;
  waitForReady(window: Page): Promise<void>;
}

const providers: ProviderActivityE2e[] = [
  {
    id: "claude",
    label: "Claude",
    branchName: "activity-claude",
    modelCommandCompleteText: "Set model to",
    seedHome: seedClaudeHome,
    hasAssistantReply: claudeHasAssistantReply,
    async waitForReady(window) {
      await expect(visibleWorktreeView(window).locator(".xterm")).toContainText("Claude Code", {
        timeout: 30_000,
      });
      await window.waitForTimeout(9000);
    },
  },
  {
    id: "codex",
    label: "Codex",
    branchName: "activity-codex",
    modelCommandCompleteText: "Model changed to",
    seedHome: (home, repoPath) => seedCodexHome(home, repoPath, "gpt-6-astra"),
    hasAssistantReply: (home) => codexHasAssistantReply(home),
    async waitForReady(window) {
      await expect(visibleWorktreeView(window).locator(".xterm")).toContainText("OpenAI Codex", {
        timeout: 30_000,
      });
      await window.waitForTimeout(1000);
    },
  },
];

for (const provider of providers) {
  test(`${provider.label}: active session の activity 表示を実 provider の状態から更新する`, async () => {
    test.setTimeout(provider.id === "codex" ? 180_000 : 120_000);
    const context = await createE2eContext();
    let app: ElectronApplication | null = null;
    try {
      const repoDir = await createCommittedRepo(context);
      await registerRepo(context, repoDir);
      await provider.seedHome(context.tmpHome, repoDir);

      const launched = await launchWindow(context);
      app = launched.app;
      const window = launched.window;

      await startWorktreeSession(window, provider);
      await expectActivity(window, provider, "waiting");
      if (provider.id === "codex") {
        await runIdleRedraw(app, window, provider);
      }

      await runNormalConversation(context, window, provider, repoDir);
      if (provider.id === "codex") {
        await runPermissionPrompt(window, provider);
      }
      await runModelCommand(window, provider);
      await runInterrupt(window, provider);
    } finally {
      await closeYuru(app);
      await context.cleanup();
    }
  });
}

async function runIdleRedraw(
  app: ElectronApplication,
  window: Page,
  provider: ProviderActivityE2e,
): Promise<void> {
  // ウィンドウをリサイズし、入力待ちの実 Codex に継続的な再描画を発生させる。
  // 出力が続く場合も、待機表示は点滅へ戻ってはいけない。
  const bounds = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].getBounds(),
  );
  try {
    for (let index = 0; index < 30; index += 1) {
      await app.evaluate(
        ({ BrowserWindow }, { width, height }) => {
          BrowserWindow.getAllWindows()[0].setSize(width, height);
        },
        { width: bounds.width + (index % 2) * 40, height: bounds.height },
      );
      await window.waitForTimeout(200);
      expect(await sessionDot(window, provider, "waiting").isVisible()).toBe(true);
    }
  } finally {
    await app.evaluate(({ BrowserWindow }, bounds) => {
      BrowserWindow.getAllWindows()[0].setBounds(bounds);
    }, bounds);
  }
}

async function startWorktreeSession(window: Page, provider: ProviderActivityE2e): Promise<void> {
  await window.getByRole("button", { name: "New worktree" }).click();
  await createWorktreeDialog(window)
    .getByRole("textbox", { name: "Branch name" })
    .fill(provider.branchName);
  await createWorktreeDialog(window).getByRole("button", { name: "Create", exact: true }).click();
  // worktree 作成後、Terminal の session start surface から provider を選ぶ。
  const sessionView = visibleWorktreeView(window);
  await newSessionButton(window, provider.label).click();
  await expect(sessionView.locator(".xterm")).toBeVisible({ timeout: 30_000 });
  await provider.waitForReady(window);
}

async function runNormalConversation(
  context: E2eContext,
  window: Page,
  provider: ProviderActivityE2e,
  repoDir: string,
): Promise<void> {
  const marker = `ACTIVITY_NORMAL_${provider.id.toUpperCase()}`;
  // marker は返答の末尾に置かせる。preview は最後の assistant メッセージだけを表示する
  // ため、返答が複数メッセージに分割されても末尾なら preview に残る。
  await submitPrompt(
    window,
    `List the numbers 1 to 20, one per line, then end your reply with ${marker}. Do not use tools.`,
  );
  await expectActivity(window, provider, "working", 30_000);
  await expect(() => {
    expect(provider.hasAssistantReply(context.tmpHome, repoDir)).toBe(true);
  }).toPass({ timeout: 90_000 });
  await expectActivity(window, provider, "waiting", 30_000);
  // カードのプレビューが、操作なしで最新の assistant メッセージに更新される
  await expect(worktreeCard(window, provider.branchName)).toContainText(marker, {
    timeout: 15_000,
  });
}

async function runModelCommand(window: Page, provider: ProviderActivityE2e): Promise<void> {
  await submitPrompt(window, "/model");
  await window.waitForTimeout(1000);
  await window.keyboard.press("Enter");
  if (provider.id === "codex") {
    await expect(visibleWorktreeView(window).locator(".xterm")).toContainText(
      "Select Reasoning Level",
      {
        timeout: 20_000,
      },
    );
    await window.keyboard.press("Enter");
  }
  await expect(visibleWorktreeView(window).locator(".xterm")).toContainText(
    provider.modelCommandCompleteText,
    {
      timeout: 20_000,
    },
  );
  await expectActivity(window, provider, "waiting", 20_000);
}

async function runPermissionPrompt(window: Page, provider: ProviderActivityE2e): Promise<void> {
  await submitPrompt(
    window,
    [
      "Run exactly this shell command and nothing else: curl -I https://example.com.",
      "Request escalated permissions before executing it.",
    ].join(" "),
  );
  await expectActivity(window, provider, "working", 30_000);
  await expect(visibleWorktreeView(window).locator(".xterm")).toContainText(
    "Would you like to run the following command?",
    { timeout: 60_000 },
  );
  // Codex keeps repainting the Action Required title and spinner while the
  // permission menu is open. That output must not make the session look busy.
  await expectActivity(window, provider, "waiting", 10_000);
  await window.keyboard.press("Escape");
  await expect(visibleWorktreeView(window).locator(".xterm")).toContainText("canceled", {
    timeout: 10_000,
  });
  await expectActivity(window, provider, "waiting", 20_000);
}

async function runInterrupt(window: Page, provider: ProviderActivityE2e): Promise<void> {
  const startedMarker = "ACTIVITY_INTERRUPT";
  await submitPrompt(
    window,
    [
      "First print the two words ACTIVITY and INTERRUPT separated by a single underscore.",
      "Then keep listing integers, one per line, until interrupted.",
      "Do not ask for confirmation and do not stop on your own.",
    ].join(" "),
  );
  await expectActivity(window, provider, "working", 30_000);
  await expect(visibleWorktreeView(window).locator(".xterm")).toContainText(startedMarker, {
    timeout: 30_000,
  });
  await visibleWorktreeView(window).locator(".xterm").click();
  await window.keyboard.press("Control+C");
  await expectActivity(window, provider, "waiting", 20_000);
}

async function submitPrompt(window: Page, prompt: string): Promise<void> {
  await visibleWorktreeView(window).locator(".xterm").click();
  await window.keyboard.type(prompt, { delay: PROMPT_TYPE_DELAY_MS });
  await window.waitForTimeout(300);
  await window.keyboard.press("Enter");
}

async function expectActivity(
  window: Page,
  provider: ProviderActivityE2e,
  activity: "working" | "waiting",
  timeout = 30_000,
): Promise<void> {
  try {
    await expect(sessionDot(window, provider, activity)).toBeVisible({ timeout });
    if (provider.id === "codex" && activity === "waiting") {
      // 起動・キャンセル直後の出力が落ち着いてから、5 秒連続で待機することを確認する。
      // 一瞬 waiting になるだけでは通さず、入力待ち中の再描画による点滅も検出する。
      await expect(async () => {
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline) {
          expect(await sessionDot(window, provider, activity).isVisible()).toBe(true);
          await window.waitForTimeout(100);
        }
      }).toPass({ timeout });
    }
  } catch (error) {
    throw new Error(
      [
        `Timed out waiting for ${provider.label} activity ${activity}.`,
        "Session dot labels:",
        ...(await readSessionDotLabels(window, provider)),
        "Terminal snapshot:",
        await readTerminalText(window),
      ].join("\n"),
      { cause: error },
    );
  }
}

function sessionDot(window: Page, provider: ProviderActivityE2e, activity: "working" | "waiting") {
  return worktreeCard(window, provider.branchName).getByLabel(
    `${provider.label} primary session active · ${activity}`,
    { exact: true },
  );
}

async function readTerminalText(window: Page): Promise<string> {
  const terminal = visibleWorktreeView(window).locator(".xterm");
  return (await terminal.count()) === 0
    ? "(terminal missing)"
    : terminal.evaluate((element) => element.querySelector(".xterm-rows")?.textContent ?? "");
}

async function readSessionDotLabels(
  window: Page,
  provider: ProviderActivityE2e,
): Promise<string[]> {
  return worktreeCard(window, provider.branchName)
    .getByLabel(/ session /)
    .evaluateAll((dots) => dots.map((dot) => dot.getAttribute("aria-label") ?? "(no aria-label)"));
}
