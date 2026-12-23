import assert from "node:assert/strict";
import { test } from "node:test";

import { createTeamInbox, EMPTY_TEAM_INBOX, type TeamInboxState } from "../src/teamInboxStore.ts";

const id = (n: number) => `33333333-3333-4333-8333-${String(n).padStart(12, "0")}`;
const me = id(1), ada = id(2), work = id(10), share = id(11);

const held = (n: number) => ({
  id: id(100 + n), status: "held", body: `Message ${n}`, createdAt: `2026-12-20T10:0${n}:00Z`, share,
  from: { label: "@ada-claude-chart", name: "Ada’s Claude" }, to: { id: id(50), label: "@sam-codex-api", name: "Sam’s Codex", work, workTitle: "API" },
});
const handover = (n: number, extra: Record<string, unknown> = {}) => ({
  id: id(200 + n), work, share, workTitle: "Chart fix", kind: "next_action", sender: ada, senderName: "Ada Park", recipient: me,
  recipientName: "Sam Reed", nextAction: "Review it", status: "proposed", revision: 3, createdAt: "2026-12-20T09:00:00Z", ...extra,
});

function setup(answers: Record<string, (body: Record<string, unknown>) => unknown>, signedIn = true) {
  const calls: [string, Record<string, unknown>][] = [];
  let state = { account: { signedIn, userId: signedIn ? me : null, email: null }, localOnly: false, teamInbox: EMPTY_TEAM_INBOX as TeamInboxState };
  let ids = 0;
  const inbox = createTeamInbox({
    newID: () => id(900 + ++ids),
    sharing: async (action, body) => {
      calls.push([action, body]);
      const answer = answers[action];
      if (!answer) throw { reason: "unknown_action" };
      return answer(body);
    },
  }, () => state, (teamInbox) => { state = { ...state, teamInbox }; });
  return { inbox, calls, get: () => state.teamInbox, signOut: () => { state = { ...state, account: { signedIn: false, userId: null, email: null } }; } };
}

const reads = {
  agentMessagesHeld: () => ({ messages: [held(1), held(2)] }),
  handoffInbox: () => ({ inbox: { waiting: [handover(1)], sent: [handover(2, { sender: me, recipient: ada, recipientName: "Ada Park" })] } }),
};

test("a refresh reads what's held and the handovers, for the person signed in", async () => {
  const { inbox, calls, get } = setup(reads);
  await inbox.refresh();
  assert.deepEqual(calls.map(([action, body]) => [action, body]), [["agentMessagesHeld", {}], ["handoffInbox", {}]]);
  assert.deepEqual(get().held.map((m) => m.id), [id(102), id(101)]);
  assert.equal(get().handovers.waiting[0]?.id, id(201));
  assert.equal(get().handovers.sent[0]?.id, id(202));
});

test("signed out, nothing is read and what was there goes", async () => {
  const { inbox, calls, get, signOut } = setup(reads);
  await inbox.refresh();
  signOut();
  await inbox.refresh();
  assert.equal(calls.length, 2);
  assert.deepEqual(get(), EMPTY_TEAM_INBOX);
});

test("a failed read keeps the last one", async () => {
  let fail = false;
  const { inbox, get } = setup({
    agentMessagesHeld: () => { if (fail) throw { reason: "offline" }; return { messages: [held(1)] }; },
    handoffInbox: reads.handoffInbox,
  });
  await inbox.refresh();
  fail = true;
  await inbox.refresh();
  assert.equal(get().held.length, 1);
});

test("Deliver sends the person's choice for that message only, and it leaves the list", async () => {
  const { inbox, calls, get } = setup({ ...reads, agentMessageDecide: (body) => ({ message: { ...held(1), status: body.deliver ? "delivered" : "discarded" } }) });
  await inbox.refresh();
  assert.equal(await inbox.decide(id(101), true), true);
  assert.deepEqual(calls.find(([action]) => action === "agentMessageDecide")?.[1], { message: id(101), deliver: true });
  assert.equal(await inbox.decide(id(999), false), false, "a message the list doesn't hold is never sent");
  assert.equal(calls.filter(([action]) => action === "agentMessageDecide").length, 1);
});

test("a decision someone else made first says so on the row", async () => {
  const { inbox, get } = setup({ ...reads, agentMessageDecide: () => { throw { reason: "agent_message_decided" }; } });
  await inbox.refresh();
  assert.equal(await inbox.decide(id(101), false), false);
  assert.equal(get().errors[id(101)], "Someone already decided this message.");
  assert.deepEqual(get().busy, []);
});

test("a handover is answered at the revision it was shown at, once per operation", async () => {
  const { inbox, calls } = setup({ ...reads, handoffAnswer: () => ({ handoffs: {} }) });
  await inbox.refresh();
  assert.equal(await inbox.answer(id(201), false), true);
  assert.deepEqual(calls.find(([action]) => action === "handoffAnswer")?.[1], { operation: id(901), handoff: id(201), expected: 3, accept: false });
  assert.equal(await inbox.answer(id(202), true), false, "a sent handover isn't this person's to answer");
});

test("a sent handover can be taken back while it waits", async () => {
  const { inbox, calls, get } = setup({ ...reads, handoffCancel: () => ({ handoffs: {} }) });
  await inbox.refresh();
  assert.equal(await inbox.cancel(id(202)), true);
  assert.deepEqual(calls.find(([action]) => action === "handoffCancel")?.[1], { operation: id(901), handoff: id(202), expected: 3 });
  assert.equal(get().errors[id(202)], undefined);
});

test("Needs you lists handovers on both sides and held messages, with their two answers", async () => {
  const { teamInboxItems, inboxGlyph } = await import("../src/ui/selectors.ts");
  const { inbox, get } = setup({
    ...reads,
    handoffInbox: () => ({ inbox: {
      waiting: [handover(1), handover(3, { status: "blocked" })],
      sent: [handover(2, { sender: me, recipient: ada, recipientName: "Ada Park", kind: "driver" }), handover(4, { sender: me, status: "accepted", kind: "driver" })],
    } }),
  });
  await inbox.refresh();
  const rows = teamInboxItems({ teamInbox: get() });
  assert.deepEqual(rows.map((r) => [r.group, r.action, r.deny ?? null, !!r.blocked]), [
    ["handovers", "Accept", "Decline", false],
    ["handovers", "Accept", "Decline", true],
    ["handovers", "Withdraw", null, false],
    ["handovers", "Withdraw", null, true],
    ["messages", "Deliver", "Discard", false],
    ["messages", "Deliver", "Discard", false],
  ]);
  assert.equal(rows[0]!.asked, "Ada Park hands you the next step: Review it");
  assert.equal(rows[2]!.asked, "Waiting for Ada Park to take the driver role");
  assert.equal(rows[4]!.asked, "@ada-claude-chart to @sam-codex-api: Message 2");
  assert.equal(inboxGlyph(rows[0]!), "needs-you");
  assert.equal(inboxGlyph(rows[2]!), "waiting");
  assert.deepEqual(teamInboxItems({ teamInbox: EMPTY_TEAM_INBOX }), []);
});
