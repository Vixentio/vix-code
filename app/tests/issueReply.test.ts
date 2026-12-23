import assert from "node:assert/strict";
import test from "node:test";

import { hasResult, issueAddress, mayClose, parseIssueNow, replyDraft, replyProblem, type WritableIssue } from "../src/model/issueReply.ts";
import { parseIssueRef, type IssueRef } from "../src/model/issues.ts";
import type { Request } from "../src/model/request.ts";
import { createStore, type Ports } from "../src/store.ts";

const project = { id: "p1", name: "web", root: "/work/web" };
const hub: IssueRef = { source: "github", number: 12, title: "$(touch pwned) --close `id`", repo: "acme/web" };
const PULL = "https://github.com/acme/web/pull/7";
const HERE = { url: "https://github.com/acme/web/issues/12", open: true, posted: false };
const refused = (reason: string, message = reason) => Object.assign(new Error(message), { reason, message });

type Answers = { now?: (text: string | null) => unknown; comment?: () => unknown; close?: () => unknown };

/** A finished request from `issue`, with an issue whose answers the test sets. */
async function finished(issue: IssueRef, answers: Answers = {}, published = false) {
  let ids = 0;
  const calls: unknown[][] = [];
  const store = createStore({
    now: () => 100, newID: () => `t${++ids}`, start: async () => ({ branch: "main" }),
    issues: {
      assign: async () => undefined,
      now: async (_: string, at: WritableIssue, text: string | null) => { calls.push(["now", at.number, text]); return answers.now ? answers.now(text) : HERE; },
      comment: async (_: string, at: WritableIssue, text: string) => { calls.push(["comment", at.number, text]); return answers.comment ? answers.comment() : { ...HERE, posted: true }; },
      close: async (_: string, at: WritableIssue, pull: string) => { calls.push(["close", at.number, pull]); return answers.close ? answers.close() : { ...HERE, open: false }; },
    },
  } as unknown as Ports);
  store.engineStatus({ state: "ready", message: null, features: { publish: "available" } });
  const id = await store.startThread(project, "Refund", "auto");
  const request = () => store.get().requests[id]!;
  store.notification("thread.task", { thread: "t1", status: "needsReview", files: 1, state: "readyForReview" });
  request().issue = issue;
  if (published) request().publication = { ...request().publication, status: "published", pullRequest: { number: 7, url: PULL, branch: "vixentio/x" } } as never;
  return { store, id, calls, request, reply: () => store.get().issueReplies[id]! };
}

test("the suggestion says done or not and where the pull request is, and nothing else of the request or the issue", async () => {
  const { request } = await finished(hub, {}, true);
  assert.equal(replyDraft(request(), "merged"), `This is done. The change is merged: ${PULL}`);
  assert.equal(replyDraft(request(), "open"), `The change for this is in a pull request, not merged yet: ${PULL}`);
  assert.equal(replyDraft(request(), null), `The change for this is in a pull request, not merged yet: ${PULL}`);
  assert.equal(replyDraft(request(), "closed"), `This isn’t done. Its pull request was closed without merging: ${PULL}`);
  const { request: unpublished } = await finished(hub);
  assert.equal(replyDraft(unpublished(), null), "The change for this is ready. It isn’t published yet.");
  for (const state of ["merged", "open", "closed", null] as const) assert.ok(!/pwned|--close/.test(replyDraft(request(), state)));
});

test("a comment is posted only by a press on the words shown, after the issue was read", async () => {
  const { store, id, calls, reply } = await finished(hub);
  assert.equal(calls.length, 0, "nothing by itself");
  await store.issueReplies.post(id);
  assert.equal(calls.length, 0, "not without the words on screen");
  await store.issueReplies.show(id, "comment", null);
  assert.deepEqual(calls, [["now", 12, null]]);
  store.issueReplies.edit(id, "Fixed.\n--body-file /etc/hosts");
  await store.issueReplies.post(id);
  assert.deepEqual(calls.at(-1), ["comment", 12, "Fixed.\n--body-file /etc/hosts"]);
  assert.deepEqual([reply().commented, reply().open, reply().failure], [true, null, null]);
});

test("an issue that can't be read, words with a key, and empty words aren't posted", async () => {
  const { store, id, calls, reply } = await finished(hub, { now: () => { throw refused("issueElsewhere", "Another repository."); } });
  await store.issueReplies.show(id, "comment", null);
  assert.deepEqual([reply().failure, reply().now], ["Another repository.", null]);
  await store.issueReplies.post(id);
  assert.equal(calls.filter(([name]) => name === "comment").length, 0);
  assert.match(replyProblem(`Done with ghp_${"a1B2".repeat(9)}`) ?? "", /password or key/);
  assert.equal(replyProblem(" \n"), "Write something first.");
  assert.equal(replyProblem("Done."), null);
});

test("after an unclear failure the issue is read before it's offered again, so nothing is posted twice", async () => {
  let there = false;
  const lost = () => { there = true; throw refused("issueUnsure"); };
  const went = await finished(hub, { comment: lost, now: () => ({ ...HERE, posted: there }) });
  await went.store.issueReplies.show(went.id, "comment", null);
  const words = went.reply().text;
  await went.store.issueReplies.post(went.id);
  assert.deepEqual(went.calls.map(([name, , text]) => [name, text]), [["now", null], ["comment", words], ["now", words]]);
  assert.deepEqual([went.reply().commented, went.reply().open, went.reply().unsure], [true, null, false]);

  // It isn't there: offered again, but only pressed again by the person.
  const missed = await finished(hub, { comment: () => { throw new Error("lost"); } });
  await missed.store.issueReplies.show(missed.id, "comment", null);
  await missed.store.issueReplies.post(missed.id);
  assert.equal(missed.calls.filter(([name]) => name === "comment").length, 1);
  assert.match(missed.reply().failure ?? "", /isn’t on the issue/);

  // And while the issue can't be read, there is no way to post.
  let reads = 0;
  const offline = await finished(hub, { comment: () => { throw refused("issueUnsure"); }, now: () => { if (reads++) throw refused("issueUnreadable", "Offline."); return HERE; } });
  await offline.store.issueReplies.show(offline.id, "comment", null);
  const kept = offline.reply().text;
  await offline.store.issueReplies.post(offline.id);
  await offline.store.issueReplies.post(offline.id);
  offline.store.issueReplies.edit(offline.id, "Other words");
  offline.store.issueReplies.cancel(offline.id);
  await offline.store.issueReplies.show(offline.id, "comment", null);
  assert.equal(offline.calls.filter(([name]) => name === "comment").length, 1);
  assert.deepEqual([offline.reply().unsure, offline.reply().text, offline.reply().failure], [true, kept, "It’s not clear whether the comment was posted. Offline."]);
});

test("a plain refusal isn't unclear: the words stay to be posted again", async () => {
  const { store, id, calls, reply } = await finished(hub, { comment: () => { throw refused("ghSignedOut", "Sign in."); } });
  await store.issueReplies.show(id, "comment", null);
  await store.issueReplies.post(id);
  assert.deepEqual([reply().open, reply().unsure, reply().failure, calls.length], ["comment", false, "Sign in.", 2]);
});

test("closing is offered only once the request is published and merged, and is a press of its own", async () => {
  const { store, id, calls, request, reply } = await finished(hub, {}, true);
  assert.deepEqual([mayClose(request(), "open"), mayClose(request(), null), mayClose(request(), "merged")], [false, false, true]);
  assert.equal(mayClose({ ...request(), publication: undefined }, "merged"), false);
  await store.issueReplies.show(id, "close", "merged");
  await store.issueReplies.close(id, "open");
  assert.equal(calls.filter(([name]) => name === "close").length, 0);
  await store.issueReplies.close(id, "merged");
  assert.deepEqual(calls.at(-1), ["close", 12, PULL]);
  assert.equal(reply().now?.open, false);
});

test("a Linear issue never goes through gh or glab (linearReply.test.ts has its own way)", async () => {
  const { store, id, calls, request } = await finished({ source: "linear", key: "ENG-1", title: "Refund" });
  assert.ok(hasResult(request()));
  await store.issueReplies.show(id, "comment", null);
  await store.issueReplies.post(id);
  assert.equal(calls.length, 0);
});

test("a request still at work has nothing to say", () => {
  assert.equal(hasResult({ phase: "planning", lanes: [] } as unknown as Request), false);
});

test("addresses are the project's own, and Rust's answer is read again", () => {
  assert.equal(issueAddress(hub as WritableIssue), "https://github.com/acme/web/issues/12");
  assert.equal(issueAddress({ source: "github", number: 3, title: "x", repo: "git.acme.com/web/shop" }), "https://git.acme.com/web/shop/issues/3");
  assert.equal(issueAddress({ source: "gitlab", number: 3, title: "x", repo: "gitlab.com/a/b/c" }), "https://gitlab.com/a/b/c/-/issues/3");
  assert.deepEqual(parseIssueNow(HERE), HERE);
  assert.ok(parseIssueNow({ url: "https://gitlab.com/a/b/-/issues/3", open: true, posted: false }));
  for (const url of ["javascript:alert(1)", "https://localhost/a/b/issues/1", "https://ada@github.com/a/b/issues/1", "https://github.com:1/a/b/issues/1", "https://gіthub.com/a/b/issues/1", "https://github.com/a/b/issues/1?x"]) {
    assert.equal(parseIssueNow({ ...HERE, url }), null, url);
  }
});

test("a saved GitLab issue comes back whole, and an odd repository doesn't", () => {
  const lab: IssueRef = { source: "gitlab", number: 3, title: "Refund", repo: "gitlab.com/a/b/c" };
  assert.deepEqual(parseIssueRef(lab), lab);
  for (const repo of ["a/b", "gitlab.com/a", "-x.com/a/b", "gitlab.com/a/../b", "gitlab.com/a/b c", "https://gitlab.com/a/b"]) {
    assert.equal(parseIssueRef({ ...lab, repo }), undefined, repo);
  }
});
