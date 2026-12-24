import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "vitest";
import { archiveApp, createApp, signApp } from "./yuru-app-fixture.ts";

const installScript = fs.readFileSync(path.resolve("install.sh"), "utf8");

function writeExecutable(filePath: string, contents: string): void {
  fs.writeFileSync(filePath, contents);
  fs.chmodSync(filePath, 0o755);
}

interface InstallOptions {
  shell?: string;
  yuruBinOnPath?: boolean;
  // すでに Yuru.app が置かれているか。
  installed?: boolean;
  // ダウンロードする app に署名があるか。
  signed?: boolean;
}

function runInstall(
  t: TestContext,
  {
    shell = "/bin/zsh",
    yuruBinOnPath = false,
    installed = false,
    signed = true,
  }: InstallOptions = {},
) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-install-"));
  t.onTestFinished(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const homeDir = path.join(tempDir, "home");
  const appsDir = path.join(homeDir, "Applications");
  const yuruHome = path.join(homeDir, ".yuru");
  const yuruBinDir = path.join(yuruHome, "bin");
  const commandBinDir = path.join(tempDir, "commands");
  const curlLogPath = path.join(tempDir, "curl.log");
  const archivePath = path.join(tempDir, "release.zip");
  fs.mkdirSync(commandBinDir);
  fs.mkdirSync(homeDir);
  if (installed) {
    createApp(path.join(appsDir, "Yuru.app"), "old");
  }

  const releasedAppPath = path.join(tempDir, "release", "Yuru.app");
  createApp(releasedAppPath, "new");
  if (signed) {
    signApp(releasedAppPath);
  }
  archiveApp(releasedAppPath, archivePath);

  writeExecutable(path.join(commandBinDir, "git"), "#!/bin/sh\n");
  writeExecutable(path.join(commandBinDir, "node"), "#!/bin/sh\n");
  writeExecutable(
    path.join(commandBinDir, "curl"),
    `#!/bin/sh
for last; do :; done
printf '%s\\n' "$last" >> "$YURU_TEST_CURL_LOG"
while [ "$1" != "--output" ]; do shift; done
cp "$YURU_TEST_ARCHIVE" "$2"
`,
  );

  const pathEntries = [commandBinDir, "/usr/bin", "/bin"];
  if (yuruBinOnPath) {
    pathEntries.unshift(yuruBinDir);
  }

  // README の手順 (curl ... | bash) と同じく、標準入力から実行する。
  const result = spawnSync("/bin/bash", [], {
    encoding: "utf8",
    input: installScript,
    cwd: tempDir,
    env: {
      ...process.env,
      HOME: homeDir,
      PATH: pathEntries.join(":"),
      SHELL: shell,
      YURU_TEST_ARCHIVE: archivePath,
      YURU_TEST_CURL_LOG: curlLogPath,
      YURU_APPLICATIONS_DIR: appsDir,
      YURU_HOME: yuruHome,
    },
  });

  return {
    status: result.status,
    output: result.stdout,
    stderr: result.stderr,
    homeDir,
    appsDir,
    wrapperPath: path.join(yuruBinDir, "yuru"),
    downloads: () =>
      fs.existsSync(curlLogPath) ? fs.readFileSync(curlLogPath, "utf8").trim().split("\n") : [],
    installedVersion: () =>
      fs.readFileSync(path.join(appsDir, "Yuru.app/Contents/Resources/app/version"), "utf8"),
  };
}

const macOnly = { skip: process.platform !== "darwin" || process.arch !== "arm64" };

test("install.sh installs the latest build and prints zsh PATH setup", macOnly, (t) => {
  const { appsDir, downloads, homeDir, installedVersion, output, status, stderr, wrapperPath } =
    runInstall(t);

  assert.equal(status, 0, stderr);
  assert.deepEqual(downloads(), [
    "https://github.com/jinjor/yuru/releases/latest/download/Yuru-darwin-arm64.zip",
  ]);
  assert.equal(installedVersion(), "new");
  assert.deepEqual(fs.readdirSync(appsDir), ["Yuru.app"]);
  assert.equal(fs.readFileSync(wrapperPath, "utf8"), "new launcher\n");
  assert.equal(fs.statSync(wrapperPath).mode & 0o777, 0o755);
  assert.equal(fs.existsSync(path.join(homeDir, ".zshrc")), false);
  assert.match(output, /Installed yuru to .*\/\.yuru\/bin\/yuru/);
  assert.match(output, /Copy and run these commands/);
  assert.match(
    output,
    /printf '\\nexport PATH="\$HOME\/\.yuru\/bin:\$PATH"\\n' >> "\$HOME\/\.zshrc"/,
  );
  assert.match(output, /source "\$HOME\/\.zshrc"/);
});

test("install.sh はすでにある Yuru.app を置き換えず、yuru コマンドだけ置き直す", macOnly, (t) => {
  const { downloads, installedVersion, output, status, stderr, wrapperPath } = runInstall(t, {
    installed: true,
  });

  assert.equal(status, 0, stderr);
  assert.match(output, /already installed/);
  assert.deepEqual(downloads(), []);
  assert.equal(installedVersion(), "old");
  assert.equal(fs.readFileSync(wrapperPath, "utf8"), "old launcher\n");
});

test("install.sh は署名の検証に通らない app を入れない", macOnly, (t) => {
  const { appsDir, status } = runInstall(t, { signed: false });

  assert.notEqual(status, 0);
  assert.deepEqual(fs.readdirSync(appsDir), []);
});

test("install.sh skips shell-specific setup when ~/.yuru/bin is already on PATH", macOnly, (t) => {
  const { output } = runInstall(t, { yuruBinOnPath: true });

  assert.doesNotMatch(output, /Copy and run these commands/);
  assert.match(output, /Yuru is ready\. Run 'yuru' to open it\./);
});

test("install.sh only prints .zshrc setup for zsh", macOnly, (t) => {
  const { output, stderr } = runInstall(t, { shell: "/bin/fish" });

  assert.doesNotMatch(output, /\.zshrc/);
  assert.doesNotMatch(output, /Copy and run these commands/);
  assert.match(stderr, /PATH setup is not supported yet for shell: \/bin\/fish/);
});
