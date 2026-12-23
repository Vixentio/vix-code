import assert from "node:assert/strict";
import { test } from "node:test";

import {
  agentReadiness, botsCardShown, CHECKLIST_KEY, BOTS_CARD_KEY, HOSTING_TEAM_KEY, checklist, checklistPreference,
  checklistShown, hideChecklist, onboardingFacts, pickHostingTeam, rememberChecklistDone, rememberedHostingTeam,
  rememberHostingTeam, showChecklist, skipBotsCard, type AgentReadiness, type GitHubReadiness, type OnboardingFacts,
} from "../src/model/onboarding.ts";
import type { AgentInfo } from "../src/model/agents.ts";
import type { AgentProfiles } from "../src/model/laneOptions.ts";
import { newRequest, type Lane, type Request } from "../src/model/request.ts";
import { apply, newThread, type Thread } from "../src/model/thread.ts";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function thread(id: string, status: string, extra: Record<string, unknown> = {}): Thread {
  return apply(newThread(id, "p1", "Shop", "Do it", 1000), "thread.task", { task: `task-${id}`, status, ...extra }, 1010);
}

function lane(laneThread: Thread): Lane {
  return {
    id: "main", threadId: laneThread.id, name: "Claude", responsibility: "implement", writes: true, brief: "", dependsOn: [],
    dependsOnLaneIds: [], areas: [], started: true, thread: laneThread,
  };
}

function request(n: number, status: string, more: Partial<Request> = {}): Request {
  return { ...newRequest(uuid(n), "p1", "Shop", "Fix it", 1000), phase: "active", lanes: [lane(thread(uuid(100 + n), status, { files: 2 }))], ...more };
}

const facts = (more: Partial<OnboardingFacts> = {}): OnboardingFacts => ({
  projects: 0, requests: 0, reviewed: false, toReview: null, bots: 0, signedIn: false, ...more,
});

/** A stand-in for the webview's storage. */
function storage(seed: Record<string, string> = {}) {
  const values = new Map(Object.entries(seed));
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value), values };
}

test("a new window starts with nothing done, in the order the work goes: folder, request, review, bot", () => {
  const list = checklist(facts());
  assert.deepEqual(list.steps.map((step) => [step.id, step.done]), [
    ["project", false], ["request", false], ["review", false], ["bot", false], ["account", false],
  ]);
  assert.deepEqual([list.done, list.total, list.complete], [0, 4, false]);
  assert.deepEqual(list.steps.map((step) => step.title), [
    "Add a project", "Start a request", "Review a change", "Make a bot", "Sign in to Vixentio",
  ]);
});

test("each step is done only when the window's own state says so", () => {
  const list = checklist(facts({ projects: 2, requests: 1, reviewed: false, bots: 0, signedIn: true }));
  assert.deepEqual(list.steps.map((step) => step.done), [true, true, false, false, true]);
  assert.deepEqual([list.done, list.total], [2, 4]);
});

test("signing in is optional: listed, never counted, and never holding the list open", () => {
  const list = checklist(facts({ projects: 1, requests: 1, reviewed: true, bots: 1, signedIn: false }));
  const account = list.steps.find((step) => step.id === "account")!;
  assert.equal(account.optional, true);
  assert.equal(account.done, false);
  assert.deepEqual([list.done, list.total, list.complete], [4, 4, true]);
  assert.match(account.detail, /team/);
});

test("an engine that doesn't run bots leaves the bot step out rather than leaving it undoable", () => {
  const list = checklist(facts({ bots: null }));
  assert.equal(list.steps.some((step) => step.id === "bot"), false);
  assert.equal(list.total, 3);
});

test("before the core says whether there's an account, the sign-in step isn't listed", () => {
  assert.equal(checklist(facts({ signedIn: null })).steps.some((step) => step.id === "account"), false);
});

test("each open step offers the one action that does it, and a done step offers none", () => {
  const list = checklist(facts({ toReview: uuid(7) }));
  assert.deepEqual(list.steps.map((step) => step.action), [
    { kind: "addProject" }, { kind: "newRequest" }, { kind: "review", request: uuid(7) }, { kind: "newBot" }, { kind: "signIn" },
  ]);
  assert.ok(checklist(facts({ projects: 1, signedIn: true })).steps.filter((step) => step.done).every((step) => step.action === null));
});

test("with nothing to review yet, the review step says when it can be done and offers nothing to press", () => {
  const review = checklist(facts()).steps.find((step) => step.id === "review")!;
  assert.equal(review.action, null);
  assert.match(review.detail, /finishes/);
  const ready = checklist(facts({ toReview: uuid(3) })).steps.find((step) => step.id === "review")!;
  assert.notEqual(ready.detail, review.detail);
});

test("the words are plain: no exclamation marks, em dashes, or first and only", () => {
  for (const step of checklist(facts({ toReview: uuid(1) })).steps.concat(checklist(facts()).steps)) {
    for (const words of [step.title, step.detail]) {
      assert.doesNotMatch(words, /[!—]|\bfirst\b|\bonly\b/i, words);
    }
  }
});

test("facts come from the window: folders, requests, a change taken to Review, the newest change waiting, bots, the account", () => {
  const waiting = request(1, "needsReview");
  const older = request(2, "needsReview");
  const reviewed = request(3, "complete", { publication: { title: "Fix it", body: "", draft: false, status: "ready" } });
  const working = request(4, "applying");
  const requests = Object.fromEntries([waiting, older, reviewed, working].map((r) => [r.id, r]));
  const got = onboardingFacts({
    projects: [{}, {}], order: [working.id, waiting.id, older.id, reviewed.id], requests,
    bots: { available: true, count: 2 }, signedIn: false,
  });
  assert.deepEqual(got, { projects: 2, requests: 4, reviewed: true, toReview: waiting.id, bots: 2, signedIn: false });
});

test("a change that already went to Review isn't offered again, and nothing waiting means no target", () => {
  const taken = request(1, "needsReview", { publication: { title: "Fix it", body: "", draft: false, status: "ready" } });
  const got = onboardingFacts({ projects: [{}], order: [taken.id], requests: { [taken.id]: taken }, bots: { available: false, count: 0 }, signedIn: null });
  assert.deepEqual([got.reviewed, got.toReview, got.bots, got.signedIn], [true, null, null, null]);
});

test("the list shows until it is hidden or done, and done is remembered so it never comes back", () => {
  const prefs = storage();
  const open = checklist(facts({ projects: 1 }));
  assert.equal(checklistPreference(prefs), null);
  assert.equal(checklistShown(open, checklistPreference(prefs)), true);
  hideChecklist(prefs);
  assert.equal(prefs.values.get(CHECKLIST_KEY), "hidden");
  assert.equal(checklistShown(open, checklistPreference(prefs)), false);

  const later = storage();
  const complete = checklist(facts({ projects: 1, requests: 1, reviewed: true, bots: 1 }));
  assert.equal(checklistShown(complete, checklistPreference(later)), false);
  rememberChecklistDone(later);
  assert.equal(checklistPreference(later), "done");
  // A request removed later doesn't bring the list back.
  assert.equal(checklistShown(open, checklistPreference(later)), false);
});

test("showing an unfinished list clears Hide and keeps normal completion", () => {
  const prefs = storage({ [CHECKLIST_KEY]: "hidden", [BOTS_CARD_KEY]: "skipped" });
  const open = checklist(facts({ projects: 1 }));
  showChecklist(prefs, open);
  assert.equal(checklistPreference(prefs), null);
  assert.equal(checklistShown(open, checklistPreference(prefs)), true);
  assert.equal(botsCardShown(prefs), false);
  const finished = checklist(facts({ projects: 1, requests: 1, reviewed: true, bots: null }));
  assert.equal(checklistShown(finished, checklistPreference(prefs)), false);
});

test("showing an already complete list overrides both Hide and automatic dismissal until hidden again", () => {
  const list = checklist(facts({ projects: 1, requests: 1, reviewed: true, bots: 1, signedIn: false }));
  for (const previous of ["hidden", "done"]) {
    const prefs = storage({ [CHECKLIST_KEY]: previous });
    showChecklist(prefs, list);
    assert.equal(checklistShown(list, checklistPreference(prefs)), true);
    assert.equal(list.done, list.total);
    hideChecklist(prefs);
    assert.equal(checklistShown(list, checklistPreference(prefs)), false);
  }
});

test("an unreadable or unknown preference shows the list, and storage that refuses a write is harmless", () => {
  assert.equal(checklistPreference(storage({ [CHECKLIST_KEY]: "maybe" })), null);
  assert.equal(checklistPreference(undefined), null);
  const refusing = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } };
  assert.equal(checklistPreference(refusing), null);
  assert.doesNotThrow(() => hideChecklist(refusing));
  assert.doesNotThrow(() => showChecklist(refusing, checklist(facts())));
  assert.doesNotThrow(() => rememberChecklistDone(refusing));
  assert.doesNotThrow(() => skipBotsCard(refusing));
  assert.equal(botsCardShown(refusing), true);
});

test("the empty Bots card shows until Skip, which is remembered as Hide is", () => {
  const prefs = storage();
  assert.equal(botsCardShown(prefs), true);
  skipBotsCard(prefs);
  assert.equal(prefs.values.get(BOTS_CARD_KEY), "skipped");
  assert.equal(botsCardShown(prefs), false);
  assert.equal(botsCardShown(undefined), true);
});

const agentInfo = (kind: string, name: string, more: Partial<AgentInfo> = {}): AgentInfo => ({
  kind, name, adapter: "cli", installed: true, version: "1.0.0", supported: true, minimumVersion: null,
  capabilities: { edit: true, shell: true, publish: true, vixentioTools: true }, claudeModels: false, models: [],
  note: null, status: "runs", install: null, options: { efforts: [], thinking: false, fast: false }, laneOptions: false,
  level: null, signIn: null, usualSignIn: false, website: null, command: null,
  ...more,
});

test("agentReadiness uses Settings › Agents and AI accounts without probing", () => {
  assert.deepEqual(agentReadiness(null, null), { state: "checking", name: null });
  assert.deepEqual(agentReadiness([agentInfo("claudeCode", "Claude Code", { installed: false, supported: false })], null),
    { state: "notInstalled", name: null });
  // Non-runnable agents installed locally don't count as a ready coding agent.
  assert.deepEqual(agentReadiness([
    agentInfo("claudeCode", "Claude Code", { installed: false, supported: false }),
    agentInfo("aider", "Aider", { status: "found", installed: true, supported: false }),
  ], null), { state: "notInstalled", name: null });
  assert.deepEqual(agentReadiness([agentInfo("claudeCode", "Claude Code", { installed: true, supported: false })], null),
    { state: "needsUpdate", name: "Claude Code" });
  // Claude Code installed and supported without profiles entry counts as ready.
  assert.deepEqual(agentReadiness([agentInfo("claudeCode", "Claude Code")], []), { state: "ready", name: null });
  // When every usable agent reports profiles and none is signed in, flag sign-in.
  const signedOutCodex: AgentProfiles[] = [{ agent: "codex", profiles: [{ id: "default", name: null, signedIn: false }] }];
  assert.deepEqual(agentReadiness([agentInfo("codex", "Codex")], signedOutCodex), { state: "notSignedIn", name: "Codex" });
  const signedInCodex: AgentProfiles[] = [{ agent: "codex", profiles: [{ id: "default", name: null, signedIn: true }] }];
  assert.deepEqual(agentReadiness([agentInfo("codex", "Codex")], signedInCodex), { state: "ready", name: null });
  // A company's cloud counts as ready until the person's own check says otherwise.
  const provider = { kind: "vertex" as const, region: "global", name: "acme-dev", signIn: "gcloud auth application-default login" };
  const cloud = (extra: object): AgentProfiles[] => [{ agent: "codex", profiles: [{ id: "default", name: null, signedIn: false }, { id: "a", name: "Acme", signedIn: false, provider, ...extra }] }];
  assert.equal(agentReadiness([agentInfo("codex", "Codex")], cloud({})).state, "ready");
  assert.equal(agentReadiness([agentInfo("codex", "Codex")], cloud({ check: { state: "signIn", message: "" } })).state, "notSignedIn");
});

test("Getting started checks agent, project and gh blockers, each with its one fixing action", () => {
  const blocked = checklist(facts({ agent: "notInstalled", github: "missing", projects: 0 }));
  assert.deepEqual(blocked.steps.slice(0, 3).map((s) => [s.id, s.done, s.action]), [
    ["agent", false, { kind: "openSettings", section: "agents" }],
    ["project", false, { kind: "addProject" }],
    ["github", false, { kind: "githubRecover", action: "installCli" }],
  ]);

  const signIns = checklist(facts({ agent: "notSignedIn", agentName: "Codex", github: "signedOut", projects: 1 }));
  assert.deepEqual(signIns.steps.slice(0, 3).map((s) => [s.id, s.title, s.action]), [
    ["agent", "Sign in to Codex", { kind: "openSettings", section: "accounts" }],
    ["project", "Add a project", null],
    ["github", "Sign in to GitHub", { kind: "githubRecover", action: "signIn" }],
  ]);

  const ready = checklist(facts({ agent: "ready", github: "ready", projects: 1 }));
  assert.deepEqual(ready.steps.slice(0, 3).map((s) => [s.id, s.done, s.action]), [
    ["agent", true, null],
    ["project", true, null],
    ["github", true, null],
  ]);
});

test("Invite your team appears only when signed in and owning a team, and stays optional", () => {
  assert.equal(checklist(facts({ signedIn: false, ownsTeam: true })).steps.some((s) => s.id === "inviteTeam"), false);
  assert.equal(checklist(facts({ signedIn: true, ownsTeam: false })).steps.some((s) => s.id === "inviteTeam"), false);

  const owner = checklist(facts({ signedIn: true, ownsTeam: true, teamInvited: false }));
  const invite = owner.steps.find((s) => s.id === "inviteTeam")!;
  assert.equal(invite.title, "Invite your team");
  assert.equal(invite.optional, true);
  assert.equal(invite.done, false);
  assert.deepEqual(invite.action, { kind: "openSettings", section: "account" });

  const done = checklist(facts({ signedIn: true, ownsTeam: true, teamInvited: true }));
  const inviteDone = done.steps.find((s) => s.id === "inviteTeam")!;
  assert.equal(inviteDone.done, true);
  assert.equal(inviteDone.action, null);
});

test("all new Getting started states use plain words without exclamation marks, em dashes, first or only", () => {
  const agentStates: AgentReadiness[] = ["checking", "ready", "notInstalled", "needsUpdate", "notSignedIn"];
  const ghStates: GitHubReadiness[] = ["checking", "ready", "missing", "signedOut"];
  for (const agent of agentStates) {
    for (const github of ghStates) {
      const list = checklist(facts({ agent, agentName: "Codex", github, signedIn: true, ownsTeam: true }));
      for (const step of list.steps) {
        for (const words of [step.title, step.detail]) {
          assert.doesNotMatch(words, /[!—]|\bfirst\b|\bonly\b/i, words);
        }
      }
    }
  }
});

test("Hosting team picker remembers the last chosen team and falls back when absent", () => {
  const prefs = storage();
  const teams = new Map([["t1", "Kiln Coffee"], ["t2", "Acme"]]);
  assert.equal(rememberedHostingTeam(prefs), "");
  assert.equal(pickHostingTeam(teams, rememberedHostingTeam(prefs), "t1"), "t1");

  rememberHostingTeam(prefs, "t2");
  assert.equal(prefs.values.get(HOSTING_TEAM_KEY), "t2");
  assert.equal(rememberedHostingTeam(prefs), "t2");
  assert.equal(pickHostingTeam(teams, rememberedHostingTeam(prefs), "t1"), "t2");

  // If the remembered team is no longer in the list, fall back cleanly.
  const withoutT2 = new Map([["t1", "Kiln Coffee"]]);
  assert.equal(pickHostingTeam(withoutT2, rememberedHostingTeam(prefs), "t1"), "t1");
  assert.equal(pickHostingTeam(new Map(), rememberedHostingTeam(prefs), undefined), undefined);

  // Storage that refuses writes doesn't throw.
  const refusing = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } };
  assert.equal(rememberedHostingTeam(refusing), "");
  assert.doesNotThrow(() => rememberHostingTeam(refusing, "t2"));
});
