import assert from "node:assert/strict";
import { test } from "node:test";

import { createGlance, GLANCE_FRESH, teamInView, type Glance } from "../src/glanceStore.ts";
import { createStore, type Ports } from "../src/store.ts";
import type { Request } from "../src/model/request.ts";

const me = "11111111-1111-4111-8111-111111111111";
const share = "33333333-3333-4333-8333-333333333333";
const other = "44444444-4444-4444-8444-444444444444";
const device = "55555555-5555-4555-8555-555555555555";
const credits = { credits: { monthUsedMilli: 1_840_000, monthIncludedMilli: 4_200_000, monthlyLimitMilli: null, month: "2026-12", resetsAt: "2027-01-01T00:00:00Z" } };
const status = { computers: [{ user: other, name: "Jun Okafor", device, deviceName: null, online: true, asleep: false, runningAgents: 1, maxAgents: 2 }] };
const flush = () => new Promise((resolve) => setImmediate(resolve));

function harness() {
  let now = 1_000_000;
  const calls: [string, Record<string, unknown>][] = [];
  let refuse = false;
  let state: { account: { signedIn: boolean; userId: string | null; email: string | null } | null; glance: Glance } =
    { account: { signedIn: true, userId: me, email: null }, glance: {} };
  const glance = createGlance({
    now: () => now,
    async sharing(action, body) {
      calls.push([action, body]);
      if (refuse) throw { reason: "project_not_found" };
      return action === "creditBalanceRead" ? credits : status;
    },
  }, () => state, (team, value) => { state = { ...state, glance: { ...state.glance, [team]: value } }; });
  return {
    glance, calls, get: () => state, set: (next: Partial<typeof state>) => { state = { ...state, ...next }; },
    tick: (ms: number) => { now += ms; }, refuse: () => { refuse = true; },
  };
}

test("a team's figures are read once in a while, again after a run ends, and never for a signed-out person", async () => {
  const h = harness();
  await h.glance.refresh(share);
  assert.deepEqual(h.calls, [["creditBalanceRead", { share }], ["teamProjectStatus", { share }]], "one team's share, nothing more");
  const read = h.get().glance[share]!;
  assert.equal(read.meter?.usedMilli, 1_840_000);
  assert.deepEqual(read.computers?.map((c) => c.label), ["Jun’s computer"]);
  await h.glance.refresh(share);
  assert.equal(h.calls.length, 2, "fresh figures aren't asked for again");
  h.tick(GLANCE_FRESH);
  await h.glance.refresh(share);
  assert.equal(h.calls.length, 4);
  await h.glance.refresh(share, true);
  assert.equal(h.calls.length, 6, "a run that ended asks again at once");
  await h.glance.refresh(null);
  h.set({ account: { signedIn: false, userId: null, email: null } });
  await h.glance.refresh(other, true);
  assert.equal(h.calls.length, 6);
});

test("a refusal leaves the meter and the computers out instead of keeping old figures", async () => {
  const h = harness();
  await h.glance.refresh(share);
  h.refuse();
  await h.glance.refresh(share, true);
  assert.deepEqual({ meter: h.get().glance[share]!.meter, computers: h.get().glance[share]!.computers }, { meter: null, computers: null });
});

test("an answer for an account that signed out meanwhile is dropped", async () => {
  const h = harness();
  const pending = h.glance.refresh(share);
  h.set({ account: { signedIn: true, userId: other, email: null } });
  await pending;
  assert.equal(h.get().glance[share], undefined);
});

test("the team in view: a cloud request's, a request shared with its team, a team request opened read-only", () => {
  const cloud = { id: "c", cloud: { share, teamTitle: "Acme", plan: false } } as unknown as Request;
  const local = { id: "l", localTeam: { share: other, project: "p", teamTitle: "Acme", name: "web", status: "shared" } } as unknown as Request;
  const pending = { id: "p", localTeam: { share: other, project: "p", teamTitle: "Acme", name: "web", status: "pending" } } as unknown as Request;
  const mine = { id: "m" } as unknown as Request;
  const requests = { c: cloud, l: local, p: pending, m: mine };
  assert.equal(teamInView({ view: { kind: "thread", id: "c" }, requests }), share);
  assert.equal(teamInView({ view: { kind: "thread", id: "l" }, requests }), other);
  assert.equal(teamInView({ view: { kind: "thread", id: "p" }, requests }), null, "not shared yet");
  assert.equal(teamInView({ view: { kind: "thread", id: "m" }, requests }), null);
  assert.equal(teamInView({ view: { kind: "shared", item: { share } }, requests }), share);
  assert.equal(teamInView({ view: { kind: "work" }, requests }), null);
});

test("the store reads the glance for the team in view and for each team on the Team work page", async () => {
  const calls: [string, Record<string, unknown>][] = [];
  const item = { id: "66666666-6666-4666-8666-666666666666", share, title: "Refunds", projectName: "web", teamTitle: "Acme", state: "in_progress", updatedAt: "" };
  const ports = {
    accountState: async () => ({ signedIn: true, userId: me, email: null }),
    listProjects: async () => [], engineStatus: async () => ({ state: "ready", message: null }),
    workList: async () => ({ work: [item, { ...item, id: "77777777-7777-4777-8777-777777777777", share: other, teamTitle: "Beta" }] }),
    signOut: async () => {}, newID: () => me, now: () => 5_000_000,
    watchTimers: { schedule: () => 1, cancel() {} },
    async sharing(action: string, body: Record<string, unknown>) {
      calls.push([action, body]);
      if (action === "creditBalanceRead") return credits;
      if (action === "teamProjectStatus") return status;
      if (action === "teamProjects") return { projects: [] };
      return {};
    },
  } as unknown as Ports;
  const store = createStore(ports);
  await store.load();
  await flush();
  const glanceCalls = () => calls.filter(([action]) => action === "creditBalanceRead").map(([, body]) => body.share);
  assert.deepEqual(glanceCalls(), [], "nothing in view belongs to a team");
  store.show({ kind: "work" });
  await flush();
  assert.deepEqual(glanceCalls().sort(), [share, other].sort());
  assert.equal(store.get().glance[share]?.meter?.month, "December");
  store.show({ kind: "shared", item });
  await flush();
  assert.equal(glanceCalls().length, 2, "already fresh");
  await store.signOut();
  assert.deepEqual(store.get().glance, {});
  store.dispose();
});

test("a project's folded requests (its n more row) remember being open for the session", () => {
  const store = createStore({} as Ports);
  store.setMoreOpen("web", true);
  assert.equal(store.get().moreOpen.web, true);
  store.setMoreOpen("web", false);
  assert.equal(store.get().moreOpen.web, false);
});
