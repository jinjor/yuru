import { expect, test, type ElectronApplication } from "playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import {
  closeYuru,
  createCommittedRepo,
  createE2eContext,
  createWorktreeDialog,
  explorerPanel,
  git,
  gitOutput,
  launchWindow,
  newSessionButton,
  readMetadata,
  registerRepo,
  sessionHome,
  visibleWorktreeView,
  worktreeCard,
  writeFiles,
} from "./helpers";

test("＋ボタンで Create Worktree モーダルが開き Escape と外側クリックで閉じる", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;

    await window.getByRole("button", { name: "New worktree" }).click();
    await expect(createWorktreeDialog(window)).toBeVisible();

    const input = createWorktreeDialog(window).getByRole("textbox", { name: "Branch name" });
    await expect(input).toHaveValue(/^work-\d{4}-\d{6}$/);
    await expect(input).toBeFocused();
    expect(
      await input.evaluate((element) => {
        const inputElement = element as HTMLInputElement;
        return (
          inputElement.selectionStart === 0 &&
          inputElement.selectionEnd === inputElement.value.length
        );
      }),
    ).toBe(true);

    await input.fill("bad branch");
    await expect(
      createWorktreeDialog(window)
        .getByRole("alert")
        .filter({ hasText: "Letters, digits, dots, underscores, slashes, dashes only" }),
    ).toBeVisible();
    await expect(
      createWorktreeDialog(window).getByRole("button", { name: "Create", exact: true }),
    ).toBeDisabled();

    await input.fill("feature/");
    await expect(
      createWorktreeDialog(window).getByRole("button", { name: "Create", exact: true }),
    ).toBeDisabled();

    await input.press("Escape");
    await expect(createWorktreeDialog(window)).toBeHidden();

    await window.getByRole("button", { name: "New worktree" }).click();
    await expect(createWorktreeDialog(window)).toBeVisible();
    // ダイアログの外 (背面) を押すと閉じる。
    await window.mouse.click(10, 10);
    await expect(createWorktreeDialog(window)).toBeHidden();
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

// worktree の作成に provider は関与しない。作成した worktree は session なしで
// 選択され、Terminal に session start surface (New Session の選択肢) が出る。
test("provider を選ばず worktree を作成でき、Terminal に session の選択肢が出る", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;

    await window.getByRole("button", { name: "New worktree" }).click();
    await createWorktreeDialog(window)
      .getByRole("textbox", { name: "Branch name" })
      .fill("feature/f43-create");
    await createWorktreeDialog(window).getByRole("button", { name: "Create", exact: true }).click();

    await expect(createWorktreeDialog(window)).toBeHidden();
    // branch 名の `/` は worktree 名では `-` になり、provider によらず .yuru/worktrees に掘られる。
    expect(existsSync(path.join(repoDir, ".yuru", "worktrees", "feature-f43-create"))).toBe(true);
    await expect(worktreeCard(window, "feature/f43-create")).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // session はまだ始まっていない: PTY はなく、Terminal に Claude / Codex の選択肢が出る。
    const sessionView = visibleWorktreeView(window);
    await expect(sessionHome(window)).toBeVisible();
    await expect(newSessionButton(window, "Claude")).toBeVisible();
    await expect(newSessionButton(window, "Codex")).toBeVisible();
    await expect(sessionView.locator(".xterm")).toHaveCount(0);

    // session がなくても右ペイン (Files / Changes) は選択中 worktree に対して使える。
    await expect(explorerPanel(window)).toBeVisible();

    // worktree を作っただけでは、session との結びつきは何も書かない。
    const metadata = await readMetadata(context);
    expect(metadata.taskWorktrees).toEqual([]);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("既存 branch 名で作成するとエラーを出してモーダルを維持する", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    git(["branch", "already-there"], repoDir);
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;

    await window.getByRole("button", { name: "New worktree" }).click();
    await createWorktreeDialog(window)
      .getByRole("textbox", { name: "Branch name" })
      .fill("already-there");
    await createWorktreeDialog(window).getByRole("button", { name: "Create", exact: true }).click();

    await expect(createWorktreeDialog(window)).toBeVisible();
    await expect(
      createWorktreeDialog(window)
        .getByRole("alert")
        .filter({ hasText: 'Branch "already-there" already exists' }),
    ).toBeVisible();
    await expect(worktreeCard(window, "already-there")).toHaveCount(0);
    expect(existsSync(path.join(repoDir, ".yuru", "worktrees", "already-there"))).toBe(false);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("空の branch 名では Create が無効になる", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;

    await window.getByRole("button", { name: "New worktree" }).click();
    await createWorktreeDialog(window).getByRole("textbox", { name: "Branch name" }).fill("   ");

    await expect(
      createWorktreeDialog(window).getByRole("button", { name: "Create", exact: true }),
    ).toBeDisabled();
    await expect(createWorktreeDialog(window).getByRole("alert")).toHaveCount(0);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

// From origin モード (F42): origin の branch 名をペーストして取り込む第 2 の作成方法。
// origin は local path の Git repo で代用する (fetch の挙動は URL の種類によらない)。
test("From origin モードで remote branch から worktree を作成する", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const remoteDir = await createCommittedRepo(context);
    git(["switch", "-c", "feature/pr-head"], remoteDir);
    await writeFiles(remoteDir, { "pr.txt": "from pr\n" });
    git(["add", "."], remoteDir);
    git(["commit", "-m", "pr work"], remoteDir);

    const repoDir = await createCommittedRepo(context);
    git(["remote", "add", "origin", remoteDir], repoDir);
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;

    await window.getByRole("button", { name: "New worktree" }).click();
    await createWorktreeDialog(window).getByRole("tab", { name: "From origin" }).click();
    const input = createWorktreeDialog(window).getByRole("textbox", { name: "Branch name" });
    await expect(input).toHaveValue("");
    await input.fill("feature/pr-head");
    await createWorktreeDialog(window).getByRole("button", { name: "Create", exact: true }).click();

    await expect(createWorktreeDialog(window)).toBeHidden();
    const worktreePath = path.join(repoDir, ".yuru", "worktrees", "feature-pr-head");
    expect(readFileSync(path.join(worktreePath, "pr.txt"), "utf8")).toBe("from pr\n");
    await expect(worktreeCard(window, "feature/pr-head")).toHaveAttribute("aria-selected", "true");

    // local branch は remote と同名で、upstream が origin/<branch> になっている。
    expect(
      gitOutput(["rev-parse", "--abbrev-ref", "feature/pr-head@{upstream}"], worktreePath).trim(),
    ).toBe("origin/feature/pr-head");
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("origin に無い branch を指定するとエラーを出してモーダルを維持する", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const remoteDir = await createCommittedRepo(context);
    const repoDir = await createCommittedRepo(context);
    git(["remote", "add", "origin", remoteDir], repoDir);
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;

    await window.getByRole("button", { name: "New worktree" }).click();
    await createWorktreeDialog(window).getByRole("tab", { name: "From origin" }).click();
    await createWorktreeDialog(window)
      .getByRole("textbox", { name: "Branch name" })
      .fill("no-such-branch");
    await createWorktreeDialog(window).getByRole("button", { name: "Create", exact: true }).click();

    await expect(createWorktreeDialog(window)).toBeVisible();
    await expect(
      createWorktreeDialog(window).getByRole("alert").filter({ hasText: "no-such-branch" }),
    ).toBeVisible();
    expect(existsSync(path.join(repoDir, ".yuru", "worktrees", "no-such-branch"))).toBe(false);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("worktree directory が既にあるとエラーを出して作成しない", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    const existingWorktreeDir = path.join(repoDir, ".yuru", "worktrees", "directory-exists");
    await mkdir(existingWorktreeDir, { recursive: true });
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;

    await window.getByRole("button", { name: "New worktree" }).click();
    await createWorktreeDialog(window)
      .getByRole("textbox", { name: "Branch name" })
      .fill("directory-exists");
    await createWorktreeDialog(window).getByRole("button", { name: "Create", exact: true }).click();

    await expect(createWorktreeDialog(window)).toBeVisible();
    await expect(
      createWorktreeDialog(window)
        .getByRole("alert")
        .filter({ hasText: 'Worktree "directory-exists" already exists' }),
    ).toBeVisible();
    await expect(worktreeCard(window, "directory-exists")).toHaveCount(0);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});
