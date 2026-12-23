import assert from "node:assert/strict";
import { test } from "node:test";

import { foldersOf, typedFolders } from "../src/model/laneFolders.ts";

test("folders are read one per line, as people write paths", () => {
  assert.deepEqual(typedFolders("  web/\n./packages/ui\n\n/docs\nweb\napp/[id]\n my folder \n"), ["web", "packages/ui", "docs", "app/[id]", "my folder"]);
  assert.deepEqual(typedFolders(""), []);
  assert.deepEqual(typedFolders("/\n.\n./"), []);
  // What isn't a folder in the project is the core's to refuse, never quietly changed into one.
  assert.deepEqual(typedFolders("../web\n.git"), ["../web", ".git"]);
});

test("a project without the setting gives agents everything", () => {
  assert.deepEqual(foldersOf({ a: ["web"], b: "web", c: ["web", 1] }, "a"), ["web"]);
  assert.deepEqual(foldersOf({ b: "web" }, "b"), []);
  assert.deepEqual(foldersOf({ c: ["web", 1] }, "c"), ["web"]);
  assert.deepEqual(foldersOf({}, "a"), []);
  assert.deepEqual(foldersOf(null, "a"), []);
});
