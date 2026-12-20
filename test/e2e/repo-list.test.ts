import { expect, test, type ElectronApplication, type Locator, type Page } from "playwright/test";
import path from "node:path";
import {
  closeYuru,
  createCommittedRepo,
  createE2eContext,
  createEmptyRepo,
  gitOutput,
  launchWindow,
  mainCard,
  readMetadata,
  readTopics,
  registerRepo,
  repoGroup,
  repoGroups,
  seedTopics,
  sidebar,
  sidebarCards,
  topicCard,
  writeMetadata,
} from "./helpers";

// カードを掴んで、target の縦の中心まで動かして離す。
async function dragCard(window: Page, card: Locator, target: Locator): Promise<void> {
  const cardBox = await card.boundingBox();
  const targetBox = await target.boundingBox();
  expect(cardBox).not.toBeNull();
  expect(targetBox).not.toBeNull();
  const startX = cardBox!.x + cardBox!.width / 2;
  await window.mouse.move(startX, cardBox!.y + cardBox!.height / 2);
  await window.mouse.down();
  await window.mouse.move(startX, targetBox!.y + targetBox!.height / 2, { steps: 8 });
  await window.mouse.up();
}

function topicNames(context: Parameters<typeof readTopics>[0]) {
  return readTopics(context).then((stored) => stored.topics.map((topic) => topic.name));
}

test("repo 未登録なら空状態とセッション未選択メッセージが出る", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;

    await expect(sidebar(window).getByText("No repositories", { exact: true })).toBeVisible();
    await expect(window.getByRole("main")).toContainText("Select a topic");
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
    await expect(window.getByRole("button", { name: "New topic" })).toBeEnabled();

    const main = mainCard(window);
    await expect(main).toContainText("main");
    await expect(main).toContainText("terminal");
    // main は削除も並び替えもできないので、メニューを持たない。
    await expect(main.getByRole("button", { name: "More actions" })).toHaveCount(0);
    const headCommittedAt =
      Number(gitOutput(["show", "-s", "--format=%ct", "HEAD"], repoDir).trim()) * 1000;
    await expect(main.getByRole("time")).toHaveText(formatHeadCommittedAt(headCommittedAt));
    await expect(sidebarCards(window)).toHaveCount(1);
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
    await expect(mainCard(window)).toContainText("(no commits)");
    await expect(mainCard(window)).toContainText("terminal");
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


test("topic カードをドラッグすると同じ repo の中で並びが変わり、topics.json にも保存される", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    const repoId = await registerRepo(context, repoDir);
    await seedTopics(context, [
      { repoId, name: "first" },
      { repoId, name: "second" },
      { repoId, name: "third" },
    ]);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;

    await expect(sidebarCards(window)).toHaveText([/^main/, /^first/, /^second/, /^third/]);
    await dragCard(window, topicCard(window, "third"), topicCard(window, "first"));

    await expect(sidebarCards(window)).toHaveText([/^main/, /^third/, /^first/, /^second/]);
    // 並び替えは選択を変えない。
    await expect(sidebar(window).getByRole("option", { selected: true })).toHaveCount(0);
    await expect.poll(() => topicNames(context)).toEqual(["third", "first", "second"]);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("topic カードは main より上にも、別の repo にも動かせない", async () => {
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
    });
    await seedTopics(context, [
      { repoId: "repo-1", name: "a-first" },
      { repoId: "repo-1", name: "a-second" },
      { repoId: "repo-2", name: "b-first" },
    ]);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    const firstCards = repoGroup(window, firstRepo).getByRole("option");
    const secondCards = repoGroup(window, secondRepo).getByRole("option");
    await expect(firstCards).toHaveText([/^main/, /^a-first/, /^a-second/]);

    // main の位置まで上げても、main の後ろに留まる。
    const mainBox = await mainCard(window, firstRepo).boundingBox();
    const cardBox = await topicCard(window, "a-second").boundingBox();
    const startX = cardBox!.x + cardBox!.width / 2;
    await window.mouse.move(startX, cardBox!.y + cardBox!.height / 2);
    await window.mouse.down();
    await window.mouse.move(startX, mainBox!.y, { steps: 8 });
    await window.mouse.up();
    await expect(firstCards).toHaveText([/^main/, /^a-second/, /^a-first/]);

    // 別の repo のカードの上で離しても、元の repo から出ない。
    await dragCard(window, topicCard(window, "a-first"), topicCard(window, "b-first"));
    await expect(firstCards).toHaveText([/^main/, /^a-second/, /^a-first/]);
    await expect(secondCards).toHaveText([/^main/, /^b-first/]);
    await expect
      .poll(async () => (await readTopics(context)).topics.map((topic) => [topic.repoId, topic.name]))
      .toEqual([
        ["repo-1", "a-second"],
        ["repo-1", "a-first"],
        ["repo-2", "b-first"],
      ]);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("repo を掴んで動かしている間は配下のカードの操作が発火しない", async () => {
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
    });
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;

    const heading = repoGroup(window, secondRepo).getByRole("heading", {
      name: path.basename(secondRepo),
      exact: true,
    });
    const box = await heading.boundingBox();
    await window.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await window.mouse.down();
    await window.mouse.move(box!.x + box!.width / 2, box!.y - 20, { steps: 4 });
    // ドラッグ中に通り過ぎた main カードは選ばれない。
    await window.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2 + 40, { steps: 4 });
    await window.mouse.up();
    await expect(sidebar(window).getByRole("option", { selected: true })).toHaveCount(0);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("カードはキーボードの Enter と Space で選べる", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    const repoId = await registerRepo(context, repoDir);
    await seedTopics(context, [{ repoId, name: "keyboard" }]);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;

    await topicCard(window, "keyboard").focus();
    await window.keyboard.press("Enter");
    await expect(topicCard(window, "keyboard")).toHaveAttribute("aria-selected", "true");
    await mainCard(window).focus();
    await window.keyboard.press(" ");
    await expect(mainCard(window)).toHaveAttribute("aria-selected", "true");
    await expect(topicCard(window, "keyboard")).toHaveAttribute("aria-selected", "false");
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("長い repo のパスや topic 名は省略され、サイドバーを横にはみ出さない", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    const repoId = await registerRepo(context, repoDir);
    const longName = "very long topic name ".repeat(8).trim();
    await seedTopics(context, [{ repoId, name: longName }]);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;

    const card = topicCard(window, longName);
    await expect(card).toBeVisible();
    const sidebarBox = await sidebar(window).boundingBox();
    const cardBox = await card.boundingBox();
    expect(cardBox!.x + cardBox!.width).toBeLessThanOrEqual(sidebarBox!.x + sidebarBox!.width);
    const overflow = await sidebar(window)
      .getByRole("list", { name: "Repos" })
      .evaluate((element) => element.scrollWidth - element.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    // 名前は 1 行に収まらない分を切って表示する。
    const truncated = await card
      .getByText(longName, { exact: true })
      .evaluate((element) => element.scrollWidth > element.clientWidth);
    expect(truncated).toBe(true);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});
