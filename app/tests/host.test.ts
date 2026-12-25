import assert from "node:assert/strict";
import { test } from "node:test";
import {
  hostedAgentName,
  hostError,
  hostingIdleReason,
  parseAsk,
  parseHost,
  parseHostState,
  parsePublishPreflight,
  policyProblem,
  PUBLISH_HOLDUPS,
  publishHoldupInfo,
  type HostPolicy,
} from "../src/model/host.ts";
import { hostedModelLabel } from "../src/ui/selectors.ts";
import { parseAccess } from "../src/hostStore.ts";

const a = "aaaa0000-aaaa-4aaa-8aaa-000000000001";
const b = "bbbb0000-bbbb-4bbb-8bbb-000000000002";
const c = "cccc0000-cccc-4ccc-8ccc-000000000003";
const d = "dddd0000-dddd-4ddd-8ddd-000000000004";
const policy: HostPolicy = {
  acceptance: "ask",
  modes: ["auto"],
  hours: null,
  people: [],
  agentLimit: null, agent: null, model: "",
};

test("the hosted product is distinct from a plan slot and defaults only on older engines", () => {
  for (const [backend, kind, name] of [
    [undefined, "claudeCode", "Claude Code"], ["claude-code", "claudeCode", "Claude Code"],
    ["codex", "codex", "Codex"], ["gemini-cli", "gemini", "Gemini CLI"],
    // An agent the app has never heard of keeps its id, named as the engine names it (else by its id).
    ["other", "other", "other"], ["not an id", null, "Agent"], [null, null, "Agent"],
  ] as const) {
    const run = parseHostState({ tasks: [{ task: a, agent: b, agentName: "API lane", backend }] }).tasks[0]!;
    assert.equal(run.agent, "API lane");
    assert.equal(run.agentId, b);
    assert.equal(run.backend, kind);
    assert.equal(hostedAgentName(run), name);
  }
});

test("the hosted header uses the local model label and omits an unreported model", () => {
  for (const [model, label] of [
    ["claude-sonnet-5-5", "Sonnet 5.5"], ["gpt-6.3-astra", "GPT-6.3 Astra"],
    ["custom-model", "custom-model"], [undefined, null],
  ] as const) {
    const run = parseHostState({ tasks: [{ task: a, model }] }).tasks[0]!;
    assert.equal(hostedModelLabel(run), label);
  }
});

test("a hosted run names its agent, whatever its backend is called", () => {
  for (const [backend, label] of [
    [undefined, "Claude Code"], ["claudeCode", "Claude Code"], ["claude-code", "Claude Code"],
    ["codex", "Codex"], ["gemini-cli", "Gemini CLI"], ["unknown", "unknown"], ["bad id!", "Agent"],
  ] as const) {
    const run = parseHostState({ tasks: [{ task: a, backend, agentName: "API lane" }] }).tasks[0]!;
    assert.equal(hostedAgentName(run), label);
  }
});

test("the hosted run keeps the request's own wording and casing in HostWire's title", () => {
  const title = "fix iOS sign-in and keep README.md intact";
  const run = parseHostState({ tasks: [{ task: a, request: b, title, agentName: "API lane", projectName: "acme" }] }).tasks[0]!;
  assert.equal(run.title, title);
  assert.equal(parseHostState({ tasks: [{ task: a, workTitle: title }] }).tasks[0]?.title, title);
});

test("host snapshots parse exact HostWire.swift shapes and preserve only reported fields", () => {
  const incoming = {
    id: a.toUpperCase(),
    share: c,
    work: d,
    workTitle: "Rate limit the CSV export",
    project: b,
    projectName: "acme-api",
    askerId: c,
    askerName: "Mira",
    mode: "auto",
    note: "Keep the existing headers",
    isOwn: false,
    agent: null,
    agentName: null,
    changesVisible: true,
    expiresAt: "2026-12-18T00:00:00Z",
  };
  const state = parseHost({
    device: b,
    isSharing: true,
    supported: true,
    policies: {
      [c]: {
        acceptance: "people",
        people: [{ id: a, name: "Mira" }],
        agentLimit: null,
        maxAgents: 8,
        modes: ["alwaysAsk", "auto"],
        hours: { start: 540, end: 1080 },
      },
    },
    state: {
      online: true,
      teams: [
        {
          share: c,
          live: true,
          accepts: true,
          acceptsOwn: true,
          runningAgents: 1,
          maxAgents: null,
          planAgents: true,
          awakeWithLidClosed: false,
          asleep: false,
          projects: [b],
          problem: null,
          problemMessage: null,
        },
      ],
      incoming: [incoming],
      tasks: [
        {
          task: b,
          request: a,
          share: c,
          work: d,
          project: b,
          projectName: "acme-api",
          title: "Rate limit the CSV export",
          askerName: "Mira",
          mode: "auto",
          agent: null,
          agentName: "API lane",
          state: "executing",
          status: "applying",
          attention: "permission",
          isDraft: false,
          files: 3,
          added: 42,
          removed: 7,
          model: "claude-sonnet-5-5",
          failureCode: null,
          publishHoldup: "signed_out",
          pullRequestUrl: "https://github.com/acme/api/pull/19",
          pullRequestNumber: 19,
        },
      ],
      questions: [
        {
          question: a,
          task: b,
          work: d,
          agentName: "API lane",
          summary: "Run npm test",
          reason: "Runs the test suite.",
        },
      ],
      publishHoldups: { [b]: "signed_out" },
      holdsWork: true,
      isAnswering: false,
    },
  });

  assert.deepEqual(state.policies[c], {
    acceptance: "people",
    people: [{ id: a, name: "Mira" }],
    modes: ["alwaysAsk", "auto"],
    agentLimit: null,
    hours: { start: 540, end: 1080 },
    agent: null,
    model: "",
  });
  // The agent for teammates' requests: one the server hosts, or the policy isn't read; a model only with an agent.
  const chosen = (change: object) => parseHost({ policies: { [c]: { acceptance: "ask", people: [], modes: ["auto"], agentLimit: null, ...change } } }).policies[c];
  assert.deepEqual([chosen({ agent: "codex", model: "gpt-6.3-astra" })?.agent, chosen({ agent: "codex", model: "gpt-6.3-astra" })?.model], ["codex", "gpt-6.3-astra"]);
  assert.equal(chosen({ agent: "cursor" }), undefined);
  assert.equal(chosen({ model: "gpt-6.3-astra" })?.model, "");
  assert.equal(state.live.online, true);
  assert.equal(state.live.sleeping, false);
  assert.equal(state.live.holdsWork, true);
  assert.equal(state.live.teams[0]?.id, c);
  assert.equal(state.live.teams[0]?.live, true);
  assert.equal(state.live.teams[0]?.runningAgents, 1);
  assert.deepEqual(state.live.incoming, [parseAsk({ request: incoming })]);
  assert.equal(state.live.incoming[0]?.title, "Rate limit the CSV export");
  assert.equal(state.live.incoming[0]?.project, "acme-api");
  assert.equal(state.live.incoming[0]?.asker, "Mira");
  assert.equal(state.live.incoming[0]?.mode, "Auto");
  assert.equal(state.live.incoming[0]?.reviewers, true);
  assert.equal(state.live.incoming[0]?.note, "Keep the existing headers");
  assert.equal(state.live.tasks[0]?.status?.word, "Needs you");
  assert.equal(state.live.tasks[0]?.files, 3);
  assert.equal(state.live.tasks[0]?.added, 42);
  assert.equal(state.live.tasks[0]?.removed, 7);
  assert.equal(state.live.tasks[0]?.publishHoldup, "signed_out");
  assert.equal(state.live.tasks[0]?.pullRequestNumber, 19);
  assert.equal(state.live.questions[0]?.task, b);
  assert.equal(state.live.questions[0]?.reason, "Runs the test suite.");
  assert.equal(state.live.publishHoldups[b], "signed_out");
  assert.equal(parseAsk({ request: b })?.id, b);
});

test("unknown and malformed snapshots never enable hosting or manufacture a status or decision", () => {
  for (const value of [
    null,
    undefined,
    "yes",
    [],
    1,
    {
      supported: "yes",
      isSharing: 1,
      policies: {
        [a]: { acceptance: "future", people: [], modes: ["auto"] },
        [b]: { acceptance: "ask", people: [], modes: ["auto"], hours: { start: 60, end: 60 } },
      },
      state: {
        incoming: [null, {}, { id: "bad" }, { request: [] }],
        teams: {},
        tasks: "bad",
        online: "false",
        questions: [{ task: a, question: b }],
        publishHoldups: { [b]: "run gh auth login" },
        extra: "ignored",
      },
    },
  ]) {
    assert.deepEqual(parseHost(value), parseHost(null));
  }
  const unknown = parseHostState({
    tasks: [{ task: b, status: "future", publishHoldup: "unknown_holdup", pullRequestUrl: "javascript:alert(1)" }],
  });
  assert.equal(unknown.tasks[0]?.status, null);
  assert.equal(unknown.tasks[0]?.publishHoldup, null);
  assert.equal(unknown.tasks[0]?.pullRequestUrl, null);
  assert.equal(parseAsk({ request: { id: b, mode: "future" } })?.mode, undefined);
  assert.equal(parseAsk({ request: "bad" }), null);
  assert.equal(hostError("offline").includes("connection"), true);
  assert.equal(hostError("untrusted"), hostError(null));
});

test("policy validates acceptance, people, modes, minutes-after-midnight hours including overnight, and optional agent limits", () => {
  for (const agentLimit of [0, -1, NaN, 1.2, 1001]) assert.ok(policyProblem({ ...policy, agentLimit }));
  for (const agentLimit of [null, 1, 1000]) assert.equal(policyProblem({ ...policy, agentLimit }), null);
  for (const [start, end] of [
    [1440, 0],
    [60, 60],
    [0, 1440],
    [-1, 300],
    [120, 210.5],
  ] as const) {
    assert.ok(policyProblem({ ...policy, hours: { start, end } }));
  }
  assert.equal(policyProblem({ ...policy, hours: { start: 22 * 60, end: 6 * 60 } }), null);
  assert.equal(policyProblem({ ...policy, hours: { start: 9 * 60, end: 18 * 60 } }), null);
  assert.ok(policyProblem({ ...policy, modes: [] }));
  assert.ok(policyProblem({ ...policy, acceptance: "people" }));
  assert.ok(policyProblem({ ...policy, acceptance: "people", people: [{ id: "bad", name: "Mira" }] }));
  assert.equal(policyProblem({ ...policy, acceptance: "people", people: [{ id: a, name: "Mira" }] }), null);
});

test("unrecognized sharing answers fail closed and real hostSharingRead responses parse cleanly", () => {
  assert.throws(() => parseAccess({}));
  assert.throws(() => parseAccess({ hostSharing: { limited: "false", people: [] } }));
  assert.throws(() => parseAccess({ hostSharing: { limited: true, people: [{ user: "bad" }] } }));
  assert.deepEqual(
    parseAccess({
      hostSharing: {
        share: c,
        limited: true,
        people: [{ user: a.toUpperCase(), name: "Mira", role: "editor" }],
        notSharedBy: [],
      },
    }),
    { limited: true, people: [a] },
  );
  assert.deepEqual(parseAccess({ hostSharing: { share: c, limited: false, people: [] } }), {
    limited: false,
    people: [],
  });
});

test("publish preflight and holdup copy stay plain and never show shell commands", () => {
  const preflight = parsePublishPreflight({
    remoteHost: "github.com",
    gitHubStatus: "notSignedIn",
    usesSSH: false,
    blocker: "signed_out",
  });
  assert.deepEqual(preflight, {
    remoteHost: "github.com",
    gitHubStatus: "notSignedIn",
    usesSSH: false,
    blocker: "signed_out",
  });
  for (const holdup of PUBLISH_HOLDUPS) {
    const info = publishHoldupInfo(holdup);
    assert.ok(info.title.length > 0);
    assert.ok(info.detail.length > 0);
    assert.ok(!info.detail.includes("gh auth login"));
    assert.ok(!info.detail.includes("brew install"));
    assert.ok(!info.detail.includes("!"));
    assert.ok(!info.detail.includes("—"));
  }
  assert.equal(publishHoldupInfo("signed_out").recovery, "signIn");
  const bitbucket = publishHoldupInfo("signed_out", "bitbucket.org");
  assert.deepEqual([bitbucket.title, bitbucket.recovery], ["Publish doesn’t work with Bitbucket", null]);
  assert.equal(publishHoldupInfo("signed_out", "github.com").title, "Sign in to GitHub to finish publishing");
  assert.equal(publishHoldupInfo("signed_out", "git.acme.com").title, "Sign in to git.acme.com to finish publishing");
  assert.equal(publishHoldupInfo("github_cli_missing").recovery, "installCli");
});

test("hosting that's on with no team says why: no folder here, no role, no project, or teams that couldn't load", () => {
  const link = (share: string, project: string, name: string, role: string, localProjectIds?: string[]) => ({
    share, project, name, teamTitle: "Check app", role, ...(localProjectIds ? { localProjectIds } : {}),
  });
  const idle = { online: false, teams: [] as unknown[] };
  const base = { enabled: true, live: idle, teamProjects: [link(a, b, "vixentio-check-app", "editor", [])], teamError: null };

  // The owner's case on 2026-12-20: an editor in the team, but no registered folder is a clone of its repository.
  assert.equal(
    hostingIdleReason(base),
    "Hosting waits for a team project’s folder. Add a clone of vixentio-check-app in Projects.",
  );
  // An older answer without local matches reads the same.
  assert.equal(hostingIdleReason({ ...base, teamProjects: [link(a, b, "web", "owner")] }), "Hosting waits for a team project’s folder. Add a clone of web in Projects.");
  // Names are listed once each, at most three, viewers' projects left out.
  assert.equal(
    hostingIdleReason({ ...base, teamProjects: [
      link(a, b, "one", "editor", []), link(c, d, "one", "owner", []), link(a, c, "two", "editor", []),
      link(a, d, "three", "owner", []), link(c, a, "four", "editor", []), link(c, b, "hidden", "viewer", []),
    ] }),
    "Hosting waits for a team project’s folder. Add a clone of one, two, three or another team project in Projects.",
  );
  assert.equal(
    hostingIdleReason({ ...base, teamProjects: [link(a, b, "web", "viewer", [c])] }),
    "You can host only for teams where you’re an editor or owner.",
  );
  assert.equal(hostingIdleReason({ ...base, teamProjects: [] }), "None of your teams has a project yet. One you join shows here.");
  assert.equal(
    hostingIdleReason({ ...base, teamError: "Vix Code can’t reach Vixentio." }),
    "Hosting couldn’t load your teams. Vix Code can’t reach Vixentio.",
  );

  // A folder matches: the engine is opening its presence, so nothing is claimed here.
  assert.equal(hostingIdleReason({ ...base, teamProjects: [link(a, b, "web", "editor", [c])] }), null);
  // Off, online, or a team reported (its own problem says why): no reason.
  assert.equal(hostingIdleReason({ ...base, enabled: false }), null);
  assert.equal(hostingIdleReason({ ...base, live: { online: true, teams: [] } }), null);
  assert.equal(hostingIdleReason({ ...base, live: { online: false, teams: [{}] } }), null);
});
