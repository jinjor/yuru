import assert from "node:assert/strict";
import { test } from "vitest";

import { ExternalUrl } from "../../../../src/main/services/external-url/external-url.ts";

const externalUrl = new ExternalUrl();

test("isExternalUrlProtocol は外部で開けるスキームだけを許可する", () => {
  for (const protocol of ["http:", "https:", "chrome:"]) {
    assert.equal(externalUrl.isExternalUrlProtocol(protocol), true, protocol);
  }
  for (const protocol of ["file:", "javascript:", "ftp:", "data:", "mailto:"]) {
    assert.equal(externalUrl.isExternalUrlProtocol(protocol), false, protocol);
  }
});
