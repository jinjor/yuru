import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, test, vi } from "vitest";

import { resolveCommandPaths } from "../../../../src/main/infra/command-paths.ts";
import { Agents } from "../../../../src/main/services/agents/agents.ts";
import { Errors } from "../../../../src/main/services/errors/errors.ts";

// CLI をログインシェルで探すことは偽物にする。本物の結果は、このマシンに何が入っているかで変わる。
vi.mock("../../../../src/main/infra/command-paths.ts", async (importOriginal) => ({
  ...(await importOriginal()),
  resolveCommandPaths: vi.fn(),
}));

const found = (...commands: string[]) =>
  new Map(commands.map((command) => [command, { path: `/bin/${command}`, pathEnv: "/bin" }]));

let errors: Errors;
let agents: Agents;

beforeEach(() => {
  vi.mocked(resolveCommandPaths).mockReset();
  errors = new Errors({ onNoticesChanged: () => {} });
  agents = new Agents({ errors });
});

function installedIds(): Promise<string[]> {
  return agents.listInstalled().then((installed) => installed.map(({ agent }) => agent.id));
}

test("見つかった CLI の agent だけを返し、ログインシェルは 1 回しか起動しない", async () => {
  vi.mocked(resolveCommandPaths).mockResolvedValue({
    found: found("claude", "codex"),
    error: null,
  });

  assert.deepEqual(await installedIds(), ["claude", "codex"]);
  assert.deepEqual(await installedIds(), ["claude", "codex"]);
  assert.equal(vi.mocked(resolveCommandPaths).mock.calls.length, 1);
});

test("同時に頼まれても、ログインシェルは 1 回しか起動しない", async () => {
  vi.mocked(resolveCommandPaths).mockResolvedValue({ found: found("claude"), error: null });

  const [first, second] = await Promise.all([installedIds(), installedIds()]);

  assert.deepEqual(first, ["claude"]);
  assert.deepEqual(second, ["claude"]);
  assert.equal(vi.mocked(resolveCommandPaths).mock.calls.length, 1);
});

test("ログインシェルが途中で失敗したら、見つかった分だけ返して記録し、次に頼まれたら探し直す", async () => {
  vi.mocked(resolveCommandPaths).mockResolvedValueOnce({
    found: found("claude"),
    error: new Error("login shell exited before resolving commands"),
  });
  vi.mocked(resolveCommandPaths).mockResolvedValueOnce({
    found: found("claude", "codex"),
    error: null,
  });

  assert.deepEqual(await installedIds(), ["claude"]);
  assert.equal(errors.listErrorNotices().length, 1);
  assert.deepEqual(await installedIds(), ["claude", "codex"]);
});

test("installYuruSkill は標準の置き場所と Claude の plugin に置き、毎回上書きする", async (t) => {
  const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "yuru-skill-test-"));
  t.onTestFinished(() => fs.promises.rm(tempDir, { recursive: true, force: true }));

  // 標準の置き場所はホームの下に、Claude の plugin は YURU_HOME の下に置かれる。
  vi.stubEnv("HOME", tempDir);
  vi.stubEnv("YURU_HOME", path.join(tempDir, ".yuru"));
  const sourceSkillPath = path.join(tempDir, "source", "SKILL.md");
  const standardSkillPath = path.join(tempDir, ".agents", "skills", "yuru", "SKILL.md");
  const pluginDir = path.join(tempDir, ".yuru", "plugin");
  const pluginSkillPath = path.join(pluginDir, "skills", "yuru", "SKILL.md");
  const pluginManifestPath = path.join(pluginDir, ".claude-plugin", "plugin.json");
  const manifest = {
    name: "yuru",
    description: "Use Yuru to create task worktrees and start agent sessions.",
  };

  await fs.promises.mkdir(path.dirname(sourceSkillPath), { recursive: true });
  await fs.promises.writeFile(sourceSkillPath, "first skill\n");
  await agents.installYuruSkill(sourceSkillPath);

  assert.equal(await fs.promises.readFile(standardSkillPath, "utf8"), "first skill\n");
  assert.equal(await fs.promises.readFile(pluginSkillPath, "utf8"), "first skill\n");
  assert.deepEqual(JSON.parse(await fs.promises.readFile(pluginManifestPath, "utf8")), manifest);

  await fs.promises.writeFile(sourceSkillPath, "updated skill\n");
  await fs.promises.writeFile(pluginManifestPath, "stale manifest\n");
  await agents.installYuruSkill(sourceSkillPath);

  assert.equal(await fs.promises.readFile(standardSkillPath, "utf8"), "updated skill\n");
  assert.equal(await fs.promises.readFile(pluginSkillPath, "utf8"), "updated skill\n");
  assert.deepEqual(JSON.parse(await fs.promises.readFile(pluginManifestPath, "utf8")), manifest);
});
