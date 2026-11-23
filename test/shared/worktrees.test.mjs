import assert from "node:assert/strict";
import { test } from "vitest";
import { Value } from "typebox/value";
import { BranchName } from "../../src/shared/worktrees.ts";

test("branch 名は英数字と . _ / - だけで、/ で終わらない", () => {
  for (const name of ["main", "feature/x", "v1.2_a-b", "a"]) {
    assert.equal(Value.Check(BranchName, name), true, name);
  }
  for (const name of ["", "feature/", "a b", "a@b", "日本語"]) {
    assert.equal(Value.Check(BranchName, name), false, name);
  }
});
