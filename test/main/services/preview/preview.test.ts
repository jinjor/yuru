import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, vi, type TestContext } from "vitest";
import { buildChangeFiles } from "../../../../src/main/services/changes/change-files.ts";
import type { ChangesSnapshot } from "../../../../src/main/services/changes/index.ts";
import type { DiffSources } from "../../../../src/main/services/changes/diff-source.ts";
import type { GitPathState, WorktreeGitState } from "../../../../src/shared/changes.ts";
import { Errors } from "../../../../src/main/services/errors/errors.ts";
import { ExternalUrl } from "../../../../src/main/services/external-url/external-url.ts";
import { Preview } from "../../../../src/main/services/preview/preview.ts";
import { PDF_VIEWER_ORIGIN } from "../../../../src/main/services/preview/pdf-preview.ts";

function gitStateOf(pathStates: GitPathState[]): WorktreeGitState {
  return {
    pathStates,
    ...buildChangeFiles(pathStates),
    committedChanges: null,
  };
}

function createPreviewHarness(worktreePath: string) {
  const listeners: Array<(worktreeId: string) => void> = [];
  let cachedSnapshot: ChangesSnapshot | null = null;
  const changes = {
    addSnapshotListener: (listener: (worktreeId: string) => void) => {
      listeners.push(listener);
    },
    getCachedSnapshot: () => cachedSnapshot,
    readCurrentDiffContent: vi.fn(async (): Promise<Buffer | null> => Buffer.from("<h1>hi</h1>")),
    resolveDiffSources: vi.fn(
      async (_cwd: string, filePath: string): Promise<DiffSources> => ({
        original: null,
        current: { kind: "worktree" as const, path: filePath },
      }),
    ),
    loadDiffBuffers: vi.fn(),
  };
  const worktrees = {
    resolveRoot: vi.fn(async () => worktreePath),
  };
  const errors = new Errors({ onNoticesChanged: () => {} });
  const externalUrl = new ExternalUrl();
  const preview = new Preview({
    errors,
    externalUrl,
    worktrees: worktrees as never,
    changes: changes as never,
    gitHub: {} as never,
  });

  const emitSnapshot = (worktreeId: string, snapshot: ChangesSnapshot | null) => {
    cachedSnapshot = snapshot;
    for (const listener of listeners) {
      listener(worktreeId);
    }
  };

  return { preview, changes, externalUrl, emitSnapshot };
}

test("Changes のスナップショット更新で変更中・gitignore・変更解除のプレビューだけ invalidate する", () => {
  const { preview, emitSnapshot } = createPreviewHarness("/repo");
  const cleanInvalidated = vi.fn();
  const dirtyInvalidated = vi.fn();
  const ignoredInvalidated = vi.fn();

  const detachClean = preview.attachPreview("wt-1", "clean.ts", null, cleanInvalidated);
  const detachDirty = preview.attachPreview("wt-1", "dirty.ts", null, dirtyInvalidated);
  const detachIgnored = preview.attachPreview("wt-1", "out/result.txt", null, ignoredInvalidated);

  emitSnapshot("wt-1", {
    worktreePath: "/repo",
    gitState: gitStateOf([
      { path: "dirty.ts", indexStatus: "", worktreeStatus: "M", conflicted: false, ignored: false },
      { path: "out", indexStatus: "", worktreeStatus: "", conflicted: false, ignored: true },
    ]),
    base: null,
    committedEntries: [],
    headSha: null,
  });
  assert.equal(cleanInvalidated.mock.calls.length, 0);
  assert.equal(dirtyInvalidated.mock.calls.length, 1);
  assert.equal(ignoredInvalidated.mock.calls.length, 1);

  // dirty.ts が clean に戻った瞬間だけ 1 回 invalidate し、その次の clean スナップショットでは止まる
  emitSnapshot("wt-1", {
    worktreePath: "/repo",
    gitState: gitStateOf([
      { path: "out", indexStatus: "", worktreeStatus: "", conflicted: false, ignored: true },
    ]),
    base: null,
    committedEntries: [],
    headSha: null,
  });
  assert.equal(dirtyInvalidated.mock.calls.length, 2);
  assert.equal(ignoredInvalidated.mock.calls.length, 2);

  emitSnapshot("wt-1", {
    worktreePath: "/repo",
    gitState: gitStateOf([
      { path: "out", indexStatus: "", worktreeStatus: "", conflicted: false, ignored: true },
    ]),
    base: null,
    committedEntries: [],
    headSha: null,
  });
  assert.equal(dirtyInvalidated.mock.calls.length, 2);
  assert.equal(ignoredInvalidated.mock.calls.length, 3);

  detachClean();
  detachDirty();
  detachIgnored();
});

test("blame は、そのファイルの Git の状態か HEAD が変わったときだけ invalidate する", () => {
  const { preview, emitSnapshot } = createPreviewHarness("/repo");
  const invalidated = vi.fn();
  const snapshot = (headSha: string, pathStates: GitPathState[] = []): ChangesSnapshot => ({
    worktreePath: "/repo",
    gitState: gitStateOf(pathStates),
    base: null,
    committedEntries: [],
    headSha,
  });
  const modified = {
    path: "a.ts",
    indexStatus: "",
    worktreeStatus: "M",
    conflicted: false,
    ignored: false,
    unstagedLineStat: { added: 1, deleted: 0 },
  };

  emitSnapshot("wt-1", snapshot("head-1"));
  const detach = preview.attachBlame("wt-1", "a.ts", invalidated);

  // ほかのファイルだけが変わった
  emitSnapshot("wt-1", snapshot("head-1", [{ ...modified, path: "b.ts" }]));
  assert.equal(invalidated.mock.calls.length, 0);

  // このファイルが変わった。同じ状態が続く間は読み直さない
  emitSnapshot("wt-1", snapshot("head-1", [modified]));
  emitSnapshot("wt-1", snapshot("head-1", [modified]));
  assert.equal(invalidated.mock.calls.length, 1);

  // 行数が変わった
  emitSnapshot(
    "wt-1",
    snapshot("head-1", [{ ...modified, unstagedLineStat: { added: 2, deleted: 0 } }]),
  );
  assert.equal(invalidated.mock.calls.length, 2);

  // ファイルに変更が無くても、HEAD が作り直された
  emitSnapshot("wt-1", snapshot("head-1"));
  emitSnapshot("wt-1", snapshot("head-2"));
  assert.equal(invalidated.mock.calls.length, 4);

  // ほかの worktree の変化では読み直さない
  emitSnapshot("wt-2", snapshot("head-3"));
  assert.equal(invalidated.mock.calls.length, 4);

  detach();
  emitSnapshot("wt-1", snapshot("head-4"));
  assert.equal(invalidated.mock.calls.length, 4);
});

test("HTML / PDF プレビューのフレーム遷移判定と購読終了時の grant 解放を Preview 内に閉じる", async (t: TestContext) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-preview-service-"));
  t.onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "index.html"), "<h1>hi</h1>");
  fs.writeFileSync(path.join(dir, "doc.pdf"), "%PDF-1.4\ncontent");

  const { preview } = createPreviewHarness(dir);

  const detachHtml = preview.attachHtmlPreview("wt-1", "index.html", null, () => {});
  const htmlGrant = await preview.loadHtmlPreview("wt-1", "index.html", null);
  assert.ok(htmlGrant);
  const htmlUrl = htmlGrant.url;

  assert.equal(preview.isActiveHtmlPreviewUrl(htmlUrl), true);
  assert.equal(
    preview.shouldPreventFrameNavigation({
      isMainFrame: false,
      url: htmlUrl,
      frameUrls: [htmlUrl, "file:///app/index.html"],
    }),
    false,
  );
  assert.equal(
    preview.shouldPreventFrameNavigation({
      isMainFrame: false,
      url: "https://example.invalid/redirect",
      frameUrls: [htmlUrl, "file:///app/index.html"],
    }),
    true,
  );
  assert.equal(
    preview.shouldPreventFrameNavigation({
      isMainFrame: true,
      url: htmlUrl,
      frameUrls: ["file:///app/index.html"],
    }),
    true,
  );

  detachHtml();
  assert.equal(preview.isActiveHtmlPreviewUrl(htmlUrl), false);

  const detachPdf = preview.attachPdfPreview("wt-1", "doc.pdf", null, () => {});
  const pdfOutcome = await preview.loadPdfPreview("wt-1", "doc.pdf", null);
  assert.equal(pdfOutcome.kind, "ready");
  const pdfUrl = pdfOutcome.grant.url;

  // 有効な PDF URL への遷移は許可し、PDF フレームからの外部遷移は止める
  assert.equal(
    preview.shouldPreventFrameNavigation({
      isMainFrame: false,
      url: pdfUrl,
      frameUrls: [pdfUrl, `${PDF_VIEWER_ORIGIN}/index.html`],
    }),
    false,
  );
  assert.equal(
    preview.shouldPreventFrameNavigation({
      isMainFrame: false,
      url: "https://example.invalid/escape",
      frameUrls: [`${PDF_VIEWER_ORIGIN}/index.html`, "file:///app/index.html"],
    }),
    true,
  );

  detachPdf();
  assert.equal(
    preview.shouldPreventFrameNavigation({
      isMainFrame: false,
      url: pdfUrl,
      frameUrls: [pdfUrl, `${PDF_VIEWER_ORIGIN}/index.html`],
    }),
    true,
  );
});

test("古い HTML 読み込みが開き直し後に遅れて完了・不在を返しても、新しい有効 URL を取り消さない", async (t: TestContext) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-preview-html-race-"));
  t.onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "index.html"), "<h1>v2</h1>");

  const { preview, changes } = createPreviewHarness(dir);
  let resolveFirst!: (value: Buffer | null) => void;
  let resolveSecondMissing!: (value: Buffer | null) => void;
  let call = 0;
  changes.readCurrentDiffContent.mockImplementation(
    () =>
      new Promise<Buffer | null>((resolve) => {
        call += 1;
        if (call === 1) {
          resolveFirst = resolve;
        } else if (call === 2) {
          resolveSecondMissing = resolve;
        } else {
          resolve(Buffer.from("<h1>v3</h1>"));
        }
      }),
  );

  // 1 回目の読み込みを保留したまま閉じ、同じファイルを開き直す
  const detachFirst = preview.attachHtmlPreview("wt-1", "index.html", null, () => {});
  const firstLoad = preview.loadHtmlPreview("wt-1", "index.html", null);
  detachFirst();

  // 2 回目の読み込み (不在になる予定) を保留したまま、3 回目で最新 URL を確立する
  const detachReopened = preview.attachHtmlPreview("wt-1", "index.html", null, () => {});
  const secondLoad = preview.loadHtmlPreview("wt-1", "index.html", null);
  const latestGrant = await preview.loadHtmlPreview("wt-1", "index.html", null);
  assert.ok(latestGrant);
  assert.equal(preview.isActiveHtmlPreviewUrl(latestGrant.url), true);

  // 古い読み込みがそれぞれ別内容・不在で完了しても、最新の有効 URL は残る
  resolveFirst(Buffer.from("<h1>v1</h1>"));
  resolveSecondMissing(null);
  assert.equal(await firstLoad, null);
  assert.equal(await secondLoad, null);
  assert.equal(preview.isActiveHtmlPreviewUrl(latestGrant.url), true);

  detachReopened();
  assert.equal(preview.isActiveHtmlPreviewUrl(latestGrant.url), false);
});

test("古い PDF 読み込みが開き直し後に遅れて完了・不在を返しても、新しい有効 URL を取り消さない", async (t: TestContext) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-preview-pdf-race-"));
  t.onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "doc.pdf"), "%PDF-1.4\nv2");

  const { preview, changes } = createPreviewHarness(dir);
  let resolveFirst!: (value: DiffSources) => void;
  let resolveSecondMissing!: (value: DiffSources) => void;
  let call = 0;
  changes.resolveDiffSources.mockImplementation(
    () =>
      new Promise<DiffSources>((resolve) => {
        call += 1;
        if (call === 1) {
          resolveFirst = resolve;
        } else if (call === 2) {
          resolveSecondMissing = resolve;
        } else {
          resolve({ original: null, current: { kind: "worktree", path: "doc.pdf" } });
        }
      }),
  );

  // 1 回目の読み込みを保留したまま閉じ、同じファイルを開き直す
  const detachFirst = preview.attachPdfPreview("wt-1", "doc.pdf", null, () => {});
  const firstLoad = preview.loadPdfPreview("wt-1", "doc.pdf", null);
  detachFirst();

  // 2 回目の読み込み (不在になる予定) を保留したまま、3 回目で最新 URL を確立する
  const detachReopened = preview.attachPdfPreview("wt-1", "doc.pdf", null, () => {});
  const secondLoad = preview.loadPdfPreview("wt-1", "doc.pdf", null);
  const latestOutcome = await preview.loadPdfPreview("wt-1", "doc.pdf", null);
  assert.equal(latestOutcome.kind, "ready");
  const latestUrl = latestOutcome.grant.url;
  assert.equal(
    preview.shouldCancelRequest({
      url: latestUrl,
      frameUrls: [latestUrl],
      initiatorOrigin: PDF_VIEWER_ORIGIN,
    }),
    false,
  );

  // 古い読み込みがそれぞれ完了・不在で戻っても、最新の有効 URL は取り消されない
  fs.writeFileSync(path.join(dir, "doc.pdf"), "%PDF-1.4\nv1-stale");
  resolveFirst({ original: null, current: { kind: "worktree", path: "doc.pdf" } });
  resolveSecondMissing({ original: null, current: null });
  assert.deepEqual(await firstLoad, { kind: "unavailable" });
  assert.deepEqual(await secondLoad, { kind: "unavailable" });
  assert.equal(
    preview.shouldCancelRequest({
      url: latestUrl,
      frameUrls: [latestUrl],
      initiatorOrigin: PDF_VIEWER_ORIGIN,
    }),
    false,
  );

  detachReopened();
  assert.equal(
    preview.shouldCancelRequest({
      url: latestUrl,
      frameUrls: [latestUrl],
      initiatorOrigin: PDF_VIEWER_ORIGIN,
    }),
    true,
  );
});

test("openHtmlInBrowser は実在する HTML ファイルだけをブラウザで開き、非 HTML・不在・ルート外相対パスを拒否する", async (t: TestContext) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-preview-open-browser-"));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-preview-outside-"));
  t.onTestFinished(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  });
  const worktreeHtml = path.join(dir, "page.html");
  const worktreeHtm = path.join(dir, "legacy.HTM");
  const worktreeTs = path.join(dir, "app.ts");
  const htmlDir = path.join(dir, "folder.html");
  const externalHtml = path.join(outsideDir, "external.html");
  fs.writeFileSync(worktreeHtml, "<h1>page</h1>");
  fs.writeFileSync(worktreeHtm, "<h1>htm</h1>");
  fs.writeFileSync(worktreeTs, "export {};");
  fs.mkdirSync(htmlDir);
  fs.writeFileSync(externalHtml, "<h1>external</h1>");

  const { preview, externalUrl } = createPreviewHarness(dir);
  const openSpy = vi.spyOn(externalUrl, "openFileInBrowser").mockResolvedValue();

  await preview.openHtmlInBrowser("wt-1", "page.html");
  await preview.openHtmlInBrowser("wt-1", "legacy.HTM");
  await preview.openHtmlInBrowser("wt-1", externalHtml);
  assert.deepEqual(openSpy.mock.calls, [[worktreeHtml], [worktreeHtm], [externalHtml]]);

  const relativeTraversal = path.relative(dir, externalHtml);
  for (const rejected of ["app.ts", "missing.html", "folder.html", relativeTraversal]) {
    await assert.rejects(() => preview.openHtmlInBrowser("wt-1", rejected));
  }
  assert.equal(openSpy.mock.calls.length, 3);
});
