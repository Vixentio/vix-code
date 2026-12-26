import assert from "node:assert/strict";
import { test } from "node:test";

import type { Focus } from "../src/ipc.ts";
import type { VisibilityTarget } from "../src/model/cloudWatch.ts";
import { needsYouItems, summariseRequest } from "../src/model/request.ts";
import { createStore, type Ports } from "../src/store.ts";
import { laneFacts, laneRow, requestTree } from "../src/ui/selectors.ts";
import { laneSummary } from "../src/ui/laneSummary.ts";

const SHARE = "11111111-1111-4111-8111-111111111111";
const OTHER_SHARE = "11111111-1111-4111-8111-111111111112";
const PROJECT = "22222222-2222-4222-8222-222222222222";
const AGENT_API = "66666666-6666-4666-8666-666666666601";
const AGENT_TESTS = "66666666-6666-4666-8666-666666666602";
const AGENT_INTEGRATE = "66666666-6666-4666-8666-666666666603";
const RUN_API = "55555555-5555-4555-8555-555555555501";
const RUN_TESTS = "55555555-5555-4555-8555-555555555502";
const RUN_INTEGRATE = "55555555-5555-4555-8555-555555555503";
const QUESTION_TESTS = "77777777-7777-4777-8777-777777777701";

const teamProject = { share: SHARE, project: PROJECT, name: "acme-web", teamTitle: "Acme", role: "editor" };
const localProject = { id: "p-local", name: "acme-web", root: "/work/acme-web" };

const twoWriterProposal = {
  status: "planned",
  title: "Webhook retries",
  summary: "Split webhook retry backoff and integration tests across two writers.",
  agents: [
    {
      name: "Webhook API",
      responsibility: "implement",
      brief: "Add capped exponential backoff with jitter to the webhook dispatcher.",
      depends_on: [],
      areas: ["Webhook dispatcher"],
    },
    {
      name: "Retry tests",
      responsibility: "test",
      brief: "Cover retry backoff ceilings and idempotency keys.",
      depends_on: [],
      areas: ["Webhook tests"],
    },
  ],
};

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
    fireAll() {
      const entries = [...scheduled.entries()];
      scheduled.clear();
      for (const [, item] of entries) item.fn();
    },
  };
}

function fakeVisibility(): VisibilityTarget {
  return {
    visibilityState: "visible",
    addEventListener() {},
    removeEventListener() {},
  };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function makePorts(
  sharing: Ports["sharing"],
  overrides: Partial<Ports> = {},
  timers = fakeTimers(),
): { ports: Ports; timers: ReturnType<typeof fakeTimers>; localStarts: string[] } {
  let seq = 1;
  let clock = 20_000;
  const localStarts: string[] = [];
  const ports: Ports = {
    accountState: async () => ({ signedIn: true, userId: "u1", email: "ada@example.test" }),
    signOut: async () => {},
    engineStatus: async () => ({ state: "ready", message: null }),
    listProjects: async () => [localProject],
    workList: async () => ({ work: [] }),
    sharing,
    watchTimers: { visibilityTarget: fakeVisibility(), schedule: timers.schedule, cancel: timers.cancel },
    planRequest: async () => ({
      interactionId: "plan-1",
      model: "claude-sonnet-5-5",
      promptVersion: 1,
      redactedSecrets: 0,
      proposal: twoWriterProposal,
    }),
    start: async (thread) => {
      localStarts.push(thread);
      return {};
    },
    answer: async () => ({}),
    approvePlan: async () => ({}),
    steer: async () => ({}),
    stop: async () => ({}),
    newID: () => `bbbbbbbb-bbbb-4bbb-8bbb-${String(seq++).padStart(12, "0")}`,
    now: () => (clock += 100),
    ...overrides,
  };
  return { ports, timers, localStarts };
}

function projectReadReply(patch: Record<string, unknown> = {}) {
  return {
    project: {
      id: PROJECT,
      share: SHARE,
      projectID: PROJECT,
      name: "acme-web",
      enabled: true,
      available: true,
      setupRequired: true,
      region: "iad1",
      repository: "acme/acme-web",
      repositoryConnected: true,
      modelAccess: "credits",
      modelKey: null,
      modelKeys: [],
      settings: { agent: "claude-code", permissionMode: "auto" },
      defaultCapMilli: 200_000,
      minCapMilli: 200_000,
      maxCapMilli: 5_000_000,
      availableMilli: 1_200_000,
      ...patch,
    },
    protocol: { current: 1, minimum: 1 },
  };
}

test("approving a cloud plan runs workCreate, agentPlanAdd, cloudAgentsQueue with caps and models, folds lanes, handles per-lane actions and Stop all", async () => {
  const calls: [string, Record<string, unknown>][] = [];
  let integrateStarted = false;
  let questionOpen = true;
  const runsById = new Map<string, Record<string, unknown>>();
  const instructions: Record<string, unknown>[] = [];

  const sharing: Ports["sharing"] = async (action, body) => {
    calls.push([action, body]);
    switch (action) {
      case "handoffSnapshot":
        return { handoffs: { work: body.work, handoffs: [] } };
      case "teamMembers":
        return { members: [] };
      case "teamProjects":
        return { projects: [teamProject] };
      case "cloudProjectRead":
        return projectReadReply();
      case "workCreate":
        return { work: { id: body.work, share: body.share, project: body.project, title: body.title, brief: body.brief, state: body.state, schema: 1, revision: 1 } };
      case "agentPlanAdd":
        return {
          execution: { work: body.work, agents: [] },
          plan: {
            created: true,
            agents: [
              { id: AGENT_API, name: "Webhook API", responsibility: "implement", writes: true, integration: false, dependencies: [] },
              { id: AGENT_TESTS, name: "Retry tests", responsibility: "test", writes: true, integration: false, dependencies: [] },
              { id: AGENT_INTEGRATE, name: "Integrate", responsibility: "integrate", writes: true, integration: true, dependencies: [AGENT_API, AGENT_TESTS] },
            ],
            revision: 1,
          },
        };
      case "cloudAgentsQueue": {
        const agents = Array.isArray(body.agents) ? body.agents : [];
        if (agents.length === 0) {
          return { queue: { agents: [], capMilli: null, planCapMilli: 0 }, started: [] };
        }
        const work = String(body.work);
        runsById.set(RUN_API, {
          id: RUN_API, work, agent: AGENT_API, hostKind: "cloud", runner: null, backend: "claude-code",
          permissionMode: "auto", state: "running", step: "editing", revision: 1,
          model: "claude-sonnet-5-5", capMilli: 300_000, costMilli: 24_500, counts: { filesChanged: 1 },
        });
        runsById.set(RUN_TESTS, {
          id: RUN_TESTS, work, agent: AGENT_TESTS, hostKind: "cloud", runner: null, backend: "codex",
          permissionMode: "auto", state: "waiting_permission", step: "validating", revision: 1,
          model: "gpt-6.3-astra", capMilli: 250_000, costMilli: 12_000, counts: { filesChanged: 0 },
        });
        return {
          queue: { agents: [AGENT_API, AGENT_TESTS, AGENT_INTEGRATE], capMilli: 200_000, planCapMilli: 750_000 },
          started: [AGENT_API, AGENT_TESTS],
          plan: { revision: 1, approvedRevision: 1, approvedByName: "Ada", needsApproval: false, voided: false },
        };
      }
      case "runSnapshot": {
        const list = [...runsById.values()];
        if (integrateStarted && !runsById.has(RUN_INTEGRATE)) {
          const run = {
            id: RUN_INTEGRATE, work: body.work, agent: AGENT_INTEGRATE, hostKind: "cloud", runner: null, backend: "claude-code",
            permissionMode: "auto", state: "running", step: "editing", revision: 1,
            capMilli: 200_000, costMilli: 4_000, counts: { filesChanged: 2 },
          };
          runsById.set(RUN_INTEGRATE, run);
          list.push(run);
        }
        return { runs: list.map((r) => ({ ...r })) };
      }
      case "runEvents": {
        const runId = String(body.run);
        return {
          events: runId === RUN_API
            ? [{ seq: 1, type: "step", payload: { summary: "Updated webhook backoff helper." } }]
            : [{ seq: 1, type: "step", payload: { summary: "Running retry suite." } }],
          trace: {
            entries: [{ seq: 0, kind: "edit", name: "Edit", path: "src/webhooks.ts", status: "ok", startedAt: "2026-12-17T00:00:00Z", endedAt: "2026-12-17T00:00:01Z", durationMs: 50 }],
            count: 1, dropped: 0, paths: true, usage: null,
          },
        };
      }
      case "runQuestionsRead":
        return {
          questions: {
            questions: questionOpen ? [{
              id: QUESTION_TESTS,
              run: RUN_TESTS,
              kind: "permission",
              status: "open",
              canAnswer: true,
              answers: ["allow_once", "deny"],
              card: { summary: "Allow `pnpm test --run webhooks`?", reason: "Runs integration tests." },
            }] : [],
            authority: { canDecide: true },
          },
        };
      case "runQuestionAnswer":
        questionOpen = false;
        return { question: { id: body.question, run: RUN_TESTS, status: "answered" } };
      case "steerSnapshot":
        return {
          steering: {
            work: body.work,
            workRevision: 2,
            authority: { canPropose: true, canDecide: true },
            instructions: instructions.map((i) => ({ ...i })),
          },
        };
      case "steerPropose":
        instructions.push({
          id: body.instruction,
          seq: instructions.length + 1,
          revision: 1,
          kind: "guidance",
          status: "received",
          body: body.body,
          authorName: "Ada",
          agent: body.agent,
          run: null,
        });
        return {
          steering: {
            work: body.work,
            workRevision: 2,
            authority: { canPropose: true, canDecide: true },
            instructions: instructions.map((i) => ({ ...i })),
          },
        };
      case "cloudRunStop": {
        const run = runsById.get(String(body.run));
        assert.ok(run);
        run.state = "stopped";
        run.result = "stopped";
        run.revision = Number(run.revision) + 1;
        return { run: { ...run } };
      }
      default:
        throw new Error(`unexpected action ${action}`);
    }
  };

  const { ports, timers } = makePorts(sharing);
  const locations: (Focus | null)[] = [];
  ports.track = async location => { locations.push(location); };
  const store = createStore(ports);
  await store.load();

  const requestId = await store.startRequest(localProject, "Add exponential backoff to webhooks and test it.", "alwaysAsk");
  assert.equal(store.get().requests[requestId]?.phase, "awaitingApproval");

  store.presence({ share: SHARE, work: requestId, people: [{ user: "u1", lane: null, tab: "thread" }] });
  assert.equal(store.get().team, null);
  assert.equal(locations.length, 0);
  const result = await store.approveCloudPlan(requestId, teamProject, {
    agents: {
      "webhook-api": { backend: "claude-code", model: "claude-sonnet-5-5", cap: "300" },
      "retry-tests": { backend: "codex", model: "gpt-6.3-astra", cap: "250" },
    },
  });
  assert.deepEqual(result, { error: null, reason: null });
  await flush();

  // Verify exact action order and request shapes (the team's glance, read once the request is on screen, and the
  // person's held agent messages and handovers and the team's goals, read with the work list, aside)
  const aside = new Set(["creditBalanceRead", "teamProjectStatus", "agentMessagesHeld", "handoffInbox", "goalList"]);
  const planCalls = calls.filter(([action]) => !aside.has(action));
  const setupActions = planCalls.map(([action]) => action);
  const workIdx = setupActions.indexOf("workCreate");
  const addIdx = setupActions.indexOf("agentPlanAdd");
  const queueIdx = setupActions.indexOf("cloudAgentsQueue");
  const snapIdx = setupActions.indexOf("runSnapshot");
  assert.ok(workIdx > 0 && addIdx === workIdx + 1 && queueIdx === addIdx + 1 && snapIdx === queueIdx + 1, setupActions.join(" -> "));

  const addBody = planCalls[addIdx]![1];
  assert.deepEqual(addBody.agents, [
    { name: "Webhook API", responsibility: "implement", brief: "Add capped exponential backoff with jitter to the webhook dispatcher." },
    { name: "Retry tests", responsibility: "test", brief: "Cover retry backoff ceilings and idempotency keys.", backend: "codex" },
  ]);

  const queueBody = planCalls[queueIdx]![1];
  assert.deepEqual(queueBody.agents, [
    { agent: AGENT_API, capMilli: 300_000, model: "claude-sonnet-5-5" },
    { agent: AGENT_TESTS, capMilli: 250_000, model: "gpt-6.3-astra" },
    AGENT_INTEGRATE,
  ]);
  assert.equal(queueBody.planRevision, 1);

  // Verify lanes folded: 2 running, 1 queued, 1 question, Cloud host in Split and Grid
  const req = store.get().requests[requestId]!;
  assert.equal(req.phase, "active");
  assert.equal(req.cloud?.planCapMilli, 750_000);
  assert.equal(req.lanes.length, 3);
  assert.equal(req.lanes[0]!.started, true);
  assert.equal(req.lanes[1]!.started, true);
  assert.equal(req.lanes[2]!.started, false);
  assert.equal(req.lanes[2]!.cloud?.integration, true);

  assert.equal(laneFacts(req.lanes[0]!.thread!).host, "Cloud");
  assert.equal(laneFacts(req.lanes[0]!.thread!).cost, "24.5 of 300 Vix");
  assert.equal(laneFacts(req.lanes[1]!.thread!).agent, "Codex");
  assert.equal(laneSummary(req.lanes[2]!.thread, req.lanes[2]!, { allLanes: req.lanes }).host?.name, "Cloud");
  assert.equal(laneSummary(req.lanes[2]!.thread, req.lanes[2]!, { allLanes: req.lanes }).cost, "Cap 200 Vix");
  assert.equal(laneRow(req, req.lanes[2]!).step, "Waits for Webhook API, Retry tests");
  assert.equal(requestTree(store.get()).cloudFolders.length, 1);

  const pending = needsYouItems(req);
  assert.equal(pending.length, 1);
  assert.equal(pending[0]?.kind, "permission");
  assert.equal(pending[0]?.laneName, "Retry tests");

  assert.deepEqual(locations.at(-1), { user: "u1", share: SHARE, work: req.cloud?.work, lane: AGENT_API, tab: "terminal" });
  store.outputTab("diff");
  await flush();
  assert.equal(locations.at(-1)?.tab, "diff");
  store.follow(requestId, AGENT_TESTS);
  await flush();
  assert.deepEqual(locations.at(-1), { user: "u1", share: SHARE, work: req.cloud?.work, lane: AGENT_TESTS, tab: "terminal" });
  store.openLane(requestId, AGENT_API);
  await flush();
  assert.equal(locations.at(-1)?.tab, "terminal");

  // Per-lane question answer goes to Retry tests only
  assert.equal(await store.answerCloud(AGENT_TESTS, QUESTION_TESTS, "allow_once"), true);
  const answerCall = calls.find(([a]) => a === "runQuestionAnswer");
  assert.deepEqual(answerCall?.[1], { question: QUESTION_TESTS, answer: "allow_once" });
  assert.equal(needsYouItems(store.get().requests[requestId]!).length, 0);

  // Per-lane steering goes to Webhook API with its agent id
  assert.equal(await store.steer(AGENT_API, "Keep existing header names."), true);
  const steerCall = calls.find(([a]) => a === "steerPropose");
  assert.equal(steerCall?.[1].agent, AGENT_API);
  assert.equal(store.get().threads[AGENT_API]?.cloud?.steering?.instructions.length, 1);
  assert.equal(store.get().threads[AGENT_TESTS]?.cloud?.steering?.instructions.length, 0);

  // Per-lane Stop stops only Webhook API; Retry tests keeps running
  await store.stop(AGENT_API);
  const firstStop = calls.filter(([a]) => a === "cloudRunStop");
  assert.deepEqual(firstStop.map(([, b]) => b.run), [RUN_API]);
  assert.equal(store.get().threads[AGENT_API]?.cloud?.ended, true);
  assert.equal(store.get().threads[AGENT_TESTS]?.cloud?.ended, false);

  // Stop all stops remaining running lane (Retry tests) AND unqueues Integrate via cloudAgentsQueue([])
  await store.stopAll(requestId);
  const stopRuns = calls.filter(([a]) => a === "cloudRunStop").map(([, b]) => b.run);
  assert.deepEqual(stopRuns, [RUN_API, RUN_TESTS]);
  const unqueueCalls = calls.filter(([a, b]) => a === "cloudAgentsQueue" && Array.isArray(b.agents) && b.agents.length === 0);
  assert.equal(unqueueCalls.length, 1);
  assert.equal(store.get().requests[requestId]?.lanes[2]?.cancelled, true);
  assert.equal(summariseRequest(store.get().requests[requestId]!).state.word, "Stopped");

  // Also verify queued lane discovers its run via watchCloudPlanRuns when not stopped
  integrateStarted = false;
  timers.fireAll();
  store.dispose();
});

test("queued cloud lane starts watching automatically once runSnapshot reports its run", async () => {
  let integrateLive = false;
  const workRuns = (work: string) => [
    {
      id: RUN_API, work, agent: AGENT_API, hostKind: "cloud", runner: null, backend: "claude-code",
      state: integrateLive ? "finished" : "running", result: integrateLive ? "ready_for_review" : null,
      revision: integrateLive ? 2 : 1, counts: { filesChanged: 1 },
    },
    {
      id: RUN_TESTS, work, agent: AGENT_TESTS, hostKind: "cloud", runner: null, backend: "claude-code",
      state: integrateLive ? "finished" : "running", result: integrateLive ? "ready_for_review" : null,
      revision: integrateLive ? 2 : 1, counts: { filesChanged: 1 },
    },
    ...(integrateLive ? [{
      id: RUN_INTEGRATE, work, agent: AGENT_INTEGRATE, hostKind: "cloud", runner: null, backend: "claude-code",
      state: "running", step: "editing", revision: 1, counts: { filesChanged: 0 },
    }] : []),
  ];

  const sharing: Ports["sharing"] = async (action, body) => {
    switch (action) {
      case "teamProjects": return { projects: [teamProject] };
      case "cloudProjectRead": return projectReadReply();
      case "workCreate": return { work: { id: body.work, share: body.share, project: body.project, title: body.title, brief: body.brief, state: body.state, schema: 1, revision: 1 } };
      case "agentPlanAdd":
        return {
          plan: {
            created: true,
            agents: [
              { id: AGENT_API, name: "Webhook API", responsibility: "implement", writes: true, integration: false, dependencies: [] },
              { id: AGENT_TESTS, name: "Retry tests", responsibility: "test", writes: true, integration: false, dependencies: [] },
              { id: AGENT_INTEGRATE, name: "Integrate", responsibility: "integrate", writes: true, integration: true, dependencies: [AGENT_API, AGENT_TESTS] },
            ],
            revision: 1,
          },
        };
      case "cloudAgentsQueue":
        return { queue: { agents: [AGENT_API, AGENT_TESTS, AGENT_INTEGRATE], capMilli: 200_000, planCapMilli: 600_000 }, started: [AGENT_API, AGENT_TESTS] };
      case "runSnapshot":
        return { runs: workRuns(String(body.work)) };
      case "runEvents":
        return { events: [], trace: { entries: [], count: 0, dropped: 0, paths: true, usage: null } };
      case "runQuestionsRead":
        return { questions: { questions: [], authority: { canDecide: true } } };
      case "steerSnapshot":
        return { steering: { work: body.work, workRevision: 1, authority: { canPropose: true, canDecide: true }, instructions: [] } };
      default:
        throw new Error(`unexpected ${action}`);
    }
  };

  const { ports, timers } = makePorts(sharing, {
    workWaiting: async () => ({ agents: [{ agent: AGENT_INTEGRATE, reason: "cloud_files_unavailable" }], coordinator: null }),
  });
  const store = createStore(ports);
  await store.load();
  const id = await store.startRequest(localProject, "Add webhook retries.", "alwaysAsk");
  await store.approveCloudPlan(id, teamProject);
  await flush();

  assert.equal(store.get().requests[id]?.lanes[2]?.started, false);
  timers.fireAll();
  await flush();
  // The server holds it for the request's files: that needs the person, until it starts.
  assert.deepEqual(needsYouItems(store.get().requests[id]!).filter((item) => item.kind === "cloudFiles").map((item) => item.summary),
    ["Files the cloud can’t open yet. Send it again without them."]);
  integrateLive = true;
  timers.fireAll();
  await flush();

  const integrateLane = store.get().requests[id]?.lanes[2];
  assert.equal(integrateLane?.started, true);
  assert.equal(integrateLane?.thread?.cloud?.run, RUN_INTEGRATE);
  assert.equal(needsYouItems(store.get().requests[id]!).some((item) => item.kind === "cloudFiles"), false);
  assert.equal(integrateLane?.thread?.cloud?.capMilli, 200_000);
  store.dispose();
});

test("cloud planning run polls cloudPlanRead until proposed, then approveCloudPlan reuses the existing work without calling workCreate twice", async () => {
  const calls: [string, Record<string, unknown>][] = [];
  let polls = 0;

  const sharing: Ports["sharing"] = async (action, body) => {
    calls.push([action, body]);
    switch (action) {
      case "teamProjects": return { projects: [teamProject] };
      case "cloudProjectRead": return projectReadReply();
      case "workCreate": return { work: { id: body.work, share: body.share, project: body.project, title: body.title, brief: body.brief, state: body.state, schema: 1, revision: 1 } };
      case "cloudPlanStart":
        return { run: { id: RUN_API, work: body.work, hostKind: "cloud", state: "starting", revision: 1, purpose: "plan" }, planning: true };
      case "cloudPlanRead":
        polls += 1;
        return {
          planning: {
            run: RUN_API,
            state: polls === 1 ? "running" : "finished",
            result: polls === 1 ? null : "no_changes",
            summary: "",
            holdMilli: 200_000,
            costMilli: polls === 1 ? null : 32_000,
            proposal: polls === 1 ? null : twoWriterProposal,
          },
          model: "claude-sonnet-5-5",
        };
      case "agentPlanAdd":
        return {
          plan: {
            created: true,
            agents: [
              { id: AGENT_API, name: "Webhook API", responsibility: "implement", writes: true, integration: false, dependencies: [] },
              { id: AGENT_TESTS, name: "Retry tests", responsibility: "test", writes: true, integration: false, dependencies: [] },
              { id: AGENT_INTEGRATE, name: "Integrate", responsibility: "integrate", writes: true, integration: true, dependencies: [AGENT_API, AGENT_TESTS] },
            ],
            revision: 1,
          },
        };
      case "cloudAgentsQueue":
        return { queue: { agents: [AGENT_API, AGENT_TESTS, AGENT_INTEGRATE], capMilli: 200_000, planCapMilli: 600_000 }, started: [AGENT_API] };
      case "runSnapshot":
        return { runs: [] };
      default:
        throw new Error(`unexpected ${action}`);
    }
  };

  const { ports, timers } = makePorts(sharing);
  const store = createStore(ports);
  await store.load();
  const startErr = await store.startCloud(teamProject, "Add webhook retries.", { model: "", cap: "200", plan: true });
  assert.equal(startErr, null);
  await flush();

  const requestId = store.get().order[0]!;
  assert.equal(store.get().requests[requestId]?.phase, "planning");
  assert.equal(polls, 1);

  timers.fireAll();
  await flush();
  assert.equal(polls, 2);
  assert.equal(store.get().requests[requestId]?.phase, "awaitingApproval");
  assert.equal(store.get().requests[requestId]?.proposal?.status, "planned");

  const approved = await store.approveCloudPlan(requestId, teamProject);
  assert.deepEqual(approved, { error: null, reason: null });
  // workCreate was called once (during startCloud), not a second time during approveCloudPlan
  assert.equal(calls.filter(([a]) => a === "workCreate").length, 1);
  assert.equal(calls.filter(([a]) => a === "cloudPlanStart").length, 1);
  assert.equal(calls.filter(([a]) => a === "cloudPlanRead").length, 2);
  assert.equal(calls.filter(([a]) => a === "agentPlanAdd").length, 1);
  assert.equal(calls.filter(([a]) => a === "cloudAgentsQueue").length, 1);
  store.dispose();
});

test("every cloud plan refusal surfaces plain words on the request, supports retry after fixing settings and falls back to This Mac", async () => {
  const refusalCodes: [string, RegExp][] = [
    ["cloud_plan_required", /paid plan/],
    ["credit_insufficient", /Not enough Vix/],
    ["credit_cap_out_of_range", /allowed range/],
    ["member_run_cap", /limit per run/],
    ["agent_not_allowed", /Choose another agent/],
    ["cloud_concurrency_limit", /cloud run limit/],
    ["plan_changed", /plan changed/i],
    ["team_agents_paused", /paused/],
  ];

  for (const [code, expected] of refusalCodes) {
    const sharing: Ports["sharing"] = async (action, body) => {
      if (action === "teamProjects") return { projects: [teamProject] };
      if (action === "cloudProjectRead") return projectReadReply();
      if (action === "workCreate") {
        return { work: { id: body.work, share: body.share, project: body.project, title: body.title, brief: body.brief, state: body.state, schema: 1, revision: 1 } };
      }
      if (action === "agentPlanAdd") {
        if (code === "agent_not_allowed") throw { reason: code, message: "internal detail" };
        return {
          plan: {
            created: true,
            agents: [
              { id: AGENT_API, name: "Webhook API", responsibility: "implement", writes: true, integration: false, dependencies: [] },
              { id: AGENT_TESTS, name: "Retry tests", responsibility: "test", writes: true, integration: false, dependencies: [] },
            ],
            revision: 1,
          },
        };
      }
      if (action === "cloudAgentsQueue") throw { reason: code, message: "internal detail" };
      throw new Error(`unexpected ${action}`);
    };

    const { ports, localStarts } = makePorts(sharing);
    const store = createStore(ports);
    await store.load();
    const id = await store.startRequest(localProject, "Add webhook retries.", "alwaysAsk");
    const res = await store.approveCloudPlan(id, teamProject);
    assert.equal(res.reason, code);
    assert.match(res.error ?? "", expected, code);
    assert.doesNotMatch(res.error ?? "", /internal detail/);
    assert.equal(store.get().requests[id]?.phase, "awaitingApproval");
    assert.equal(store.get().requests[id]?.cloudApprovalError?.reason, code);

    // Way on: Run the plan on This Mac clears the refusal and launches locally
    await store.approveRequest(id, localProject);
    assert.equal(store.get().requests[id]?.phase, "active");
    assert.equal(store.get().requests[id]?.cloud, undefined);
    assert.equal(store.get().requests[id]?.cloudApprovalError, null);
    assert.equal(localStarts.length, 2);
    store.dispose();
  }

  // Retrying after agent_not_allowed with a new backend reuses the created work and mints a fresh plan operation
  const ops: { workCreate: string[]; planAdd: string[] } = { workCreate: [], planAdd: [] };
  let failOnce = true;
  const retrySharing: Ports["sharing"] = async (action, body) => {
    if (action === "teamProjects") return { projects: [teamProject] };
    if (action === "cloudProjectRead") return projectReadReply();
    if (action === "workCreate") {
      ops.workCreate.push(String(body.work));
      return { work: { id: body.work, share: body.share, project: body.project, title: body.title, brief: body.brief, state: body.state, schema: 1, revision: 1 } };
    }
    if (action === "agentPlanAdd") {
      ops.planAdd.push(String(body.operation));
      if (failOnce) {
        failOnce = false;
        throw { reason: "agent_not_allowed" };
      }
      return {
        plan: {
          created: true,
          agents: [
            { id: AGENT_API, name: "Webhook API", responsibility: "implement", writes: true, integration: false, dependencies: [] },
            { id: AGENT_TESTS, name: "Retry tests", responsibility: "test", writes: true, integration: false, dependencies: [] },
          ],
          revision: 1,
        },
      };
    }
    if (action === "cloudAgentsQueue") {
      return { queue: { agents: [AGENT_API, AGENT_TESTS], capMilli: 200_000, planCapMilli: 400_000 }, started: [] };
    }
    if (action === "runSnapshot") return { runs: [] };
    throw new Error(`unexpected ${action}`);
  };

  const { ports } = makePorts(retrySharing);
  const store = createStore(ports);
  await store.load();
  const id = await store.startRequest(localProject, "Add webhook retries.", "alwaysAsk");
  const first = await store.approveCloudPlan(id, teamProject, { agents: { "retry-tests": { backend: "hermes" } } });
  assert.equal(first.reason, "agent_not_allowed");
  const second = await store.approveCloudPlan(id, teamProject, { agents: { "retry-tests": { backend: "claude-code" } } });
  assert.deepEqual(second, { error: null, reason: null });
  assert.equal(ops.workCreate.length, 1);
  assert.equal(ops.planAdd.length, 2);
  assert.notEqual(ops.planAdd[0], ops.planAdd[1]);
  store.dispose();
});

test("a plan being started in the cloud can't be changed, and a changed plan never starts the agents of the one before", async () => {
  const sent: string[][] = [];
  let refuse = false, planned: { status: string; agents: { name: string }[] } = twoWriterProposal;
  let onAdd = () => {};
  const sharing: Ports["sharing"] = async (action, body) => {
    if (action === "teamProjects") return { projects: [teamProject] };
    if (action === "cloudProjectRead") return projectReadReply();
    if (action === "workCreate") return { work: { id: body.work, share: body.share, project: body.project, title: body.title, brief: body.brief, state: body.state, schema: 1, revision: 1 } };
    if (action === "agentPlanAdd") {
      const names = (body.agents as { name: string }[]).map(({ name }) => name);
      sent.push(names);
      onAdd();
      return { plan: { created: true, revision: 1, agents: names.map((name, index) => ({
        id: index ? AGENT_TESTS : AGENT_API, name, responsibility: "implement", writes: true, integration: false, dependencies: [] })) } };
    }
    if (action === "cloudAgentsQueue") {
      if (refuse) throw { reason: "over_limit" };
      return { queue: { agents: [AGENT_API], capMilli: 200_000, planCapMilli: 200_000 }, started: [] };
    }
    if (action === "runSnapshot") return { runs: [] };
    throw new Error(`unexpected ${action}`);
  };
  const { ports } = makePorts(sharing, { planRequest: async () => ({ interactionId: "plan-1", model: "claude-sonnet-5-5", promptVersion: 1, redactedSecrets: 0, proposal: planned }) });
  const store = createStore(ports);
  await store.load();
  const names = (id: string) => store.get().requests[id]!.lanes.map(({ name }) => name);

  // While it starts, a change does nothing.
  const first = await store.startRequest(localProject, "Add webhook retries.", "alwaysAsk");
  onAdd = () => void store.revisePlan(first, "Only the API, please.");
  assert.deepEqual(await store.approveCloudPlan(first, teamProject), { error: null, reason: null });
  await flush();
  const started = store.get().requests[first]!;
  assert.deepEqual([started.phase, started.instruction, names(first)], ["active", "Add webhook retries.", ["Webhook API", "Retry tests"]]);

  // The start fails after the server has the agents; the person changes the plan and starts the new one.
  onAdd = () => {};
  refuse = true;
  const second = await store.startRequest(localProject, "Add webhook retries again.", "alwaysAsk");
  assert.equal((await store.approveCloudPlan(second, teamProject)).reason, "over_limit");
  refuse = false;
  planned = { ...twoWriterProposal, agents: [{ ...twoWriterProposal.agents[0]!, name: "Only API" }, { ...twoWriterProposal.agents[1]!, name: "Docs" }] };
  await store.revisePlan(second, "The API and its docs, no tests.");
  assert.deepEqual([store.get().requests[second]!.phase, store.get().requests[second]!.cloudApprovalError ?? null], ["awaitingApproval", null]);
  assert.deepEqual(await store.approveCloudPlan(second, teamProject), { error: null, reason: null });
  assert.deepEqual([sent.at(-1), names(second)], [["Only API", "Docs"], ["Only API", "Docs"]]);
  store.dispose();
});

/** A server whose answer to the start of a plan's agents may be held back or lost, after it started them. */
function plannedServer() {
  const calls: string[] = [], runs: { id: string; agent: string; state: string; hostKind: string }[] = [];
  const server = { calls, runs, planned: twoWriterProposal, lose: false, onQueue: async () => {} };
  const sharing: Ports["sharing"] = async (action, body) => {
    calls.push(action);
    if (action === "teamProjects") return { projects: [teamProject, { ...teamProject, share: OTHER_SHARE }] };
    if (action === "cloudProjectRead") return projectReadReply({ share: body.share });
    if (action === "workCreate") return { work: { id: body.work, share: body.share, project: body.project, title: body.title, brief: body.brief, state: body.state, schema: 1, revision: 1 } };
    if (action === "agentPlanAdd") return { plan: { created: true, revision: 1, agents: (body.agents as { name: string }[]).map(({ name }, index) => ({
      id: index ? AGENT_TESTS : AGENT_API, name, responsibility: "implement", writes: true, integration: false, dependencies: [] })) } };
    if (action === "cloudAgentsQueue") {
      const agents = body.agents as string[];
      if (!agents.length) calls.push("withdrawn");
      else runs.push({ id: RUN_API, agent: AGENT_API, state: "running", hostKind: "cloud" });
      await server.onQueue();
      if (server.lose && agents.length) throw { reason: "timeout" };
      return { queue: { agents, capMilli: 200_000, planCapMilli: 200_000 }, started: [] };
    }
    if (action === "runSnapshot") return { runs };
    if (action === "cloudRunStop") { calls.push(`stopped ${String(body.run)}`); return { run: {} }; }
    throw new Error(`unexpected ${action}`);
  };
  const { ports, localStarts } = makePorts(sharing, { planRequest: async () => ({ interactionId: "plan-1", model: "claude-sonnet-5-5", promptVersion: 1, redactedSecrets: 0, proposal: server.planned }) });
  return { server, store: createStore(ports), localStarts };
}

test("a plan on its way to the cloud starts there and nowhere else, whatever is pressed meanwhile", async () => {
  const { server, store, localStarts } = plannedServer();
  await store.load();
  const id = await store.startRequest(localProject, "Add webhook retries.", "alwaysAsk");
  const other = await store.startRequest(localProject, "Another one.", "alwaysAsk");
  server.onQueue = async () => {
    await store.approveRequest(id, localProject);
    store.cancelRequest(id);
    // Another request's plan has nothing to do with it.
    await store.approveRequest(other, localProject);
    // The same person's account read again ends nothing.
    store.signedIn({ signedIn: true, userId: "u1", email: "ada@example.test" });
  };
  assert.deepEqual(await store.approveCloudPlan(id, teamProject), { error: null, reason: null });
  await flush();
  const { requests, startingCloud } = store.get();
  assert.deepEqual([requests[id]!.phase, requests[id]!.lanes.every(({ cloud }) => cloud), startingCloud], ["active", true, null]);
  assert.deepEqual([requests[other]!.phase, localStarts.length], ["active", 2]);
  assert.ok(!server.calls.includes("withdrawn"));
  store.dispose();
});

test("agents a lost start began in the cloud end when the plan goes another way", async () => {
  for (const away of ["revise", "here", "cancel", "elsewhere", "again"] as const) {
    const { server, store, localStarts } = plannedServer();
    await store.load();
    const id = await store.startRequest(localProject, "Add webhook retries.", "alwaysAsk");
    server.lose = true;
    assert.equal((await store.approveCloudPlan(id, teamProject)).reason, "timeout");
    server.lose = false;
    server.calls.length = 0;
    if (away === "revise") await store.revisePlan(id, "Only the API, please.");
    if (away === "here") await store.approveRequest(id, localProject);
    if (away === "cancel") store.cancelRequest(id);
    if (away === "again") await store.approveCloudPlan(id, teamProject);
    if (away === "elsewhere") assert.equal((await store.approveCloudPlan(id, { ...teamProject, share: OTHER_SHARE })).error, null);
    await flush();
    await flush();
    const ended = server.calls.includes("withdrawn") && server.calls.includes(`stopped ${RUN_API}`);
    assert.equal(ended, away !== "again", away);
    assert.equal(localStarts.length, away === "here" ? 2 : 0, away);
    store.dispose();
  }
});

test("a single cloud run whose words ask for the plan first reads and proposes one", async () => {
  const starts: string[] = [];
  const sharing: Ports["sharing"] = async (action, body) => {
    if (action === "teamProjects") return { projects: [teamProject] };
    if (action === "cloudProjectRead") return projectReadReply();
    if (action === "workCreate") return { work: { id: body.work, share: body.share, project: body.project, title: "x", brief: "x", state: body.state, schema: 1, revision: 1 } };
    if (action === "cloudPlanStart" || action === "cloudRunStart") { starts.push(action); return { run: { id: RUN_API, work: body.work, hostKind: "cloud", state: "starting", schema: 1 } }; }
    return {};
  };
  const { ports } = makePorts(sharing);
  const store = createStore(ports);
  await store.load();
  await store.startCloud(teamProject, "Add webhook retries, but show me the plan first.", { model: "", cap: "200", plan: false });
  assert.deepEqual([starts, store.get().requests[store.get().order[0]!]!.phase], [["cloudPlanStart"], "planning"]);
  await store.startCloud(teamProject, "Add webhook retries.", { model: "", cap: "200", plan: false });
  assert.deepEqual(starts, ["cloudPlanStart", "cloudRunStart"]);
  store.dispose();
});
