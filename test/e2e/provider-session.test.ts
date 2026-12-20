import { expect, test, type ElectronApplication, type Page } from "playwright/test";
import {
  claudeConversationCount,
  claudeHasAssistantReply,
  closeYuru,
  codexConversationCount,
  codexHasAssistantReply,
  createCommittedRepo,
  createE2eContext,
  launchWindow,
  newSessionButton,
  openMainTerminal,
  PROMPT_TYPE_DELAY_MS,
  readTopics,
  registerRepo,
  seedClaudeHome,
  seedCodexHome,
  seedTopics,
  sessionButton,
  sessionHome,
  topicCard,
  visibleWorktreeView,
  type E2eContext,
} from "./helpers";

// Real-provider e2e, parametrized over both providers so each one is exercised
// through the exact same scenarios (create / resume / reuse). Each test
// launches Yuru with an isolated HOME so the spawned CLI writes its session store
// under a throwaway directory, then borrows the real login so the provider is
// genuinely authenticated. Everything created lives under tmpHome / tmpYuru and is
// removed afterward.
//
// A freshly created session has no resumable conversation until its first turn, so
// every scenario drives one real turn and waits until an assistant reply is
// persisted (which proves the borrowed credentials authenticate a real turn).
// Note: the on-screen marker also appears in the typed prompt, so asserting it
// after a restart confirms the conversation was restored, not that the assistant
// produced that exact text.

interface ProviderE2e {
  label: string;
  seedHome(home: string, trustedRepoPath: string): Promise<void>;
  conversationCount(home: string, cwd: string): number;
  // True once an authenticated turn has persisted an assistant message. The CLIs
  // write a session file at boot before any turn, so this — not file existence —
  // is the signal that the turn actually completed.
  hasAssistantReply(home: string, cwd: string): boolean;
  // Waits until the provider's TUI has finished booting and is ready to accept
  // typed input. Sending keystrokes earlier gets them dropped.
  waitForReady(window: Page): Promise<void>;
}

const providers: ProviderE2e[] = [
  {
    label: "Claude",
    seedHome: seedClaudeHome,
    conversationCount: claudeConversationCount,
    hasAssistantReply: claudeHasAssistantReply,
    async waitForReady(window) {
      await window.waitForTimeout(9000);
    },
  },
  {
    label: "Codex",
    seedHome: seedCodexHome,
    conversationCount: (home) => codexConversationCount(home),
    hasAssistantReply: (home) => codexHasAssistantReply(home),
    async waitForReady(window) {
      await expect(visibleWorktreeView(window).locator(".xterm")).toContainText("OpenAI Codex", {
        timeout: 20_000,
      });
      await window.waitForTimeout(1000);
    },
  },
];

const TOPIC_NAME = "Provider";

// active な session のドット。aria-label は "active · waiting" のように
// その時々の activity 状態が付くので、前方一致で active であることだけを見る。
function sessionActiveDot(window: Page, provider: ProviderE2e) {
  return topicCard(window, TOPIC_NAME).getByLabel(new RegExp(`^${provider.label} session active`));
}

// topic を 1 つ用意した状態で起動する。topic の session は repo のルートで動く。
async function seedProviderTopic(context: E2eContext, repoDir: string): Promise<void> {
  const repoId = await registerRepo(context, repoDir);
  await seedTopics(context, [{ repoId, name: TOPIC_NAME }]);
}

// Selects the topic, starts a provider session from its Home, and drives one real
// turn so the provider persists a resumable conversation containing the marker.
async function createSessionWithTurn(
  provider: ProviderE2e,
  context: E2eContext,
  window: Page,
  repoDir: string,
  marker: string,
): Promise<void> {
  await topicCard(window, TOPIC_NAME).click();
  const sessionView = visibleWorktreeView(window);
  await newSessionButton(window, provider.label).click();
  await expect(sessionView.locator(".xterm")).toBeVisible({ timeout: 30_000 });

  await provider.waitForReady(window);
  await sessionView.locator(".xterm").click();
  await window.keyboard.type(`Reply with exactly: ${marker}`, { delay: PROMPT_TYPE_DELAY_MS });
  // Give the TUI a moment to ingest the line before submitting, otherwise Enter
  // races the input and the turn is never sent.
  await window.waitForTimeout(1500);
  await window.keyboard.press("Enter");

  // Wait for the turn to actually complete and persist an assistant message. This
  // proves the borrowed credentials authenticate, gives resume a real conversation
  // to restore, and outlasts the async session ID detection.
  try {
    await expect(() => {
      expect(provider.hasAssistantReply(context.tmpHome, repoDir)).toBe(true);
    }).toPass({ timeout: 60_000 });
  } catch (error) {
    // A turn that never lands looks identical from the outside whether the CLI
    // hit a usage limit, never received the prompt, or is still thinking. The
    // terminal says which, so print it before failing.
    const rows = await sessionView.locator(".xterm-rows > div").allInnerTexts();
    console.log(`### TERMINAL AT FAILURE (${provider.label} / ${marker}) ###`);
    console.log(rows.filter((row) => row.trim() !== "").join("\n"));
    console.log("### END ###");
    throw error;
  }
}

for (const provider of providers) {
  test.describe(provider.label, () => {
    test("topic の session を作ると repo のルートで動き、session ID が記録されて active になる", async () => {
      test.setTimeout(120_000);
      const context = await createE2eContext();
      let app: ElectronApplication | null = null;
      try {
        const repoDir = await createCommittedRepo(context);
        await seedProviderTopic(context, repoDir);
        await provider.seedHome(context.tmpHome, repoDir);

        const launched = await launchWindow(context);
        app = launched.app;
        const window = launched.window;
        await createSessionWithTurn(provider, context, window, repoDir, "CREATE_OK");

        await expect(sessionActiveDot(window, provider)).toBeVisible();
        await expect
          .poll(async () =>
            (await readTopics(context)).topics[0].sessions.map((session) => ({
              cwd: session.cwd,
              resolved: session.agentSessionId !== null,
            })),
          )
          .toEqual([{ cwd: repoDir, resolved: true }]);
      } finally {
        await closeYuru(app);
        await context.cleanup();
      }
    });

    test("止まっている session を Home から resume すると会話が復元され active になる", async () => {
      test.setTimeout(180_000);
      const context = await createE2eContext();
      let app: ElectronApplication | null = null;
      try {
        const repoDir = await createCommittedRepo(context);
        await seedProviderTopic(context, repoDir);
        await provider.seedHome(context.tmpHome, repoDir);

        let launched = await launchWindow(context);
        app = launched.app;
        await createSessionWithTurn(provider, context, launched.window, repoDir, "RESUME_OK");

        // Restart: terminal runtimes are not restored, so the session turns
        // inactive while its record persists.
        await closeYuru(app);
        app = null;
        launched = await launchWindow(context);
        app = launched.app;
        const window = launched.window;

        const card = topicCard(window, TOPIC_NAME);
        await expect(
          card.getByLabel(`${provider.label} session inactive`, { exact: true }),
        ).toBeVisible();

        // カードを押すと topic を選ぶだけ。止まっている session の復元は Home からの明示操作になる。
        await card.click();
        const sessionView = visibleWorktreeView(window);
        await expect(sessionHome(window)).toBeVisible();
        await sessionButton(window, /RESUME_OK/).click();

        await expect(sessionView.locator(".xterm")).toBeVisible({ timeout: 30_000 });
        await expect(sessionView.locator(".xterm")).toContainText("RESUME_OK", {
          timeout: 30_000,
        });
        await expect(sessionActiveDot(window, provider)).toBeVisible();
      } finally {
        await closeYuru(app);
        await context.cleanup();
      }
    });

    test("動いている session の topic を選び直しても新規 PTY を作らず既存の session を使う", async () => {
      test.setTimeout(180_000);
      const context = await createE2eContext();
      let app: ElectronApplication | null = null;
      try {
        const repoDir = await createCommittedRepo(context);
        await seedProviderTopic(context, repoDir);
        await provider.seedHome(context.tmpHome, repoDir);

        const launched = await launchWindow(context);
        app = launched.app;
        const window = launched.window;
        await createSessionWithTurn(provider, context, window, repoDir, "REUSE_OK");
        const sessionView = visibleWorktreeView(window);
        await expect(sessionView.locator(".xterm")).toContainText("REUSE_OK", {
          timeout: 30_000,
        });

        // Type a draft into the TUI input box without submitting it. This unsent
        // input lives only in the running PTY's in-memory state; a newly launched
        // (or resumed) PTY would start with an empty input box. It is the one
        // signal that distinguishes "re-attached to the same live PTY" from
        // "spawned a new PTY and resumed the same session".
        await sessionView.locator(".xterm").click();
        await window.keyboard.type("UNSENT_DRAFT_PROBE");
        await expect(sessionView.locator(".xterm")).toContainText("UNSENT_DRAFT_PROBE", {
          timeout: 10_000,
        });

        // Switch away to the repo's main terminal, then back to the topic. Re-selecting
        // the topic must attach to the existing PTY rather than launch a new one.
        await openMainTerminal(window);
        await topicCard(window, TOPIC_NAME).click();

        await expect(sessionView.locator(".xterm")).toBeVisible({ timeout: 30_000 });
        // The unsent draft survived, proving the same live PTY was re-attached
        // rather than a fresh one launched, and no second conversation was created.
        await expect(sessionView.locator(".xterm")).toContainText("UNSENT_DRAFT_PROBE", {
          timeout: 30_000,
        });
        expect(provider.conversationCount(context.tmpHome, repoDir)).toBe(1);
      } finally {
        await closeYuru(app);
        await context.cleanup();
      }
    });
  });
}
