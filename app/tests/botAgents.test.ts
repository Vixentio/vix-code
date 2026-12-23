import assert from "node:assert/strict";
import { test } from "node:test";

import { parseAgents } from "../src/model/agents.ts";
import { agentProblem, agentReadsWords, botAgentRefusal, writtenBy } from "../src/model/botAgents.ts";
import { conversation, draftOf, formOf, formProblem, localBotRefusalTone, localBotWords, parseBotMessage, parseLocalBot, prefillFrom, recentRuns } from "../src/model/localBots.ts";

const BOT = "7c3a1f9e-0000-4000-8000-000000000001";
const entry = (kind: string, name: string, level: string) => ({
  kind, name, level, installed: true, supported: true, version: "9.0.0", status: "runs", models: [],
  capabilities: { shell: true, publish: true, steer: true, resume: true },
});
const agents = parseAgents({ agents: [entry("claudeCode", "Claude Code", "asksFirst"), entry("codex", "Codex", "asksFirst"), entry("hermes", "Hermes", "sandboxed")] });
const bot = (extra: Record<string, unknown> = {}) => parseLocalBot({
  id: BOT, name: "Brief", sources: [{ kind: "git" }, { kind: "github" }], schedule: { cadence: "manual" }, quiet: { from: "22:00", to: "08:00" }, dailyCap: 2,
  face: { seed: "x" }, state: "idle", ...extra,
})!;

test("a bot from before the choice is on Claude Code with Vixentio's own pick, and says so when it's saved", () => {
  const old = bot();
  assert.deepEqual([old.agent, old.model, old.newer], ["claudeCode", "", undefined]);
  const draft = draftOf(formOf(old));
  assert.equal(draft.agent, "claudeCode");
  assert.equal("model" in draft, false);
  const chosen = bot({ agent: "opencode", model: "openai/gpt-6" });
  assert.deepEqual([draftOf(formOf(chosen)).agent, draftOf(formOf(chosen)).model], ["opencode", "openai/gpt-6"]);
  // Something that isn't an agent's word is a newer record: shown, never saved over.
  assert.equal(bot({ agent: "../x" }).newer, true);
});

test("an agent that works without asking gets no bot that reads what strangers write", () => {
  assert.equal(agents.length, 3);
  const strangers = [[{ kind: "github" }], [{ kind: "account" }], [{ kind: "git" }, { kind: "account" }]];
  for (const sources of strangers) {
    assert.match(botAgentRefusal("hermes", agents, sources)!, /^Hermes works without asking/);
    assert.equal(botAgentRefusal("codex", agents, sources), null);
  }
  assert.equal(botAgentRefusal("hermes", agents, [{ kind: "git" }, { kind: "vercel" }, { kind: "vixentio" }]), null);
  // An account added later: the save says it before Rust and the engine do.
  const form = { ...formOf(bot({ agent: "hermes", sources: [{ kind: "git" }] })), project: null };
  assert.equal(formProblem(form, [], agents), null);
  assert.match(formProblem({ ...form, sources: [...form.sources, { kind: "account", toolkit: "gmail", account: "ca_1" }] }, [], agents)!, /^Hermes works without asking/);
});

test("refusals and failed runs name the bot's own agent", () => {
  assert.match(localBotWords({ reason: "agentNotInstalled" }, "Codex"), /^Codex isn’t installed/);
  assert.match(localBotWords({ reason: "agentNotInstalled" }), /^Claude Code isn’t installed/);
  assert.equal(localBotRefusalTone({ reason: "agentNotForAccounts" }), "needs-you");
  const failed = bot({ agent: "codex", lastRunAt: 1_000, lastOutcome: "failed", problem: "usageLimited" });
  const [item] = conversation([], recentRuns(failed, [], []), "Codex");
  assert.ok(item!.kind === "marker" && /^The run at \d\d:\d\d failed\. Your Codex usage limit is reached\./.test(item!.text));
  // No credit is no limit: the provider is named, and nothing is promised to reset.
  const left = "DeepSeek says this account has no credit or quota left. Add credit there, or choose another model.";
  assert.equal(agentProblem("noCredit", "OpenCode", { said: left }), left);
  assert.match(agentProblem("noCredit", "OpenCode")!, /^OpenCode says this account has no credit/);
  // A reason this window doesn't know, and a run that wrote, say nothing more.
  assert.ok(recentRuns(bot({ lastRunAt: 1_000, lastOutcome: "quiet", problem: "usageLimited" }), [], [])[0]!.problem === undefined);
});

test("a message says which agent and model wrote it, and an old one says nothing", () => {
  const message = (extra: Record<string, unknown>) => parseBotMessage({ id: BOT, at: 1, from: "bot", kind: "digest", text: "x", read: [], ...extra })!;
  assert.equal(writtenBy(message({}), agents), null);
  assert.match(writtenBy(message({ agent: "claudeCode", model: "claude-opus-5-6" }), agents)!, /^Claude Code · .*Opus/);
  assert.match(writtenBy(message({ agent: "codex", model: "gpt-6" }), agents)!, /^Codex · /);
  assert.equal(writtenBy(message({ agent: "codex" }), agents), "Codex");
  assert.equal(writtenBy(message({ agent: "opencode", model: "deepseek/deepseek-flash" }), agents), "OpenCode · DeepSeek Flash");
  assert.equal(writtenBy(message({ agent: "opencode", model: "anthropic/claude-opus-5-5" }), agents), "OpenCode · Opus 5.5");
  assert.equal(message({ agent: "a b", model: "<b>" }).agent, undefined);
});

test("only another agent than Claude Code works from what Vix Code reads, and work opens with the bot's agent", () => {
  assert.equal(agentReadsWords("claudeCode", agents), null);
  assert.match(agentReadsWords("codex", agents)!, /^Codex gets what Vix Code reads for it/);
  const filled = prefillFrom(bot({ agent: "codex", model: "gpt-6" }), { title: "Fix it", text: "The check fails." }, []);
  assert.deepEqual(filled.agent, { kind: "codex", model: "gpt-6" });
});
