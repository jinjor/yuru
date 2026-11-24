import assert from "node:assert/strict";
import { test } from "vitest";
import { isBinaryContent } from "../../../src/main/infra/binary-content.ts";

test("バイナリかどうかを NUL バイトで判定する", () => {
  assert.equal(isBinaryContent(new TextEncoder().encode("日本語のテキスト\n")), false);
  assert.equal(isBinaryContent(new Uint8Array()), false);
  assert.equal(isBinaryContent(new Uint8Array([48])), false); // 文字の 0
  assert.equal(isBinaryContent(new Uint8Array([65, 0, 66])), true);
});
