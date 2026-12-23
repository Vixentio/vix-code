import assert from "node:assert/strict";
import { test } from "node:test";

import { cardWorks, liveCards, liveLine, liveShares, teamLiveEventOf, LIVE_TEAMS } from "../src/model/teamLive.ts";
import { createTeamLive, EMPTY_TEAM_LIVE, HINT_GAP, type TeamLiveState } from "../src/teamLiveStore.ts";
import type { AssignedNote } from "../src/model/assign.ts";
import type { WorkItem } from "../src/model/work.ts";
import { createStore, type Ports } from "../src/store.ts";

const id = (n: number) => `22222222-2222-4222-8222-${String(n).padStart(12, "0")}`;
const me = id(1), shareA = id(2), shareB = id(3), work1 = id(10), work2 = id(11), run1 = id(20), note = id(30);

test("team live events are checked again; a spoofed or malformed one is dropped", () => {
  assert.deepEqual(teamLiveEventOf({ kind: "run", share: shareA.toUpperCase(), work: work1, run: run1, project: null, state: "running" }),
    { kind: "run", share: shareA, work: work1, run: run1, project: null, state: "running" });
  assert.equal(teamLiveEventOf({ kind: "run", share: shareA, work: work1, run: run1, project: "x", state: "running" }), null);
  assert.equal(teamLiveEventOf({ kind: "run", share: shareA, work: work1, run: run1, state: "<b>" }), null);
  assert.deepEqual(teamLiveEventOf({ kind: "status", share: shareA, live: false }), { kind: "status", share: shareA, live: false });
  assert.deepEqual(teamLiveEventOf({ kind: "notification", extra: 1 }), { kind: "notification" });
  assert.equal(teamLiveEventOf({ kind: "other", share: shareA }), null);
});

test("the person's teams come from their team projects and team work, once each, at most twenty", () => {
  assert.deepEqual(liveShares([{ share: shareB }], [{ share: shareA }, { share: shareB.toUpperCase() }, { share: "" }]), [shareA, shareB]);
  const many = Array.from({ length: 30 }, (_, i) => ({ share: id(100 + i) }));
  assert.equal(liveShares(many, []).length, LIVE_TEAMS);
});

test("live cards keep only what a row says, and say what runs where", () => {
  const [card, cloud] = liveCards({ cards: [
    { work: work1, agentState: "editing", driverName: "Ada", run: { active: true, hostKind: "mac", hostName: "Ada Park", startedAt: "2026-12-20T10:00:00Z", step: "secret words" } },
    { work: work2, agentState: "checking", run: { active: true, hostKind: "cloud" } },
    { work: id(12), agentState: "idle", archived: true },
    { work: "bad", agentState: "editing" },
  ] }, 5);
  assert.equal(card?.hostName, "Ada Park");
  assert.equal(card?.startedAt, Date.parse("2026-12-20T10:00:00Z"));
  assert.equal("step" in card!, false);
  assert.deepEqual(liveLine(card), { status: { word: "Editing", tone: "running" }, where: "Ada Park’s Mac" });
  assert.deepEqual(liveLine(cloud), { status: { word: "Checking", tone: "running" }, where: "Cloud" });
  assert.equal(liveLine({ ...card!, active: false }), null);
  assert.equal(liveLine(undefined), null);
});

test("cards are read for the hinted requests first, then the team's busy ones", () => {
  const items = [
    { id: work2, share: shareA, state: "in_progress" }, { id: id(13), share: shareA, state: "delivered" }, { id: id(14), share: shareB, state: "in_progress" },
  ];
  assert.deepEqual(cardWorks([work1], items, shareA), [work1, work2]);
  assert.deepEqual(cardWorks([], items, shareB), [id(14)]);
});

function harness(options: { items?: Partial<WorkItem>[]; chatFails?: boolean } = {}) {
  let state = {
    account: { signedIn: true, userId: me as string | null, email: null } as { signedIn: boolean; userId: string | null; email: null }, localOnly: false,
    teamProjects: [{ share: shareA }],
    work: { items: (options.items ?? [{ id: work1, share: shareA, state: "in_progress" }]) as WorkItem[] },
    teamLive: EMPTY_TEAM_LIVE as TeamLiveState, assigned: [] as AssignedNote[],
  };
  let clock = 100_000;
  const follows: unknown[] = [];
  const chats: Record<string, unknown>[] = [];
  const timers: { fn: () => void; ms: number }[] = [];
  const counts = { work: 0, glance: [] as string[], assigned: 0, seen: [] as string[][] };
  const live = createTeamLive({
    now: () => clock,
    watchTimers: { schedule(fn, ms) { timers.push({ fn, ms }); return timers.length as unknown as ReturnType<typeof setTimeout>; }, cancel() {} },
    teamLive: { follow: async (input) => { follows.push(input); } },
    assigned: {
      read: async () => { counts.assigned += 1; return { notifications: [{ id: note, share: shareA, work: work1, actorName: "Ada", detail: "Chart" }] }; },
      seen: async (ids) => { counts.seen.push(ids); },
    },
    chat: async (_action, body) => {
      chats.push(body);
      if (options.chatFails) throw { reason: "invalid_action" };
      return { cards: (body.works as string[]).map((work) => ({ work, agentState: "editing", run: { active: true, hostKind: "cloud" } })) };
    },
  }, () => state, (change) => { state = { ...state, ...change }; }, {
    refreshWork: () => { counts.work += 1; },
    refreshGlance: (share) => { counts.glance.push(share); },
  });
  return { live, follows, chats, timers, counts, get state() { return state; }, set(change: Partial<typeof state>) { state = { ...state, ...change }; }, tick(ms: number) { clock += ms; } };
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

test("signing in follows the person's teams; signing out stops and forgets the live state", async () => {
  const h = harness();
  h.live.sync();
  h.live.sync();
  assert.deepEqual(h.follows, [{ user: me, shares: [shareA] }], "one follow for the same teams");
  h.set({ teamProjects: [{ share: shareA }, { share: shareB }] });
  h.live.sync();
  assert.deepEqual(h.follows[1], { user: me, shares: [shareA, shareB] });
  h.set({ account: { signedIn: false, userId: null, email: null } });
  h.live.sync();
  assert.equal(h.follows[2], null);
});

test("a burst of run hints reads the team once a second, with a trailing read, and only for followed teams", async () => {
  const h = harness();
  h.live.sync();
  h.live.event({ kind: "run", share: shareA, work: work1, run: run1, project: null, state: "running" });
  await flush();
  assert.equal(h.counts.work, 1);
  assert.deepEqual(h.counts.glance, [shareA]);
  assert.deepEqual(h.chats[0], { share: shareA, works: [work1] });
  assert.equal(h.state.teamLive.cards[work1]?.agentState, "editing");
  // Two more within the second: one trailing read, scheduled.
  h.live.event({ kind: "run", share: shareA, work: work2, run: run1, project: null, state: "running" });
  h.live.event({ kind: "run", share: shareA, work: work1, run: run1, project: null, state: "finished" });
  assert.equal(h.counts.work, 1);
  assert.equal(h.timers.length, 1);
  assert.ok(h.timers[0]!.ms <= HINT_GAP);
  h.tick(HINT_GAP);
  h.timers[0]!.fn();
  await flush();
  assert.equal(h.counts.work, 2);
  assert.deepEqual(h.chats[1], { share: shareA, works: [work2, work1] });
  // A team the person doesn't follow is ignored.
  h.live.event({ kind: "run", share: shareB, work: work1, run: run1, project: null, state: "running" });
  assert.equal(h.counts.work, 2);
});

test("a refused team topic is marked not live; polling still reads the busy cards and the assigned notes", async () => {
  const h = harness();
  h.live.sync();
  h.live.event({ kind: "status", share: shareA, live: false });
  assert.equal(h.state.teamLive.live[shareA], false);
  h.live.afterWorkList();
  await flush();
  assert.deepEqual(h.chats[0], { share: shareA, works: [work1] });
  assert.equal(h.counts.assigned, 1);
  assert.equal(h.state.assigned[0]?.actor, "Ada");
});

test("an older server without live cards keeps the rows as they are", async () => {
  const h = harness({ chatFails: true });
  h.live.sync();
  h.live.afterWorkList();
  await flush();
  assert.deepEqual(h.state.teamLive.cards, {});
});

test("a notification hint reads the assigned notes; opening the request marks them read", async () => {
  const h = harness();
  h.live.sync();
  h.live.event({ kind: "notification" });
  await flush();
  assert.equal(h.state.assigned.length, 1);
  await h.live.seen(work1);
  assert.deepEqual(h.counts.seen, [[note]]);
  assert.equal(h.state.assigned.length, 0);
});

test("the store routes a run hint to the lane watching that run, and a cloud lane's pictures go with its guidance", async () => {
  const SHARE = id(50), PROJECT = id(51), RUN = id(52);
  const actions: [string, Record<string, unknown>][] = [];
  let revision = 1;
  let seq = 0;
  const sharing = async (action: string, body: Record<string, unknown>) => {
    actions.push([action, body]);
    const run = { id: RUN, work: body.work, hostKind: "cloud", state: "running", revision, backend: "claude-code" };
    switch (action) {
      case "teamProjects": return { projects: [{ share: SHARE, project: PROJECT, name: "acme-web", teamTitle: "Acme", role: "editor" }] };
      case "cloudProjectRead": return { project: { id: PROJECT, share: SHARE, projectID: PROJECT, name: "acme-web", enabled: true, available: true, setupRequired: false } };
      case "workCreate": return { work: { id: body.work, share: body.share, project: body.project, state: body.state, schema: 1, revision: 1 } };
      case "cloudRunStart": return { run };
      case "runSnapshot": return { runs: [{ ...run, work: actions.find(([a]) => a === "workCreate")?.[1].work }] };
      case "runEvents": return { events: [], trace: { entries: [], count: 0, paths: false } };
      case "runQuestionsRead": return { questions: { questions: [], authority: { canDecide: true } } };
      case "steerSnapshot":
      case "steerPropose": return { steering: { work: body.work, workRevision: 2, authority: { canPropose: true, canDecide: true }, instructions: [] } };
      default: return {};
    }
  };
  const uploads: string[] = [];
  const ports = {
    accountState: async () => ({ signedIn: true, userId: me, email: null }), signOut: async () => {},
    engineStatus: async () => ({ state: "ready", message: null }),
    listProjects: async () => [{ id: "p-local", name: "acme-web", root: "/work/acme-web" }],
    workList: async () => ({ work: [] }), sharing,
    watchTimers: { visibilityTarget: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} }, schedule: () => 1 as unknown as ReturnType<typeof setTimeout>, cancel() {} },
    planRequest: async () => { throw new Error("not used"); }, start: async () => ({}), answer: async () => ({}), approvePlan: async () => ({}),
    steer: async () => ({}), stop: async () => ({}),
    pictures: {
      read: async () => new ArrayBuffer(4),
      encode: async () => ({ type: "image/png" as const, bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) }),
      upload: async (_work: string, attachment: string) => { uploads.push(attachment); return { id: attachment }; },
    },
    newID: () => `aaaaaaaa-aaaa-4aaa-8aaa-${String(seq++).padStart(12, "0")}`, now: () => 10_000 + seq,
  } as unknown as Ports;
  const store = createStore(ports);
  await store.load();
  await flush();
  const link = store.get().teamProjects[0]!;
  assert.equal(await store.startCloud(link, "Polish the chart", { model: "claude-sonnet-5-5", cap: "200", plan: false }), null);
  await flush();
  const request = store.get().requests[store.get().order[0]!]!;
  const thread = request.lanes[0]!.threadId;
  const work = state(store).threads[thread]!.cloud!.work;
  const reads = () => actions.filter(([a]) => a === "runEvents").length;
  const before = reads();
  revision = 5;
  store.presence({ share: SHARE, work, run: { run: RUN, state: "running", seq: 5 } });
  await flush();
  assert.equal(reads(), before + 1, "a newer hint reads the run's events");
  store.presence({ share: SHARE, work, run: { run: RUN, state: "running", seq: 4 } });
  store.presence({ share: SHARE, work, run: { run: id(99), state: "running", seq: 50 } });
  await flush();
  assert.equal(reads(), before + 1, "an older hint, or another run's, reads nothing");

  // Pictures with a cloud lane's guidance: images only.
  const shot = (n: number, kind: "image" | "file" = "image") => ({ id: `shot-${n}.png`, name: `Screenshot ${n}.png`, size: 9, kind, draft: "d" });
  assert.equal(await store.steer(thread, "Match this", [shot(1), shot(2, "file")]), false);
  assert.match(state(store).threads[thread]!.cloudError ?? "", /pictures only/);
  assert.equal(await store.steer(thread, "Match this", [shot(1), shot(2)]), true);
  assert.equal(uploads.length, 2);
  const proposed = actions.filter(([a]) => a === "steerPropose").at(-1)![1];
  assert.deepEqual(proposed.selection, { picture: uploads[0], pictures: uploads });
  store.dispose();
});

const state = (store: ReturnType<typeof createStore>) => store.get();
