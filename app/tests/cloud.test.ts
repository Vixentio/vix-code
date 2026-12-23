import assert from "node:assert/strict";
import { test } from "node:test";

import {
  addPlanAgents, agentProvider, checkOutgoing, cloudCost, cloudPlanningPhase, createWork, formatVix,
  modelLabel, modelsForBackend, optionProblem, parseCloudPlanningRun, planAddsIntegration, planCapSummary,
  queuePlanAgents, readAccess, readCloudPlan, regionLabel, runOnState, SERVER_REVIEW_BOARD, startRun, teamProjects,
  type CloudAccess, type Sharing, type TeamProject,
} from "../src/model/cloud.ts";
import { lanesFromCloudPlan } from "../src/model/request.ts";
import { findAgentRun } from "../src/model/cloudWatch.ts";

const SHARE = "11111111-1111-4111-8111-111111111111";
const PROJECT = "22222222-2222-4222-8222-222222222222";
const WORK = "33333333-3333-4333-8333-333333333333";
const OP = "44444444-4444-4444-8444-444444444444";
const RUN = "55555555-5555-4555-8555-555555555555";
const AGENT_A = "66666666-6666-4666-8666-666666666666";
const AGENT_B = "77777777-7777-4777-8777-777777777777";

const editorLink: TeamProject = { share: SHARE, project: PROJECT, name: "acme-web", teamTitle: "Acme", role: "editor" };
const ownerLink: TeamProject = { ...editorLink, role: "owner" };
const viewerLink: TeamProject = { ...editorLink, role: "viewer" };

test("teamProjects parses the server's teamProjects shape and drops malformed entries", () => {
  const parsed = teamProjects({
    projects: [
      {
        share: SHARE.toUpperCase(),
        teamTitle: "Acme",
        role: "editor",
        owner: "00000000-0000-4000-8000-000000000001",
        ownerName: "Ada",
        project: PROJECT.toUpperCase(),
        name: "acme-web",
        repository: "hash",
        approver: true,
      },
      { share: "not-a-uuid", project: PROJECT, name: "bad", teamTitle: "Acme", role: "editor" },
      null,
    ],
  });
  assert.deepEqual(parsed, [editorLink]);
  assert.throws(() => teamProjects({}), { reason: "invalid_answer" });
});

test("cloudProjectRead request and answer shape decides cloud availability honestly", async () => {
  const calls: [string, Record<string, unknown>][] = [];
  const baseProject = {
    id: "99999999-9999-4999-8999-999999999999",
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
    settings: { agent: "claude-code", permissionMode: "auto", model: "claude-sonnet-5-5" },
  };

  const makeCall = (patch: Record<string, unknown>): Sharing => async (action, body) => {
    calls.push([action, body]);
    return { project: { ...baseProject, ...patch }, protocol: { current: 1, minimum: 1 } };
  };

  // Enabled and connected
  const ready = await readAccess(makeCall({}), editorLink);
  assert.deepEqual(calls[0], ["cloudProjectRead", { share: SHARE, project: PROJECT }]);
  assert.equal(ready.blocked, null);
  assert.equal(ready.region, "iad1");
  assert.equal(ready.defaultModel, "claude-sonnet-5-5");
  assert.ok(ready.models.includes("claude-sonnet-5-5"));

  // Cloud off (editor vs owner copy)
  assert.match((await readAccess(makeCall({ enabled: false }), editorLink)).blocked ?? "", /off for this project.*owner/i);
  assert.equal((await readAccess(makeCall({ enabled: false }), ownerLink)).blocked, "Cloud runs are off for this project.");

  // Server has no cloud provider
  assert.match((await readAccess(makeCall({ available: false }), editorLink)).blocked ?? "", /Start on This Mac instead/);

  // Repository not connected when setupRequired
  assert.match((await readAccess(makeCall({ repositoryConnected: false }), editorLink)).blocked ?? "", /connect the repository/i);
  assert.match((await readAccess(makeCall({ repository: null }), ownerLink)).blocked ?? "", /GitHub repository/i);

  // Own key missing
  assert.match(
    (await readAccess(makeCall({ modelAccess: "own_key", modelKey: null, modelKeys: [] }), editorLink)).blocked ?? "",
    /model access/i,
  );

  // Viewer never calls cloudProjectRead
  let viewerCalled = false;
  const viewerAccess = await readAccess(async () => { viewerCalled = true; return {}; }, viewerLink);
  assert.equal(viewerCalled, false);
  assert.match(viewerAccess.blocked ?? "", /editor access/i);

  // Mismatched project id in answer is rejected
  await assert.rejects(() => readAccess(makeCall({ projectID: WORK }), editorLink), { reason: "invalid_answer" });
});

test("workCreate, cloudRunStart, cloudPlanStart and cloudAgentsQueue match the server's request and answer shapes", async () => {
  const sent: [string, Record<string, unknown>][] = [];
  const call: Sharing = async (action, body) => {
    sent.push([action, body]);
    switch (action) {
      case "workCreate":
        return {
          work: { id: body.work, share: body.share, project: body.project, title: body.title, brief: body.brief, state: body.state, schema: 1, revision: 1 },
          protocol: { current: 1, minimum: 1 },
        };
      case "cloudRunStart":
        return {
          run: { id: RUN, work: body.work, hostKind: "cloud", state: "starting", revision: 1, backend: "claude-code", capMilli: body.capMilli ?? 200_000 },
          protocol: { current: 1, minimum: 1 },
        };
      case "cloudPlanStart":
        return {
          run: { id: RUN, work: body.work, hostKind: "cloud", state: "starting", revision: 1, purpose: "plan", backend: "claude-code" },
          planning: true,
          protocol: { current: 1, minimum: 1 },
        };
      case "cloudAgentsQueue":
        return {
          queue: { agents: [AGENT_A, AGENT_B], capMilli: 300_000, planCapMilli: 600_000 },
          started: [AGENT_A],
          plan: { revision: 2, approvedRevision: 2, approvedByName: "Ada", needsApproval: false, voided: false },
          protocol: { current: 1, minimum: 1 },
        };
      default:
        throw new Error(`unexpected ${action}`);
    }
  };

  await createWork(call, editorLink, WORK, OP, "Add retry jitter\nKeep header names.", false);
  assert.deepEqual(sent[0], ["workCreate", {
    operation: OP,
    work: WORK,
    share: SHARE,
    project: PROJECT,
    schema: 1,
    title: "Add retry jitter",
    brief: "Add retry jitter\nKeep header names.",
    criteria: [],
    state: "ready",
  }]);

  await createWork(call, editorLink, WORK, OP, "Plan multi-agent checkout", true);
  assert.equal(sent[1]![1].state, "draft");

  // Default cap and Auto model omit capMilli and model so server defaults apply
  await startRun(call, WORK, OP, { model: "", cap: "", plan: false });
  assert.deepEqual(sent[2], ["cloudRunStart", {
    operation: OP,
    work: WORK,
    schema: 1,
    attempt: 1,
    liveInput: "safe_boundary",
  }]);

  // Explicit model and cap within bounds
  await startRun(call, WORK, OP, { model: "claude-sonnet-5-5", cap: "350", plan: false });
  assert.deepEqual(sent[3], ["cloudRunStart", {
    operation: OP,
    work: WORK,
    schema: 1,
    attempt: 1,
    liveInput: "safe_boundary",
    capMilli: 350_000,
    model: "claude-sonnet-5-5",
  }]);

  // Planning run uses cloudPlanStart (no attempt / liveInput)
  await startRun(call, WORK, OP, { model: "auto", cap: "250", plan: true });
  assert.deepEqual(sent[4], ["cloudPlanStart", {
    operation: OP,
    work: WORK,
    schema: 1,
    capMilli: 250_000,
  }]);

  // Plan lanes go through cloudAgentsQueue
  const queued = await queuePlanAgents(call, WORK, [AGENT_A, { agent: AGENT_B, capMilli: 300_000, model: "claude-sonnet-5-5" }], { cap: "300", model: "" }, 2);
  assert.deepEqual(sent[5], ["cloudAgentsQueue", {
    work: WORK,
    agents: [AGENT_A, { agent: AGENT_B, capMilli: 300_000, model: "claude-sonnet-5-5" }],
    capMilli: 300_000,
    planRevision: 2,
  }]);
  assert.deepEqual(queued, {
    agents: [AGENT_A, AGENT_B],
    capMilli: 300_000,
    planCapMilli: 600_000,
    started: [AGENT_A],
    planRevision: 2,
  });
});

test("composer Run on rules enable Cloud only when the server confirms access and keep Teammates' Macs disabled", () => {
  const readyAccess: CloudAccess = {
    blocked: null,
    models: ["claude-sonnet-5-5"],
    region: "iad1",
    modelAccess: "credits",
    defaultModel: null,
  };
  const base = {
    signedIn: true,
    localOnly: false,
    hasLocalProject: true,
    engineReady: true,
    engineMessage: null,
    teamProjects: [editorLink],
    selectedTeamProject: editorLink,
    teamError: null,
    checkingAccess: false,
    access: readyAccess,
  };

  // Both This Mac and Cloud enabled; Teammates' Macs always disabled
  const both = runOnState(base);
  assert.deepEqual(both.local, { enabled: true, reason: null });
  assert.deepEqual(both.cloud, { enabled: true, reason: null });
  // Other computers are what the team's answer says (computers.ts), and are checked until it came.
  assert.deepEqual(both.computers, { enabled: false, reason: "Checking computers…" });
  assert.deepEqual(runOnState({ ...base, computers: { enabled: true, reason: null } }).computers, { enabled: true, reason: null });

  // Signed out or local-only disables Cloud
  assert.equal(runOnState({ ...base, signedIn: false }).cloud.enabled, false);
  assert.match(runOnState({ ...base, localOnly: true }).cloud.reason ?? "", /Sign in/);

  // Team load error disables Cloud with the error words
  assert.deepEqual(runOnState({ ...base, teamError: "Check your connection." }).cloud, {
    enabled: false,
    reason: "Check your connection.",
  });

  // Viewer role disables Cloud
  assert.match(runOnState({ ...base, selectedTeamProject: viewerLink }).cloud.reason ?? "", /editor access/i);

  // Checking cloudProjectRead keeps Cloud disabled while pending
  assert.deepEqual(runOnState({ ...base, checkingAccess: true }).cloud, {
    enabled: false,
    reason: "Checking cloud runs…",
  });

  // Server refusal reason from cloudProjectRead disables Cloud with exact words
  assert.deepEqual(
    runOnState({ ...base, access: { ...readyAccess, blocked: "Cloud runs are off for this project. Ask the team owner to turn them on." } }).cloud,
    { enabled: false, reason: "Cloud runs are off for this project. Ask the team owner to turn them on." },
  );

  // Local disabled when no local folder or engine unavailable
  assert.equal(runOnState({ ...base, hasLocalProject: false }).local.enabled, false);
  assert.equal(runOnState({ ...base, engineReady: false, engineMessage: "Engine missing." }).local.reason, "Engine missing.");
});

test("cap bounds, secret preflight, labels and Vix rounding match server rules", () => {
  assert.equal(optionProblem({ cap: "", model: "" }), null);
  assert.equal(optionProblem({ cap: "200", model: "auto" }), null);
  assert.equal(optionProblem({ cap: "5000", model: "claude-opus-5-5" }), null);
  assert.match(optionProblem({ cap: "199", model: "" }) ?? "", /200 to 5,000/);
  assert.match(optionProblem({ cap: "5001", model: "" }) ?? "", /200 to 5,000/);
  assert.match(optionProblem({ cap: "abc", model: "" }) ?? "", /200 to 5,000/);
  assert.match(optionProblem({ cap: "", model: "BAD MODEL!" }) ?? "", /model ID/);

  assert.throws(() => checkOutgoing("use key sk-ant-123456789012345678901234"), { reason: "secret" });
  assert.doesNotThrow(() => checkOutgoing("Fix the retry delay in webhooks.ts"));

  assert.equal(formatVix(0), "0 Vix");
  assert.equal(formatVix(200_000), "200 Vix");
  assert.equal(formatVix(38_400), "38.4 Vix");
  assert.equal(formatVix(38_401), "38.5 Vix");
  assert.equal(cloudCost({ costMilli: null, capMilli: null }), null);
  assert.equal(cloudCost({ costMilli: null, capMilli: 200_000 }), "Cap 200 Vix");
  assert.equal(cloudCost({ costMilli: 38_401, capMilli: 200_000 }), "38.5 of 200 Vix");
  assert.equal(cloudCost({ costMilli: 12_000, capMilli: null }), "12 Vix");

  assert.equal(modelLabel(""), "Auto");
  assert.equal(modelLabel("auto"), "Auto");
  assert.equal(modelLabel("claude-sonnet-5-5"), "Sonnet 5.5");
  assert.equal(modelLabel("custom-model-1"), "custom-model-1");
  assert.equal(modelLabel("claude-opus-5-6"), "Opus 5.6");
  assert.equal(modelLabel("claude-opus-5-6[1m]"), "Opus 5.6 (1M)");
  assert.equal(modelLabel("claude-haiku-4-5-20251001"), "Haiku 4.5");
  assert.equal(regionLabel("iad1"), "US East");
  assert.equal(regionLabel("sfo1"), "sfo1");
});

test("agentPlanAdd and cloudPlanRead match the web's request and response shapes and enforce plan rules", async () => {
  const INTEGRATE = "88888888-8888-4888-8888-888888888888";
  const sent: [string, Record<string, unknown>][] = [];
  const call: Sharing = async (action, body) => {
    sent.push([action, body]);
    switch (action) {
      case "agentPlanAdd":
        return {
          execution: { work: body.work, agents: [] },
          plan: {
            created: true,
            agents: [
              { id: AGENT_A.toUpperCase(), name: "Webhook API", responsibility: "implement", writes: true, integration: false, dependencies: [] },
              { id: AGENT_B, name: "Retry tests", responsibility: "test", writes: true, integration: false, dependencies: [AGENT_A] },
              { id: INTEGRATE, name: "Integrate", responsibility: "integrate", writes: true, integration: true, dependencies: [AGENT_A, AGENT_B] },
            ],
            revision: 3,
          },
          protocol: { version: 1, minimum: 1 },
        };
      case "cloudPlanRead":
        return {
          planning: {
            run: RUN.toUpperCase(),
            state: "finished",
            result: "no_changes",
            summary: "",
            holdMilli: 200_000,
            costMilli: 41_300,
            proposal: {
              status: "planned",
              title: "Webhook retries",
              summary: "Split the retry implementation and tests.",
              agents: [
                { name: "Webhook API", responsibility: "implement", brief: "Add capped exponential backoff.", depends_on: [], areas: ["Webhooks"] },
                { name: "Retry tests", responsibility: "test", brief: "Add idempotency and backoff tests.", depends_on: ["Webhook API"], areas: ["Webhook tests"] },
              ],
            },
          },
          model: "claude-sonnet-5-5",
          protocol: { current: 1, minimum: 1 },
        };
      default:
        throw new Error(`unexpected ${action}`);
    }
  };

  // agentPlanAdd sends web shape: omits default backend ("claude-code"), sends non-default backend ("codex")
  const added = await addPlanAgents(call, WORK.toUpperCase(), OP.toUpperCase(), [
    { name: "Webhook API", responsibility: "implement", brief: "Add capped exponential backoff.", dependsOn: [], backend: "claude-code" },
    { name: "Retry tests", responsibility: "test", brief: "Add idempotency tests.", dependsOn: ["Webhook API"], backend: "codex" },
  ]);
  assert.deepEqual(sent[0], ["agentPlanAdd", {
    operation: OP,
    work: WORK,
    schema: 1,
    agents: [
      { name: "Webhook API", responsibility: "implement", brief: "Add capped exponential backoff." },
      { name: "Retry tests", responsibility: "test", brief: "Add idempotency tests.", dependsOn: ["Webhook API"], backend: "codex" },
    ],
  }]);
  assert.equal(added.created, true);
  assert.equal(added.revision, 3);
  assert.deepEqual(added.agents.map((a) => [a.id, a.name, a.integration, a.dependencies]), [
    [AGENT_A, "Webhook API", false, []],
    [AGENT_B, "Retry tests", false, [AGENT_A]],
    [INTEGRATE, "Integrate", true, [AGENT_A, AGENT_B]],
  ]);

  // Refuses invalid plans client-side before calling the server
  await assert.rejects(() => addPlanAgents(call, WORK, OP, [
    { name: "Only one", responsibility: "implement", brief: "Too small.", dependsOn: [] },
  ]), { reason: "invalid_agent" });
  await assert.rejects(() => addPlanAgents(call, WORK, OP, [
    { name: "A", responsibility: "implement", brief: "Loop.", dependsOn: ["B"] },
    { name: "B", responsibility: "implement", brief: "Loop.", dependsOn: ["A"] },
  ]), { reason: "agent_plan_cycle" });
  await assert.rejects(() => addPlanAgents(call, WORK, OP, [
    { name: "Same", responsibility: "implement", brief: "One.", dependsOn: [] },
    { name: "same", responsibility: "test", brief: "Two.", dependsOn: [] },
  ]), { reason: "agent_name_taken" });
  await assert.rejects(() => addPlanAgents(call, WORK, OP, [
    { name: "A", responsibility: "implement", brief: "Use sk-ant-123456789012345678901234", dependsOn: [] },
    { name: "B", responsibility: "test", brief: "Check it.", dependsOn: [] },
  ]), { reason: "secret" });
  await assert.rejects(() => addPlanAgents(call, WORK, OP, [
    { name: "A", responsibility: "implement", brief: "Edit /etc/passwd now.", dependsOn: [] },
    { name: "B", responsibility: "test", brief: "Check it.", dependsOn: [] },
  ]), { reason: "invalid_agent" });

  // cloudPlanRead shape and proposal validation
  const read = await readCloudPlan(call, WORK.toUpperCase());
  assert.deepEqual(sent[1], ["cloudPlanRead", { work: WORK }]);
  assert.equal(read.model, "claude-sonnet-5-5");
  assert.equal(read.planning?.run, RUN);
  assert.equal(read.planning?.costMilli, 41_300);
  assert.equal(read.planning?.proposal?.status, "planned");
  assert.equal(read.planning?.proposal?.agents.length, 2);
  assert.deepEqual(cloudPlanningPhase(read.planning!), { kind: "proposed" });

  // Malformed proposal inside cloudPlanRead is dropped instead of trusted
  const badProposal = parseCloudPlanningRun({
    run: RUN,
    state: "finished",
    result: "no_changes",
    summary: "Ended without a valid plan.",
    proposal: { status: "planned", agents: [{ name: "Integrate", responsibility: "implement", brief: "Reserved.", depends_on: [], areas: [] }] },
  });
  assert.equal(badProposal?.proposal, null);
  assert.deepEqual(cloudPlanningPhase(badProposal!), { kind: "ended", words: "Ended without a valid plan." });
  assert.deepEqual(cloudPlanningPhase({ run: RUN, state: "running", result: null, summary: "", holdMilli: 200_000, costMilli: null, proposal: null }), { kind: "reading" });
});

test("planCapSummary sums server defaults, per-agent caps and Integrate honestly without estimates", () => {
  const writers = [
    { slug: "api", responsibility: "implement" },
    { slug: "tests", responsibility: "test" },
  ];
  assert.equal(planAddsIntegration(writers), true);
  assert.equal(planAddsIntegration([{ responsibility: "review" }, { responsibility: "investigate" }]), false);

  const serverAccess: CloudAccess = {
    blocked: null,
    models: ["claude-sonnet-5-5"],
    region: "iad1",
    modelAccess: "credits",
    defaultModel: null,
    defaultCapMilli: 200_000,
    minCapMilli: 200_000,
    maxCapMilli: 5_000_000,
    availableMilli: 1_250_000,
  };

  // Equal defaults including server-added Integrate (2 writers + Integrate = 3 agents * 200 Vix = 600 Vix)
  const equal = planCapSummary(writers, {}, serverAccess);
  assert.equal(equal.problem, null);
  assert.equal(equal.summary?.agents, 3);
  assert.equal(equal.summary?.includesIntegration, true);
  assert.equal(equal.summary?.totalCapMilli, 600_000);
  assert.equal(
    equal.summary?.line,
    "3 agents (including Integrate), each up to 200 Vix: up to 600 Vix for the plan, of 1250 Vix left.",
  );

  // Mixed per-agent caps (300 + 250 + Integrate 200 = 750 Vix), without availableMilli when server omits it
  const mixed = planCapSummary(writers, { api: { cap: "300" }, tests: { cap: "250" } }, { ...serverAccess, availableMilli: null });
  assert.equal(mixed.problem, null);
  assert.equal(mixed.summary?.eachCapMilli, null);
  assert.equal(mixed.summary?.totalCapMilli, 750_000);
  assert.equal(mixed.summary?.line, "3 agents (including Integrate): up to 750 Vix for the plan.");

  // Invalid per-agent cap is reported before Approve
  const bad = planCapSummary(writers, { api: { cap: "100" } }, serverAccess);
  assert.equal(bad.summary, null);
  assert.match(bad.problem ?? "", /200 to 5,000 Vix/);

  // Backend provider & model selection
  assert.equal(agentProvider("claude-code"), "anthropic");
  assert.equal(agentProvider("codex"), "openai");
  assert.equal(agentProvider("gemini"), "google");
  assert.ok(modelsForBackend("codex", serverAccess).includes("gpt-6.3-astra"));
  assert.ok(modelsForBackend("gemini", serverAccess).includes("gemini-4-neon"));
});

test("lanesFromCloudPlan and findAgentRun map server agents and active runs onto request lanes", () => {
  const INTEGRATE = "88888888-8888-4888-8888-888888888888";
  const lanes = lanesFromCloudPlan(
    [
      { id: AGENT_A, name: "Webhook API", responsibility: "implement", writes: true, integration: false, dependencies: [] },
      { id: AGENT_B, name: "Retry tests", responsibility: "test", writes: true, integration: false, dependencies: [AGENT_A] },
      { id: INTEGRATE, name: "Integrate", responsibility: "integrate", writes: true, integration: true, dependencies: [AGENT_A, AGENT_B] },
    ],
    {
      status: "planned",
      title: "Webhook retries",
      summary: "Split API and tests.",
      readOnly: false,
      agents: [
        { name: "Webhook API", slug: "webhook-api", responsibility: "implement", writes: true, brief: "Implement backoff.", dependsOn: [], areas: ["Webhooks"] },
        { name: "Retry tests", slug: "retry-tests", responsibility: "test", writes: true, brief: "Test backoff.", dependsOn: ["Webhook API"], areas: ["Tests"] },
      ],
    },
    { "webhook-api": { backend: "claude-code", capMilli: 300_000, model: "claude-sonnet-5-5" } },
    { capMilli: 200_000, model: null },
  );
  assert.equal(lanes.length, 3);
  assert.equal(lanes[0]!.threadId, AGENT_A);
  assert.equal(lanes[0]!.cloud?.capMilli, 300_000);
  assert.equal(lanes[0]!.cloud?.model, "claude-sonnet-5-5");
  assert.deepEqual(lanes[1]!.dependsOn, ["Webhook API"]);
  assert.deepEqual(lanes[1]!.dependsOnLaneIds, ["webhook-api"]);
  assert.equal(lanes[2]!.cloud?.integration, true);
  assert.deepEqual(lanes[2]!.dependsOn, ["Webhook API", "Retry tests"]);
  assert.equal(lanes[2]!.cloud?.capMilli, 200_000);

  const chosen = findAgentRun([
    { id: "10000000-0000-4000-8000-000000000001", agent: AGENT_A, hostKind: "cloud", state: "failed", attempt: 1 },
    { id: "10000000-0000-4000-8000-000000000002", agent: AGENT_A, hostKind: "cloud", state: "running", attempt: 2 },
    { id: "10000000-0000-4000-8000-000000000003", agent: AGENT_A, hostKind: "mac", state: "running", attempt: 3 },
  ], AGENT_A);
  assert.equal(chosen?.id, "10000000-0000-4000-8000-000000000002");
});

test("the server's review Board is asked for only behind its switch, and only with the fixed word", async () => {
  const sent: [string, Record<string, unknown>][] = [];
  const call: Sharing = async (action, body) => {
    sent.push([action, body]);
    return { run: { id: RUN, work: body.work, hostKind: "cloud", state: "starting", revision: 1 } };
  };
  // Off until the server change ships: today's request, byte for byte.
  assert.equal(SERVER_REVIEW_BOARD, false);
  await startRun(call, WORK, OP, { model: "", cap: "300", plan: false });
  assert.equal(JSON.stringify(sent[0]), JSON.stringify(["cloudRunStart",
    { operation: OP, work: WORK, schema: 1, capMilli: 300_000, attempt: 1, liveInput: "safe_boundary" }]));

  await startRun(call, WORK, OP, { model: "", cap: "300", plan: false }, true);
  assert.deepEqual(sent[1], ["cloudRunStart",
    { operation: OP, work: WORK, schema: 1, capMilli: 300_000, attempt: 1, liveInput: "safe_boundary", reviewBoard: "server" }]);

  // A planning run never names a Board.
  await startRun(call, WORK, OP, { model: "", cap: "", plan: true }, true);
  assert.deepEqual(sent[2], ["cloudPlanStart", { operation: OP, work: WORK, schema: 1 }]);
});
