import assert from "node:assert/strict";
import { test } from "node:test";

import {
  chatSettings, decideWords, decidedMessage, heldMessages, messagePreview, messageRoute, policyBody, workMessages,
} from "../src/model/agentMessages.ts";
import { handoverFailure, handoverInbox, handoverWords, nextStepBody, nextStepWords, openNextStep } from "../src/model/handovers.ts";
import {
  changeShare, changeShareWords, namesSentence, reviewRule, reviewWait, sharedTotals, teamProjectOf, waitingWords,
} from "../src/model/teamReview.ts";

const id = (n: number) => `22222222-2222-4222-8222-${String(n).padStart(12, "0")}`;
const me = id(1), ada = id(2), jun = id(3), work = id(10), share = id(11), handle = id(12), message = id(13), run = id(14), project = id(15);

const held = (n: number, extra: Record<string, unknown> = {}) => ({
  id: id(100 + n), status: "held", policy: "hold", body: `  Can you rebase\non main? ${n}  `, createdAt: `2026-12-20T10:0${n}:00Z`, share,
  from: { label: "@ada-claude-chart", name: "Ada’s Claude · Chart" },
  to: { id: handle, handle: "jun-codex-api", label: "@jun-codex-api", name: "Jun’s Codex · API", work, workTitle: "API limits", projectName: "acme-web" },
  ...extra,
});

test("held messages keep only held ones, newest first, with their words trimmed", () => {
  const list = heldMessages({ messages: [held(1), held(2), held(3, { status: "delivered" }), { id: "x", status: "held", body: "hi" }, held(4, { body: "  " })] });
  assert.deepEqual(list.map((m) => m.id), [id(102), id(101)]);
  const [first] = list;
  assert.equal(first!.body, "Can you rebase\non main? 2");
  assert.equal(first!.to.workTitle, "API limits");
  assert.equal(first!.share, share);
  assert.equal(messageRoute(first!), "@ada-claude-chart to @jun-codex-api");
  assert.deepEqual(heldMessages(null), []);
});

test("a handle that isn't one is never shown as one", () => {
  const [m] = heldMessages({ messages: [held(1, { from: { label: "<b>@x</b>", name: "Someone" } })] });
  assert.equal(m!.from.label, "");
  assert.equal(messageRoute(m!), "Someone to @jun-codex-api");
});

test("a decision answers the message as it is now", () => {
  assert.equal(decidedMessage({ message: held(1, { status: "delivered", decidedByName: "Sam" }) })?.status, "delivered");
  assert.equal(decidedMessage({}), null);
  assert.equal(decideWords("agent_message_decided"), "Someone already decided this message.");
  assert.match(decideWords("anything"), /Try again/);
});

test("a request's messages say whether this person decides them", () => {
  const read = workMessages({ messages: [held(1), held(2, { status: "refused" })], canDecide: true });
  assert.equal(read.canDecide, true);
  assert.deepEqual(read.messages.map((m) => m.status), ["refused", "held"]);
  assert.throws(() => workMessages({}), { reason: "invalid_answer" });
});

test("a request's runs carry their inbound policy and where it comes from", () => {
  const answer = { settings: { work: work.toUpperCase(), canManage: true, handles: [
    { id: handle, handle: "jun-codex-api", label: "@jun-codex-api", name: "Jun’s Codex · API", work, agent: null, inbound: "hold", replies: false, source: "default" },
    { id: id(20), label: "@jun-claude-ui", name: "UI", work, agent: id(21), inbound: "accept", replies: true, source: "own" },
    { id: id(22), label: "@other", name: "Other", work: id(99), inbound: "hold", source: "own" },
    { id: id(23), label: "@odd", name: "Odd", work, inbound: "always", source: "own" },
  ] } };
  const settings = chatSettings(answer, work);
  assert.equal(settings.canManage, true);
  assert.deepEqual(settings.handles.map((h) => [h.label, h.inbound, h.source, h.agent]), [
    ["@jun-codex-api", "hold", "default", null], ["@jun-claude-ui", "accept", "own", id(21)],
  ]);
  assert.deepEqual(policyBody(settings.handles[1]!, "refuse"), { handle: id(20), inbound: "refuse", replies: true });
  assert.throws(() => chatSettings({ settings: { work: id(99), handles: [] } }, work), { reason: "invalid_answer" });
});

test("a preview is one line, cut with an ellipsis", () => {
  assert.equal(messagePreview("one\n\n two   three"), "one two three");
  assert.equal(messagePreview("x".repeat(200), 10), "xxxxxxxxx…");
});

const handover = (n: number, extra: Record<string, unknown> = {}) => ({
  id: id(200 + n), work, share, workTitle: "Chart fix", kind: "next_action", sender: ada, senderName: "Ada Park", recipient: me,
  recipientName: "Sam Reed", nextAction: "  Review   the migration ", status: "proposed", revision: 2, createdAt: `2026-12-20T09:0${n}:00Z`,
  note: "never shown", bundle: { secret: true },
  ...extra,
});

test("the handover inbox lists what waits on this person and what they sent, newest first", () => {
  const inbox = handoverInbox({ inbox: {
    waiting: [handover(1), handover(2, { kind: "driver", nextAction: "ignored" }), handover(3, { status: "accepted" }), handover(4, { recipient: jun })],
    sent: [handover(5, { sender: me, recipient: jun, recipientName: "Jun Ortiz" }), handover(6, { revision: 0, sender: me })],
  } }, me);
  assert.deepEqual(inbox.waiting.map((h) => h.id), [id(202), id(201)]);
  assert.equal(inbox.waiting[1]!.nextAction, "Review the migration");
  assert.equal(inbox.waiting[0]!.nextAction, "", "a driver handover has no next step");
  assert.deepEqual(inbox.sent.map((h) => h.id), [id(205)]);
  assert.ok(!("note" in inbox.waiting[0]!) && !("bundle" in inbox.waiting[0]!));
  assert.throws(() => handoverInbox({ inbox: {} }, me), { reason: "invalid_answer" });
});

test("a handover row says who hands what, from each side", () => {
  const [next, driver] = [handoverInbox({ inbox: { waiting: [handover(1)], sent: [] } }, me).waiting[0]!,
    handoverInbox({ inbox: { waiting: [handover(1, { kind: "driver" })], sent: [] } }, me).waiting[0]!];
  assert.equal(handoverWords(next, "waiting"), "Ada Park hands you the next step: Review the migration");
  assert.equal(handoverWords(driver, "waiting"), "Ada Park offers you the driver role");
  assert.equal(handoverWords({ ...next, recipientName: "Jun Ortiz" }, "sent"), "Waiting for Jun Ortiz to take the next step");
  assert.equal(handoverWords({ ...driver, status: "accepted", recipientName: "Jun" }, "sent"), "Jun took the driver role. Waiting for the run’s computer");
  assert.match(handoverWords({ ...next, status: "blocked" }, "waiting"), /can’t go through/);
  assert.equal(handoverFailure("handoff_open"), "A handover of this request is already waiting.");
});

test("a next step is one line of at most 200 characters, to someone else", () => {
  assert.equal(nextStepWords("  Review\nthe\tmigration  "), "Review the migration");
  assert.equal(nextStepWords("x".repeat(250)).length, 200);
  assert.deepEqual(nextStepBody(work, jun.toUpperCase(), " Ship it ", id(30), me),
    { handoff: id(30), work, schema: 1, kind: "next_action", recipient: jun, nextAction: "Ship it", note: "" });
  assert.equal(nextStepBody(work, jun, "   ", id(30), me), null);
  assert.equal(nextStepBody(work, me, "Ship it", id(30), me), null, "never to oneself");
  assert.equal(nextStepBody(work, "jun", "Ship it", id(30), me), null);
});

test("a request's open next-step handover is read from its snapshot", () => {
  const snapshot = { handoffs: { work, handoffs: [handover(1, { kind: "driver" }), handover(2)] } };
  assert.equal(openNextStep(snapshot, work)?.id, id(202));
  assert.equal(openNextStep({ handoffs: { work, handoffs: [handover(2, { status: "declined" })] } }, work), null);
});

const change = (extra: Record<string, unknown> = {}) => ({
  agent: null, run, state: "available", reason: null, files: 3, shown: 3, hidden: 0, additions: 12, deletions: 4,
  storedAt: "2026-12-20T10:00:00Z", expiresAt: "2027-01-19T10:00:00Z", ...extra,
});

test("where a change stands for reviewers: role, switch, and what reached the server", () => {
  assert.deepEqual(changeShare({ shown: false, changes: [] }), { kind: "notReader" });
  assert.deepEqual(changeShare({ shown: true, settings: { visible: false, canSet: true }, changes: [] }), { kind: "off", canSet: true });
  const on = changeShare({ shown: true, settings: { visible: true, canSet: false }, changes: [change(), change({ agent: id(40), state: "updating", files: null }), { state: "available" }] });
  assert.equal(on.kind, "on");
  assert.equal(on.kind === "on" && on.changes.length, 2);
  assert.deepEqual(sharedTotals(on), { files: 3, added: 12, removed: 4 });
  assert.equal(sharedTotals({ kind: "off", canSet: false }), null);
});

test("the review block's sentence follows the change, the switch and whether the run finished", () => {
  const on = (changes: unknown[]) => changeShare({ shown: true, settings: { visible: true }, changes });
  assert.match(changeShareWords(on([change()]), true, "Acme"), /^Acme’s owner, editors and commenters can read this change/);
  assert.match(changeShareWords(on([change()]), true, "Acme"), /encrypted/);
  assert.equal(changeShareWords(on([]), false, "Acme"), "It goes to Acme’s owner, editors and commenters when the agent finishes.");
  assert.match(changeShareWords(on([]), true, "Acme"), /finished before the changed lines could be sent/);
  assert.match(changeShareWords(on([change({ state: "updating" })]), true, "Acme"), /working on this change again/);
  assert.match(changeShareWords(on([change({ state: "unavailable", reason: "expired" })]), true, "Acme"), /no longer kept/);
  assert.match(changeShareWords({ kind: "off", canSet: true }, true, "Acme"), /Turn it on/);
  assert.match(changeShareWords({ kind: "off", canSet: false }, true, "Acme"), /The team’s owner can turn it on/);
});

test("a project's review rule and its team project are read only for the project asked", () => {
  assert.deepEqual(reviewRule({ rule: { project, teammateReviewRequired: false } }, project), { required: false });
  assert.deepEqual(reviewRule({ rule: { project } }, project), { required: true });
  assert.equal(reviewRule({ rule: { project: id(99), teammateReviewRequired: false } }, project), null);
  assert.equal(teamProjectOf({ settings: { project: project.toUpperCase(), visible: true } }), project);
  assert.equal(teamProjectOf({}), null);
});

const reviewAnswer = (extra: Record<string, unknown> = {}) => ({ review: {
  work, publishReview: { required: true, reason: null }, status: { verified: false, signoffs: [] },
  reviewers: [{ user: ada, name: "Ada Park", decision: null }, { user: jun, name: "Jun Ortiz", decision: "approved" }],
  ...extra,
} });
const members = [
  { user: me, name: "Sam Reed", eligible: true, role: "owner" },
  { user: ada, name: "Ada Park", eligible: true, role: "editor" },
  { user: jun, name: "Jun Ortiz", eligible: false, role: "commenter" },
  { user: id(5), name: "Vi Lee", eligible: false, role: "viewer" },
];

test("Publish waits for the named reviewers who haven't approved yet", () => {
  const wait = reviewWait(reviewAnswer());
  assert.equal(waitingWords(wait, members, me, "Acme"), "Waiting for review by Ada Park");
});

test("with nobody named, it waits for the team members who may review, never the result's owner or a viewer", () => {
  const wait = reviewWait(reviewAnswer({ reviewers: [] }));
  assert.equal(waitingWords(wait, members, me, "Acme"), "Waiting for review by Ada Park and Jun Ortiz");
  assert.equal(waitingWords(wait, [], me, "Acme"), "Waiting for review by Acme");
});

test("a request for changes says by whom, and nothing waits once it's verified or not required", () => {
  const changes = reviewWait(reviewAnswer({ publishReview: { required: true, reason: "changes_requested" },
    status: { verified: false, signoffs: [{ discipline: "technical", decision: "changesRequested", actorName: "Ada Park" }] } }));
  assert.equal(waitingWords(changes, members, me, "Acme"), "Changes requested by Ada Park");
  assert.equal(waitingWords(reviewWait(reviewAnswer({ status: { verified: true } })), members, me, "Acme"), null);
  assert.equal(waitingWords(reviewWait(reviewAnswer({ publishReview: { required: false, reason: "review_off" } })), members, me, "Acme"), null);
  assert.equal(reviewWait({}), null);
});

test("names read as a sentence", () => {
  assert.equal(namesSentence([]), "");
  assert.equal(namesSentence(["Ada"]), "Ada");
  assert.equal(namesSentence(["Ada", "Jun"]), "Ada and Jun");
  assert.equal(namesSentence(["Ada", "Jun", "Vi"]), "Ada, Jun and Vi");
  assert.equal(namesSentence(["Ada", "Jun", "Vi", "Bo", "Cy"]), "Ada, Jun and 3 others");
});
