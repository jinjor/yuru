import assert from "node:assert/strict";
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
  errors = new Errors({ noticesChanged: () => {} });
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
