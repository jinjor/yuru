import assert from "node:assert/strict";
import os from "node:os";
import { pathToFileURL } from "node:url";
import { beforeEach, test, vi } from "vitest";

vi.mock("../../../../src/main/infra/electron/open-url.ts", () => ({
  getDefaultBrowserPath: vi.fn(),
  openUrl: vi.fn(),
}));
vi.mock("../../../../src/main/infra/exec.ts", () => ({
  exec: vi.fn(),
}));

import {
  getDefaultBrowserPath,
  openUrl,
} from "../../../../src/main/infra/electron/open-url.ts";
import { exec } from "../../../../src/main/infra/exec.ts";
import { ExternalUrl } from "../../../../src/main/services/external-url/external-url.ts";

const externalUrl = new ExternalUrl();

beforeEach(() => {
  vi.mocked(getDefaultBrowserPath).mockReset();
  vi.mocked(openUrl).mockReset();
  vi.mocked(exec).mockReset();
});

test("isExternalUrlProtocol は外部で開けるスキームだけを許可する", () => {
  for (const protocol of ["http:", "https:", "chrome:"]) {
    assert.equal(externalUrl.isExternalUrlProtocol(protocol), true, protocol);
  }
  for (const protocol of ["file:", "javascript:", "ftp:", "data:", "mailto:"]) {
    assert.equal(externalUrl.isExternalUrlProtocol(protocol), false, protocol);
  }
});

test("openFileInBrowser は既定ブラウザが取得できればそれで開き、取得できなければ file URL にフォールバックする", async () => {
  const filePath = "/tmp/demo/index.html";
  vi.mocked(getDefaultBrowserPath).mockResolvedValueOnce("/Applications/Google Chrome.app");
  vi.mocked(exec).mockResolvedValueOnce("");

  await externalUrl.openFileInBrowser(filePath);

  if (process.platform === "darwin") {
    assert.deepEqual(vi.mocked(exec).mock.calls, [
      ["open", ["-a", "/Applications/Google Chrome.app", filePath], os.homedir()],
    ]);
    assert.equal(vi.mocked(openUrl).mock.calls.length, 0);
  } else {
    assert.deepEqual(vi.mocked(openUrl).mock.calls, [[pathToFileURL(filePath)]]);
  }

  vi.mocked(exec).mockReset();
  vi.mocked(openUrl).mockReset();
  vi.mocked(getDefaultBrowserPath).mockResolvedValueOnce(null);
  vi.mocked(openUrl).mockResolvedValueOnce();

  await externalUrl.openFileInBrowser(filePath);

  assert.equal(vi.mocked(exec).mock.calls.length, 0);
  assert.deepEqual(vi.mocked(openUrl).mock.calls, [[pathToFileURL(filePath)]]);
});
