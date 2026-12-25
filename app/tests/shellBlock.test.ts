import assert from "node:assert/strict";
import { test } from "node:test";

import { shellBlock } from "../src/model/shellBlock.ts";

test("a shell block runs as it's shown, and nothing else offers Run", () => {
  assert.equal(shellBlock("sh", "npm install\nnpm run dev\n"), "npm install\nnpm run dev");
  assert.equal(shellBlock("Bash", "\tnpm test"), "  npm test");
  assert.equal(shellBlock("console", "$ npm test\n12 passing\n$ git status\n"), "npm test\ngit status", "what it printed isn't typed");
  for (const lang of [null, "ts", "json", "text", "python"]) assert.equal(shellBlock(lang, "rm x"), null);
  assert.equal(shellBlock("sh", "  \n"), null);
  assert.equal(shellBlock("sh", "a".repeat(4_001)), null);
  for (const hidden of ["ls\u202e", "ls\u0000", "ls\u001b[2K", "l\u200bs", "ls\rrm x"]) assert.equal(shellBlock("sh", hidden), null, JSON.stringify(hidden));
});
