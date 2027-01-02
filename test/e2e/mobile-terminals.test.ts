import {
  chromium,
  expect,
  test,
  type Browser,
  type BrowserContext,
  type ElectronApplication,
  type Locator,
  type Page,
} from "playwright/test";
import type { MobileTerminalState } from "../../src/shared/mobile-terminals";
import type { TopicSessions } from "../../src/shared/sessions";
import {
  createFakeAgentBin,
  fakeAgentEnv,
  fakePrintCommand,
  fakePrintLaterCommand,
  readFakeAgentInput,
  readFakeAgentLaunches,
} from "./fake-agents";
import {
  closeYuru,
  createCommittedRepo,
  createE2eContext,
  launchWindow,
  newSessionButton,
  openTerminalFromHome,
  readLiveValue,
  registerRepo,
  seedTopics,
  terminalHomeTab,
  terminalRuntimeTabs,
  topicCard,
  visibleWorktreeView,
  type E2eContext,
} from "./helpers";

const PASTE_START = "\u001b[200~";
const PASTE_END = "\u001b[201~";

interface MobileFixture {
  context: E2eContext;
  window: Page;
  quitYuru: () => Promise<void>;
  topicId: string;
  browser: Browser;
  mobile: BrowserContext;
}

// fake の agent で topic を開き、モバイルの代わりにするブラウザを用意する。
async function withMobile(run: (fixture: MobileFixture) => Promise<void>): Promise<void> {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  let browser: Browser | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    const repoId = await registerRepo(context, repoDir);
    const [topicId] = await seedTopics(context, [{ repoId, name: "Mobile" }]);
    const binDir = await createFakeAgentBin(context.tmpHome);
    const launched = await launchWindow(context, { env: fakeAgentEnv(binDir) });
    app = launched.app;
    await topicCard(launched.window, "Mobile").click();
    browser = await chromium.launch();
    const mobile = await newMobile(browser);
    const quitYuru = async (): Promise<void> => {
      await closeYuru(app);
      app = null;
    };
    await run({ context, window: launched.window, quitYuru, topicId, browser, mobile });
  } finally {
    await browser?.close();
    await closeYuru(app);
    await context.cleanup();
  }
}

function newMobile(browser: Browser): Promise<BrowserContext> {
  return browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: { width: 390, height: 700 },
    hasTouch: true,
    isMobile: true,
  });
}

function terminal(window: Page): Locator {
  return visibleWorktreeView(window).locator(".xterm");
}

async function typeLine(window: Page, line: string): Promise<void> {
  await terminal(window).click();
  await window.keyboard.type(line);
  await window.keyboard.press("Enter");
}

// session を始め、その agent の pid を返す。
async function startSession({ context, window }: MobileFixture): Promise<number> {
  const before = await terminalRuntimeTabs(window).count();
  if (before > 0) {
    await terminalHomeTab(window).click();
  }
  await newSessionButton(window, "Codex").click();
  await expect(terminalRuntimeTabs(window)).toHaveCount(before + 1);
  await expect(terminal(window)).toContainText("FAKE_CODEX started", { timeout: 10_000 });
  return (await readFakeAgentLaunches(context.tmpHome))[before].pid;
}

async function recordInput(window: Page): Promise<void> {
  await typeLine(window, "record");
  await expect(terminal(window)).toContainText("RECORDING");
}

function pairingDialog(window: Page): Locator {
  return window.getByRole("dialog", { name: "Open on mobile" });
}

// 選択中の session の QR コードを開き、その中身の URL を返す。
async function openQrCode({ window, topicId }: MobileFixture): Promise<string> {
  await visibleWorktreeView(window).getByRole("button", { name: "Open on mobile" }).click();
  await expect(pairingDialog(window).getByRole("img", { name: "QR code" })).toBeVisible();
  const { sessions, terminals } = await readLiveValue<TopicSessions>(
    window,
    "sessions:topicSessions",
    [topicId],
  );
  const runtimeIds = [
    ...sessions.flatMap((session) =>
      session.state === "active" && session.terminalRuntimeId ? [session.terminalRuntimeId] : [],
    ),
    ...terminals.map((terminal) => terminal.terminalRuntimeId),
  ];
  for (const terminalRuntimeId of runtimeIds) {
    const state = await readLiveValue<MobileTerminalState | null>(window, "mobileTerminals:state", [
      terminalRuntimeId,
    ]);
    if (state?.kind === "pairing") {
      return state.url;
    }
  }
  throw new Error("No session is waiting for a mobile device");
}

async function openOnMobile(fixture: MobileFixture): Promise<Page> {
  const url = await openQrCode(fixture);
  const page = await fixture.mobile.newPage();
  await page.goto(url);
  await expect(mobileStatus(page)).toHaveText("Connected");
  return page;
}

// 画面のロックやほかのアプリへの切り替えの代わりに、ページが隠れた・戻ったことにする。
async function setHidden(page: Page, hidden: boolean): Promise<void> {
  await page.evaluate((value) => {
    Object.defineProperty(document, "hidden", { configurable: true, value });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
}

async function createTouch(page: Page) {
  const client = await page.context().newCDPSession(page);
  const dispatch = async (type: "touchStart" | "touchMove" | "touchEnd", y: number | null) => {
    await client.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: y === null ? [] : [{ x: 200, y }],
    });
  };
  const touch = {
    start: (y: number) => dispatch("touchStart", y),
    move: (y: number) => dispatch("touchMove", y),
    end: () => dispatch("touchEnd", null),
    async flick(from: number, to: number): Promise<void> {
      await touch.start(from);
      for (let step = 1; step <= 5; step += 1) {
        await page.waitForTimeout(10);
        await touch.move(from + ((to - from) * step) / 5);
      }
      await touch.end();
    },
  };
  return touch;
}

function readScroll(page: Page): Promise<{ top: number; bottomGap: number }> {
  return page.locator("#terminal").evaluate((element) => ({
    top: element.scrollTop,
    bottomGap: element.scrollHeight - element.clientHeight - element.scrollTop,
  }));
}

function mobileStatus(page: Page): Locator {
  return page.getByRole("status");
}

function reply(page: Page): Locator {
  return page.locator("#input");
}

function controlBar(window: Page): Locator {
  return visibleWorktreeView(window).getByRole("status").filter({
    hasText: "Controlled from mobile",
  });
}

function takeBackButton(window: Page): Locator {
  return visibleWorktreeView(window).getByRole("button", { name: "Take back" });
}

test("素のターミナルをモバイルから操作し、Mac に取り戻せる", async () => {
  await withMobile(async (fixture) => {
    const { window } = fixture;
    await openTerminalFromHome(window);
    const page = await openOnMobile(fixture);
    await expect(controlBar(window)).toBeVisible();
    await reply(page).fill("echo MOBILE_''SHELL");
    await reply(page).press("Enter");
    await expect(page.locator(".xterm-rows")).toContainText("MOBILE_SHELL");
    await takeBackButton(window).click();
    await expect(controlBar(window)).toHaveCount(0);
    await expect(terminal(window)).toContainText("MOBILE_SHELL");
  });
});

test("QR コードから開いたモバイルに履歴と新しい出力が出て、幅がモバイルに合い、取り戻すと Mac に戻る", async () => {
  await withMobile(async (fixture) => {
    const { context, window } = fixture;
    const pid = await startSession(fixture);
    await typeLine(window, fakePrintCommand("BEFORE_MOBILE"));
    await expect(terminal(window)).toContainText("BEFORE_MOBILE");
    await recordInput(window);

    const page = await openOnMobile(fixture);
    await expect(pairingDialog(window)).toHaveCount(0);
    await expect(controlBar(window)).toBeVisible();
    await expect(page.locator(".xterm-rows")).toContainText("BEFORE_MOBILE");
    await expect(page.locator(".xterm-rows")).toContainText(/WIDTH_[45]\d/);
    await expect(terminal(window)).toContainText(/WIDTH_[45]\d/);

    // Mac からは入力できない。
    await terminal(window).click({ force: true });
    await window.keyboard.type("blocked");
    await reply(page).fill("hello");
    await reply(page).press("Enter");
    await expect
      .poll(() => readFakeAgentInput(context.tmpHome, pid))
      .toBe(`${PASTE_START}hello${PASTE_END}\r`);

    await takeBackButton(window).click();
    await expect(controlBar(window)).toHaveCount(0);
    await expect(mobileStatus(page)).toContainText("Disconnected");
    await expect(terminal(window)).toContainText(/WIDTH_\d{3}/);
    await terminal(window).click();
    await window.keyboard.type("x");
    await expect.poll(() => readFakeAgentInput(context.tmpHome, pid)).toMatch(/\rx$/);

    const reopenedPage = await openOnMobile(fixture);
    await expect(reopenedPage.locator(".xterm-rows")).toContainText("BEFORE_MOBILE");
    await expect(controlBar(window)).toBeVisible();
  });
});

test("数字 1 文字はその数字だけ、空は Enter だけ、Esc ボタンは Esc だけを送る", async () => {
  await withMobile(async (fixture) => {
    const { context, window } = fixture;
    const pid = await startSession(fixture);
    await recordInput(window);
    const page = await openOnMobile(fixture);

    const expectInput = (input: string) =>
      expect.poll(() => readFakeAgentInput(context.tmpHome, pid)).toBe(input);
    await reply(page).fill("3");
    await reply(page).press("Enter");
    await expectInput("3");
    await expect(reply(page)).toHaveValue("");
    // 日本語入力のまま打った全角の数字も、承認の選択肢として届く。
    await reply(page).fill("２");
    await reply(page).press("Enter");
    await expectInput("32");
    await reply(page).press("Enter");
    await expectInput("32\r");
    await page.getByRole("button", { name: "Esc" }).click();
    await expectInput("32\r\u001b");
    let expected = "32\r\u001b";
    for (const text of ["12", "y", "?", "確認"]) {
      await reply(page).fill(text);
      await reply(page).press("Enter");
      expected += `${PASTE_START}${text}${PASTE_END}\r`;
      await expectInput(expected);
    }
    for (const digit of ["0", "9"]) {
      await reply(page).fill(digit);
      await reply(page).press("Enter");
      expected += digit;
      await expectInput(expected);
    }
  });
});

test("使った QR コードと閉じた QR コードでは開けない", async () => {
  await withMobile(async (fixture) => {
    const { window, browser } = fixture;
    await startSession(fixture);

    const closedUrl = await openQrCode(fixture);
    await pairingDialog(window).getByRole("button", { name: "Cancel" }).click();
    await expect(pairingDialog(window)).toHaveCount(0);
    const other = await (await newMobile(browser)).newPage();
    await other.goto(closedUrl);
    await expect(mobileStatus(other)).toContainText("can't be used");
    await expect(controlBar(window)).toHaveCount(0);

    const usedUrl = await openQrCode(fixture);
    const page = await fixture.mobile.newPage();
    await page.goto(usedUrl);
    await expect(mobileStatus(page)).toHaveText("Connected");
    await other.goto("about:blank");
    await other.goto(usedUrl);
    await expect(mobileStatus(other)).toContainText("can't be used");
    // つながっている端末の URL を開いても、読み取っていない端末には何も見えない。
    await other.goto(page.url());
    await expect(mobileStatus(other)).toContainText("Disconnected");
    await expect(mobileStatus(page)).toHaveText("Connected");
  });
});

test("つながらない間の入力は送らずに残し、戻ると最新の画面になる", async () => {
  await withMobile(async (fixture) => {
    const { context, window, mobile } = fixture;
    const pid = await startSession(fixture);
    await typeLine(window, fakePrintLaterCommand("WHILE_AWAY", 6000));
    await recordInput(window);
    const page = await openOnMobile(fixture);

    await setHidden(page, true);
    await expect(mobileStatus(page)).toHaveText("Reconnecting…");
    await mobile.setOffline(true);
    await expect(page.getByRole("button", { name: "Esc" })).toBeDisabled();
    await reply(page).press("Enter");
    await reply(page).fill("later");
    await reply(page).press("Enter");
    await expect(mobileStatus(page)).toContainText("Not sent");
    await expect(controlBar(window)).toBeVisible();
    await expect(page.locator(".xterm-rows")).not.toContainText("WHILE_AWAY");
    await expect(page.getByText("RECORDING")).toBeInViewport();
    await expect(terminal(window)).toContainText("WHILE_AWAY", { timeout: 10_000 });

    await mobile.setOffline(false);
    await setHidden(page, false);
    await expect(mobileStatus(page)).toHaveText("Connected");
    await expect(reply(page)).toHaveValue("later");
    expect(await readFakeAgentInput(context.tmpHome, pid)).toBe("");
    await expect(page.locator(".xterm-rows")).toContainText("WHILE_AWAY");
    await reply(page).press("Enter");
    await expect
      .poll(() => readFakeAgentInput(context.tmpHome, pid))
      .toBe(`${PASTE_START}later${PASTE_END}\r`);

    await page.reload();
    await expect(mobileStatus(page)).toHaveText("Connected");
  });
});

test("複数の session を別々に操作でき、片方の終了や取り戻しがもう片方に影響しない", async () => {
  await withMobile(async (fixture) => {
    const { context, window } = fixture;
    const firstPid = await startSession(fixture);
    await recordInput(window);
    const firstPage = await openOnMobile(fixture);
    const secondPid = await startSession(fixture);
    await recordInput(window);

    // 片方をモバイルで操作していても、もう片方は Mac の幅のまま Mac から入力できる。
    // QR コードを開いて閉じても、つながっている方には影響しない。
    await expect(controlBar(window)).toHaveCount(0);
    await openQrCode(fixture);
    await window.keyboard.press("Escape");
    await expect(pairingDialog(window)).toHaveCount(0);
    await terminal(window).click();
    await window.keyboard.type("m");
    await expect.poll(() => readFakeAgentInput(context.tmpHome, secondPid)).toBe("m");
    await expect(mobileStatus(firstPage)).toHaveText("Connected");
    const secondPage = await openOnMobile(fixture);

    await reply(firstPage).fill("1");
    await reply(firstPage).press("Enter");
    await reply(secondPage).fill("2");
    await reply(secondPage).press("Enter");
    await expect.poll(() => readFakeAgentInput(context.tmpHome, firstPid)).toBe("1");
    await expect.poll(() => readFakeAgentInput(context.tmpHome, secondPid)).toBe("m2");

    await takeBackButton(window).click();
    await expect(mobileStatus(secondPage)).toContainText("Disconnected");
    await expect(mobileStatus(firstPage)).toHaveText("Connected");

    process.kill(firstPid);
    await expect(mobileStatus(firstPage)).toContainText("Disconnected");
  });
});

test("履歴を先頭まで指で読め、はじくと離した後も流れ、読んでいる間は新しい出力で動かない", async () => {
  await withMobile(async (fixture) => {
    const { window } = fixture;
    await startSession(fixture);
    // 端末の 1 行入力は 1024 バイトまでなので、1 行を短くする。
    for (const start of [1, 91, 181]) {
      const lines = Array.from({ length: 90 }, (_, index) => `R${start + index}_`);
      await typeLine(window, fakePrintCommand(lines.join("\r\n")));
      await expect(terminal(window)).toContainText(`R${start + 89}_`);
    }
    await typeLine(window, fakePrintLaterCommand("WHILE_READING\r\n".repeat(20), 8000));
    const page = await openOnMobile(fixture);
    await expect(page.getByText("R270_")).toBeInViewport();
    await expect(page.getByText("R1_", { exact: true })).not.toBeInViewport();
    expect((await readScroll(page)).bottomGap).toBeLessThanOrEqual(1);

    const touch = await createTouch(page);
    await touch.flick(150, 350);
    const released = (await readScroll(page)).top;
    await expect.poll(async () => (await readScroll(page)).top).toBeLessThan(released - 100);
    await expect(async () => {
      await touch.flick(150, 450);
      expect((await readScroll(page)).top).toBe(0);
    }).toPass();
    await expect(page.getByText("R1_", { exact: true })).toBeInViewport();

    await expect(page.locator(".xterm-rows")).toContainText("WHILE_READING", { timeout: 15_000 });
    expect((await readScroll(page)).top).toBe(0);
  });
});

test("全画面を描くエージェントでも会話を先頭まで読め、短い会話で入力欄との間が大きく空かない", async () => {
  await withMobile(async (fixture) => {
    const { window } = fixture;
    await startSession(fixture);
    await typeLine(window, "full-screen 300");
    await expect(terminal(window)).toContainText("R300_");
    await expect(terminal(window)).not.toContainText("R1_");
    const page = await openOnMobile(fixture);

    await expect(page.getByText("R300_")).toBeInViewport();
    await expect(page.getByText("INPUT")).toBeInViewport();
    await expect(terminal(window).getByText("R300_")).toBeInViewport();
    await expect(terminal(window).getByText("INPUT")).toBeInViewport();
    const touch = await createTouch(page);
    await expect(async () => {
      await touch.flick(150, 450);
      await expect(page.getByText("R1_", { exact: true })).toBeInViewport({ timeout: 200 });
    }).toPass();

    await takeBackButton(window).click();
    await expect(controlBar(window)).toHaveCount(0);
    await expect(terminal(window)).toContainText("R300_");
    await expect(terminal(window)).not.toContainText("R1_");
  });
});

test("履歴を描き直さないエージェントでも、取り戻すと履歴全体が Mac の幅に戻り、二重にならない", async () => {
  await withMobile(async (fixture) => {
    const { window } = fixture;
    await startSession(fixture);
    await typeLine(window, "transcript 200");
    await expect(terminal(window)).toContainText("R200_");
    // 端末の表示を差し替えると、React が古い表示を片付ける前に描画が挟まることがある。その間を広げ、
    // 画面から外れた古い表示が、測った幅を Mac の幅として残さないことを確かめる。
    await window.evaluate(() => {
      const { postMessage } = MessagePort.prototype;
      MessagePort.prototype.postMessage = function (this: MessagePort, message: unknown) {
        setTimeout(() => postMessage.call(this, message), 50);
      };
    });
    for (let times = 0; times < 2; times += 1) {
      const page = await openOnMobile(fixture);
      await expect(page.locator(".xterm-rows")).toContainText("R1_");
      await takeBackButton(window).click();
      await expect(controlBar(window)).toHaveCount(0);
      await expect(mobileStatus(page)).toContainText("Disconnected");
      await expect(page.getByText("R200_")).toBeInViewport();
      await expect(terminal(window)).toContainText("R200_");
    }

    // 下端から先頭までさかのぼり、画面ごとの行を集める。
    const { x, y } = (await terminal(window).boundingBox())!;
    await window.mouse.move(x + 100, y + 100);
    const readRows = () => terminal(window).locator(".xterm-rows > *").allTextContents();
    const screens = [await readRows()];
    await expect(async () => {
      await window.mouse.wheel(0, -300);
      await window.waitForTimeout(50);
      screens.push(await readRows());
      expect(screens.at(-1)).toEqual(screens.at(-2));
    }).toPass({ intervals: [0] });
    const rows = screens.flatMap((screen) => screen.filter((row) => /^R\d+_/.test(row)));
    expect(new Set(rows.map((row) => row.trimEnd().length)).size).toBe(1);
    expect(rows[0].trimEnd().length).toBeGreaterThan(80);
    const tops = screens.map((screen) => Number(/R(\d+)_/.exec(screen.join(" "))?.[1]));
    expect(tops.at(-1)).toBe(1);
    expect(tops).toEqual(tops.toSorted((first, second) => second - first));
  });
});

test("離れている間に取り戻すと、戻ってもつながり直さず、何も送れない", async () => {
  await withMobile(async (fixture) => {
    const { context, window } = fixture;
    const pid = await startSession(fixture);
    await recordInput(window);
    const page = await openOnMobile(fixture);

    await setHidden(page, true);
    await expect(mobileStatus(page)).toHaveText("Reconnecting…");
    await takeBackButton(window).click();
    await expect(controlBar(window)).toHaveCount(0);
    await setHidden(page, false);
    await expect(mobileStatus(page)).toContainText("Disconnected");
    await expect(reply(page)).toBeDisabled();
    await expect(page.getByText("RECORDING")).toBeInViewport();
    await expect(page.getByRole("button", { name: "Esc" })).toBeDisabled();

    const status = await page.evaluate(async () => {
      const response = await fetch("input", {
        method: "POST",
        body: JSON.stringify({ sentAt: Date.now(), input: { kind: "text", text: "1" } }),
      });
      return response.status;
    });
    expect(status).toBe(401);
    expect(await readFakeAgentInput(context.tmpHome, pid)).toBe("");
  });
});

test("遅れて届いた入力と、読み取っていない端末や書き換えた URL からの要求を受け付けない", async () => {
  await withMobile(async (fixture) => {
    const { context, window, browser } = fixture;
    const pid = await startSession(fixture);
    await recordInput(window);
    const url = await openQrCode(fixture);
    const origin = new URL(url).origin;

    const other = await (await newMobile(browser)).newPage();
    await other.goto(origin);
    await expect(mobileStatus(other)).toContainText("can't be used");
    await other.goto("about:blank");
    await other.goto(`${url}x`);
    await expect(mobileStatus(other)).toContainText("can't be used");
    await expect(other.goto(url.replace("https:", "http:"))).rejects.toThrow();
    await expect(controlBar(window)).toHaveCount(0);

    // 書き換えた URL で試された後も、元の QR コードは使える。
    const page = await fixture.mobile.newPage();
    await page.goto(url);
    await expect(mobileStatus(page)).toHaveText("Connected");

    const postInput = (target: Page, sentAgoMs: number) =>
      target.evaluate(
        async ({ inputUrl, sentAgoMs }) => {
          const response = await fetch(inputUrl, {
            method: "POST",
            body: JSON.stringify({
              sentAt: Date.now() - sentAgoMs,
              input: { kind: "text", text: "1" },
            }),
          });
          return response.status;
        },
        { inputUrl: `${page.url()}input`, sentAgoMs },
      );
    await other.goto(origin);
    expect(await postInput(other, 0)).toBe(401);
    expect(
      await other.evaluate(
        async (outputUrl) => (await fetch(outputUrl)).status,
        `${page.url()}output?cols=50&rows=40`,
      ),
    ).toBe(401);
    expect(await postInput(page, 10_000)).toBe(409);
    expect(await readFakeAgentInput(context.tmpHome, pid)).toBe("");
    expect(await postInput(page, 0)).toBe(200);
    await expect.poll(() => readFakeAgentInput(context.tmpHome, pid)).toBe("1");
  });
});

test("同じ QR コードを 2 台で同時に開いても、つながるのは 1 台だけ", async () => {
  await withMobile(async (fixture) => {
    await startSession(fixture);
    const url = await openQrCode(fixture);
    const pages = [
      await fixture.mobile.newPage(),
      await (await newMobile(fixture.browser)).newPage(),
    ];
    await Promise.all(pages.map((page) => page.goto(url)));
    await expect
      .poll(async () =>
        (await Promise.all(pages.map((page) => mobileStatus(page).textContent()))).sort(),
      )
      .toEqual(["Connected", "This QR code can't be used. Open a new one in Yuru."]);
  });
});

test("session や Yuru が終わると接続も QR コードも終わる", async () => {
  await withMobile(async (fixture) => {
    const { window, quitYuru } = fixture;
    const pid = await startSession(fixture);
    const url = await openQrCode(fixture);
    process.kill(pid);
    await expect(pairingDialog(window)).toHaveCount(0);
    const page = await fixture.mobile.newPage();
    await page.goto(url);
    await expect(mobileStatus(page)).toContainText("can't be used");

    await newSessionButton(window, "Codex").click();
    await expect(terminal(window)).toContainText("FAKE_CODEX started", { timeout: 10_000 });
    const connectedPage = await openOnMobile(fixture);
    await quitYuru();
    await expect(mobileStatus(connectedPage)).toContainText("Disconnected");
  });
});

test("日本語の変換を確定する Enter では送らず、次の Enter で送る", async () => {
  await withMobile(async (fixture) => {
    const { context, window } = fixture;
    const pid = await startSession(fixture);
    await recordInput(window);
    const page = await openOnMobile(fixture);
    const client = await page.context().newCDPSession(page);

    await reply(page).focus();
    await client.send("Input.imeSetComposition", {
      text: "かくにん",
      selectionStart: 4,
      selectionEnd: 4,
    });
    await client.send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "Enter",
      code: "Enter",
      text: "\r",
      windowsVirtualKeyCode: 229,
    });
    await client.send("Input.insertText", { text: "確認" });
    await expect(reply(page)).toHaveValue("確認");
    await page.waitForTimeout(700);
    expect(await readFakeAgentInput(context.tmpHome, pid)).toBe("");

    await reply(page).press("Enter");
    await expect
      .poll(() => readFakeAgentInput(context.tmpHome, pid))
      .toBe(`${PASTE_START}確認${PASTE_END}\r`);
  });
});

test("送れたか分からないときは、つながり直しても警告と入力が残る", async () => {
  await withMobile(async (fixture) => {
    await startSession(fixture);
    const page = await openOnMobile(fixture);
    await page.route("**/input", (route) => route.abort());
    const reconnected = page.waitForRequest((request) => request.url().includes("/output"));

    await reply(page).fill("1");
    await reply(page).press("Enter");
    await reconnected;
    await expect(page.getByRole("button", { name: "Esc" })).toBeEnabled();
    await expect(mobileStatus(page)).toContainText("Couldn't confirm it was sent");
    await expect(reply(page)).toHaveValue("1");

    await page.unroute("**/input");
    await reply(page).press("Enter");
    await expect(mobileStatus(page)).toHaveText("Connected");
    await expect(reply(page)).toHaveValue("");
  });
});
