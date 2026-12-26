import assert from "node:assert/strict";
import { test } from "node:test";

import { parsePlanProposal } from "../src/model/plan.ts";
import { approvePlan, newRequest, updateLaneThread, withPlanProposal } from "../src/model/request.ts";
import { apply, newThread, taskInfo, type Thread } from "../src/model/thread.ts";
import { inboxArrivalFocus, inboxCurrentId, inboxGlyph, inboxItems, inboxRefocus, type InboxItem } from "../src/ui/selectors.ts";

function single(thread: Thread) {
  const request = newRequest(thread.id, thread.projectId, thread.projectName, thread.instruction, 0);
  const proposal = { status: "one_agent" as const, readOnly: false, title: "", summary: "" };
  return updateLaneThread(approvePlan(withPlanProposal(request, proposal, null, 1), [thread.id], 2), thread);
}

const live = { incoming: [], tasks: [], questions: [] };
type Live = { incoming: unknown[]; tasks: unknown[]; questions: unknown[] };
function state(requests: Record<string, ReturnType<typeof single>>, host: Partial<Live> = {}, asks: unknown[] = []) {
  return {
    order: Object.keys(requests), requests, projects: [],
    environments: { lanes: {}, prompts: [] },
    host: { live: { ...live, ...host } },
    moves: { asks },
  } as unknown as Parameters<typeof inboxItems>[0];
}

test("every question, plan and review is one row, grouped, with the action it takes", () => {
  const asking = apply(apply(newThread("a", "web", "acme-web", "Install vitest", 1000), "thread.question",
    { question: "q1", summary: "Claude Code wants to run `pnpm add -D vitest`" }, 2000), "thread.question", { question: "q2", summary: "Edit package.json" }, 2100);
  const plan = { ...newThread("b", "web", "acme-web", "Split the header", 1000), task: taskInfo({ attention: "planApproval" }) };
  const review = { ...newThread("c", "web", "acme-web", "Filter tests", 1000), task: taskInfo({ status: "needsReview", files: 2 }) };
  const items = inboxItems(state({ a: single(asking), b: single(plan), c: single(review) }));
  assert.deepEqual(items.map((item) => [item.group, item.action, item.asked]), [
    ["questions", "Allow", "Claude Code wants to run `pnpm add -D vitest`"],
    ["questions", "Allow", "Edit package.json"],
    ["plans", "Open plan", "Plan ready"],
    ["reviews", "Review", "Finished: 2 files to review"],
  ]);
  assert.equal(items[0]!.question, "q1");
  assert.equal(items[0]!.project, "acme-web");
  // Each row's age at the page's right edge is the time the model gives the ask (its lane's last change).
  assert.equal(items[0]!.at, asking.updatedAt);
  assert.ok(items.every((item) => typeof item.at === "number"));
  assert.deepEqual(items[3]!.target, { kind: "request", request: "c", thread: "c", review: true });
});

test("agents that finished one request together are one review, and one still working keeps theirs apart", () => {
  const agent = (name: string) => ({ name, responsibility: "implement", brief: name, depends_on: [], areas: [name] });
  let request = newRequest("r", "web", "acme-web", "Partial refunds", 0);
  request = approvePlan(withPlanProposal(request, parsePlanProposal({ status: "planned", title: "Refunds", summary: "API and dialog.", question: "", choices: [], read_only: false, agents: [agent("API"), agent("Dialog")] }), null, 1), ["a", "b"], 2);
  const finished = (id: string, file: string) => ({ ...newThread(id, "web", "acme-web", id, 1000), written: [file], task: taskInfo({ status: "needsReview", files: 1 }) });
  request = updateLaneThread(request, finished("a", "api.ts"));
  assert.equal(inboxItems(state({ r: request })).length, 1, "one finished, one not started");
  request = updateLaneThread(request, finished("b", "dialog.tsx"));
  const rows = inboxItems(state({ r: request }));
  assert.deepEqual(rows.map((item) => [item.action, item.asked]), [["Review", "Finished: 2 files to review"]]);
  assert.deepEqual(rows[0]!.target, { kind: "request", request: "r", thread: null, review: true });
});

test("this Mac's asks join the same list, and an ask without its details can't be accepted from the row", () => {
  const incoming = [
    { id: "h1", title: "Rate limit the CSV export", project: "acme-api", asker: "Mira Patel", mode: "Auto" },
    { id: "h2", title: "", project: "acme-api", asker: "", mode: undefined },
  ];
  const tasks = [
    { id: "t1", title: "Webhook backoff", project: "acme-web", publishHoldup: "signed_out", status: null },
    { id: "t2", title: "Quiet run", project: "acme-web", publishHoldup: null, status: { word: "Running", tone: "running" } },
  ];
  const items = inboxItems(state({}, { incoming, tasks }, [{ id: "m1", task: "t2", author: "Jun", declineRevision: null }]));
  assert.deepEqual(items.map((item) => [item.id, item.action, item.asked]), [
    ["move:m1", "Review move", "Jun asks to move this agent to the cloud"],
    ["incoming:h1", "Accept", "Mira Patel asks this Mac to run in Auto"],
    ["incoming:h2", "Accept", "A teammate asks this Mac to run"],
    ["hosted:t1", "Open", "Publish held up"],
  ]);
  // This Mac's asks carry no time the app knows, so their rows show none.
  assert.ok(items.every((item) => item.at === undefined));
  assert.equal(items[1]!.blocked, undefined);
  assert.equal(items[2]!.blocked, true);
  assert.equal(items[2]!.title, "Request for this Mac");
});

test("nothing waiting is an empty list", () => {
  assert.deepEqual(inboxItems(state({ a: single(newThread("a", "web", "acme-web", "Fix", 1000)) })), []);
});

test("a request to run without asking opens its card: it is never accepted from the row", () => {
  const incoming = [
    { id: "h1", title: "Tidy the logs", project: "acme-api", asker: "Mira Patel", mode: "Never ask", modeId: "bypassPermissions" },
    { id: "h2", title: "Fix a typo", project: "acme-api", asker: "Mira Patel", mode: "Auto", modeId: "auto" },
  ];
  const items = inboxItems(state({}, { incoming, tasks: [] }, []));
  assert.deepEqual(items.map((item) => [item.id, item.action, item.asked]), [
    ["incoming:h1", "Open", "Mira Patel asks this Mac to run in Never ask"],
    ["incoming:h2", "Accept", "Mira Patel asks this Mac to run in Auto"],
  ]);
});

test("the first row is current when the page opens; the person's choice holds while it's listed", () => {
  const rows = [{ id: "a" }, { id: "b" }, { id: "c" }];
  assert.equal(inboxCurrentId(rows, null), "a");
  assert.equal(inboxCurrentId(rows, "b"), "b");
  assert.equal(inboxCurrentId(rows, "gone"), "a", "a row the page never listed hands over to the first");
  assert.equal(inboxCurrentId([], null), null);
  assert.equal(inboxCurrentId([], "b"), null, "an empty list has no current row");
});

test("the page takes focus once, when it first has rows, and never from a text field", () => {
  assert.equal(inboxArrivalFocus({ decided: false, hasRows: true, typing: false }), "focus");
  assert.equal(inboxArrivalFocus({ decided: false, hasRows: false, typing: false }), "wait", "rows that arrive later still get focus");
  assert.equal(inboxArrivalFocus({ decided: false, hasRows: true, typing: true }), "leave");
  assert.equal(inboxArrivalFocus({ decided: true, hasRows: true, typing: false }), "leave", "a refreshed list keeps the person's place");
});

test("when the current row leaves, the row that took its place becomes current", () => {
  const before = ["a", "b", "c", "d"];
  const ids = (...list: string[]) => list.map((id) => ({ id }));
  assert.equal(inboxCurrentId(ids("a", "c", "d"), "b", before), "c", "the next row takes its place");
  assert.equal(inboxCurrentId(ids("a", "b", "c"), "d", before), "c", "the last row hands over to the one above it");
  assert.equal(inboxCurrentId(ids("a", "d"), "b", before), "d", "rows that left with it are skipped");
  assert.equal(inboxCurrentId(ids("x", "a", "c", "d"), "b", before), "c", "a row that arrived meanwhile doesn't take its place");
  assert.equal(inboxCurrentId(ids("x"), "b", before), "x", "with none of its neighbours left, the first row is current");
  assert.equal(inboxCurrentId([], "b", before), null);
});

test("a row that leaves hands focus over only when focus was on the list", () => {
  assert.equal(inboxRefocus({ currentLeft: true, focus: "list", listHadFocus: true }), true);
  assert.equal(inboxRefocus({ currentLeft: true, focus: "body", listHadFocus: true }), true, "focus lost with the removed row comes back");
  assert.equal(inboxRefocus({ currentLeft: true, focus: "body", listHadFocus: false }), false);
  assert.equal(inboxRefocus({ currentLeft: true, focus: "elsewhere", listHadFocus: true }), false, "a text field or another control keeps focus");
  assert.equal(inboxRefocus({ currentLeft: false, focus: "body", listHadFocus: true }), false, "a refresh that keeps the current row moves nothing");
});

test("each row's glyph says its kind of ask: a question, a plan, a change to review, a stop, a teammate's ask", () => {
  const row = (group: InboxItem["group"], kind: InboxItem["target"]["kind"] = "request") =>
    ({ group, target: { kind } }) as unknown as InboxItem;
  assert.deepEqual([
    inboxGlyph(row("questions")), inboxGlyph(row("plans")), inboxGlyph(row("reviews")), inboxGlyph(row("stopped")),
    inboxGlyph(row("host", "incoming")), inboxGlyph(row("host", "move")), inboxGlyph(row("host", "hosted")),
  ], ["needs-you", "draft", "review", "failed", "waiting", "waiting", "needs-you"]);
});
