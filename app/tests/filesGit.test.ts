import test from "node:test";
import assert from "node:assert/strict";
import { toDraft, commitPrompt } from "../src/model/files.ts";
import { checkedText, diskText, editorText } from "../src/fileStore.ts";
import { findFiles, folderIndex, foldersOf, treeRows } from "../src/model/fileTree.ts";

test("the file tree joins folders that hold only the next, and marks changes on the way down", () => {
  const files = ["src/server/a.ts", "src/server/b10.ts", "src/server/b2.ts", "README.md"];
  const index = folderIndex(files);
  assert.deepEqual(treeRows(index, new Set(), { "src/server/a.ts": " M" }), [
    { path: "src/server", name: "src/server", depth: 0, open: false, change: "in" },
    { path: "README.md", name: "README.md", depth: 0, open: null, change: null },
  ]);
  assert.deepEqual(treeRows(index, new Set(["src/server"]), {}).map(({ name, depth }) => [name, depth]),
    [["src/server", 0], ["a.ts", 1], ["b2.ts", 1], ["b10.ts", 1], ["README.md", 0]]);
  assert.deepEqual(foldersOf("src/server/a.ts"), ["src", "src/server"]);
});

test("finding a file puts names before folders", () => {
  const files = ["money/index.ts", "src/money.ts", "src/old-money.ts", "README.md"];
  assert.deepEqual(findFiles(files, "money", 5).found, ["src/money.ts", "src/old-money.ts", "money/index.ts"]);
  assert.deepEqual(findFiles(files, "src mon", 1), { found: ["src/money.ts"], more: 1 });
});

test("an edited text keeps the file's own line ends", () => {
  assert.equal(editorText("a\r\nb"), "a\nb");
  assert.equal(diskText("a\r\nb", "a\nc"), "a\r\nc");
  assert.equal(diskText("a\nb", "a\nc"), "a\nc");
});

test("quotes keep the draft and never silently truncate a file", () => {
  assert.match(toDraft("Question", "x", "hello", 100), /^Question\n\nx\n> hello/);
  assert.throws(() => toDraft("", "x", "large", 4));
  assert.throws(() => commitPrompt(["a".repeat(4100)]));
  assert.match(commitPrompt(["+a", "-b"]), /\+a\n-b/);
});

test("failed and positive scans block outgoing content and remove the temporary text", async () => {
  let removed = 0;
  for (const outcome of ["ok", "found", "failed"]) {
    const scan = checkedText("example", {
      add: async () => ({ id: "file" }),
      check: async () => { if (outcome === "failed") throw Error(); return outcome === "found" ? [{}] : []; },
      remove: async () => { removed++; },
    });
    if (outcome === "ok") await scan;
    else await assert.rejects(scan);
  }
  assert.equal(removed, 3);
});

import { suggest, rememberOffer, showOffer } from "../src/gitStore.ts";

test("suggestion waits for a clean scan and matches the side chat even if events arrive early", async () => {
  const steps: string[] = [];
  let receive = (_method: string, _params: Record<string, unknown>) => {};
  const port = {
    listen: async (handle: typeof receive) => { receive = handle; return () => { steps.push("closed"); }; },
    ask: async () => {
      steps.push("asked");
      receive("thread.sideActivity", { thread: "one", side: "other", kind: "message", text: "wrong" });
      receive("thread.sideActivity", { thread: "one", side: "ours", kind: "message", text: "Add tests" });
      receive("thread.sideActivity", { thread: "one", side: "ours", kind: "end", succeeded: true });
      return { side: "ours" };
    },
    scan: async () => { steps.push("checked"); },
  };
  assert.equal(await suggest("one", ["+example"], port), "Add tests");
  assert.deepEqual(steps, ["checked", "asked", "closed"]);
  await assert.rejects(suggest("one", ["+example"], { ...port, scan: async () => { throw Error(); } }));
  assert.equal(steps.length, 3);
});

test("a dismissed archive offer stays dismissed for that pull request", () => {
  assert.ok(showOffer("one", 123));
  rememberOffer("one", 123);
  assert.equal(showOffer("one", 123), false);
  assert.ok(showOffer("one", 124));
});
