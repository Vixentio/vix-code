import { test } from "node:test";
import assert from "node:assert/strict";
import { createStore, type Ports } from "../src/store.ts";
import { handoffs, laneID, members, moveTargets, typingLine, viewers, watchTeam, type TeamState } from "../src/model/team.ts";
import { steering } from "../src/model/cloudWatch.ts";
import type { Focus } from "../src/ipc.ts";
import type { Lane } from "../src/model/request.ts";

const ids = Array.from({ length: 9 }, (_, i) => `11111111-1111-4111-8111-11111111111${i}`);
const user = ids[0]!, other = ids[1]!, work = ids[2]!, share = ids[3]!, run = ids[4]!, agent = ids[5]!;
const item = { id: work, share, title: "Tests", projectName: "", teamTitle: "", state: "running", updatedAt: "" };
const offer = { id: ids[6]!, revision: 3, work, recipient: user, kind: "driver", status: "proposed" };
const instruction = { id: ids[7]!, revision: 2, seq: 1, kind: "guidance", status: "received", body: "Check headers", agent, run };
const flush = () => new Promise(resolve => setImmediate(resolve));
/** Members and the notes to the team are read beside the watch's own reads, on their own cadence. */
const beside = ["teamMembers", "teamNoteList"];
/** The team watch's reads, in order, from its first. */
const watchReads = (calls: [string, unknown][]) =>
  calls.slice(calls.findIndex(([a]) => a === "handoffSnapshot")).map(([a]) => a).filter(a => !beside.includes(a));

function setup(answers: Record<string, (body: Record<string, unknown>) => unknown> = {}) {
  let snapshot = { work, run, driver: other, driverName: "Jun", canTransferDriver: false, handoffs: [offer], transfers: [] as unknown[] };
  let failure = "";
  const calls: [string, Record<string, unknown>][] = [];
  const locations: (Focus | null)[] = [];
  let timer: (() => void) | undefined;
  const ports = {
    accountState: async () => ({ signedIn: true, userId: user, email: null }),
    listProjects: async () => [], engineStatus: async () => ({ state: "ready", message: null }),
    workList: async () => ({}), signOut: async () => {},
    newID: () => ids[8]!, now: Date.now,
    track: async (focus: Focus | null) => { locations.push(focus); },
    watchTimers: { schedule(fn: () => void) { timer = fn; return 1; }, cancel() { timer = undefined; } },
    async sharing(action: string, body: Record<string, unknown>) {
      calls.push([action, body]);
      if (failure) throw { reason: failure };
      if (answers[action]) return answers[action]!(body);
      if (action === "cloudProjectRead") return { project: { share, projectID: ids[8], enabled: true, available: true } };
      if (action === "runSnapshot") return { runs: [{ id: run, work, host: other, agent, hostKind: "mac", state: "running" }] };
      if (action === "teamMembers") return { members: [{ user: other, role: "editor", name: "Jun" }] };
      if (action === "handoffAnswer") snapshot.handoffs = [{ ...offer, status: "accepted" }];
      if (action.startsWith("steer")) return { steering: { work, workRevision: 5, authority: {
        driver: snapshot.driver, driverName: snapshot.driverName, canDecide: snapshot.driver === user, canPropose: true,
      }, instructions: [instruction] } };
      return { handoffs: snapshot };
    },
  } as unknown as Ports;
  const store = createStore(ports);
  return {
    store, calls, locations, snapshot,
    async open(project?: string, state = item.state) {
      await store.load();
      store.openWork({ ...item, project, state });
      await flush();
    },
    async poll(reason = "") { await flush(); failure = reason; timer?.(); await flush(); },
    confirm() {
      snapshot = { ...snapshot, driver: user, driverName: "Ada", handoffs: [], canTransferDriver: true, transfers: [{ from: other, to: user }] };
    },
  };
}

test("only the recipient takes a current offer, waits for host confirmation, then offers back to the previous driver", async () => {
  const f = setup();
  await f.open();
  assert.equal(f.store.answerOffer(offer.id, 2, true), false);
  assert.equal(f.store.offerDriver(other), false);
  await f.store.answerOffer(offer.id, 3, true);
  assert.deepEqual(f.calls.find(([a]) => a === "handoffAnswer")?.[1], { operation: ids[8], handoff: offer.id, expected: 3, accept: true });
  assert.equal(f.store.get().team?.handoffs?.driver, other);
  assert.equal(f.store.get().team?.handoffs?.offer?.waitingForHost, true);
  assert.equal(f.store.answerOffer(offer.id, 3, true), false);
  f.confirm();
  await f.poll();
  assert.equal(f.store.get().team?.handoffs?.previous, other);
  assert.ok(f.calls.some(([a]) => a === "steerAttend"));
  assert.equal(f.store.offerDriver(agent), false);
  await f.store.offerDriver(other);
  assert.deepEqual(f.calls.find(([a]) => a === "handoffPropose")?.[1],
    { handoff: ids[8], work, schema: 1, kind: "driver", recipient: other, note: "" });
  f.store.dispose();
});

test("a suggestion goes through sharing and only a server-authorized reader decides the revision seen", async () => {
  for (const accept of [true, false]) {
    const f = setup();
    await f.open();
    await f.store.suggest(" Check headers ");
    assert.deepEqual(f.calls.find(([a]) => a === "steerPropose")?.[1],
      { work, instruction: ids[8], schema: 1, kind: "guidance", baseRevision: 5, body: "Check headers" });
    assert.equal(await f.store.decideShared(instruction.id, accept, instruction.revision), false);
    f.confirm();
    await f.poll();
    assert.equal(await f.store.decideShared(instruction.id, accept, 1), false);
    assert.equal(await f.store.decideShared(instruction.id, accept, instruction.revision), true);
    assert.deepEqual(f.calls.find(([a]) => a === "steerDecide")?.[1],
      { operation: ids[8], instruction: instruction.id, expected: 2, accept });
    f.store.dispose();
  }
});

test("presence is scoped, hints only reread, polling survives disconnect, revocation and local use drop presence", async () => {
  const f = setup();
  const event = { share, work, people: [{ user: other, tab: "diff" as const, lane: agent }] };
  f.store.presence(event);
  assert.equal(f.store.get().team, null);
  await f.open();
  assert.deepEqual(f.locations, [{ work, share, user, lane: null, tab: "thread" }]);
  f.store.presence({ ...event, work: agent });
  assert.deepEqual(f.store.get().team?.people, []);
  f.store.presence({ ...event, people: [...event.people, ...event.people] });
  const team = f.store.get().team!;
  const lane = { cloud: { agentId: agent } } as Lane;
  assert.equal(laneID(lane), agent);
  assert.equal(laneID({ threadId: agent } as Lane), null);
  assert.equal(laneID({ thread: { cloud: { work } } } as Lane), work);
  assert.deepEqual(viewers(team, lane), [{ ...event.people[0], name: "Jun" }]);
  assert.deepEqual(viewers(team, { cloud: { agentId: run } } as Lane), []);
  const count = f.calls.length;
  f.store.presence({ share, work, hint: true });
  await flush();
  // The open page reads its runs on the same tick (one call more), never a second time for the move check.
  assert.deepEqual(f.calls.slice(count).map(([a]) => a).filter(a => !beside.includes(a)), ["handoffSnapshot", "runSnapshot", "steerSnapshot"]);
  f.store.presence({ ...event, people: [] });
  f.confirm();
  await f.poll();
  assert.equal(f.store.get().team?.handoffs?.driver, user);
  await f.poll("work_not_found");
  assert.equal(f.locations.at(-1), null);
  assert.equal(f.store.get().team?.handoffs, null);
  await f.poll();
  f.store.show({ kind: "thread", id: "local" });
  f.store.presence(event);
  await flush();
  assert.equal(f.store.get().team, null);
  assert.equal(f.locations.at(-1), null);
  f.store.dispose();
});

test("typing is said once, taken back when the person stops, sends, moves on or leaves, and never carries the words", async () => {
  const f = setup();
  await f.open();
  const place = { work, share, user, lane: null, tab: "thread" };
  f.store.typing(agent, true);
  await flush();
  assert.deepEqual(f.locations, [place]);
  f.store.typing(work, true);
  f.store.typing(work, true);
  f.store.typing(work, false);
  f.store.typing(work, false);
  f.store.typing(work, true);
  await flush();
  assert.deepEqual(f.locations, [place, { ...place, typing: true }, place, { ...place, typing: true }]);
  // The box of another lane beside the followed one.
  f.store.typing(work, true, agent);
  await flush();
  assert.deepEqual(f.locations.at(-1), { ...place, lane: agent, typing: true });
  // Nothing written for a while: the timer takes it back.
  await f.poll();
  assert.deepEqual(f.locations.at(-1), place);
  f.store.typing(work, true);
  f.store.show({ kind: "thread", id: "local" });
  await flush();
  assert.equal(f.locations.at(-1), null);
  f.store.dispose();
});

test("the typing line names others, not this person, and counts more than two", () => {
  const look = (id: string, typing?: boolean) => ({ user: id, lane: null, tab: null, ...(typing && { typing }) });
  const team = (...people: ReturnType<typeof look>[]) => ({ user, people,
    members: [{ user: other, name: "Jun" }, { user: agent, name: "Mira" }], handoffs: null }) as unknown as TeamState;
  assert.equal(typingLine(team(look(user, true), look(other))), null);
  assert.equal(typingLine(team(look(user, true), look(other, true))), "Jun is typing…");
  // Two windows of one person, one of them quiet.
  assert.equal(typingLine(team(look(other, true), look(other))), "Jun is typing…");
  assert.equal(typingLine(team(look(other, true), look(agent, true))), "Jun and Mira are typing…");
  assert.equal(typingLine(team(look(other, true), look(agent, true), look(run, true))), "3 people are typing…");
  // In a lane: not someone who writes to another one.
  const lane = { cloud: { agentId: agent } } as Lane;
  assert.equal(typingLine(team({ ...look(other, true), lane: run as never }), lane), null);
  assert.equal(typingLine(team({ ...look(other, true), lane: agent as never }), lane), "Jun is typing…");
  assert.equal(typingLine(team(look(other, true)), lane), "Jun is typing…");
});

test("reject malformed or unrelated server data and scope suggestions to the right lane", () => {
  assert.deepEqual(members({ members: [null, { user: "bad", role: "owner", name: "Name" }] }), []);
  assert.throws(() => handoffs({ handoffs: { work: other, handoffs: [] } }, work));
  const answer = { steering: { work, authority: { driver: other, driverName: "Jun" }, workRevision: 1,
    instructions: [instruction, { ...instruction, agent: "bad" }, { ...instruction, run: other }] } };
  const parsed = steering(answer, work, { agent, run } as Parameters<typeof steering>[2]);
  assert.equal(parsed.instructions.length, 1);
  assert.equal(parsed.driverName, "Jun");
  assert.equal(parsed.canDecide, false);
  assert.throws(() => steering(answer, other));
});

test("move suggestions target only a teammate’s running Mac for this work", () => {
  const run = { id: other, work, host: other, hostName: "Jun", agent, hostKind: "mac", state: "running" };
  assert.deepEqual(moveTargets({ runs: [run, { ...run, state: "stopped" }, { ...run, host: user },
    { ...run, work: other }, { ...run, source: "terminal" }, { ...run, hostKind: "cloud" }] }, work, user),
    [{ run: other, agent, host: "Jun" }]);
});

test("only a teammate without decision rights can ask a Mac to move a specific lane", async () => {
  const f = setup();
  await f.open(ids[8]);
  assert.equal(await f.store.askMove(other), false);
  await f.store.askMove(run);
  assert.deepEqual(f.calls.find(([a]) => a === "steerPropose")?.[1], {
    work, instruction: ids[8], schema: 1, kind: "guidance", baseRevision: 5, agent, body: "Move to cloud",
  });
  f.confirm();
  await f.poll();
  assert.equal(await f.store.askMove(run), false);
  f.store.dispose();
});

test("the open page reads its runs on the watch's tick, one read at a time, and stops when it closes", async () => {
  let release: (() => void) | undefined;
  const f = setup({ runSnapshot: () => release ? new Promise(resolve => { const done = release!; release = () => { done(); resolve({ runs: [] }); }; })
    : { runs: [{ id: run, work, host: other, hostName: "Jun", hostKind: "mac", backend: "codex", state: "running" }] } });
  await f.open();
  assert.deepEqual(watchReads(f.calls), ["handoffSnapshot", "runSnapshot", "steerSnapshot"]);
  assert.deepEqual(f.store.get().team?.runs?.map(r => [r.id, r.agent, r.status.word]), [[run, "codex", "Running"]]);
  // A run that hangs holds the watch: a hint while it's out asks nothing more.
  release = () => undefined;
  await f.poll();
  const out = f.calls.length;
  f.store.presence({ share, work, hint: true });
  await flush();
  assert.equal(f.calls.length, out);
  release();
  await flush();
  await flush();
  assert.deepEqual(f.store.get().team?.runs, []);
  // A failed read keeps the last rows and says so.
  release = undefined;
  await f.poll();
  assert.equal(f.store.get().team?.runs?.length, 1);
  f.calls.length = 0;
  await f.poll("offline");
  assert.equal(f.store.get().team?.runs?.length, 1);
  assert.equal(f.store.get().team?.unavailable, true);
  // Leaving the page ends its reads.
  f.store.show({ kind: "work" });
  f.calls.length = 0;
  await f.poll();
  assert.deepEqual(f.calls, []);
  f.store.dispose();
});

test("a watch without a page (a request opened on this computer) never reads the page's runs", async () => {
  const calls: string[] = [];
  const watch = watchTeam({
    focus: { user, share, work, lane: null, tab: "thread" }, track: () => undefined, update: () => undefined, refreshRuns: () => undefined,
    readGuidance: () => true, newID: () => ids[8]!, now: Date.now, visibilityTarget: null,
    schedule: () => 1 as unknown as ReturnType<typeof setTimeout>, cancel: () => undefined,
    call: async (action: string) => {
      calls.push(action);
      return action === "handoffSnapshot" ? { handoffs: { work, run, driver: other, handoffs: [], transfers: [] } }
        : action === "steerSnapshot" ? { steering: { work, workRevision: 1, authority: {}, instructions: [] } } : { members: [] };
    },
  });
  await flush();
  await flush();
  assert.deepEqual(calls.filter(a => !beside.includes(a)), ["handoffSnapshot", "steerSnapshot"]);
  watch.dispose();
});

test("a request that needs input reads its question; answering it goes through the server's own check", async () => {
  const q = ids[6]!;
  let open = true;
  const f = setup({
    runQuestionsRead: () => ({ questions: { authority: { canDecide: false }, questions: open ? [
      { id: q, run, work, kind: "permission", status: "open", canAnswer: true, answers: ["allow_once", "deny"], card: { summary: "Run `npm test`?" } },
    ] : [] } }),
    runQuestionAnswer: (body) => { open = false; return { question: { id: body.question, run, status: "answered" } }; },
  });
  await f.open(undefined, "needs_input");
  assert.deepEqual(watchReads(f.calls), ["handoffSnapshot", "runSnapshot", "runQuestionsRead", "steerSnapshot"]);
  assert.deepEqual(f.store.get().team?.questions?.map(x => [x.id, x.answers]), [[q, ["allow_once", "deny"]]]);
  assert.equal(f.store.answerTeamQuestion(q, "allow_always"), false, "only an answer the server offered");
  assert.equal(await f.store.answerTeamQuestion(q, "allow_once"), true);
  assert.deepEqual(f.calls.find(([a]) => a === "runQuestionAnswer")?.[1], { question: q, answer: "allow_once" });
  assert.deepEqual(f.store.get().team?.questions, []);
  assert.equal(f.store.get().team?.answered, true, "the list still says it waits: the page says the answer went through");
  open = true;
  await f.poll();
  assert.equal(f.store.get().team?.answered, false, "a new question takes the card back");
  f.store.dispose();
});

test("a request that doesn't need input never reads questions", async () => {
  const f = setup();
  await f.open();
  await f.poll();
  assert.ok(!f.calls.some(([a]) => a === "runQuestionsRead"));
  f.store.dispose();
});

test("a published request reads its pull request once when the page opens", async () => {
  const f = setup({ reviewRead: () => ({ review: { work, delivery: { prNumber: 57, prURL: "https://github.com/acme/web/pull/57" } } }) });
  await f.open(undefined, "delivered");
  await flush();
  await f.poll();
  await f.poll();
  assert.equal(f.calls.filter(([a]) => a === "reviewRead").length, 1);
  assert.deepEqual(f.store.get().team?.pullRequest, { number: 57, url: "https://github.com/acme/web/pull/57" });
  f.store.dispose();
  const running = setup();
  await running.open();
  await running.poll();
  assert.ok(!running.calls.some(([a]) => a === "reviewRead"));
  running.store.dispose();
});

test("a pull request that isn't there yet is asked for again, a few ticks at most", async () => {
  let reads = 0;
  const f = setup({ reviewRead: () => {
    reads += 1;
    if (reads === 1) throw { reason: "network" };
    return reads < 3 ? { review: { work, delivery: null } } : { review: { work, delivery: { prNumber: 57, prURL: "https://github.com/acme/web/pull/57" } } };
  } });
  await f.open(undefined, "delivered");
  await flush();
  assert.equal(f.store.get().team?.pullRequest ?? null, null);
  await f.poll();
  await f.poll();
  assert.deepEqual(f.store.get().team?.pullRequest, { number: 57, url: "https://github.com/acme/web/pull/57" });
  await f.poll();
  assert.equal(reads, 3, "found: not asked again");
  f.store.dispose();
  const never = setup({ reviewRead: () => ({ review: { work, delivery: null } }) });
  await never.open(undefined, "delivered");
  for (let i = 0; i < 8; i++) await never.poll();
  assert.equal(never.calls.filter(([a]) => a === "reviewRead").length, 5, "a request with no pull request stops asking");
  never.store.dispose();
});

test("a refused read of its pull request shows nothing", async () => {
  const f = setup({ reviewRead: () => { throw { reason: "team_role_not_allowed" }; } });
  await f.open(undefined, "delivered");
  await flush();
  assert.equal(f.store.get().team?.pullRequest ?? null, null);
  assert.ok(f.store.get().team?.handoffs, "the rest of the page still reads");
  f.store.dispose();
});

test("the next step goes to a teammate who may take it, in one line, and never while one waits", async () => {
  const f = setup({
    teamMembers: () => ({ members: [{ user: other, role: "editor", name: "Jun" }, { user: run, role: "viewer", name: "Vi" }] }),
    handoffPropose: (body) => {
      // The server keeps it: the watch's next read answers it too.
      f.snapshot.handoffs = [{ id: body.handoff, work, kind: "next_action", recipient: body.recipient, recipientName: "Jun",
        nextAction: body.nextAction, status: "proposed", revision: 1 } as unknown as typeof offer];
      return { handoffs: f.snapshot };
    },
  });
  await f.open();
  await flush();
  assert.equal(f.store.get().team?.handoffs?.nextStep, null);
  assert.equal(await f.store.handOver(run, "Review it"), false, "a viewer can't take a next step");
  assert.equal(await f.store.handOver(user, "Review it"), false, "never to oneself");
  assert.equal(await f.store.handOver(other, "   "), false, "a next step has words");
  assert.equal(await f.store.handOver(other, " Review\nthe chart "), true);
  assert.deepEqual(f.calls.find(([a]) => a === "handoffPropose")?.[1],
    { handoff: ids[8], work, schema: 1, kind: "next_action", recipient: other, nextAction: "Review the chart", note: "" });
  assert.equal(f.store.get().team?.handoffs?.nextStep?.recipientName, "Jun");
  assert.equal(await f.store.handOver(other, "Again"), false, "one waits already");
  f.store.dispose();
});

test("a read that never answers ends in a plain failure instead of reading forever", async () => {
  let seen: TeamState | undefined;
  const hang = new Set(["handoffSnapshot"]);
  const watch = watchTeam({
    focus: { user, share, work, lane: null, tab: "thread" }, track: () => undefined, update: (s) => { seen = s; }, refreshRuns: () => undefined,
    readGuidance: () => true, newID: () => ids[8]!, now: Date.now, visibilityTarget: null, readDeadlineMs: 5,
    page: { asks: () => false, published: () => false },
    schedule: () => 1 as unknown as ReturnType<typeof setTimeout>, cancel: () => undefined,
    call: async (action: string) => {
      if (hang.has(action)) return new Promise(() => undefined);
      return action === "handoffSnapshot" ? { handoffs: { work, run, driver: other, handoffs: [], transfers: [] } }
        : action === "steerSnapshot" ? { steering: { work, workRevision: 1, authority: {}, instructions: [] } } : { members: [] };
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(seen?.unavailable, true);
  assert.equal(seen?.problem, "Your team didn’t answer in time.");
  watch.dispose();
});

test("only the page's runs failing keeps the guidance and says why the runs can't be read", async () => {
  let seen: TeamState | undefined;
  const watch = watchTeam({
    focus: { user, share, work, lane: null, tab: "thread" }, track: () => undefined, update: (s) => { seen = s; }, refreshRuns: () => undefined,
    readGuidance: () => true, newID: () => ids[8]!, now: Date.now, visibilityTarget: null,
    page: { asks: () => false, published: () => false },
    schedule: () => 1 as unknown as ReturnType<typeof setTimeout>, cancel: () => undefined,
    call: async (action: string) => {
      if (action === "runSnapshot") throw { reason: "offline" };
      return action === "handoffSnapshot" ? { handoffs: { work, run, driver: other, handoffs: [], transfers: [] } }
        : action === "steerSnapshot" ? { steering: { work, workRevision: 1, authority: {}, instructions: [] } } : { members: [] };
    },
  });
  await flush();
  await flush();
  assert.equal(seen?.runsFailed, true);
  assert.equal(seen?.problem, "Can’t reach your team. Check your connection.");
  assert.ok(seen?.steering);
  watch.dispose();
});

test("a request opened in a hidden webview gets an initial read even without a visibility event", async () => {
  let seen: TeamState | undefined;
  const watch = watchTeam({
    focus: { user, share, work, lane: null, tab: "thread" }, track: () => undefined, update: s => { seen = s; }, refreshRuns: () => undefined,
    readGuidance: () => true, newID: () => ids[8]!, now: Date.now,
    visibilityTarget: Object.assign(new EventTarget(), { visibilityState: "hidden" as const }),
    page: { asks: () => false, published: () => false },
    call: async action => action === "handoffSnapshot" ? { handoffs: { work, run, driver: other, handoffs: [], transfers: [] } }
      : action === "steerSnapshot" ? { steering: { work, workRevision: 1, authority: {}, instructions: [] } } : { runs: [] },
  });
  await flush();
  assert.deepEqual(seen?.runs, []);
  assert.ok(seen?.steering);
  watch.dispose();
});

test("handoff, runs, questions and guidance share one deadline for the whole page", async () => {
  let seen: TeamState | undefined;
  const watch = watchTeam({
    focus: { user, share, work, lane: null, tab: "thread" }, track: () => undefined, update: s => { seen = s; }, refreshRuns: () => undefined,
    readGuidance: () => true, newID: () => ids[8]!, now: Date.now, visibilityTarget: null, readDeadlineMs: 30,
    page: { asks: () => true, published: () => false },
    call: async action => action === "handoffSnapshot" ? { handoffs: { work, run, driver: other, handoffs: [], transfers: [] } }
      : new Promise(() => undefined),
  });
  await new Promise(resolve => setTimeout(resolve, 50));
  watch.dispose();
  assert.equal(seen?.runsFailed, true);
  assert.equal(seen?.unavailable, true);
  assert.equal(seen?.problem, "Your team didn’t answer in time.");
});

test("a request page's runs say their model and Vix from the project's rows, read again only when a run changes", async () => {
  let seen: TeamState | undefined, state = "running", ended: string | null = null, settled: number | null = null, clock = Date.now();
  const project = ids[7]!;
  let tick: () => void = () => undefined;
  const reads: Record<string, unknown>[] = [];
  const watch = watchTeam({
    focus: { user, share, work, lane: null, tab: "thread" }, track: () => undefined, update: (s) => { seen = s; }, refreshRuns: () => undefined,
    readGuidance: () => false, newID: () => ids[8]!, now: () => clock, visibilityTarget: null, moveProject: project,
    page: { asks: () => false, published: () => false },
    schedule: ((run: () => void) => { tick = run; return 1; }) as unknown as typeof setTimeout, cancel: () => undefined,
    call: async (action: string, body: Record<string, unknown>) => {
      if (action === "workProjectRead") {
        reads.push(body);
        if (reads.length === 1) throw { reason: "offline" };
        return { runs: [{ id: run, work, model: "claude-sonnet-5-5", vixMilli: settled }, { id: other, work: other, model: "x", vixMilli: 9 }] };
      }
      if (action === "runSnapshot") return { runs: [{ id: run, work, hostKind: "cloud", backend: "claude-code", state, startedAt: "2026-12-22T09:00:00Z", endedAt: ended }] };
      return action === "handoffSnapshot" ? { handoffs: { work, run, driver: other, handoffs: [], transfers: [] } } : { members: [] };
    },
  });
  const poll = async (later: number) => { clock += later; tick(); await flush(); await flush(); await flush(); };
  await poll(0);
  assert.deepEqual(reads, [{ share, project }], "a failed read isn't tried at every poll");
  assert.deepEqual([seen?.runsFailed, seen?.runs?.[0]?.model, seen?.runs?.[0]?.costMilli], [false, "", null], "and the rows are there without it");
  await poll(31_000);
  await poll(5_000);
  assert.equal(reads.length, 2);
  assert.deepEqual([seen?.runs?.[0]?.model, seen?.runs?.[0]?.costMilli], ["claude-sonnet-5-5", null], "it runs: no Vix yet");
  state = "finished"; ended = new Date(clock).toISOString();
  await poll(5_000);
  settled = 82_600;
  await poll(5_000);
  assert.equal(reads.length, 3, "it ended a moment ago: asked again in half a minute, not at once");
  await poll(30_000);
  await poll(60_000);
  assert.equal(reads.length, 4);
  assert.equal(seen?.runs?.[0]?.costMilli, 82_600);
  watch.dispose();
});
