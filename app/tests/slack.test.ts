import assert from "node:assert/strict";
import { test } from "node:test";

import {
  hasResult, leftOutWords, needsOrigin, originLabel, originOf, ORIGIN_NOTE, parseOrigin, parseOrigins, parsePreview, parseResult, parseSlackState,
  parseWorkUpdates, PILOT_NOTE, placeWords, sentWords, slackAccountRow, slackRow, updatesRow, type SlackState,
} from "../src/model/slack.ts";
import type { WorkItem } from "../src/model/work.ts";
import { targetWork } from "../src/ui/selectors.ts";
import { createSlack, emptySlack, SLACK_FRESH, type SlackPageState } from "../src/slackStore.ts";

const ACME = "11111111-1111-4111-8111-111111111111";
const BETA = "22222222-2222-4222-8222-222222222222";
const WEB = "33333333-3333-4333-8333-333333333333";
const id = (n: number) => `dddd0000-aaaa-4aaa-8aaa-${String(n).padStart(12, "0")}`;

const state = (change: Partial<SlackState> = {}): SlackState => ({ configured: true, identity: { workspace: "T0ACME01", domain: "acme" }, workspaces: [], connections: [], ...change });
const connection = (change = {}) => ({ workspace: "T0ACME01", status: "active", domain: null, connectedByName: null, ...change });

test("a team's Slack reads defensively, and keeps no field it doesn't show", () => {
  const parsed = parseSlackState({ slack: {
    identity: { workspace: "T0ACME01", domain: "Acme.evil.test", user: "U777" },
    workspaces: [{ workspace: "T0ACME01", share: ACME.toUpperCase(), teamTitle: " Acme\nLabs ", canMove: "yes" }, { workspace: "https://evil.test" }, 4],
    connections: [{ workspace: "T0ACME01", status: "active", token: "xoxb-1", connectedByName: "Ada\u0000Park" }, { workspace: 4 }],
  } });
  assert.deepEqual(parsed, {
    configured: true,
    identity: { workspace: "T0ACME01", domain: null },
    workspaces: [{ workspace: "T0ACME01", share: ACME, teamTitle: "Acme Labs", canMove: false }],
    connections: [{ workspace: "T0ACME01", status: "active", domain: null, connectedByName: "Ada Park" }],
  });
  assert.deepEqual(parseSlackState(null), { configured: true, identity: null, workspaces: [], connections: [] });
  assert.equal(parseWorkUpdates({ slack: true }), true);
  assert.equal(parseWorkUpdates({ slack: "yes" }), false);
});

test("connected says which workspace, and by whom only when the server says", () => {
  const mine = slackRow(state({ connections: [connection()] }), true);
  assert.deepEqual([mine.word, mine.tone, mine.workspace, mine.action], ["Connected", "review", "acme.slack.com", "Manage"]);
  assert.match(mine.detail, /Mention @Vixentio there/);
  const told = slackRow(state({ connections: [connection({ workspace: "T0OTHER1", connectedByName: "Ada Park" })] }), true);
  assert.equal(told.workspace, "T0OTHER1", "another workspace's address isn't guessed from the person's own");
  assert.match(told.detail, /Connected by Ada Park\./);
  const member = slackRow(state({ connections: [connection()] }), false);
  assert.equal(member.action, null);
  assert.match(member.detail, /team’s owner/);
});

test("paused is its own state, and so is any status this app doesn't know", () => {
  for (const status of ["suspended", "somethingnew"]) {
    const row = slackRow(state({ connections: [connection({ status })] }), true);
    assert.deepEqual([row.word, row.tone, row.action], ["Paused", "waiting", "Manage"]);
    assert.match(row.detail, /takes no requests/);
  }
});

test("not connected says why, and offers Connect only where it can work", () => {
  const unlinked = slackRow(state({ identity: null }), true);
  assert.deepEqual([unlinked.word, unlinked.action], ["Not connected", null]);
  assert.match(unlinked.detail, /Connect your Slack account above/);
  const outside = slackRow(state(), true);
  assert.deepEqual([outside.word, outside.action], ["Not connected", null]);
  assert.match(outside.detail, /acme\.slack\.com isn’t in the pilot/);
  const workspace = { workspace: "T0ACME01", share: null, teamTitle: null, canMove: false };
  const free = slackRow(state({ workspaces: [workspace] }), true);
  assert.deepEqual([free.word, free.action], ["Not connected", "Connect"]);
  assert.equal(slackRow(state({ workspaces: [workspace] }), false).action, null);
  const elsewhere = { ...workspace, share: BETA, teamTitle: "Beta Labs" };
  const taken = slackRow(state({ workspaces: [elsewhere] }), true);
  assert.equal(taken.action, null);
  assert.match(taken.detail, /connected to Beta Labs/);
  assert.equal(slackRow(state({ workspaces: [{ ...elsewhere, canMove: true }] }), true).action, "Manage");
  assert.match(slackRow(state({ workspaces: [{ ...elsewhere, teamTitle: null }] }), true).detail, /another team/);
});

test("the person's own account, the pilot and the updates say what they are", () => {
  assert.deepEqual(slackAccountRow(state()), { word: "Connected", workspace: "acme.slack.com", action: "Manage" });
  assert.equal(slackAccountRow(state({ identity: { workspace: "T0ACME01", domain: null } })).workspace, "T0ACME01");
  assert.deepEqual(slackAccountRow(state({ identity: null })), { word: "Not connected", workspace: null, action: "Connect" });
  assert.match(PILOT_NOTE, /One Slack workspace for now/);
  assert.deepEqual([updatesRow(true, true).word, updatesRow(true, true).action], ["On", "Manage"]);
  assert.match(updatesRow(true, true).detail, /go to one Slack channel/);
  assert.deepEqual([updatesRow(false, true).word, updatesRow(false, true).action], ["Off", "Connect"]);
  assert.equal(updatesRow(false, false).action, null);
});

test("a server without the Slack app says so and offers nothing to press", () => {
  const none = parseSlackState({ slack: { configured: false } });
  assert.deepEqual([slackRow(none, true).word, slackRow(none, true).action, slackAccountRow(none).action], ["Not connected", null, null]);
  assert.match(slackRow(none, true).detail, /no Slack app/);
});

test("a request's Slack origin names who asked and is never permission", () => {
  assert.deepEqual(parseOrigins({ slack: [
    { work: id(1).toUpperCase(), askedBy: "Jun\nOrtiz", thread: true, url: "https://evil.test" }, { work: "bad", thread: true }, { work: id(2), thread: "yes" },
  ] }), [{ work: id(1), askedBy: "Jun Ortiz", thread: true }, { work: id(2), askedBy: null, thread: false }]);
  assert.equal(parseOrigin({ slack: null }), null);
  assert.equal(parseOrigin({ slack: { work: id(1), askedBy: "Jun Ortiz", thread: false } })?.askedBy, "Jun Ortiz");
  assert.equal(originLabel({ work: id(1), askedBy: "Jun Ortiz", thread: false }), "From Slack, asked by Jun Ortiz");
  assert.equal(originLabel({ work: id(1), askedBy: null, thread: false }), "From Slack");
  assert.match(ORIGIN_NOTE, /never permission/);
  const known = { [id(1)]: { work: id(1), askedBy: null, thread: false }, [id(2)]: null };
  assert.equal(originOf(known, id(1).toUpperCase())?.work, id(1));
  assert.equal(originOf(known, id(2)), null);
  assert.equal(originOf(known, null), null);
});

const item = (n: number, change: Partial<WorkItem> = {}) => ({ id: id(n), share: ACME, project: WEB, ...change }) as WorkItem;

test("origins are read once per project, only for requests not known yet", () => {
  const items = [item(1), item(2), item(3, { project: BETA }), item(4, { project: undefined }), item(5, { id: "w5" })];
  assert.deepEqual(needsOrigin(items, new Set()), [
    { share: ACME, project: WEB, works: [id(1), id(2)] }, { share: ACME, project: BETA, works: [id(3)] },
  ]);
  assert.deepEqual(needsOrigin(items, new Set([id(1), id(2), id(3)])), []);
  const many = Array.from({ length: 30 }, (_, n) => item(n, { project: id(900 + n) }));
  assert.equal(needsOrigin(many, new Set()).length, 10);
});

function harness(answers: Record<string, (body: Record<string, unknown>) => unknown> = {}) {
  let page: SlackPageState = emptySlack;
  let clock = 1_000_000;
  const context = {
    account: { signedIn: true, userId: "u1", email: null } as { signedIn: boolean; userId: string | null; email: null } | null,
    localOnly: false,
    teamPeople: { teams: { list: [{ share: ACME, title: "Acme", role: "owner" as const }] } },
    work: { items: [] as WorkItem[] },
  };
  const calls: [string, Record<string, unknown>][] = [];
  const opened: unknown[] = [];
  const answer = async (action: string, body: Record<string, unknown>) => {
    calls.push([action, body]);
    const reply = answers[action];
    if (!reply) throw { reason: "offline" };
    return reply(body);
  };
  const slack = createSlack({
    now: () => clock, sharing: answer,
    slack: {
      state: (share: string) => answer("state", { share }),
      resultRead: (work: string) => answer("resultRead", { work }),
      resultPreview: (work: string) => answer("resultPreview", { work }),
      resultSend: (preview: string) => answer("resultSend", { preview }),
      openConnections: async (team: string | null) => { opened.push(["connections", team]); },
      openThread: async (work: string) => { opened.push(["thread", work]); },
    },
  }, () => ({ ...context, slack: page }), (change) => { page = { ...page, ...change }; });
  return { slack, calls, opened, context, page: () => page, later: (ms: number) => { clock += ms; } };
}

test("a team's page reads its state and updates, once while fresh, and a refusal is said in words", async () => {
  const h = harness({ state: () => ({ slack: { identity: null, workspaces: [], connections: [connection()] } }), teamNotifications: () => ({ slack: true }) });
  await h.slack.load(ACME);
  await h.slack.load(ACME);
  assert.deepEqual(h.calls, [["state", { share: ACME }], ["teamNotifications", { share: ACME }]]);
  assert.equal(h.page().teams[ACME]?.state?.connections.length, 1);
  assert.equal(h.page().teams[ACME]?.updates, true);
  h.later(SLACK_FRESH);
  await h.slack.load(ACME);
  assert.equal(h.calls.length, 4);

  const down = harness();
  await down.slack.load(ACME);
  assert.match(down.page().teams[ACME]?.failure ?? "", /couldn’t reach Vixentio/);
  assert.equal(down.page().teams[ACME]?.state, null);
  // The updates' read alone failing leaves the connection on the page.
  const half = harness({ state: () => ({ slack: {} }) });
  await half.slack.load(ACME);
  assert.deepEqual([half.page().teams[ACME]?.failure, half.page().teams[ACME]?.updates], [null, null]);
});

test("an answer for an account that signed out is dropped", async () => {
  const h = harness({ state: () => { h.context.account = null; return { slack: {} }; }, teamNotifications: () => ({}) });
  await h.slack.load(ACME);
  assert.equal(h.page().teams[ACME]?.state, null);
});

test("listed requests are marked quietly, once, and again only for a new one", async () => {
  const h = harness({ playbookList: () => ({ slack: [{ work: id(1), askedBy: "Jun Ortiz", thread: false }] }) });
  h.context.work.items = [item(1), item(2)];
  await h.slack.sync();
  await h.slack.sync();
  assert.deepEqual(h.calls, [["playbookList", { share: ACME, project: WEB }]]);
  assert.equal(h.page().origins[id(1)]?.askedBy, "Jun Ortiz");
  assert.equal(h.page().origins[id(2)], null);
  h.context.work.items = [item(3), item(1), item(2)];
  await h.slack.sync();
  assert.equal(h.calls.length, 2);

  const failing = harness();
  failing.context.work.items = [item(1)];
  await failing.slack.sync();
  failing.context.work.items = [item(1)];
  await failing.slack.sync();
  assert.equal(failing.calls.length, 1, "a failed read isn't repeated for the same requests");
  assert.deepEqual(failing.page().origins, {});

  const out = harness({ playbookList: () => ({}) });
  out.context.work.items = [item(1)];
  out.context.localOnly = true;
  await out.slack.sync();
  out.context.localOnly = false;
  out.context.account = null;
  await out.slack.sync();
  assert.deepEqual(out.calls, []);
});

test("an opened request older than the list's newest is asked for itself, once", async () => {
  const h = harness({ playbookList: () => ({ slack: [] }), playbookRunRead: () => ({ slack: { work: id(2), askedBy: null, thread: true } }) });
  h.context.work.items = [item(2)];
  await h.slack.sync();
  await h.slack.request(id(2));
  await h.slack.request(id(2));
  assert.deepEqual(h.calls.at(-1), ["playbookRunRead", { work: id(2) }]);
  assert.equal(h.calls.length, 2);
  assert.equal(h.page().origins[id(2)]?.thread, true);
  // An answer about another request marks nothing.
  const other = harness({ playbookRunRead: () => ({ slack: { work: id(9), askedBy: null, thread: true } }) });
  await other.slack.request(id(2));
  assert.equal(other.page().origins[id(2)] ?? null, null);
  await other.slack.request("not an id");
  assert.equal(other.calls.length, 1);
});

test("links hand Rust an id and never an address", async () => {
  const h = harness();
  assert.equal(await h.slack.openConnections(ACME), null);
  assert.equal(await h.slack.openConnections(null), null);
  assert.equal(await h.slack.openThread(id(1)), null);
  assert.deepEqual(h.opened, [["connections", ACME], ["connections", null], ["thread", id(1)]]);
});

test("a Needs you row finds the team request it's about, and this computer's own asks have none", () => {
  const live = { tasks: [{ id: "task-1", work: id(1) }], incoming: [{ id: "ask-1", work: id(2) }] };
  assert.equal(targetWork({ kind: "shared", work: id(3), share: ACME, fresh: true }, live), id(3));
  assert.equal(targetWork({ kind: "hosted", task: "task-1" }, live), id(1));
  assert.equal(targetWork({ kind: "incoming", id: "ask-1" }, live), id(2));
  assert.equal(targetWork({ kind: "message", id: "m", work: null, share: null }, live), null);
  assert.equal(targetWork({ kind: "request", request: "r", thread: null }, live), null);
  assert.equal(targetWork({ kind: "hosted", task: "gone" }, live), null);
});

const SENT = { state: "sent", at: "2026-12-22T10:00:00Z", byName: "Ada Park", place: "thread" };
const shown = (n: number, change = {}) => ({ preview: { id: id(n), text: "Accepted: “Fix it”\nIt works.", leftOut: [], sent: false, place: { kind: "thread", domain: "acme" }, ...change } });

test("a result's message is shown exactly or not at all, with where it goes", () => {
  assert.equal(parsePreview(shown(1))?.text, "Accepted: “Fix it”\nIt works.");
  for (const bad of [{ id: "x" }, { text: "" }, { text: 4 }, { place: { kind: "C0456DEF" } }, { place: null }]) assert.equal(parsePreview(shown(1, bad)), null);
  assert.equal(parsePreview({ preview: null }), null);
  assert.equal(placeWords({ kind: "thread", domain: "acme" }), "Goes to the Slack thread this request came from, in acme.slack.com");
  assert.equal(placeWords({ kind: "updates", domain: null }), "Goes to the Slack channel that gets the team’s work updates");
  assert.equal(leftOutWords([]), null);
  assert.match(leftOutWords(["summary"]) ?? "", /^The summary isn’t sent/);
  assert.match(leftOutWords(["title", "summary"]) ?? "", /^The title and summary aren’t sent/);
  assert.match(sentWords(parseResult({ last: SENT }).last!), /^Ada Park sent the result to the request’s Slack thread$/);
  assert.match(sentWords(parseResult({ last: { ...SENT, state: "unsure", place: "updates" } }).last!), /didn’t confirm/);
  assert.equal(parseResult({ last: { ...SENT, state: "maybe" } }).last, null);
  assert.deepEqual(["draft", "in_progress", "needs_review", "accepted", "delivered", "failed", "cancelled"].filter(hasResult), ["needs_review", "accepted", "delivered", "failed"]);
});

test("a result is previewed, then sent by its preview's id alone, once", async () => {
  const h = harness({ resultRead: () => ({ available: true, last: null }), resultPreview: () => shown(7), resultSend: () => ({ last: SENT }) });
  await h.slack.result(id(1).toUpperCase());
  assert.equal(h.page().results[id(1)]?.available, true);
  await h.slack.sendResult(id(1));
  assert.equal(h.calls.length, 1, "nothing is sent without a preview");
  await h.slack.previewResult(id(1));
  assert.deepEqual(h.calls.map(([action]) => action), ["resultRead", "resultPreview"], "a preview sends nothing");
  await Promise.all([h.slack.sendResult(id(1)), h.slack.sendResult(id(1))]);
  assert.deepEqual(h.calls.slice(2), [["resultSend", { preview: id(7) }]], "two presses, one send");
  assert.deepEqual([h.page().results[id(1)]?.last?.state, h.page().results[id(1)]?.preview, h.page().results[id(1)]?.busy], ["sent", null, null]);
  // Cancel puts it away.
  await h.slack.previewResult(id(1));
  h.slack.closeResult(id(1));
  await h.slack.sendResult(id(1));
  assert.equal(h.calls.filter(([action]) => action === "resultSend").length, 1);
});

test("a server without it isn't asked twice and shows no button; a failed read shows none either", async () => {
  const old = harness({ resultRead: () => { throw { reason: "invalid_action" }; } });
  await old.slack.result(id(1));
  await old.slack.result(id(2));
  assert.deepEqual([old.calls.length, old.page().results[id(1)]?.available], [1, false]);
  const down = harness();
  await down.slack.result(id(1));
  assert.equal(down.page().results[id(1)]?.available, false);
});

test("a preview that no longer holds is replaced and read again, never sent for the person", async () => {
  let previews = 6;
  const h = harness({ resultPreview: () => shown(++previews), resultSend: () => { throw { reason: "slack_result_changed" }; } });
  await h.slack.previewResult(id(1));
  await h.slack.sendResult(id(1));
  assert.deepEqual(h.calls.map(([action]) => action), ["resultPreview", "resultSend", "resultPreview"]);
  assert.equal(h.page().results[id(1)]?.preview?.id, id(8));
  assert.match(h.page().results[id(1)]?.failure ?? "", /Nothing was sent/);
});

test("why a result wasn't sent is said, and an answer that never came says it may be sent again", async () => {
  const failing = async (reason: string) => {
    const h = harness({ resultPreview: () => shown(7), resultSend: () => { throw { reason }; } });
    await h.slack.previewResult(id(1));
    await h.slack.sendResult(id(1));
    return h.page().results[id(1)];
  };
  assert.match((await failing("slack_result_refused"))?.failure ?? "", /Nothing was posted/);
  assert.match((await failing("offline"))?.failure ?? "", /never posts the same message twice/);
  assert.ok((await failing("offline"))?.preview, "the same preview can be sent again");
  assert.match((await failing("rateLimited"))?.failure ?? "", /Too many requests/);
  const odd = harness({ resultPreview: () => ({ preview: null }) });
  await odd.slack.previewResult(id(1));
  assert.match(odd.page().results[id(1)]?.failure ?? "", /can’t show this message exactly/);
});
