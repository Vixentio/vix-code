import assert from "node:assert/strict";
import { test } from "node:test";

import { assignChoices, assignedAs, assignedNotes, assignedToMe, ownerLabel, responsibilityBody, responsibilityOf } from "../src/model/assign.ts";
import { workItems, type WorkItem } from "../src/model/work.ts";
import { createStore, type Ports } from "../src/store.ts";

const id = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, "0")}`;
const me = id(1), ada = id(2), jun = id(3), viewer = id(4), work = id(10), share = id(11), op = id(12);
const members = [
  { user: ada, name: "Ada Park", eligible: true, role: "editor" },
  { user: jun, name: "Jun Ortiz", eligible: false, role: "commenter" },
  { user: viewer, name: "Vi Lee", eligible: false, role: "viewer" },
  { user: me, name: "Sam Reed", eligible: true, role: "owner" },
];

test("a snapshot's owners and next step are read for the request named, nothing else", () => {
  const current = responsibilityOf({ work: { id: work.toUpperCase(), revision: 7, outcomeOwner: ada, nextActionOwner: null, nextAction: "  Review\nthe chart " } }, work);
  assert.deepEqual(current, { revision: 7, outcomeOwner: ada, nextActionOwner: null, nextAction: "Review the chart" });
  assert.throws(() => responsibilityOf({ work: { id: id(99), revision: 7 } }, work), { reason: "invalid_answer" });
  assert.throws(() => responsibilityOf({ work: { id: work, revision: 0 } }, work), { reason: "invalid_answer" });
});

test("one change sends the role picked and keeps the other role and the next step's words", () => {
  const current = { revision: 7, outcomeOwner: ada, nextActionOwner: null, nextAction: "Review the chart" };
  assert.deepEqual(responsibilityBody(work, current, "next", jun, op),
    { work, operation: op, expected: 7, schema: 1, outcomeOwner: ada, nextAction: "Review the chart", nextActionOwner: jun });
  assert.deepEqual(responsibilityBody(work, current, "outcome", null, op), { work, operation: op, expected: 7, schema: 1, nextAction: "Review the chart" });
  assert.equal(responsibilityBody(work, current, "outcome", ada, op), null, "nothing changes: nothing is sent");
  assert.deepEqual(responsibilityBody(work, { ...current, nextAction: "" }, "next", me, op),
    { work, operation: op, expected: 7, schema: 1, outcomeOwner: ada, nextActionOwner: me });
});

test("the next step goes to a commenter or above, the outcome to an editor or above, the person first", () => {
  assert.deepEqual(assignChoices(members, "next", me).map((c) => [c.name, c.you]), [["Sam Reed", true], ["Ada Park", false], ["Jun Ortiz", false]]);
  assert.deepEqual(assignChoices(members, "outcome", me).map((c) => c.name), ["Sam Reed", "Ada Park"]);
  // Members read before roles were kept: the outcome falls back to who may take control.
  assert.deepEqual(assignChoices([{ user: ada, name: "Ada Park", eligible: true }, { user: jun, name: "Jun", eligible: false }], "outcome", me).map((c) => c.name), ["Ada Park"]);
  assert.equal(ownerLabel(me, "Sam", me, members), "You");
  assert.equal(ownerLabel(ada, null, me, members), "Ada Park");
  assert.equal(ownerLabel(null, null, me, members), null);
});

test("assigned notifications are checked, deduplicated and bounded", () => {
  const notes = assignedNotes({ notifications: [
    { id: id(20), share, work, actorName: " Ada\nPark ", detail: "Chart polish", createdAt: "2026-12-20T10:00:00Z" },
    { id: id(20), share, work, actorName: "dup", detail: "dup", createdAt: "2026-12-20T10:00:00Z" },
    { id: "bad", share, work },
    ...Array.from({ length: 30 }, (_, i) => ({ id: id(100 + i), share, work, createdAt: "x" })),
  ] });
  assert.deepEqual(notes[0], { id: id(20), share, work, actor: "Ada Park", title: "Chart polish", createdAt: "2026-12-20T10:00:00Z" });
  assert.equal(notes.length, 18);
  assert.equal(notes[1]?.createdAt, "");
  assert.deepEqual(assignedNotes({ error: "x" }), []);
});

test("Assigned to you lists the person's unsettled requests, newest first", () => {
  const rows: WorkItem[] = workItems({ work: [
    { id: "a", share, title: "Next step", state: "in_progress", nextActionOwner: me, updatedAt: "2026-12-19T10:00:00Z", revision: 3 },
    { id: "b", share, title: "Outcome", state: "needs_review", outcomeOwner: me.toUpperCase(), outcomeOwnerName: "Sam Reed", updatedAt: "2026-12-20T10:00:00Z" },
    { id: "c", share, title: "Done", state: "delivered", nextActionOwner: me },
    { id: "d", share, title: "Someone else's", state: "in_progress", nextActionOwner: ada },
  ] });
  assert.equal(rows[0]?.revision, 3);
  assert.deepEqual(assignedToMe(rows, me).map((item) => item.id), ["b", "a"]);
  assert.equal(assignedAs(rows[0]!, me), "Next step");
  assert.equal(assignedAs(rows[1]!, me), "Outcome");
  assert.deepEqual(assignedToMe(rows, null), []);
});

test("the store assigns from the latest snapshot, reads it again once after a change meanwhile, and updates the row", async () => {
  const calls: [string, Record<string, unknown>][] = [];
  let revision = 4;
  let stale = 1;
  const row = (next: string | null) => ({ id: work, share, title: "Chart", state: "in_progress", revision, nextActionOwner: next, nextActionOwnerName: next ? "Jun Ortiz" : null, outcomeOwner: ada, outcomeOwnerName: "Ada Park" });
  const ports = {
    accountState: async () => ({ signedIn: true, userId: me, email: null }),
    listProjects: async () => [], engineStatus: async () => ({ state: "ready", message: null }),
    workList: async () => ({ work: [row(null)] }), signOut: async () => {},
    newID: () => op, now: Date.now,
    watchTimers: { schedule() { return 1; }, cancel() {} },
    async sharing(action: string, body: Record<string, unknown>) {
      calls.push([action, body]);
      if (action === "workSnapshot") return { work: row(null) };
      if (action === "workSetResponsibility") {
        if (stale-- > 0) { revision += 1; throw { reason: "stale_revision" }; }
        return { work: { ...row(jun), revision: revision + 1 } };
      }
      if (action === "teamMembers") return { members: members.map((m) => ({ user: m.user, name: m.name, role: m.role })) };
      if (action === "handoffSnapshot") return { handoffs: { work, handoffs: [], transfers: [] } };
      if (action === "runSnapshot") return { runs: [] };
      return { steering: { work, workRevision: 1, authority: { canPropose: true, canDecide: false }, instructions: [] } };
    },
  } as unknown as Ports;
  const store = createStore(ports);
  await store.load();
  const [item] = workItems({ work: [row(null)] });
  store.openWork(item!);
  await new Promise((resolve) => setImmediate(resolve));
  await store.assign("next", jun);
  const sets = calls.filter(([a]) => a === "workSetResponsibility").map(([, b]) => b);
  assert.equal(sets.length, 2);
  assert.deepEqual(sets[1], { work, operation: op, expected: 5, schema: 1, outcomeOwner: ada, nextActionOwner: jun });
  const view = store.get().view;
  assert.equal(view.kind === "shared" && view.item.nextActionOwnerId, jun);
  assert.equal(store.get().team?.error, null);
  store.dispose();
});

test("Needs you lists what's assigned to the person first, new while its notification is unread", async () => {
  const { assignedItems, inboxGlyph, INBOX_GROUPS } = await import("../src/ui/selectors.ts");
  const items = workItems({ work: [
    { id: work, share, title: "Chart polish", projectName: "web", state: "in_progress", nextActionOwner: me, updatedAt: "2026-12-20T09:00:00Z" },
    { id: id(13), share, title: "Old", state: "in_progress", outcomeOwner: me, updatedAt: "2026-12-19T09:00:00Z" },
  ] });
  const notes = [
    { id: id(20), share, work, actor: "Ada Park", title: "Chart polish", createdAt: "2026-12-20T10:00:00Z" },
    { id: id(21), share, work: id(14), actor: "", title: "Not listed yet", createdAt: "2026-12-20T11:00:00Z" },
  ];
  const rows = assignedItems({ work: { items }, account: { signedIn: true, userId: me, email: null }, assigned: notes });
  assert.deepEqual(rows.map((r) => [r.title, r.asked]), [
    ["Chart polish", "Ada Park gave you the next step"],
    ["Old", "The outcome is yours"],
    ["Not listed yet", "A teammate assigned this to you"],
  ]);
  assert.equal(inboxGlyph(rows[0]!), "needs-you");
  assert.equal(inboxGlyph(rows[1]!), "waiting");
  assert.equal(INBOX_GROUPS[0]?.label, "Assigned to you");
  assert.deepEqual(assignedItems({ work: { items }, account: { signedIn: false, userId: null, email: null }, assigned: [] }), []);
});

test("a composer for guidance takes pictures only, a few at most", async () => {
  const { refusal } = await import("../src/model/attachments.ts");
  const { PICTURE_WORDS } = await import("../src/model/guidancePictures.ts");
  assert.equal(refusal([], { name: "notes.md", size: 3 }, null, 4), PICTURE_WORDS.only);
  assert.equal(refusal([{ size: 1 }, { size: 1 }, { size: 1 }, { size: 1 }], { name: "a.png", size: 3 }, null, 4), PICTURE_WORDS.many);
  assert.equal(refusal([], { name: "a.png", size: 3 }, null, 4), null);
  assert.equal(refusal([], { name: "notes.md", size: 3 }), null, "a lane here still takes files");
});
