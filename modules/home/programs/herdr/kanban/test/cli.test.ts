import assert from "node:assert/strict";
import { test } from "node:test";
import { escapedBreaks } from "../src/cli.ts";

test("a --prompt with \\n and no line break is warned about, and only that", () => {
  assert.match(escapedBreaks("--prompt", "Phase 3\\ndes threads")!, /--prompt has \\n but no line break/);
  assert.equal(escapedBreaks("--prompt", "Phase 3\ndes threads"), null);
  assert.equal(escapedBreaks("--prompt", "a line break\nand a \\n meant as text"), null);
  assert.equal(escapedBreaks("--brief", "one line"), null);
  assert.equal(escapedBreaks("--brief", undefined), null);
});
