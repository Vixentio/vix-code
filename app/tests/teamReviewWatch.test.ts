import assert from "node:assert/strict";
import { test } from "node:test";

import { watchAgentChat, watchChangeShare, watchReviewWait, type AgentChatState, type ChangeShareState } from "../src/teamReviewWatch.ts";
import type { ReviewWait } from "../src/model/teamReview.ts";

const id = (n: number) => `44444444-4444-4444-8444-${String(n).padStart(12, "0")}`;
const work = id(10), share = id(11), project = id(12), teamProject = id(13), handle = id(14), run = id(15);
const flush = () => new Promise((resolve) => setImmediate(resolve));

function server(answers: Record<string, (body: Record<string, unknown>) => unknown>) {
  const calls: [string, Record<string, unknown>][] = [];
  const timers: (() => void)[] = [];
  return {
    calls, timers,
    clock: { schedule: (fn: () => void) => { timers.push(fn); return timers.length as unknown as ReturnType<typeof setTimeout>; }, cancel: () => undefined },
    call: async (action: string, body: Record<string, unknown>) => {
      calls.push([action, body]);
      const answer = answers[action];
      if (!answer) throw { reason: "unknown_action" };
      return answer(body);
    },
  };
}

const message = (status: string) => ({ id: id(20), status, body: "Rebase on main", createdAt: "2026-12-20T10:00:00Z",
  from: { label: "@ada-claude-chart", name: "Ada’s Claude" }, to: { id: handle, label: "@sam-codex-api", name: "Sam’s Codex", work } });
const settings = (inbound: string, source = "default") => ({ settings: { work, canManage: true, handles: [
  { id: handle, label: "@sam-codex-api", name: "Sam’s Codex", work, agent: null, inbound, replies: false, source }] } });

test("a request's agent chat reads its messages and policy, and decides only what's held", async () => {
  let held = true;
  const s = server({
    agentMessages: () => ({ messages: [message(held ? "held" : "delivered")], canDecide: true }),
    agentChatSettings: () => settings("hold"),
    agentMessageDecide: (body) => { held = false; return { message: message(body.deliver ? "delivered" : "discarded") }; },
  });
  let state: AgentChatState | undefined;
  const watch = watchAgentChat(work, s.call, (next) => { state = next; }, s.clock);
  await flush();
  assert.equal(state?.loaded, true);
  assert.equal(state?.messages[0]?.status, "held");
  assert.equal(state?.settings?.handles[0]?.inbound, "hold");
  assert.equal(await watch.decide(id(99), true), false);
  assert.equal(await watch.decide(id(20), true), true);
  assert.deepEqual(s.calls.find(([a]) => a === "agentMessageDecide")?.[1], { message: id(20), deliver: true });
  await flush();
  assert.equal(state?.messages[0]?.status, "delivered");
  assert.equal(await watch.decide(id(20), false), false, "decided already");
  watch.dispose();
});

test("a run's policy is set by whoever manages it, keeping its replies", async () => {
  const s = server({
    agentMessages: () => ({ messages: [], canDecide: true }),
    agentChatSettings: () => settings("hold"),
    agentChatSettingsSet: (body) => settings(String(body.inbound), "own"),
  });
  let state: AgentChatState | undefined;
  const watch = watchAgentChat(work, s.call, (next) => { state = next; }, s.clock);
  await flush();
  assert.equal(await watch.setPolicy(handle, "refuse"), true);
  assert.deepEqual(s.calls.find(([a]) => a === "agentChatSettingsSet")?.[1], { handle, inbound: "refuse", replies: false });
  assert.equal(state?.settings?.handles[0]?.source, "own");
  assert.equal(await watch.setPolicy(id(98), "accept"), false);
  watch.dispose();
});

test("an older server's refusal shows nothing of agents' messages", async () => {
  const s = server({});
  let state: AgentChatState | undefined;
  const watch = watchAgentChat(work, s.call, (next) => { state = next; }, s.clock);
  await flush();
  assert.equal(state?.loaded, true);
  assert.equal(state?.settings, null);
  assert.equal(state?.canDecide, false);
  watch.dispose();
});

const listed = (visible: boolean, changes: unknown[] = []) => ({ shown: true, settings: { visible, canSet: true }, changes });

test("a run's change share reads the switch, its team project once, and the project's review rule", async () => {
  const s = server({
    agentChangeList: () => listed(true, [{ agent: null, run, state: "available", files: 2, additions: 5, deletions: 1 }]),
    agentChangeSettings: () => ({ settings: { project: teamProject, visible: true, canSet: false } }),
    reviewRuleRead: (body) => ({ rule: { project: body.project, teammateReviewRequired: true } }),
  });
  let state: ChangeShareState | undefined;
  const watch = watchChangeShare({ work, share, project }, s.call, async () => undefined, (next) => { state = next; }, s.clock);
  await flush();
  assert.equal(state?.share?.kind, "on");
  assert.equal(state?.reviewRequired, true);
  assert.deepEqual(s.calls.map(([a, b]) => [a, b]), [
    ["agentChangeList", { work }], ["agentChangeSettings", { share, project }], ["reviewRuleRead", { project: teamProject }],
  ]);
  s.timers.shift()?.();
  await flush();
  assert.equal(s.calls.filter(([a]) => a === "agentChangeSettings").length, 1, "the team project is read once");
  watch.dispose();
});

test("turning the switch on goes through the core's question, and a no changes nothing", async () => {
  let answer: "yes" | "declined" | "teamOwnerOnly" = "declined";
  const asked: [string, string][] = [];
  const s = server({ agentChangeList: () => listed(false), agentChangeSettings: () => ({ settings: { project: teamProject } }), reviewRuleRead: () => ({}) });
  let state: ChangeShareState | undefined;
  const watch = watchChangeShare({ work, share, project }, s.call, async (team, owned) => {
    asked.push([team, owned]);
    if (answer !== "yes") throw { reason: answer };
  }, (next) => { state = next; }, s.clock);
  await flush();
  assert.equal(await watch.turnOn(), false);
  assert.equal(state?.error, null, "a declined dialog says nothing");
  answer = "teamOwnerOnly";
  assert.equal(await watch.turnOn(), false);
  assert.equal(state?.error, "Only the team’s owner can turn this on.");
  answer = "yes";
  assert.equal(await watch.turnOn(), true);
  assert.match(state?.notice ?? "", /next time the agent finishes/);
  assert.deepEqual(asked[0], [share, project]);
  watch.dispose();
});

test("the switch isn't offered to someone who can't set it", async () => {
  const s = server({ agentChangeList: () => ({ shown: true, settings: { visible: false, canSet: false }, changes: [] }) });
  let turned = 0;
  const watch = watchChangeShare({ work, share, project }, s.call, async () => { turned++; }, () => undefined, s.clock);
  await flush();
  assert.equal(await watch.turnOn(), false);
  assert.equal(turned, 0);
  watch.dispose();
});

test("a cloud run's review wait is read for its work and kept through a failed read", async () => {
  let fail = false;
  const s = server({ reviewRead: () => { if (fail) throw { reason: "offline" }; return { review: { work, publishReview: { required: true }, reviewers: [], status: {} } }; } });
  const seen: (ReviewWait | null)[] = [];
  const watch = watchReviewWait(work, s.call, (wait) => seen.push(wait), s.clock);
  await flush();
  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.required, true);
  fail = true;
  s.timers.shift()?.();
  await flush();
  assert.equal(seen.length, 1, "a failed read changes nothing");
  watch.dispose();
});
