import assert from "node:assert/strict";
import { test } from "node:test";

import { attention, decideNotices, keyOf, noticeText, type Signal } from "../src/attention.ts";
import { createFollows, EMPTY_FOLLOWS, FOLLOW_FRESH, FOLLOW_READS, type FollowState } from "../src/followStore.ts";
import { followChoices, followedEvent, inboxLevels, readLevel, type FollowLevel } from "../src/model/follow.ts";
import { newRequest } from "../src/model/request.ts";
import { decideSounds } from "../src/model/sounds.ts";
import type { WorkItem } from "../src/model/work.ts";
import { inboxItems } from "../src/ui/selectors.ts";

const id = (n: number) => `44444444-4444-4444-8444-${String(n).padStart(12, "0")}`;
const me = id(1), ada = id(2), share = id(3);
const item = (n: number, extra: Partial<WorkItem> = {}): WorkItem => ({
  id: id(n), share, title: `Request ${n}`, state: "in_progress", projectName: "web", teamTitle: "Acme", updatedAt: "2026-12-21T08:00:00Z", ...extra,
});

test("a level is read for the request asked about, and nothing else counts", () => {
  assert.equal(readLevel({ attention: { work: id(10).toUpperCase(), level: "mute" } }, id(10)), "mute");
  for (const answer of [null, {}, { attention: { work: id(11), level: "mute" } }, { attention: { work: id(10), level: "loud" } }]) {
    assert.throws(() => readLevel(answer, id(10)));
  }
  assert.deepEqual(inboxLevels({ items: [{ work: id(10), level: "follow" }, { work: "x", level: "mute" }, null] }), { [id(10)]: "follow" });
  assert.deepEqual(inboxLevels(null), {});
});

test("the menu offers the way in and the way back", () => {
  const labels = (level: FollowLevel) => followChoices(level).map((choice) => [choice.label, choice.level]);
  assert.deepEqual(labels("default"), [["Follow", "follow"], ["Mute", "mute"]]);
  assert.deepEqual(labels("follow"), [["Stop following", "default"], ["Mute", "mute"]]);
  assert.deepEqual(labels("mute"), [["Follow", "follow"], ["Unmute", "default"]]);
});

// MARK: - Notifications

const quiet = { enabled: true, looking: new Set<string>() };
const signal = (event: Signal["event"], muted: boolean): Signal => ({
  kind: "request", id: id(20), title: "Mine", needsYou: event === "needsYou", running: false, localAgents: 0, event, signature: `${event}:1`, ...(muted ? { quiet: true } : {}),
});
const before = { [keyOf({ kind: "request", id: id(20) })]: "" };

test("a muted request keeps a finished change to itself; a question and a failure still come through", () => {
  assert.equal(decideNotices(before, [signal("needsReview", false)], quiet).notices.length, 1);
  const muted = decideNotices(before, [signal("needsReview", true)], quiet);
  assert.equal(muted.notices.length, 0);
  assert.deepEqual(decideNotices(muted.seen, [signal("needsReview", false)], quiet).notices, [], "unmuting brings no backlog");
  for (const event of ["needsYou", "failed"] as const) assert.equal(decideNotices(before, [signal(event, true)], quiet).notices.length, 1, event);
  const sounds = { settings: { enabled: true, needsYou: "Glass" as const, finished: "Pop" as const }, looking: new Set<string>() };
  assert.deepEqual(decideSounds(before, [signal("needsReview", true)], sounds).sounds, []);
  assert.deepEqual(decideSounds(before, [signal("needsYou", true)], sounds).sounds, ["Glass"]);
});

test("a followed teammate's request says when it's ready, failed or done, once, and never needs you", () => {
  assert.deepEqual(["needs_review", "failed", "accepted", "in_progress", "needs_input"].map(followedEvent), ["needsReview", "failed", "update", null, null]);
  const own = { ...newRequest(id(30), "p1", "web", "Mine", 1), cloud: { share, teamTitle: "Acme", plan: false, work: id(12) } };
  const at = (state: string) => attention({
    order: [own.id], requests: { [own.id]: own },
    work: [item(10, { state, stateChangedAt: state }), item(11, { state }), item(12, { state })],
    levels: { [id(10)]: "follow", [id(11)]: "default", [id(12)]: "follow" },
  });
  const working = at("in_progress");
  assert.deepEqual(working.signals.filter((each) => each.kind === "work").map((each) => each.id), [id(10)], "not one's own, nor one that isn't followed");
  const start = decideNotices({}, working.signals, quiet).seen;
  const ready = at("needs_review");
  assert.equal(ready.needsYou, 0);
  const said = decideNotices(start, ready.signals, quiet);
  assert.deepEqual(said.notices.map((notice) => [notice.kind, noticeText(notice)]), [["work", "Request 10 is ready for review"]]);
  assert.equal(decideNotices(said.seen, ready.signals, quiet).notices.length, 0);
  assert.deepEqual(decideNotices({}, ready.signals, quiet).notices, [], "one just followed starts quietly");
});

// MARK: - Needs you

const rows = (levels: Record<string, FollowLevel>, extra: Record<string, unknown> = {}) => inboxItems({
  order: [], requests: {}, projects: [], environments: { lanes: {}, prompts: [] }, host: { live: { incoming: [], tasks: [], questions: [] } }, moves: { asks: [] },
  account: { signedIn: true, userId: me, email: null }, assigned: [],
  work: { items: [item(10, { nextActionOwnerId: me }), item(11, { outcomeOwnerId: me, nextActionOwnerId: ada })] },
  teamInbox: { held: [], busy: [], errors: {}, handovers: {
    waiting: [{ id: id(50), work: id(10), share, workTitle: "In", kind: "next_action", status: "proposed", revision: 1, at: 1 }],
    sent: [{ id: id(51), work: id(10), share, workTitle: "Out", kind: "next_action", status: "proposed", revision: 1, at: 1 }],
  } },
  follows: { ...EMPTY_FOLLOWS, levels }, ...extra,
} as unknown as Parameters<typeof inboxItems>[0]).map((row) => row.id).sort();

test("muting takes a request's news off Needs you, never what waits for this person", () => {
  const all = [`assigned:${id(10)}`, `assigned:${id(11)}`, `handover:${id(50)}`, `handover:${id(51)}`];
  assert.deepEqual(rows({}), all);
  assert.deepEqual(rows({ [id(10)]: "follow" }), all);
  assert.deepEqual(rows({ [id(10)]: "mute", [id(11)]: "mute" }), [`assigned:${id(10)}`, `handover:${id(50)}`], "the next step and the handover to answer stay");
  const note = { id: id(60), share, work: id(11), actor: "Ada", title: "Request 11", createdAt: "2026-12-21T08:00:00Z" };
  assert.ok(rows({ [id(11)]: "mute" }, { assigned: [note] }).includes(`assigned:${id(11)}`), "one just given to them stays until it's opened");
});

// MARK: - The store

function setup(answer: (action: string, body: Record<string, unknown>) => unknown) {
  const calls: [string, Record<string, unknown>][] = [];
  const said: string[] = [];
  let now = 1_000_000;
  let state = { account: { signedIn: true, userId: me as string | null, email: null }, localOnly: false, follows: EMPTY_FOLLOWS as FollowState };
  const follows = createFollows({ now: () => now, sharing: async (action, body) => { calls.push([action, body]); return answer(action, body); } },
    () => state, (value) => { state = { ...state, follows: value }; }, (words) => said.push(words));
  return { follows, calls, said, get: () => state.follows, later: (ms: number) => { now += ms; }, as: (userId: string | null) => { state = { ...state, account: { signedIn: !!userId, userId, email: null } }; } };
}
const saved = (body: Record<string, unknown>) => ({ attention: { work: body.work, level: body.level ?? "default" } });

test("levels are read together, then a few one by one, and not again while fresh", async () => {
  const { follows, calls, get, later } = setup((action, body) => action === "attentionInbox" ? { items: [{ work: id(10), level: "follow" }] } : saved(body));
  const works = Array.from({ length: 30 }, (_, n) => id(10 + n));
  await follows.refresh(works);
  assert.equal(calls.length, 1 + FOLLOW_READS);
  assert.equal(get().levels[id(10)], "follow");
  assert.equal(get().levels[id(11)], "default");
  await follows.refresh(works.slice(0, 5));
  assert.equal(calls.length, 1 + FOLLOW_READS);
  later(FOLLOW_FRESH);
  await follows.refresh([id(10)]);
  assert.equal(calls.length, 2 + FOLLOW_READS, "the one read names it again");
});

test("a choice is shown once the server saved it, and a refusal says why and changes nothing", async () => {
  let refuse = false;
  const { follows, calls, get, said } = setup((_, body) => { if (refuse) throw { reason: "work_not_found" }; return saved(body); });
  const saving = follows.set(id(10).toUpperCase(), "mute");
  assert.deepEqual([get().levels[id(10)], get().pending], [undefined, [id(10)]]);
  assert.equal(await follows.set(id(10), "follow"), false, "one choice at a time");
  assert.equal(await saving, true);
  assert.deepEqual([get().levels[id(10)], get().pending], ["mute", []]);
  assert.deepEqual(calls, [["attentionSet", { work: id(10), level: "mute" }]]);
  refuse = true;
  assert.equal(await follows.set(id(10), "default"), false);
  assert.equal(get().levels[id(10)], "mute");
  assert.match(said[0]!, /can’t see this request/);
});

test("an older server leaves the choices out, and another account starts with nothing", async () => {
  const old = setup(() => { throw { reason: "unknown_action" }; });
  await old.follows.refresh([id(10)]);
  assert.equal(old.get().unavailable, true);
  await old.follows.look(id(10));
  assert.equal(old.calls.length, 1);
  const { follows, get, as } = setup((_, body) => saved(body));
  await follows.set(id(10), "mute");
  as(ada);
  await follows.refresh([]);
  assert.deepEqual(get(), EMPTY_FOLLOWS);
  as(null);
  assert.equal(await follows.set(id(10), "mute"), false);
});
