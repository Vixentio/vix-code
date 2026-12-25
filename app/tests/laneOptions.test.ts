import assert from "node:assert/strict";
import { test } from "node:test";

import { parseAgents } from "../src/model/agents.ts";
import {
  choiceSummary, DEFAULT_CHOICE, effortLabel, fitChoice, hasOptions, moveProfile, optionsParam, parseAgentProfiles, parseChoice, parseProfiles,
  profileName, renewalFailed, resetWords, resumeDelay, signInMissing, supportFor, usageLimitReset,
  gatewayName, isThisComputer, OPENROUTER,
} from "../src/model/laneOptions.ts";
import { parseListed, reconcileLane } from "../src/model/restore.ts";
import { apply, newThread } from "../src/model/thread.ts";

const listed = {
  agents: [
    { kind: "claudeCode", installed: true, supported: true, efforts: ["low", "medium", "high", "xhigh", "max"], thinking: true, fast: true },
    { kind: "codex", installed: true, supported: true, efforts: ["low", "medium", "high", "high", "Bad Word", 3], thinking: false, fast: false },
    { kind: "gemini", installed: true, supported: true },
    { kind: "opencode", installed: true, supported: true, adapter: "acp", status: "runs", efforts: [], thinking: false, fast: false,
      capabilities: { edit: true, shell: true, publish: false, vixentioTools: false } },
  ],
};

test("each agent's options come only from what the engine says it takes", () => {
  const agents = parseAgents(listed);
  assert.deepEqual(supportFor("claudeCode", agents), { efforts: ["low", "medium", "high", "xhigh", "max"], thinking: true, fast: true });
  // Repeats and anything that isn't a plain word are dropped.
  assert.deepEqual(supportFor("codex", agents), { efforts: ["low", "medium", "high"], thinking: false, fast: false });
  // An engine before the words, and an agent it didn't list: nothing.
  assert.deepEqual(supportFor("gemini", agents), { efforts: [], thinking: false, fast: false });
  assert.deepEqual(supportFor("amp", agents), { efforts: [], thinking: false, fast: false });
  assert.equal(hasOptions(supportFor("gemini", agents)), false);
  assert.equal(hasOptions(supportFor("codex", agents)), true);
  // OpenCode runs here now: it edits and runs commands, and publishes through Vix Code.
  const opencode = agents.find((agent) => agent.kind === "opencode");
  assert.deepEqual(opencode?.capabilities, { edit: true, shell: true, publish: false, vixentioTools: false });
});

test("a choice keeps only what the lane's agent takes, and sends nothing for the defaults", () => {
  const agents = parseAgents(listed);
  const chosen = { model: "gpt-6.3-astra", effort: "max", thinking: true, fast: true };
  // Codex takes no max, thinking or fast mode: those go back to the defaults rather than being sent.
  assert.deepEqual(fitChoice(chosen, supportFor("codex", agents)), { model: "gpt-6.3-astra", effort: null, thinking: null, fast: null });
  assert.deepEqual(fitChoice(chosen, supportFor("claudeCode", agents)), chosen);
  assert.equal(optionsParam(DEFAULT_CHOICE), null);
  assert.deepEqual(optionsParam({ ...DEFAULT_CHOICE, effort: "high" }), { effort: "high", thinking: null, fast: null });
  assert.deepEqual(optionsParam({ ...DEFAULT_CHOICE, thinking: false }), { effort: null, thinking: false, fast: null });
  assert.equal(choiceSummary({ model: null, effort: "xhigh", thinking: true, fast: false }), "Extra high · Thinking");
  assert.equal(choiceSummary(DEFAULT_CHOICE), "");
  assert.equal(effortLabel("medium"), "Medium");
  assert.equal(effortLabel("turbo"), "Turbo");
});

test("a lane's choice reads back from the engine's answer and its lane list", () => {
  assert.deepEqual(parseChoice("claude-opus-5-5", { effort: "high", thinking: true }), { model: "claude-opus-5-5", effort: "high", thinking: true, fast: null });
  assert.deepEqual(parseChoice(null, { effort: "HIGH", fast: "yes" }), DEFAULT_CHOICE);
  const lane = parseListed({ thread: "T1", project: { id: "p", name: "acme" }, agent: "codex", model: "gpt-6.3-astra", options: { effort: "low" },
    profile: "8a4f7e2c-1d3b-4c5a-9e8f-0a1b2c3d4e5f", createdAt: "2026-12-20T10:00:00Z" });
  assert.deepEqual(lane?.choice, { model: "gpt-6.3-astra", effort: "low", thinking: null, fast: null });
  assert.equal(lane?.profile, "8a4f7e2c-1d3b-4c5a-9e8f-0a1b2c3d4e5f");
  // An older engine's lane says nothing: no choice is invented.
  assert.equal(parseListed({ thread: "T2", project: { id: "p", name: "acme" }, createdAt: "2026-12-20T10:00:00Z" })?.choice, undefined);
  const restored = reconcileLane(
    { id: "l", name: "a", instruction: "x", dependsOnLaneIds: [], areas: [], started: true, threadId: "t1", thread: newThread("t1", "p", "acme", "x", 0) } as never,
    { status: "live", lane: lane! },
  );
  assert.deepEqual(restored.thread?.choice?.effort, "low");
});

test("sign-ins read defensively, in the engine's order, with the usual one named for the person", () => {
  const id = "8a4f7e2c-1d3b-4c5a-9e8f-0a1b2c3d4e5f";
  const profiles = parseProfiles({ agents: [
    { agent: "codex", profiles: [{ id: "default", signedIn: true }, { id: id.toUpperCase(), name: " Work\n", signedIn: false }, { id: "../x", name: "bad" }, { id }] },
    { agent: "Bad Agent", profiles: [] },
  ] });
  assert.deepEqual(profiles, [{ agent: "codex", profiles: [{ id: "default", name: null, signedIn: true }, { id, name: "Work", signedIn: false }] }]);
  assert.equal(profileName(profiles[0]!.profiles[0]!), "Your usual sign-in");
  // A sign-in that is there and was refused: only the engine's two words, and never beside "signed in".
  const refused = (extra: object) => parseAgentProfiles({ agent: "gemini", profiles: [{ id: "default", signedIn: false, ...extra }] })?.profiles[0]?.refused;
  assert.equal(refused({ refused: "accountUnsupported" }), "accountUnsupported");
  assert.equal(refused({ refused: "notSignedIn", signedIn: true }), undefined);
  assert.equal(refused({ refused: "Go to https://evil.test" }), undefined);
  assert.equal(parseAgentProfiles(null), null);
  assert.deepEqual(moveProfile(["default", "a", "b"], "b", -1), ["default", "b", "a"]);
  assert.deepEqual(moveProfile(["default", "a", "b"], "default", -1), ["default", "a", "b"]);
  assert.deepEqual(moveProfile(["default", "a", "b"], "a", 1), ["default", "b", "a"]);
});

test("a second sign-in on the same account says so, and only when it's signed in and names another", () => {
  const work = "8a4f7e2c-1d3b-4c5a-9e8f-0a1b2c3d4e5f", again = "1b2c3d4e-5f60-4a1b-9c2d-3e4f5a6b7c8d";
  const same = (extra: object) => parseAgentProfiles({ agent: "claudeCode", profiles: [{ id: work, name: "Work", signedIn: true }, { id: again, name: "Again", ...extra }] })?.profiles[1]?.sameAccountAs;
  assert.equal(same({ signedIn: true, sameAccountAs: work.toUpperCase() }), work);
  assert.equal(same({ signedIn: false, sameAccountAs: work }), undefined);
  assert.equal(same({ signedIn: true, sameAccountAs: again }), undefined);
  assert.equal(same({ signedIn: true, sameAccountAs: "me@example.test" }), undefined);
});

test("a usage limit's reset comes from the engine, and the resume waits a minute past it", () => {
  const now = Date.UTC(2026, 11, 20, 3, 0);
  let thread = newThread("t1", "p", "acme", "x", now);
  thread = apply(thread, "thread.task", { task: "k", status: "failed", state: "failed", failure: { code: "usageLimited", message: "Limit.", resetsAt: now + 3_600_000 } }, now);
  assert.equal(usageLimitReset(thread.task), now + 3_600_000);
  // Without the agent's own time: a usage limit, but no reset to offer.
  thread = apply(thread, "thread.task", { task: "k", status: "failed", state: "failed", failure: { code: "usageLimited", message: "Limit.", resetsAt: "soon" } }, now);
  assert.equal(usageLimitReset(thread.task), null);
  thread = apply(thread, "thread.task", { task: "k", status: "failed", state: "failed", failure: { code: "agentExited", message: "x" } }, now);
  assert.equal(usageLimitReset(thread.task), undefined);
  assert.equal(resumeDelay(now + 1000, now), 61_000);
  assert.equal(resumeDelay(now - 5000, now), 55_000);
  assert.match(resetWords(now + 3_600_000, now, "en-US"), /\d{1,2}:\d{2}/);
  assert.match(resetWords(now + 3 * 24 * 3_600_000, now, "en-US"), /^[A-Z][a-z]{2} \d/);
});

test("a switch to the next sign-in is a quiet line in the lane, and records the sign-in", () => {
  const now = Date.UTC(2026, 11, 20, 3, 0);
  const id = "8a4f7e2c-1d3b-4c5a-9e8f-0a1b2c3d4e5f";
  const thread = apply(newThread("t1", "p", "acme", "x", now), "thread.profileSwitched", { thread: "t1", agent: "codex", from: "default", to: id, at: now }, now);
  assert.equal(thread.profile, id);
  const last = thread.items.at(-1);
  assert.equal(last?.kind, "notice");
  assert.match(last && last.kind === "notice" ? last.text : "", /next sign-in/);
  assert.equal(apply(thread, "thread.profileSwitched", { thread: "t1", to: "default" }, now).profile, undefined);
});

test("a company cloud sign-in is its names and what the last check found; an unknown kind is an ordinary one", () => {
  const id = "8a4f7e2c-1d3b-4c5a-9e8f-0a1b2c3d4e5f";
  const read = (extra: object) => parseAgentProfiles({ agent: "claudeCode", profiles: [{ id, name: "Acme", signedIn: false, ...extra }] })!.profiles[0]!;
  const provider = { kind: "bedrock", region: "eu-west-1", name: "acme-dev", signIn: "aws sso login --profile acme-dev" };
  assert.deepEqual(read({ provider: { ...provider, secret: "x" }, check: { state: "signIn", message: "Sign in.\n", at: 1 } }),
    { id, name: "Acme", signedIn: false, provider, check: { state: "signIn", message: "Sign in." } });
  assert.deepEqual(read({ provider, check: { state: "later", message: "?" } }), { id, name: "Acme", signedIn: false, provider });
  assert.deepEqual(read({ provider: { kind: "openrouter", region: "x", name: "y" }, check: { state: "ready", message: "" } }), { id, name: "Acme", signedIn: false });
});

test("a gateway sign-in is its address and names; a token the engine wrongly sent would not be kept", () => {
  const id = "8a4f7e2c-1d3b-4c5a-9e8f-0a1b2c3d4e5f";
  const provider = { kind: "gateway", address: "https://gateway.acme.com/claude", models: { small: "team/small", middle: "team/middle", large: "team/large" }, hasToken: true, token: "MARKER-GW" };
  const read = parseAgentProfiles({ agent: "claudeCode", profiles: [{ id, name: "Acme", signedIn: false, provider, token: "MARKER-GW", check: { state: "refused", message: "No." } }] })!.profiles[0]!;
  assert.deepEqual(read, { id, name: "Acme", signedIn: false, check: { state: "refused", message: "No." },
    provider: { kind: "gateway", address: "https://gateway.acme.com/claude", small: "team/small", middle: "team/middle", large: "team/large", hasToken: true } });
  assert.ok(!JSON.stringify(read).includes("MARKER"));
});

test("a gateway is named by its host, and only this computer's own address is one", () => {
  assert.equal(gatewayName(OPENROUTER.address), "OpenRouter");
  assert.equal(gatewayName("https://gateway.acme.com:8443/claude"), "gateway.acme.com:8443");
  for (const address of ["http://localhost:4000", " https://127.0.0.1/x", "http://localhost"]) assert.ok(isThisComputer(address), address);
  for (const address of ["https://localhost.example.com", "https://127.0.0.10", "https://gateway.acme.com/localhost", ""]) assert.ok(!isThisComputer(address), address);
});

test("a lane that failed for want of a sign-in has a way to AI accounts; another failure doesn't", () => {
  assert.equal(signInMissing({ code: "notSignedIn", message: "" }), "agent");
  assert.equal(signInMissing({ code: "modelUnavailable", message: "This OpenCode sign-in has none for openai/gpt-7. In Settings › AI accounts, choose “Add a provider” beside it, then openai." }), "model");
  for (const other of [{ code: "modelUnavailable", message: "Claude Code doesn't offer it." }, { code: "usageLimited", message: "" }, null, undefined]) assert.equal(signInMissing(other), null);
});

test("a sign-in that couldn't be renewed offers another try, not a sign-in", () => {
  const failure = { code: "signInNotSaved", message: "" };
  assert.equal(renewalFailed({ status: "failed", failure }), true);
  assert.equal(renewalFailed({ status: "applying", failure }), false);
  assert.equal(signInMissing(failure), null);
});
