import { execFileSync } from "node:child_process";
import { expect, test, type ElectronApplication, type Page } from "playwright/test";
import { agent as claudeAgent } from "../../src/main/services/agents/claude/index";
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
  openTopicTerminal,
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

// 実 provider を使う E2E。両 provider をパラメータ化し、まったく同じシナリオ
//（作成 / 再開 / 再利用）で検証する。各テストは隔離した HOME で Yuru を起動して
// 使い捨てディレクトリへ session ストアを書かせ、実ログインを借りて本物の認証で動かす。
// 生成物はすべて tmpHome / tmpYuru 配下に置き、終了後に削除する。
//
// 新規作成した session は最初のターンが終わるまで再開可能な会話を持たないため、
// 各シナリオで実ターンを 1 回進め、アシスタントの応答が永続化されるまで待つ
//（借りた認証情報で実ターンが通る証明にもなる）。
// 注: 画面上のマーカーは入力したプロンプトにも出るため、再起動後の検証はアシスタントが
// その文字列を返したことではなく、会話が復元されたことの確認になる。

interface ProviderE2e {
  label: string;
  seedHome(home: string, trustedRepoPath: string): Promise<void>;
  conversationCount(home: string, cwd: string): number;
  // 認証済みのターンでアシスタントメッセージが永続化されると true。CLI はターン前の起動時点で
  // session ファイルを作るため、ファイル存在ではなくこの判定がターン完了の合図になる。
  hasAssistantReply(home: string, cwd: string): boolean;
  // provider の TUI が起動を終えてキー入力を受け付けられる状態になるまで待つ。
  // これより早く打鍵すると入力が落ちる。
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

// topic を選んで Home から provider session を起動し、マーカー入りの再開可能な会話が
// 永続化されるまで実ターンを 1 回進める。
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
  // 送信前に TUI が行を取り込む余裕を置く。無いと Enter が入力と競合してターンが送られない。
  await window.waitForTimeout(1500);
  await window.keyboard.press("Enter");

  // ターンが実際に完了してアシスタントメッセージが永続化されるまで待つ。
  // これで借りた認証情報の有効性が確かめられ、resume で復元する実会話ができ、
  // 非同期の session ID 検出も完了する。
  try {
    await expect(() => {
      expect(provider.hasAssistantReply(context.tmpHome, repoDir)).toBe(true);
    }).toPass({ timeout: 60_000 });
  } catch (error) {
    // ターンが返らない理由は利用上限・プロンプト未達・思考中のいずれも外からは同じに見える。
    // 原因は端末に出ているため、失敗前に内容を表示する。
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

        // 再起動すると端末ランタイムは復元されないため、記録を残したまま session は inactive になる。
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

        // TUI の入力欄に送信せず下書きを打つ。この未送信入力は稼働中 PTY のメモリ上にしか無く、
        // 新規起動（または resume）した PTY なら入力欄は空になる。「同じ稼働中 PTY への再接続」と
        // 「新しい PTY を起動して同じ session を resume した」を見分ける唯一の合図になる。
        await sessionView.locator(".xterm").click();
        await window.keyboard.type("UNSENT_DRAFT_PROBE");
        await expect(sessionView.locator(".xterm")).toContainText("UNSENT_DRAFT_PROBE", {
          timeout: 10_000,
        });

        // 別の topic のターミナルへ切り替えてから topic へ戻る。再選択では新規起動せず
        // 既存の PTY に接続し直す必要がある。
        await openTopicTerminal(window);
        await topicCard(window, TOPIC_NAME).click();

        await expect(sessionView.locator(".xterm")).toBeVisible({ timeout: 30_000 });
        // 未送信の下書きが残っていれば、新規起動ではなく同じ稼働中 PTY に再接続され、
        // 2 つ目の会話も作られていないことの証明になる。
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

function buildIsolatedClaudeEnv(home: string, yuruHome: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, YURU_HOME: yuruHome };
  for (const name of claudeAgent.listParentSessionEnvNames()) {
    if (typeof name === "string") {
      delete env[name];
    }
  }
  return env;
}

function runClaudeJson(
  cwd: string,
  env: NodeJS.ProcessEnv,
  args: string[],
): { session_id: string; result: string } {
  const stdout = execFileSync("claude", [...args, "--tools", "", "--output-format", "json"], {
    cwd,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  return JSON.parse(stdout) as { session_id: string; result: string };
}

test("Claude は compact 後に resume しても事前プロンプトを引き継ぐ", async () => {
  test.setTimeout(120_000);
  const context = await createE2eContext();
  const previousYuruHome = process.env.YURU_HOME;
  process.env.YURU_HOME = context.tmpYuru;
  try {
    const repoDir = await createCommittedRepo(context);
    await seedClaudeHome(context.tmpHome, repoDir);
    const env = buildIsolatedClaudeEnv(context.tmpHome, context.tmpYuru);
    const sessionId = "b12-compact-resume-check";

    const initialLaunch = await claudeAgent.createSessionLaunch({
      sessionId,
      repoPath: repoDir,
    });
    const created = runClaudeJson(initialLaunch.cwd, env, [
      ...initialLaunch.args,
      "-p",
      "Reply with only the single word READY.",
    ]);
    expect(created.session_id).toBeTruthy();

    // 初回リクエストで記録された system prompt のスナップショットを /compact で破棄させる。
    // これにより、resume 時に --append-system-prompt を渡していない実装や Claude Code 側の
    // 仕様変更で再注入が効かなくなった場合を検出できる。
    runClaudeJson(repoDir, env, ["-p", "/compact", "--resume", created.session_id]);

    const resumeLaunch = await claudeAgent.createResumeLaunch({
      provider: "claude",
      sessionId,
      agentSessionId: created.session_id,
      cwd: repoDir,
      repoPath: repoDir,
    });
    const resumed = runClaudeJson(resumeLaunch.cwd, env, [
      ...resumeLaunch.args,
      "-p",
      "What is the exact Yuru session ID in your system prompt? Reply with ONLY the ID or NONE.",
    ]);
    expect(resumed.result.trim()).toBe(sessionId);
  } finally {
    if (previousYuruHome === undefined) {
      delete process.env.YURU_HOME;
    } else {
      process.env.YURU_HOME = previousYuruHome;
    }
    await context.cleanup();
  }
});
