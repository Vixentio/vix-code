import assert from "node:assert/strict";
import { test } from "node:test";

import { createComputers, emptyComputers, projectKey, type ComputersState } from "../src/computerStore.ts";
import {
  agentPick, askComputer, askedMode, askWords, canWithdraw, computerRequest, computerRequests, computersOption, hostComputers, requestOpen, requestStanding,
  type ComputerRequest,
} from "../src/model/computers.ts";
import type { WorkItem } from "../src/model/work.ts";

const id = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
const me = id(1), jun = id(2), share = id(3), project = id(4), other = id(5), here = id(6);
const link = { share, project, name: "acme-web", teamTitle: "Acme", role: "editor" };
const row = (device: number, change: Record<string, unknown> = {}) => ({
  user: jun, name: "Jun Okafor", device: id(device), deviceName: null, platform: "macOS", online: true, asleep: false, sharing: true, accepts: true,
  modes: ["alwaysAsk", "auto"], projects: [project], runningAgents: 0, maxAgents: 2, ...change,
});
const computers = (...rows: unknown[]) => hostComputers({ computers: rows }, project, me, here);
const flush = async () => { for (let i = 0; i < 12; i++) await new Promise((resolve) => setImmediate(resolve)); };

test("each of the team's computers says whether it can take a request now, and why not", () => {
  const said = (change: Record<string, unknown>) => {
    const [computer] = computers(row(20, change));
    return [computer!.label, computer!.can, computer!.status.word, computer!.detail];
  };
  assert.deepEqual(said({}), ["Jun’s Mac", true, "Online", "0 of 2 agents running"]);
  assert.deepEqual(said({ maxAgents: null, runningAgents: 1, platform: "windows" }), ["Jun’s PC", true, "Online", "1 agent running"]);
  assert.deepEqual(said({ runningAgents: 2, deviceName: "Studio" }), ["Studio", false, "Busy", "2 of 2 agents running"]);
  assert.deepEqual(said({ accepts: false }), ["Jun’s Mac", false, "Online", "Takes no requests now"]);
  assert.deepEqual(said({ modes: ["bypassPermissions"] }), ["Jun’s Mac", false, "Online", "Takes only requests in Never ask, which Vix Code doesn’t send"]);
  assert.deepEqual(said({ sharing: false, asleep: true, online: false }), ["Jun’s Mac", true, "Asleep", "Gets the request when it wakes"]);
  assert.deepEqual(said({ sharing: false }), ["Jun’s Mac", false, "Online", "Isn’t sharing right now"]);
  assert.deepEqual(said({ sharing: false, online: false, accepts: false }), ["Jun’s Mac", false, "Offline", ""]);
  // The person's own other Mac is asked even while it's away: the server keeps the request a day.
  assert.deepEqual(said({ user: me, sharing: false, online: false, accepts: false }), ["Your other Mac", true, "Offline", "The request waits up to 24 hours"]);
});

test("only the computers that run this project are listed, never the one Vix Code runs on, those that can be asked first", () => {
  const list = computers(row(20, { runningAgents: 2 }), row(21, { projects: [other] }), row(6, { user: me }), row(22, { user: me }), row(23), { user: "x" });
  assert.deepEqual(list.map((computer) => computer.device), [id(22), id(23), id(20)]);
  assert.throws(() => hostComputers({}, project, me, here), { reason: "invalid_answer" });
});

test("a request keeps the picked mode while the computer takes it, and never asks for Never ask", () => {
  const [both] = computers(row(20)), [asks] = computers(row(20, { modes: ["alwaysAsk"] }));
  assert.equal(askedMode(both!, "alwaysAsk"), "alwaysAsk");
  assert.equal(askedMode(both!, "bypassPermissions"), "auto");
  assert.equal(askedMode(both!, null), "auto");
  assert.equal(askedMode(asks!, "auto"), "alwaysAsk");
});

test("Run on says in words why there is no other computer to ask", () => {
  const base = { signedIn: true, localOnly: false, teamError: null, project: link, list: computers(row(20)), failure: null };
  assert.deepEqual(computersOption(base), { enabled: true, reason: null });
  assert.deepEqual(computersOption({ ...base, list: computers(row(20, { accepts: false })) }), { enabled: false, reason: null }, "its row says why");
  assert.match(computersOption({ ...base, signedIn: false }).reason!, /Sign in/);
  assert.match(computersOption({ ...base, project: { ...link, role: "viewer" } }).reason!, /editor access/);
  assert.equal(computersOption({ ...base, list: null }).reason, "Checking computers…");
  assert.equal(computersOption({ ...base, list: null, failure: "Couldn’t read." }).reason, "Couldn’t read.");
  assert.match(computersOption({ ...base, list: [] }).reason!, /No other computer is shared with acme-web/);
});

const request = (change: Record<string, unknown> = {}) => ({
  id: id(30), work: id(31), host: jun, hostName: "Jun Okafor", device: id(20), deviceName: null, platform: "macOS", own: false, hostLive: true,
  hostAsleep: false, status: "queued", reason: null, mode: "auto", run: null, approvedAt: null, createdAt: "2026-12-21T09:00:00Z", expiresAt: "2026-12-21T09:10:00Z", ...change,
});

test("a request says who it waits for, and why it came to nothing", () => {
  const says = (change: Record<string, unknown>) => {
    const standing = requestStanding(computerRequest(request(change))!);
    return standing && `${standing.status.word}: ${standing.line}`;
  };
  assert.equal(says({}), "Sent: Waiting for Jun to accept.");
  assert.equal(says({ status: "claimed" }), "Sent: Waiting for Jun to accept.");
  assert.equal(says({ own: true }), "Sent: Waiting for your other Mac to start it.");
  assert.equal(says({ hostAsleep: true, hostLive: false }), "Sent: Jun’s Mac is asleep. Jun is asked when it wakes.");
  assert.equal(says({ hostLive: false }), "Sent: Jun’s Mac is offline. The request waits until it’s back or expires.");
  assert.equal(says({ approvedAt: "2026-12-21T09:01:00Z" }), "Sent: Jun accepted. Starting on Jun’s Mac.");
  assert.equal(says({ status: "accepted" }), "Starting: Accepted. Starting on Jun’s Mac.");
  assert.equal(says({ status: "started" }), null, "its run says the rest");
  assert.equal(says({ status: "declined", reason: "declined" }), "Declined: Jun declined.");
  assert.equal(says({ status: "declined", reason: "busy", deviceName: "Studio" }), "Declined: Studio was running as many agents as it takes.");
  assert.equal(says({ status: "failed", reason: "not_cloned" }), "Didn’t start: Jun’s Mac doesn’t have this project.");
  assert.equal(says({ status: "cancelled", reason: "asker" }), "Cancelled: You took the request back.");
  assert.equal(says({ status: "expired" }), "Expired: Nobody answered in time.");
  assert.equal(says({ status: "paused_by_moon" }), "Changed: It changed in a newer version of Vixentio.");
  assert.equal(computerRequest(request({ work: "x" })), null);
  assert.deepEqual(computerRequests({ requests: [request(), request({ id: id(32), work: id(33) }), request({ id: id(34), createdAt: "2026-12-21T10:00:00Z" })] }, id(31))
    .map((each) => each.id), [id(34), id(30)]);
  const at = (status: string) => ({ status }) as ComputerRequest;
  assert.deepEqual(["queued", "claimed", "accepted", "started", "declined"].map((status) => [requestOpen(at(status)), canWithdraw(at(status))]),
    [[true, true], [true, true], [true, false], [false, false], [false, false]]);
});

test("a refusal reads as what to do next, never as the server's code", () => {
  for (const reason of ["host_unavailable", "host_not_shared", "host_not_accepting", "mode_not_allowed", "host_agent_unavailable", "agent_not_allowed", "host_busy", "device_stopped", "member_mac_task_limit",
    "too_many_run_requests", "run_request_closed", "run_request_not_found", "run_request_id_unavailable", "sessionEnded", "updateRequired", "unknown_action"]) {
    const words = askWords({ reason });
    assert.doesNotMatch(words, /_|cloud|couldn’t confirm/i, reason);
  }
  assert.equal(askWords({ reason: "offline" }), "Check your connection and the request’s status before trying again.");
});

const offer = [
  { agent: "claude-code", models: [{ id: "claude-opus-5-6", name: "Opus 5.6" }, { id: "claude-sonnet-5-6", name: "Sonnet 5.6" }] },
  { agent: "codex", models: [{ id: "gpt-6.3-astra", name: "GPT-6.3-Astra" }] }, { agent: "gemini", models: [] },
];

test("a request asks for an agent and a model that computer offers, or for nothing where it offers none", async () => {
  const [computer] = computers(row(20, { agents: offer }));
  assert.deepEqual(computer!.agents.map((each) => [each.agent, each.models.length]), [["claudeCode", 2], ["codex", 1], ["gemini", 0]]);
  assert.deepEqual(agentPick(computer!, null), { backend: "claude-code", model: "" }, "the first, with its own model");
  assert.deepEqual(agentPick(computer!, { backend: "claude-code", model: "claude-opus-5-6" }), { backend: "claude-code", model: "claude-opus-5-6" });
  assert.deepEqual(agentPick(computer!, { backend: "claude-code", model: "gone" }), { backend: "claude-code", model: "" });
  assert.deepEqual(agentPick(computer!, { backend: "codex" }), { backend: "codex", model: "gpt-6.3-astra" }, "the one model its owner lets it run");
  assert.deepEqual(agentPick(computer!, { backend: "opencode", model: "x" }), { backend: "claude-code", model: "" }, "never one it doesn't offer");
  const [older] = computers(row(20));
  assert.deepEqual([older!.agents, agentPick(older!, { backend: "codex" })], [[], null]);
  const sent: Record<string, unknown>[] = [];
  const call = async (_: string, body: Record<string, unknown>) => { sent.push(body); return { request: request({ backend: body.backend ?? null, model: body.model ?? null }) }; };
  const asked = await askComputer(call as never, id(31), id(30), computer!, "auto", { backend: "gemini", model: "" });
  assert.deepEqual([sent[0]!.backend, "model" in sent[0]!, asked.pick], ["gemini", false, { backend: "gemini", model: "" }]);
  await askComputer(call as never, id(31), id(30), older!, "auto", agentPick(older!, null));
  assert.ok(!("backend" in sent[1]!), "an older Vix Code there runs its owner's choice");
});

test("an answer about another request is refused", async () => {
  const [computer] = computers(row(20));
  await assert.rejects(askComputer(async () => ({ request: request({ id: id(99) }) }), id(31), id(30), computer!, "auto"), { reason: "invalid_answer" });
});

type Answer = (body: Record<string, unknown>) => unknown;
function harness(answers: Record<string, Answer> = {}) {
  const calls: [string, Record<string, unknown>][] = [];
  const opened: WorkItem[] = [], said: string[] = [];
  let refreshed = 0, next = 100, scheduled: (() => void) | null = null;
  let state = {
    account: { signedIn: true, userId: me, email: null } as { signedIn: boolean; userId: string | null; email: string | null }, localOnly: false,
    view: { kind: "new" } as { kind: string; item?: WorkItem }, host: { device: here }, computers: emptyComputers as ComputersState,
  };
  const all: Record<string, Answer> = {
    teamProjectStatus: () => ({ computers: [row(20)] }),
    workCreate: (body) => ({ work: { id: body.work, share: body.share, project: body.project } }),
    runRequestCreate: (body) => ({ request: request({ id: body.request, work: body.work }) }),
    runRequestList: () => ({ requests: [] }),
    runRequestCancel: (body) => ({ request: request({ id: body.request, status: "cancelled", reason: "asker" }) }),
    ...answers,
  };
  const store = createComputers({
    newID: () => id(next++), now: () => 1_000_000,
    async sharing(action, body) { calls.push([action, body]); return all[action]!(body); },
    watchTimers: { visibilityTarget: null, schedule: (fn) => { scheduled = fn; return 0 as never; }, cancel: () => { scheduled = null; } },
  }, () => state, (change) => { state = { ...state, computers: { ...state.computers, ...change } }; },
  { refreshWork: () => { refreshed++; }, saved: () => {}, open: (item) => opened.push(item), say: (words) => said.push(words) });
  return {
    store, calls, opened, said, answers: all, get: () => state, refreshed: () => refreshed,
    set: (change: Partial<typeof state>) => { state = { ...state, ...change }; store.sync(); },
    tick: async () => { const run = scheduled; scheduled = null; run?.(); await flush(); }, waits: () => scheduled !== null,
    actions: () => calls.map(([action]) => action),
  };
}
const [computer] = computers(row(20));

test("sending saves the team request, asks the one computer chosen, and opens the request", async () => {
  const h = harness();
  assert.equal(await h.store.start(link, "  Fix the login\nIt loops.  ", computer!, "auto"), null);
  assert.deepEqual(h.calls, [
    ["workCreate", { operation: id(101), work: id(100), share, project, schema: 1, title: "Fix the login", brief: "Fix the login\nIt loops.", criteria: [], state: "ready" }],
    ["runRequestCreate", { request: id(102), work: id(100), host: jun, device: id(20), mode: "auto" }],
  ]);
  assert.deepEqual([h.opened[0]!.id, h.opened[0]!.share, h.opened[0]!.title, h.opened[0]!.createdByName], [id(100), share, "Fix the login", "You"]);
  assert.equal(h.get().computers.requests[id(100)]!.list![0]!.status, "queued");
  assert.equal(h.get().computers.starting, false);
});

test("a refused or unanswered send never makes a second request", async () => {
  let refuse: unknown = { reason: "host_busy" };
  const h = harness({ runRequestCreate: (body) => { if (refuse) throw refuse; return { request: request({ id: body.request, work: body.work }) }; } });
  assert.equal(await h.store.start(link, "Fix it", computer!, "auto"), "Team request saved. That computer is running as many agents as it takes. Ask again when one ends.");
  assert.equal(h.opened.length, 0);
  // The answer was lost, but the server took it: the next Send, even to another computer, finds it and follows it.
  refuse = { reason: "offline" };
  await h.store.start(link, "Fix it", computer!, "auto");
  h.answers.runRequestList = (body) => ({ requests: [request({ work: body.work })] });
  const [another] = computers(row(21));
  assert.equal(await h.store.start(link, "Fix it", another!, "auto"), null);
  assert.deepEqual(h.actions(), ["workCreate", "runRequestCreate", "runRequestList", "runRequestCreate", "runRequestList"]);
  assert.equal(h.opened[0]!.id, id(100), "one shared request throughout");
  // A secret never leaves: refused before anything is sent.
  const before = h.calls.length;
  assert.match((await h.store.start(link, "token: sk-ant-123456789012345678901234", computer!, "auto"))!, /secret/);
  assert.equal(h.calls.length, before);
});

test("a send that fails after the person left New request says so", async () => {
  const h = harness({ runRequestCreate: () => { throw { reason: "host_unavailable" }; } });
  const sending = h.store.start(link, "Fix it", computer!, "auto");
  h.set({ view: { kind: "usage" } });
  await sending;
  assert.deepEqual(h.said, ["Team request saved. That computer isn’t sharing with this project now. Choose another."]);
});

test("the open request is followed until it starts, then left to its run", async () => {
  const work = id(31);
  let status = "queued";
  const h = harness({ runRequestList: () => ({ requests: [request({ status, run: status === "started" ? id(40) : null })] }) });
  h.set({ view: { kind: "shared", item: { id: work, share } as WorkItem } });
  await flush();
  assert.deepEqual(h.calls, [["runRequestList", { share, work }]]);
  assert.ok(h.waits());
  status = "accepted";
  await h.tick();
  assert.equal(requestStanding(h.get().computers.requests[work]!.list![0]!)!.status.word, "Starting");
  status = "started";
  const refreshed = h.refreshed();
  await h.tick();
  assert.ok(!h.waits(), "nothing left to follow");
  assert.equal(h.refreshed(), refreshed + 1, "the team's list says it runs");
  // Leaving the page stops the reads.
  status = "queued";
  h.set({ view: { kind: "new" } });
  h.set({ view: { kind: "shared", item: { id: work, share } as WorkItem } });
  await flush();
  h.set({ view: { kind: "usage" } });
  const reads = h.calls.length;
  await h.tick();
  assert.equal(h.calls.length, reads);
});

test("a waiting request is taken back, and one that said no can go to another computer", async () => {
  const work = id(31), item = { id: work, share } as WorkItem;
  let row_ = request();
  const h = harness({
    runRequestList: () => ({ requests: [row_] }),
    runRequestCancel: () => { row_ = request({ status: "cancelled", reason: "asker" }); return { request: row_ }; },
  });
  h.set({ view: { kind: "shared", item } });
  await flush();
  await h.store.cancel(h.get().computers.requests[work]!.list![0]!);
  await flush();
  assert.equal(h.get().computers.requests[work]!.list![0]!.status, "cancelled");
  await h.store.cancel(h.get().computers.requests[work]!.list![0]!);
  assert.equal(h.actions().filter((action) => action === "runRequestCancel").length, 1, "an ended one isn't cancelled again");
  await h.store.again(item, computer!, "alwaysAsk");
  assert.deepEqual(h.calls.filter(([action]) => action === "runRequestCreate").map(([, body]) => [body.work, body.mode]), [[work, "alwaysAsk"]]);
  h.answers.runRequestCreate = () => { throw { reason: "host_not_accepting" }; };
  await h.store.again(item, computer!, "auto");
  assert.equal(h.get().computers.requests[work]!.problem, "That computer takes no requests right now. Choose another.");
  assert.equal(h.get().computers.requests[work]!.busy, false);
});

test("a team project's computers are read once in a while, never for a signed-out person", async () => {
  const h = harness();
  await h.store.load(link);
  await h.store.load(link);
  assert.deepEqual(h.calls, [["teamProjectStatus", { share }]]);
  assert.deepEqual(h.get().computers.hosts[projectKey(link)]!.list!.map((each) => each.label), ["Jun’s Mac"]);
  h.answers.teamProjectStatus = () => { throw { reason: "offline" }; };
  await h.store.load(link, true);
  assert.equal(h.get().computers.hosts[projectKey(link)]!.list!.length, 1, "a failed read keeps the last list");
  h.set({ account: { signedIn: false, userId: null, email: null } });
  await h.store.load(link, true);
  assert.equal(h.calls.length, 2);
  assert.equal(await h.store.start(link, "Fix it", computer!, "auto"), "Sign in to ask another computer.");
});
