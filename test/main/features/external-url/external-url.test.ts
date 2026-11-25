import assert from "node:assert/strict";
import { test } from "vitest";

import { isExternalUrlProtocol } from "../../../../src/main/features/external-url/external-url.ts";

test("isExternalUrlProtocol は外部で開けるスキームだけを許可する", () => {
  for (const protocol of ["http:", "https:", "chrome:"]) {
    assert.equal(isExternalUrlProtocol(protocol), true, protocol);
  }
  for (const protocol of ["file:", "javascript:", "ftp:", "data:", "mailto:"]) {
    assert.equal(isExternalUrlProtocol(protocol), false, protocol);
  }
});
