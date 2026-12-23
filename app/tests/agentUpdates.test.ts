import assert from "node:assert/strict";
import test from "node:test";

import { createAgentUpdates } from "../src/agentUpdatesStore.ts";
import { agentUpdateWords, cardAgents, namesList, parseAgentUpdates, type AgentUpdate } from "../src/model/agentUpdates.ts";

const claude = {
  agent: "claudeCode", installed: "2.1.3", newest: "2.1.9", method: "own", state: "available", why: null, canUpdate: true, selfOff: false, command: "claude update",
};
const answer = (agents: unknown[], more: object = {}) => ({ automatic: true, seen: true, checking: false, checkedAt: 1, agents, ...more });
const words = (change: Partial<AgentUpdate>) => agentUpdateWords({ ...claude, ...change } as AgentUpdate);

test("the core's answer is read defensively, and a version is only ever a plain version", () => {
  assert.equal(parseAgentUpdates(null), null);
  assert.equal(parseAgentUpdates({ agents: [] }), null);
  const read = parseAgentUpdates(answer([claude, null, { ...claude, state: "new word" }, { ...claude, agent: "codex", newest: "9.9.9; id", installed: 4 }]))!;
  assert.deepEqual(read.agents.map((each) => [each.agent, each.installed, each.newest]), [["claudeCode", "2.1.3", "2.1.9"], ["codex", null, null]]);
});

test("each state is a few words, and Update shows only where Vix Code can run it", () => {
  assert.deepEqual(words({}), { state: "2.1.9 is out", line: null, tone: "quiet", button: true, command: null });
  assert.equal(words({ state: "upToDate" }).state, "Up to date");
  assert.deepEqual(words({ state: "updating" }), { state: "Updating to 2.1.9…", line: null, tone: "busy", button: false, command: null });
  assert.equal(words({ state: "updated", installed: "2.1.9" }).state, "Updated to 2.1.9");
  assert.equal(words({ state: "unknown", newest: null }).state, "Couldn’t check for a newer version");
  assert.match(words({ state: "waiting" }).state, /until nothing is using it/);
  assert.match(words({ selfOff: true }).line!, /waits for you/);
  const failed = words({ state: "failed", why: "failed" });
  assert.deepEqual([failed.tone, failed.button, failed.command], ["danger", true, "claude update"]);
  assert.equal(failed.state, "Update failed");
  assert.match(failed.line!, /still use the version you have/);
  // A word this window doesn't know still says something true.
  assert.equal(words({ state: "failed", why: "another" }).line, failed.line);
  assert.deepEqual([words({ state: "failed", why: "unreadable" }).button, words({ state: "failed", why: "unchanged" }).tone], [false, "quiet"]);
});

test("a copy Vix Code leaves alone says why, with the command to copy", () => {
  for (const why of ["unknownInstall", "managerNotRun", "notWritable", "toolMissing"]) {
    const line = words({ canUpdate: false, why });
    assert.deepEqual([line.button, line.command], [false, "claude update"], why);
    assert.equal(line.state, "2.1.9 is out", why);
    assert.match(line.line!, /\w/, why);
  }
  assert.equal(words({ canUpdate: false, why: "unsafePlace", state: "unknown", newest: null }).command, null);
  assert.equal(words({ canUpdate: false, why: "updatesOff" }).command, null);
  // Nothing newer: nothing to explain.
  assert.equal(words({ canUpdate: false, why: "unknownInstall", state: "upToDate" }).line, null);
  // The reason stands alone when no newer version is known.
  assert.equal(words({ canUpdate: false, why: "unsafePlace", state: "unknown", newest: null }).state, "");
});

test("the card shows once, and only when there's an agent it would update", () => {
  const read = (more: object, agents: unknown[] = [claude]) => cardAgents(parseAgentUpdates(answer(agents, { seen: false, ...more })));
  assert.deepEqual(read({}), ["claudeCode"]);
  assert.deepEqual(read({ seen: true }), []);
  assert.deepEqual(read({ automatic: false }), []);
  assert.deepEqual(read({}, [{ ...claude, canUpdate: false }, { ...claude, selfOff: true }]), []);
  assert.deepEqual(cardAgents(null), []);
  assert.deepEqual([namesList(["A"]), namesList(["A", "B"]), namesList(["A", "B", "C"]), namesList(["A", "B", "C", "D"])], ["A", "A and B", "A, B and C", "A, B and 2 more"]);
});

test("the window looks once when the core hasn't, and an updated agent's models are asked for again", async () => {
  const asked: string[] = [], changed: string[] = [];
  let push: (status: unknown) => void = () => {};
  const store = createAgentUpdates({
    status: async () => answer([], { checkedAt: null }),
    check: async (pressed) => { asked.push(`check ${pressed}`); return answer([claude]); },
    update: async (agent) => { asked.push(agent); throw { reason: "agentBusy", message: "It's running." }; },
    set: async (automatic) => answer([claude], { automatic }),
    onStatus: async (handler) => { push = handler; return () => {}; },
  }, (error) => (error as { message: string }).message);
  store.onChanged((agent) => changed.push(agent));
  await store.open(false, 2);
  await store.open(true, 2);
  assert.deepEqual(asked, ["check false"]);
  await store.update("claudeCode");
  assert.deepEqual(store.get().problem, { agent: "claudeCode", words: "It's running." });
  push(answer([{ ...claude, state: "updating" }]));
  assert.deepEqual(changed, []);
  push(answer([{ ...claude, state: "updated", installed: "2.1.9" }]));
  push(answer([{ ...claude, state: "updated", installed: "2.1.9" }]));
  assert.deepEqual(changed, ["claudeCode"]);
  await store.setAutomatic(false);
  assert.equal(store.get().updates?.automatic, false);
  assert.equal(store.get().problem, null);
});

test("with the switch off only Settings looks, and it looks again after a day", async () => {
  let checks = 0;
  const at = (checkedAt: number | null) => answer([claude], { automatic: false, checkedAt });
  const store = createAgentUpdates({
    status: async () => at(null), check: async () => { checks += 1; return at(1_000); },
    update: async () => null, set: async () => null, onStatus: async () => () => {},
  }, () => "");
  await store.open(false, 2_000);
  assert.equal(checks, 0);
  await store.open(true, 2_000);
  await store.open(true, 3_000);
  assert.equal(checks, 1);
  await store.open(true, 90_000_000);
  assert.equal(checks, 2);
});
