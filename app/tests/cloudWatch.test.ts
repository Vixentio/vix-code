import assert from "node:assert/strict";
import { test } from "node:test";

import { newThread, type Thread } from "../src/model/thread.ts";
import { cloudThread, runStateWord, watchCloud, type VisibilityTarget } from "../src/model/cloudWatch.ts";
import { createStore, type Ports } from "../src/store.ts";
import { laneFacts, requestTree } from "../src/ui/selectors.ts";
import { laneSummary } from "../src/ui/grid/summary.ts";

const SHARE = "11111111-1111-4111-8111-111111111111";
const PROJECT = "22222222-2222-4222-8222-222222222222";
const WORK = "33333333-3333-4333-8333-333333333333";
const RUN = "55555555-5555-4555-8555-555555555555";
const QUESTION = "66666666-6666-4666-8666-666666666666";
const INST_1 = "77777777-7777-4777-8777-777777777777";
const INST_2 = "88888888-8888-4888-8888-888888888888";
const AGENT_A = "99999999-9999-4999-8999-999999999999";

function fakeTimers() {
  let nextHandle = 1;
  const scheduled = new Map<number, { fn: () => void; ms: number }>();
  return {
    scheduled,
    schedule(fn: () => void, ms: number) {
      const id = nextHandle++;
      scheduled.set(id, { fn, ms });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    cancel(handle: ReturnType<typeof setTimeout> | undefined) {
      if (handle !== undefined) scheduled.delete(handle as unknown as number);
    },
    pendingDelays() {
      return [...scheduled.values()].map((item) => item.ms);
    },
    fireNext() {
      const first = scheduled.entries().next();
      if (first.done) return false;
      const [id, item] = first.value;
      scheduled.delete(id);
      item.fn();
      return true;
    },
  };
}

function fakeVisibility(initial: "visible" | "hidden" = "visible"): VisibilityTarget & { set(state: "visible" | "hidden"): void; listeners: number } {
  let state = initial;
  const set = new Set<() => void>();
  return {
    get visibilityState() { return state; },
    get listeners() { return set.size; },
    addEventListener(_type, listener) { set.add(listener); },
    removeEventListener(_type, listener) { set.delete(listener); },
    set(next) {
      state = next;
      for (const listener of [...set]) listener();
    },
  };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function makePorts(sharing: Ports["sharing"], timers = fakeTimers(), vis = fakeVisibility()): Ports {
  let seq = 1;
  let clock = 10_000;
  return {
    accountState: async () => ({ signedIn: true, userId: "u1", email: "ada@example.test" }),
    signOut: async () => {},
    engineStatus: async () => ({ state: "ready", message: null }),
    listProjects: async () => [{ id: "p-local", name: "acme-web", root: "/work/acme-web" }],
    workList: async () => ({ work: [] }),
    sharing,
    watchTimers: { visibilityTarget: vis, schedule: timers.schedule, cancel: timers.cancel },
    planRequest: async () => { throw new Error("not used"); },
    start: async () => ({}),
    answer: async () => ({}),
    approvePlan: async () => ({}),
    steer: async () => ({}),
    stop: async () => ({}),
    newID: () => `aaaaaaaa-aaaa-4aaa-8aaa-${String(seq++).padStart(12, "0")}`,
    now: () => (clock += 100),
  };
}

test("cloudThread folds runSnapshot into Thread and projects Cloud host and Vix cost into Split and Grid", () => {
  const base = newThread(WORK, PROJECT, "acme-web", "Fix retries", 1000);
  const seeded = cloudThread(base, {
    id: RUN,
    work: WORK,
    hostKind: "cloud",
    runner: null,
    backend: "claude-code",
    permissionMode: "auto",
    state: "running",
    step: "editing",
    revision: 2,
    model: "claude-sonnet-5-5",
    capMilli: 200_000,
    costMilli: 38_400,
    counts: { filesChanged: 2 },
  }, 2000);

  assert.equal(seeded.cloud?.run, RUN);
  assert.equal(seeded.cloud?.ended, false);
  assert.equal(seeded.task?.status, "applying");
  assert.equal(seeded.task?.files, 2);
  assert.equal(seeded.task?.model, "claude-sonnet-5-5");

  const facts = laneFacts(seeded);
  assert.equal(facts.host, "Cloud");
  assert.equal(facts.agent, "Claude Code");
  assert.equal(facts.cost, "38.4 of 200 Vix");
  assert.equal(facts.hasDiff, false);

  const summary = laneSummary(seeded, null, { now: 5000 });
  assert.deepEqual(summary.host, { name: "Cloud", kind: "cloud" });
  assert.equal(summary.cost, "38.4 of 200 Vix");
  assert.equal(summary.model, "Sonnet 5.5");
  assert.equal(summary.files, 2);

  // Older revision never rolls state back
  const stale = cloudThread(seeded, {
    id: RUN, work: WORK, hostKind: "cloud", state: "starting", revision: 1,
  }, 3000);
  assert.equal(stale, seeded);

  // waiting_permission sets attention so status is Needs you immediately
  const waiting = cloudThread(seeded, {
    id: RUN, work: WORK, hostKind: "cloud", state: "waiting_permission", revision: 3,
  }, 3000);
  assert.equal(laneFacts(waiting).status.word, "Needs you");

  // Non-cloud or runner run is rejected
  assert.throws(() => cloudThread(base, { id: RUN, work: WORK, hostKind: "mac", state: "running", revision: 1 }), { reason: "invalid_answer" });
  assert.throws(() => cloudThread(base, { id: RUN, work: WORK, hostKind: "cloud", runner: { id: "r1", name: "ci" }, state: "running", revision: 1 }), { reason: "invalid_answer" });
});

test("watchCloud folds runEvents, trace, questions and steering, backs off when idle, and stops on end or window hide", async () => {
  const timers = fakeTimers();
  const vis = fakeVisibility("visible");
  let clock = 1000;
  let runState: Record<string, unknown> = {
    id: RUN,
    work: WORK,
    hostKind: "cloud",
    runner: null,
    backend: "claude-code",
    permissionMode: "auto",
    state: "running",
    step: "editing",
    revision: 2,
    capMilli: 200_000,
    costMilli: 15_000,
    counts: { filesChanged: 1 },
  };
  let thread: Thread = cloudThread(newThread(WORK, PROJECT, "acme-web", "Fix retries", 1000), runState, 1000);
  const sent: [string, Record<string, unknown>][] = [];
  let eventsList: Record<string, unknown>[] = [
    { seq: 1, type: "step", payload: { summary: "Updated webhook backoff." } },
    { seq: 2, type: "progress", payload: { counts: { filesChanged: 2 } } },
  ];
  let traceEntries: Record<string, unknown>[] = [
    { seq: 0, name: "Read", path: "src/webhooks.ts", status: "ok" },
    { seq: 1, name: "Read", path: "../secret.env", status: "ok" },
    { seq: 2, name: "Run", path: "", status: "denied" },
  ];
  let openQ: Record<string, unknown>[] = [{
    id: QUESTION,
    run: RUN,
    kind: "permission",
    status: "open",
    canAnswer: true,
    answers: ["allow_once", "allow_always", "deny"],
    card: { summary: "Allow `pnpm test`?", reason: "Runs test suite.", alwaysAllow: true },
  }];
  let instructions: Record<string, unknown>[] = [{
    id: INST_1,
    seq: 1,
    revision: 1,
    kind: "guidance",
    status: "received",
    body: "Keep old headers.",
    authorName: "Maya",
    agent: null,
    run: RUN,
  }];

  const errors: unknown[] = [];
  const watcher = watchCloud({
    call: async (action, body) => {
      sent.push([action, body]);
      switch (action) {
        case "runSnapshot":
          return { runs: [{ ...runState }], protocol: { current: 1, minimum: 1 } };
        case "runEvents": {
          const after = Number(body.after ?? 0);
          const traceFrom = Number(body.trace ?? 0);
          return {
            events: eventsList.filter((e) => Number(e.seq) > after),
            trace: {
              entries: traceEntries.slice(traceFrom),
              count: traceEntries.length,
              paths: true,
              usage: { invocations: [{ phase: "execute", model: "claude-sonnet-5-5" }] },
            },
            protocol: { current: 1, minimum: 1 },
          };
        }
        case "runQuestionsRead":
          return { questions: { questions: openQ, authority: { canDecide: true } }, protocol: { current: 1, minimum: 1 } };
        case "steerSnapshot":
          return {
            steering: {
              work: WORK,
              workRevision: 2,
              authority: { canPropose: true, canDecide: true },
              instructions,
            },
            protocol: { current: 1, minimum: 1 },
          };
        case "runQuestionAnswer":
          openQ = [];
          return { question: { id: body.question, run: RUN, status: "answered" }, protocol: { current: 1, minimum: 1 } };
        case "steerPropose":
          instructions = [...instructions, {
            id: body.instruction,
            seq: 2,
            revision: 1,
            kind: "guidance",
            status: "received",
            body: body.body,
            authorName: "You",
            agent: null,
            run: RUN,
          }];
          return {
            steering: { work: WORK, workRevision: 2, authority: { canPropose: true, canDecide: true }, instructions },
            protocol: { current: 1, minimum: 1 },
          };
        case "steerDecide":
          instructions = instructions.map((item) => item.id === body.instruction ? { ...item, status: body.accept ? "accepted" : "declined", revision: 2 } : item);
          return {
            steering: { work: WORK, workRevision: 2, authority: { canPropose: true, canDecide: true }, instructions },
            protocol: { current: 1, minimum: 1 },
          };
        case "cloudRunStop":
          runState = { ...runState, state: "stopped", result: "stopped", revision: 3 };
          return { run: { ...runState }, protocol: { current: 1, minimum: 1 } };
        default:
          throw new Error(`unexpected ${action}`);
      }
    },
    get: () => thread,
    update: (change) => { thread = change(thread); },
    onError: (e) => errors.push(e),
    now: () => clock,
    newID: () => INST_2,
    visibilityTarget: vis,
    schedule: timers.schedule,
    cancel: timers.cancel,
  });

  await flush();
  assert.equal(errors.length, 0);
  // Events + redacted trace + path traversal stripped + usage model + question + steering folded
  assert.equal(thread.task?.model, "claude-sonnet-5-5");
  assert.equal(thread.task?.files, 2);
  assert.ok(thread.items.some((i) => i.kind === "agent" && i.text === "Updated webhook backoff."));
  assert.ok(thread.items.some((i) => i.kind === "tool" && i.summary === "Read src/webhooks.ts" && i.succeeded === true));
  // Unsafe ../ path dropped to tool name only
  assert.ok(thread.items.some((i) => i.kind === "tool" && i.summary === "Read" && i.succeeded === true));
  assert.ok(thread.items.some((i) => i.kind === "tool" && i.summary === "Run" && i.allowed === false));
  assert.equal(thread.cloud?.questions.length, 1);
  assert.equal(thread.cloud?.steering?.instructions.length, 1);
  // First active poll schedules at 5s
  assert.deepEqual(timers.pendingDelays(), [5_000]);

  // Second poll with no changes backs off to 10s
  clock += 5_000;
  timers.fireNext();
  await flush();
  assert.deepEqual(timers.pendingDelays(), [10_000]);

  // Third poll with no changes backs off to 20s (capped by nextSnapshot)
  clock += 10_000;
  timers.fireNext();
  await flush();
  assert.deepEqual(timers.pendingDelays(), [5_000]); // snapshot due in 5s

  // Hiding the window cancels polling and stops further timers
  vis.set("hidden");
  assert.deepEqual(timers.pendingDelays(), []);

  // Showing the window again refreshes immediately
  const beforeShow = sent.length;
  vis.set("visible");
  await flush();
  assert.ok(sent.length > beforeShow);
  assert.equal(timers.pendingDelays().length, 1);

  // Answer question, propose steering, decide steering
  await watcher.answer(QUESTION, "allow_once");
  assert.equal(thread.cloud?.questions.length, 0);
  assert.ok(sent.some(([action, body]) => action === "runQuestionAnswer" && body.question === QUESTION && body.answer === "allow_once"));

  await watcher.propose("Also add unit tests.");
  assert.ok(sent.some(([action, body]) => action === "steerPropose" && body.instruction === INST_2 && body.body === "Also add unit tests."));
  assert.equal(thread.cloud?.steering?.instructions.length, 2);

  await watcher.decide(INST_1, true);
  assert.ok(sent.some(([action, body]) => action === "steerDecide" && body.instruction === INST_1 && body.accept === true && body.expected === 1));
  assert.equal(thread.cloud?.steering?.instructions[0]?.status, "accepted");

  // Stopping ends the lane and disposes polling completely (no timers, no visibility listener)
  await watcher.stop();
  assert.equal(thread.cloud?.ended, true);
  assert.equal(thread.task?.status, "stopped");
  assert.deepEqual(timers.pendingDelays(), []);
  assert.equal(vis.listeners, 0);
});

test("watchCloud stops polling when an ended runSnapshot arrives and backs off on errors", async () => {
  const timers = fakeTimers();
  const vis = fakeVisibility("visible");
  let clock = 1000;
  let failReads = true;
  let ended = false;
  let thread: Thread = cloudThread(newThread(WORK, PROJECT, "acme-web", "Check", 1000), {
    id: RUN, work: WORK, hostKind: "cloud", state: "running", revision: 1,
  }, 1000);
  const errors: unknown[] = [];

  watchCloud({
    call: async (action) => {
      if (failReads) throw { reason: "offline" };
      if (action === "runSnapshot") {
        return {
          runs: [{
            id: RUN, work: WORK, hostKind: "cloud",
            state: ended ? "finished" : "running",
            result: ended ? "ready_for_review" : null,
            revision: ended ? 2 : 1,
            costMilli: ended ? 42_000 : 10_000,
            capMilli: 200_000,
          }],
        };
      }
      if (action === "runEvents") return { events: [], trace: { entries: [], count: 0, paths: false } };
      if (action === "runQuestionsRead") return { questions: { questions: [], authority: { canDecide: false } } };
      return { steering: { work: WORK, workRevision: 1, authority: { canPropose: false, canDecide: false }, instructions: [] } };
    },
    get: () => thread,
    update: (change) => { thread = change(thread); },
    onError: (e) => errors.push(e),
    now: () => clock,
    newID: () => INST_1,
    visibilityTarget: vis,
    schedule: timers.schedule,
    cancel: timers.cancel,
  });

  await flush();
  assert.equal(errors.length, 1);
  // First failure backs off to 10s (5000 * 2^1)
  assert.deepEqual(timers.pendingDelays(), [10_000]);

  clock += 10_000;
  failReads = false;
  ended = true;
  timers.fireNext();
  await flush();

  assert.equal(thread.cloud?.ended, true);
  assert.equal(thread.task?.status, "needsReview");
  assert.equal(thread.cloud?.costMilli, 42_000);
  // Stopped polling once lane ended
  assert.deepEqual(timers.pendingDelays(), []);
  assert.equal(vis.listeners, 0);
});

test("store wires teamProjects, startCloud, refusal retry idempotency, queueCloudPlan, steer, stop and signOut cleanup", async () => {
  const timers = fakeTimers();
  const vis = fakeVisibility("visible");
  let failStartOnce = true;
  const actions: [string, Record<string, unknown>][] = [];

  const sharing: Ports["sharing"] = async (action, body) => {
    actions.push([action, body]);
    switch (action) {
      case "teamProjects":
        return { projects: [{ share: SHARE, project: PROJECT, name: "acme-web", teamTitle: "Acme", role: "editor" }] };
      case "cloudProjectRead":
        return {
          project: {
            id: PROJECT, share: SHARE, projectID: PROJECT, name: "acme-web",
            enabled: true, available: true, setupRequired: false, region: "iad1", modelAccess: "credits",
          },
        };
      case "workCreate":
        return { work: { id: body.work, share: body.share, project: body.project, state: body.state, schema: 1, revision: 1 } };
      case "cloudRunStart":
        if (failStartOnce) {
          failStartOnce = false;
          throw { reason: "credit_insufficient", message: "raw server detail" };
        }
        return {
          run: {
            id: RUN, work: body.work, hostKind: "cloud", state: "running", step: "editing",
            revision: 1, backend: "claude-code", permissionMode: "auto", model: "claude-sonnet-5-5",
            capMilli: 200_000, costMilli: 12_500,
          },
        };
      case "cloudAgentsQueue":
        return { queue: { agents: [AGENT_A], capMilli: 200_000, planCapMilli: 200_000 }, started: [AGENT_A] };
      case "runSnapshot":
        return {
          runs: [{
            id: RUN, work: body.work, hostKind: "cloud", state: "running", step: "editing",
            revision: 2, backend: "claude-code", permissionMode: "auto", model: "claude-sonnet-5-5",
            capMilli: 200_000, costMilli: 25_000,
          }],
        };
      case "runEvents":
        return { events: [{ seq: 1, type: "step", payload: { summary: "Working in cloud." } }], trace: { entries: [], count: 0, paths: false } };
      case "runQuestionsRead":
        return { questions: { questions: [], authority: { canDecide: true } } };
      case "steerSnapshot":
        return { steering: { work: body.work, workRevision: 2, authority: { canPropose: true, canDecide: true }, instructions: [] } };
      case "steerPropose":
        return {
          steering: {
            work: body.work, workRevision: 2, authority: { canPropose: true, canDecide: true },
            instructions: [{ id: body.instruction, seq: 1, revision: 1, kind: "guidance", status: "received", body: body.body, authorName: "You", agent: null, run: RUN }],
          },
        };
      case "cloudRunStop":
        return { run: { id: RUN, work: actions.find(([a]) => a === "workCreate")?.[1].work, hostKind: "cloud", state: "stopped", result: "stopped", revision: 3 } };
      default:
        throw new Error(`unexpected ${action}`);
    }
  };

  const store = createStore(makePorts(sharing, timers, vis));
  await store.load();
  await flush();
  assert.equal(store.get().teamProjects.length, 1);

  // Even a fresh object with matching share + project passes cloudAccess
  const access = await store.cloudAccess({ share: SHARE, project: PROJECT, name: "acme-web", teamTitle: "Acme", role: "editor" });
  assert.equal(access.blocked, null);

  // First start fails with credit_insufficient after workCreate succeeded
  const link = store.get().teamProjects[0]!;
  const refusal = await store.startCloud(link, "Add retry jitter", { model: "claude-sonnet-5-5", cap: "200", plan: false });
  assert.match(refusal ?? "", /Team request saved\. Not enough Vix/);
  assert.doesNotMatch(refusal ?? "", /raw server detail/);
  assert.equal(store.get().order.length, 0);

  // Retry reuses the saved work id without calling workCreate a second time
  const ok = await store.startCloud(link, "Add retry jitter", { model: "claude-sonnet-5-5", cap: "200", plan: false });
  assert.equal(ok, null);
  assert.equal(actions.filter(([a]) => a === "workCreate").length, 1);
  const startCalls = actions.filter(([a]) => a === "cloudRunStart");
  assert.equal(startCalls.length, 2);
  assert.equal(startCalls[0]![1].work, startCalls[1]![1].work);
  assert.equal(startCalls[0]![1].operation, startCalls[1]![1].operation);

  await flush();
  const workId = store.get().order[0]!;
  const thread = store.get().threads[workId]!;
  assert.equal(laneFacts(thread).host, "Cloud");
  assert.equal(laneFacts(thread).cost, "25 of 200 Vix");
  assert.equal(requestTree(store.get()).cloudFolders.length, 1);

  // Steering works via steerPropose
  const steered = await store.steer(workId, "Keep legacy headers");
  assert.equal(steered, true);
  assert.equal(store.get().threads[workId]?.cloud?.steering?.instructions.length, 1);

  // Plan queueing works via cloudAgentsQueue
  const queued = await store.queueCloudPlan(workId, [AGENT_A], { cap: "200", model: "" });
  assert.equal(queued.error, null);
  assert.deepEqual(queued.queue?.started, [AGENT_A]);

  // Sign out disposes active watchers and removes cloud requests
  await store.signOut();
  assert.equal(store.get().order.length, 0);
  assert.deepEqual(timers.pendingDelays(), []);
  assert.equal(vis.listeners, 0);
});

test("a run's row reads its state in the lane's words, never its summaries", () => {
  assert.deepEqual(runStateWord({ state: "running", step: "editing", stepSummary: "Editing src/a.ts" }), { word: "Making changes", tone: "running" });
  assert.deepEqual(runStateWord({ state: "waiting_permission" }), { word: "Needs you", tone: "needs-you" });
  assert.deepEqual(runStateWord({ state: "stopping" }), { word: "Stopping", tone: "waiting" });
  assert.deepEqual(runStateWord({ state: "finished", result: "ready_for_review" }), { word: "Needs review", tone: "review" });
  assert.deepEqual(runStateWord({ state: "failed", resultSummary: "npm test failed in src/a.ts" }), { word: "Failed", tone: "failed" });
  assert.deepEqual(runStateWord({ state: "running", step: "awaiting_approval", publish: { review: { required: true, reason: "review_board_needed" } } }),
    { word: "Review on the web", tone: "needs-you" });
});
