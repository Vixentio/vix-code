import assert from "node:assert/strict";
import { test } from "node:test";

import { requestText } from "../src/model/exportAll.ts";
import { newRequest, type Request } from "../src/model/request.ts";
import { savedItems, snapshotOf } from "../src/model/restore.ts";
import { shareText } from "../src/model/shareSession.ts";
import { apply, newThread, type ChatItem, type Thread } from "../src/model/thread.ts";
import { KEPT, ownChanges, parseResult, type ToolResult } from "../src/model/toolResults.ts";
import { lookWords } from "../src/model/toolRows.ts";
import { toolOutcome, type Tool } from "../src/ui/selectors.ts";

const DIFF = "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,1 +1,1 @@\n-one\n+two\n";
const file = (change: object = {}) => ({ path: "src/a.ts", change: "modified", added: 1, removed: 1, diff: DIFF, ...change });
const activity = (thread: Thread, params: object) => apply(thread, "thread.activity", { thread: "t1", ...params }, 5);
const started = (...calls: [id: string, line: string][]) =>
  calls.reduce((thread, [id, text]) => activity(thread, { kind: "tool", id, text }), newThread("t1", "p1", "acme", "Go", 0));
const row = (thread: Thread, id: string) => thread.items.find((item) => item.kind === "tool" && item.id === id) as Tool;

test("an edit's own change is on its row while the turn runs, before or after the call's end", () => {
  let thread = started(["e1", "Edit src/a.ts"], ["e2", "Edit src/a.ts"]);
  thread = activity(thread, { kind: "detail", id: "e1", files: [file()] });
  thread = activity(thread, { kind: "toolFinished", id: "e1", succeeded: true });
  thread = activity(thread, { kind: "toolFinished", id: "e2", succeeded: true });
  thread = activity(thread, { kind: "detail", id: "e2", files: [file({ added: 3, removed: 0 })] });
  assert.equal(thread.task, null, "nothing says the turn ended");
  assert.equal(row(thread, "e1").succeeded, true);
  const own = ownChanges([row(thread, "e1"), row(thread, "e2")])!;
  assert.deepEqual([own.added, own.removed, own.files.length, own.files[0]!.diffs.length], [4, 1, 1, 2]);
});

test("a row without its calls' own change says so, and the turn's is used", () => {
  assert.equal(ownChanges([row(started(["e1", "Edit src/a.ts"]), "e1")]), null);
  const changes = (...kinds: string[]) => ownChanges(kinds.map((change) => ({ result: { files: [file({ change })] } as ToolResult })))!.files[0]!.change;
  assert.deepEqual([changes("created", "modified"), changes("modified", "deleted"), changes("deleted", "created"), changes("deleted")], ["created", "deleted", "modified", "deleted"]);
});

test("details are checked: paths stay in the folder, sizes and counts are bounded, words lose hidden characters", () => {
  const paths = ["/etc/hosts", "../up.ts", "a/../../b", "C:\\x", "~/x", "src/ok.ts"].map((path) => file({ path }));
  assert.deepEqual(parseResult({ files: paths })!.files!.map((one) => one.path), ["src/ok.ts"]);
  assert.equal(parseResult({ files: Array.from({ length: 50 }, (_, n) => file({ path: `f${n}` })), moreFiles: 4 })!.files!.length, 20);
  assert.deepEqual(parseResult({ files: [file({ diff: "x".repeat(70_000) })] })!.files![0], { path: "src/a.ts", change: "modified", added: 1, removed: 1, omitted: "tooLarge" });
  assert.deepEqual(parseResult({ files: [file({ omitted: "secret" })] })!.files![0], { path: "src/a.ts", change: "modified", added: 1, removed: 1, omitted: "secret" }, "a hidden file never shows a diff");
  const long = parseResult({ output: { exitCode: 1, text: Array.from({ length: 100 }, (_, n) => `line ${n}`).join("\n") } })!.output!;
  assert.equal(long.text!.split("\n").length, 40);
  assert.ok(long.text!.endsWith("line 99") && long.truncated);
  assert.equal(parseResult({ output: { text: "x".repeat(9_000) } })!.output!.text!.length, 4_096);
  assert.equal(parseResult({ output: { text: "a\u001b[31mb\u202Ec" } })!.output!.text, "a[31mbc");
  assert.deepEqual(parseResult({ output: { exitCode: 1, text: "leak", hidden: "secret" } }), { output: { exitCode: 1, hidden: "secret" } });
  assert.deepEqual(parseResult({ search: { pattern: "leak", hidden: "secret" } }), { patternHidden: true });
  for (const nothing of [{}, { search: {} }, { output: {} }, { files: "x" }, { files: [null] }, { output: { exitCode: "1" } }]) assert.equal(parseResult(nothing), null);
});

test("a detail for a call that isn't here, or of a kind this doesn't know, changes nothing", () => {
  const thread = started(["r1", "Run npm test"]);
  assert.equal(activity(thread, { kind: "detail", id: "gone", output: { exitCode: 1 } }), thread);
  assert.equal(activity(thread, { kind: "detail", id: "r1", somethingNew: { a: 1 } }), thread);
});

test("a command that ended with a code of its own failed, whatever its agent made of it", () => {
  let thread = activity(started(["r1", "Run npm test"], ["r2", "Run ls"]), { kind: "toolFinished", id: "r1", succeeded: true });
  thread = activity(thread, { kind: "toolFinished", id: "r2", succeeded: true });
  assert.equal(toolOutcome(row(thread, "r1"), true), "Done");
  thread = activity(thread, { kind: "detail", id: "r1", output: { exitCode: 1, text: "1 failed" } });
  thread = activity(thread, { kind: "detail", id: "r2", output: { exitCode: 0, text: "a.ts" } });
  assert.deepEqual([toolOutcome(row(thread, "r1"), true), toolOutcome(row(thread, "r2"), true)], ["Failed", "Done"]);
});

test("a row of searches says what they looked for, when all of them do", () => {
  const look = (...patterns: (string | null)[]) => lookWords(patterns.map((pattern) => ({ summary: "Search src", ...(pattern ? { result: { pattern } } : {}) })));
  assert.deepEqual(look("Refund", "Vat"), { action: "Search", name: "src", detail: "“Refund” and “Vat”" });
  assert.equal(look("Refund", null).detail, "2 searches");
});

test("a lane keeps its newest changes and output; the oldest go and their counts stay", () => {
  const ids = Array.from({ length: 30 }, (_, n) => `e${n}`);
  let thread = started(...ids.map((id): [string, string] => [id, "Edit src/a.ts"]));
  for (const id of ids) thread = activity(thread, { kind: "detail", id, files: [file({ diff: DIFF + " x\n".repeat(20_000) })] });
  const held = thread.items.reduce((sum, item) => sum + (item.kind === "tool" ? item.result?.files?.[0]?.diff?.length ?? 0 : 0), 0);
  assert.ok(held > KEPT / 2 && held <= KEPT, `${held}`);
  assert.deepEqual(row(thread, "e0").result!.files![0], { path: "src/a.ts", change: "modified", added: 1, removed: 1, omitted: "unavailable" });
  assert.ok(row(thread, "e29").result!.files![0]!.diff);
});

test("what a call did stays in the window: not saved, shared or exported", async () => {
  let thread = started(["e1", "Edit src/a.ts"], ["s1", "Search src"], ["r1", "Run npm test"]);
  thread = activity(thread, { kind: "detail", id: "e1", files: [file({ path: "src/MARK-path.ts", diff: DIFF + "+MARK-diff\n" })] });
  thread = activity(thread, { kind: "detail", id: "s1", search: { pattern: "MARK-pattern" } });
  thread = activity(thread, { kind: "detail", id: "r1", output: { exitCode: 7, text: "MARK-output" } });
  assert.equal(JSON.stringify(thread).match(/MARK-/g)!.length, 4, "it is in the window");
  const lane = { id: "t1", threadId: "t1", name: "Agent", slug: "agent", responsibility: "implement", writes: true, brief: "", dependsOn: [], dependsOnLaneIds: [], areas: [], started: true, thread };
  const request = { ...newRequest("r1", "p1", "acme", "Go", 0), phase: "active", title: "Go", lanes: [lane] } as unknown as Request;
  const saved = JSON.stringify(snapshotOf({ requests: { r1: request }, order: ["r1"], view: { kind: "thread", id: "r1" } }));
  const shared = await shareText({ request, root: "/work/acme", files: [] }, { whole: true, code: true }, async () => []);
  for (const out of [saved, JSON.stringify(shared), requestText(request, { t1: thread.items })]) {
    assert.ok(out.includes("Edit src/a.ts"), "the step's line goes as before");
    assert.ok(!out.includes("MARK-") && !out.includes("exitCode"), out.slice(0, 400));
  }
  assert.ok(row(thread, "e1").result, "saving leaves the window's own alone");
  const old: ChatItem[] = [{ kind: "tool", id: "x", summary: "Run ls", succeeded: true }];
  assert.deepEqual(savedItems([...old, { ...old[0], id: "y", result: { output: { text: "MARK" } } }]), [old[0], { ...old[0], id: "y" }], "old threads load, and a file can't bring one in");
});
