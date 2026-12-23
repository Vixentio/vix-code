import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

import { linearAddress, LINEAR_WORDS, parseConnected, parseLinearNow, type LinearRef } from "../src/model/linearReply.ts";
import { parseIssueRef, parseLinearIssues } from "../src/model/issues.ts";
import { createStore, type Ports } from "../src/store.ts";

const project = { id: "p1", name: "web", root: "/work/web" };
const eng: LinearRef = { source: "linear", key: "ENG-12", title: "Refunds fail", workspace: "acme" };
const HERE = { url: "https://linear.app/acme/issue/ENG-12", title: "Refunds fail", open: true, posted: null };
const refused = (reason: string, message = reason) => Object.assign(new Error(message), { reason, message });

type Answers = { state?: () => unknown; issue?: () => unknown; comment?: () => unknown; check?: () => unknown; connect?: () => unknown };

/** A finished request from a Linear issue, and Rust as the test answers it. */
async function finished(answers: Answers = {}, issue: LinearRef = eng) {
  let ids = 0;
  const calls: unknown[][] = [];
  const answer = (name: keyof Answers, other: unknown) => async (...args: unknown[]) => { calls.push([name, ...args]); return answers[name] ? answers[name]() : other; };
  const store = createStore({
    now: () => 100, newID: () => `t${++ids}`, start: async () => ({ branch: "main" }),
    linearReply: {
      state: answer("state", "ready"), connect: answer("connect", null), issue: answer("issue", HERE),
      comment: answer("comment", { ...HERE, posted: true }), check: answer("check", { ...HERE, posted: false }),
      disconnect: async () => { calls.push(["disconnect"]); }, open: async (id: string) => { calls.push(["open", id]); },
    },
  } as unknown as Ports);
  store.engineStatus({ state: "ready", message: null, features: { publish: "available" } });
  const id = await store.startThread(project, "Refund", "auto");
  store.notification("thread.task", { thread: "t1", status: "needsReview", files: 1, state: "readyForReview" });
  store.get().requests[id]!.issue = issue;
  const names = () => calls.map(([name]) => name);
  return { store, id, calls, names, all: () => store.get().linearReplies, reply: () => store.get().linearReplies.replies[id]! };
}

test("nothing is asked or posted by itself, and one press posts the words shown, for the request", async () => {
  const { store, id, calls, names, reply } = await finished();
  await store.linearReplies.post(id);
  assert.deepEqual(calls, []);
  await store.linearReplies.show(id, null);
  assert.deepEqual(names(), ["state", "issue"]);
  store.linearReplies.edit(id, "Fixed.\nSee the pull request.");
  const { press } = reply();
  await Promise.all([store.linearReplies.post(id), store.linearReplies.post(id)]);
  assert.deepEqual(calls.at(-1), ["comment", id, press, "Fixed.\nSee the pull request."]);
  assert.equal(names().filter((name) => name === "comment").length, 1, "a double press is one comment");
  assert.deepEqual([reply().commented, reply().open, reply().failure], [true, false, null]);
});

test("while it's off or not connected the words can be copied, and nothing is read or posted", async () => {
  for (const access of ["off", "connect", "something newer"]) {
    const { store, id, names, all, reply } = await finished({ state: () => access });
    await store.linearReplies.show(id, "merged");
    await store.linearReplies.post(id);
    assert.deepEqual(names(), ["state"]);
    assert.equal(all().access, access === "connect" ? "connect" : "off");
    assert.ok(reply().open && reply().text.length > 0);
  }
  // An issue picked before its workspace was kept has no place to post to.
  const old = await finished({}, { source: "linear", key: "ENG-12", title: "Refunds fail" });
  await old.store.linearReplies.show(old.id, null);
  await old.store.linearReplies.post(old.id);
  assert.deepEqual([old.calls, old.reply().open], [[], true]);
});

test("connecting is the person's press after the words say what is new, and the comment waits for another", async () => {
  assert.match(LINEAR_WORDS.whatIsNew, /new permission.*add comments as you.*can’t edit, move or close.*bots keep their own connection, which only reads/);
  const { store, id, names, all, reply } = await finished({ state: () => "connect" });
  await store.linearReplies.show(id, null);
  await store.linearReplies.connect();
  assert.equal(all().connecting, "waiting");
  await store.linearReplies.connected({ state: "failed", message: "Linear gave other rights." });
  assert.deepEqual([all().access, all().connecting, all().note], ["connect", null, "Linear gave other rights."]);
  await store.linearReplies.connected({ state: "odd" });
  assert.equal(all().access, "connect");
  await store.linearReplies.connected({ state: "connected" });
  assert.deepEqual([all().access, all().note, reply().now?.url], ["ready", null, HERE.url]);
  assert.deepEqual(names(), ["state", "connect", "issue"], "connecting posts nothing");
  const busy = await finished({ state: () => "connect", connect: () => "port_busy" });
  await busy.store.linearReplies.connect();
  assert.equal(busy.all().note, LINEAR_WORDS.portBusy);
});

test("after an unclear answer the issue is read, and only a press known not to be there gives a new one", async () => {
  const there = await finished({ comment: () => { throw refused("issueUnsure"); }, check: () => ({ ...HERE, posted: true }) });
  await there.store.linearReplies.show(there.id, null);
  const { press, text } = there.reply();
  await there.store.linearReplies.post(there.id);
  assert.deepEqual(there.calls.slice(-2), [["comment", there.id, press, text], ["check", there.id, press, text]]);
  assert.deepEqual([there.reply().commented, there.reply().open, there.reply().unsure], [true, false, false]);

  const missing = await finished({ comment: () => { throw new Error("lost"); } });
  await missing.store.linearReplies.show(missing.id, null);
  const first = missing.reply().press;
  await missing.store.linearReplies.post(missing.id);
  assert.equal(missing.reply().failure, LINEAR_WORDS.missing);
  assert.notEqual(missing.reply().press, first);
  assert.equal(missing.names().filter((name) => name === "comment").length, 1, "never posted again by itself");

  // While it stays unclear there is no way to post, and closing the card keeps the same press and words.
  const unclear = await finished({ comment: () => { throw refused("issueUnsure"); }, check: () => { throw refused("issueUnsure", "Linear doesn’t show it yet."); } });
  await unclear.store.linearReplies.show(unclear.id, null);
  const kept = unclear.reply();
  await unclear.store.linearReplies.post(unclear.id);
  unclear.store.linearReplies.edit(unclear.id, "Other words");
  await unclear.store.linearReplies.post(unclear.id);
  unclear.store.linearReplies.cancel(unclear.id);
  await unclear.store.linearReplies.show(unclear.id, null);
  await unclear.store.linearReplies.post(unclear.id);
  assert.deepEqual([unclear.reply().press, unclear.reply().text, unclear.reply().unsure, unclear.reply().open], [kept.press, kept.text, true, true]);
  assert.equal(unclear.names().filter((name) => name === "comment").length, 1);
});

test("a plain refusal keeps the words, and one about the connection asks for it again", async () => {
  const elsewhere = await finished({ comment: () => { throw refused("issueElsewhere", "Moved."); } });
  await elsewhere.store.linearReplies.show(elsewhere.id, null);
  await elsewhere.store.linearReplies.post(elsewhere.id);
  assert.deepEqual([elsewhere.reply().failure, elsewhere.reply().unsure, elsewhere.all().access], ["Moved.", false, "ready"]);
  const wide = await finished({ issue: () => { throw refused("wrongRights", "Other rights."); } });
  await wide.store.linearReplies.show(wide.id, null);
  assert.deepEqual([wide.reply().failure, wide.all().access, wide.reply().now], ["Other rights.", "connect", null]);
  const key = await finished();
  await key.store.linearReplies.show(key.id, null);
  key.store.linearReplies.edit(key.id, `The key is ghp_${"a1B2".repeat(9)}`);
  await key.store.linearReplies.post(key.id);
  assert.equal(key.names().includes("comment"), false);
});

test("the issue keeps the workspace of its own address, and only that address is believed", () => {
  const item = (title: string, url?: unknown) => parseLinearIssues({ items: [{ title, url }] })![0]!.workspace;
  assert.equal(item("ENG-12 Refunds fail", "https://linear.app/acme/issue/ENG-12/refunds-fail"), "acme");
  for (const url of [undefined, 7, "https://linear.app/acme/issue/ENG-13/x", "https://linear.app.evil.test/acme/issue/ENG-12", "https://linear.app/Ac%2Fme/issue/ENG-12", "http://linear.app/acme/issue/ENG-12"]) {
    assert.equal(item("ENG-12 Refunds fail", url), undefined, String(url));
  }
  assert.equal(item("No key", "https://linear.app/acme/issue/ENG-12"), undefined);
  assert.deepEqual(parseIssueRef(eng), eng);
  assert.deepEqual(parseIssueRef({ ...eng, workspace: "../x" }), { source: "linear", key: "ENG-12", title: "Refunds fail" });
  assert.equal(linearAddress(eng), HERE.url);
  assert.deepEqual(parseLinearNow(HERE, eng), HERE);
  for (const change of [{ url: "https://linear.app/acme/issue/ENG-13" }, { url: "javascript:alert(1)" }, { open: "yes" }]) assert.equal(parseLinearNow({ ...HERE, ...change }, eng), null);
  assert.deepEqual([parseConnected({ state: "connected" }), parseConnected({ state: "failed" }), parseConnected(null)], [null, "Linear wasn’t connected. Try again.", undefined]);
});

test("only the person's button posts to Linear: nothing else in the app names it", () => {
  const src = new URL("../src/", import.meta.url);
  const using = (words: RegExp) => (readdirSync(src, { recursive: true }) as string[])
    .filter((name) => /\.tsx?$/.test(name) && !name.startsWith("preview/") && words.test(readFileSync(new URL(name, src), "utf8"))).sort();
  assert.deepEqual(using(/linear_reply_comment/), ["ipc.ts"]);
  assert.deepEqual(using(/linearReplies\b.*\.post\(|actions\.post\(/), ["ui/LinearReply.tsx"]);
  assert.deepEqual(using(/ports\.linearReply/), ["linearReplyStore.ts"]);
});
