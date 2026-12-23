import test from "node:test";
import assert from "node:assert/strict";
import { children, toDraft, commitPrompt } from "../src/model/files.ts";
import { checkedText } from "../src/fileStore.ts";

test("tree collapses folders and marks changes below them", () => {
  const files = ["src/a.ts", "src/b.ts", "README.md"];
  assert.deepEqual(children(files, { "src/a.ts": " M" }, "", ""), [
    { path: "src", directory: true, changed: true },
    { path: "README.md", directory: false, changed: false },
  ]);
  assert.equal(children(files, {}, "", "A.TS")[0]?.path, "src/a.ts");
  assert.equal(children(files, {}, "src", "").length, 2);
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
