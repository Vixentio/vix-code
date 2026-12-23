import assert from "node:assert/strict";
import { test } from "node:test";

import {
  computers, computerState, computersWords, folds, foldPublished, meterFill, meterWords, monthMeter, onlineComputers, runPlace, vixNumber,
} from "../src/model/glance.ts";
import { handoffs } from "../src/model/team.ts";
import { approvePlan, newRequest, updateLaneThread, withPlanProposal, type Request } from "../src/model/request.ts";
import { apply, newThread, type Thread } from "../src/model/thread.ts";

const me = "11111111-1111-4111-8111-111111111111";
const jun = "22222222-2222-4222-8222-222222222222";
const mira = "33333333-3333-4333-8333-333333333333";
const device = (n: number) => `4444444${n}-4444-4444-8444-444444444444`;

test("the month meter counts against the owner's limit, else the month's included Vix, else nothing", () => {
  const credits = { monthUsedMilli: 1_840_000, monthIncludedMilli: 4_200_000, monthlyLimitMilli: null, month: "2026-12", resetsAt: "2027-01-01T00:00:00Z" };
  const meter = monthMeter({ credits })!;
  assert.deepEqual(meter, { usedMilli: 1_840_000, ofMilli: 4_200_000, month: "December" });
  assert.equal(meterWords(meter), "1,840 of 4,200 Vix");
  assert.equal(meterFill(meter), 1_840_000 / 4_200_000);
  assert.equal(monthMeter({ credits: { ...credits, monthlyLimitMilli: 3_000_000 } })!.ofMilli, 3_000_000, "the owner's limit wins");
  const none = monthMeter({ credits: { ...credits, monthIncludedMilli: 0 } })!;
  assert.equal(none.ofMilli, null, "a team with no included Vix and no limit has nothing to count against");
  assert.equal(meterWords(none), "1,840 Vix used");
  assert.equal(meterFill(none), null);
  assert.equal(meterFill({ usedMilli: 9_000, ofMilli: 1_000, month: "June" }), 1, "the bar never runs past full");
  // No figure used, or no month: the meter is left out, never guessed.
  assert.equal(monthMeter({ credits: { ...credits, monthUsedMilli: null } }), null);
  assert.equal(monthMeter({ credits: { ...credits, monthUsedMilli: 1.5 } }), null);
  assert.equal(monthMeter({ credits: { ...credits, month: "2026-13" } }), null);
  assert.equal(monthMeter({}), null);
  assert.equal(monthMeter(null), null);
});

test("Vix amounts round up to one decimal from milli-Vix", () => {
  assert.equal(vixNumber(0), "0");
  assert.equal(vixNumber(1), "0.1");
  assert.equal(vixNumber(12_340), "12.4");
  assert.equal(vixNumber(12_300), "12.3");
  assert.equal(vixNumber(1_840_000), "1,840");
  assert.equal(vixNumber(1_840_001), "1,840.1");
  assert.equal(vixNumber(-5), "0");
});

test("the team's computers: each once, named by their person, online first, with what the answer says of their state", () => {
  const answer = { computers: [
    { user: jun, name: "Jun Okafor", device: device(1), deviceName: null, online: false, asleep: true, runningAgents: null, maxAgents: null },
    { user: me, name: "Ada Park", device: device(2), deviceName: "Ada's MacBook", online: true, asleep: false, runningAgents: 1, maxAgents: 2 },
    { user: mira, name: "Mira Patel", device: device(3), deviceName: "Studio", online: true, asleep: false, runningAgents: 2, maxAgents: 2 },
    // The same computer under a second project of the team.
    { user: mira, name: "Mira Patel", device: device(3), deviceName: "Studio", online: true, asleep: false, runningAgents: 2, maxAgents: 2 },
    { user: "nobody", device: device(4), online: true },
    { user: jun, device: "x", online: true },
  ] };
  const list = computers(answer, me);
  assert.deepEqual(list.map((c) => [c.label, c.whose, c.online]), [
    ["Ada's MacBook", "You", true], ["Studio", "Mira Patel", true], ["Jun’s computer", "Jun Okafor", false],
  ]);
  assert.equal(onlineComputers(list).length, 2);
  assert.equal(computersWords(2), "2 computers online");
  assert.equal(computersWords(1), "1 computer online");
  assert.deepEqual(list.map(computerState), ["1 agent running", "Busy", "Asleep"]);
  assert.equal(computerState({ ...list[0]!, running: 0 }), "Idle");
  assert.equal(computerState({ ...list[0]!, running: null, most: null }), "Online", "no counts: only that it's online");
  assert.equal(computerState({ ...list[0]!, online: false }), "Offline");
  assert.deepEqual(computers({ computers: "x" }, me), []);
  assert.deepEqual(computers(null, null), []);
});

test("a team request's run names the computer it runs on, from its snapshot's host", () => {
  assert.equal(runPlace({ kind: "mac", user: jun, name: "Jun Okafor" }, me), "Jun’s computer");
  assert.equal(runPlace({ kind: "mac", user: me, name: "Ada Park" }, me), "Your computer", "a run names no device: never claimed as this one");
  assert.equal(runPlace({ kind: "mac", user: jun, name: "" }, me), "A teammate’s computer");
  assert.equal(runPlace({ kind: "cloud", user: jun, name: "Jun Okafor" }, me), "Cloud");
  assert.equal(runPlace({ kind: "runner", user: jun, name: "Jun" }, me), "Runners");
  assert.equal(runPlace({ kind: "satellite", user: jun, name: "Jun" }, me), null, "a kind the app doesn't name reads as nothing");
  assert.equal(runPlace(null, me), null);
});

test("a team request's handoff snapshot keeps where its run is, and nothing it can't read", () => {
  const work = "55555555-5555-4555-8555-555555555555";
  const snapshot = (extra: Record<string, unknown>) => handoffs({ handoffs: { work, handoffs: [], transfers: [], ...extra } }, work);
  assert.deepEqual(snapshot({ host: jun.toUpperCase(), hostName: "Jun Okafor", hostKind: "mac" }).runHost,
    { kind: "mac", user: jun, name: "Jun Okafor" });
  assert.equal(snapshot({ host: null, hostName: null, hostKind: null }).runHost, null, "no run yet");
  assert.equal(snapshot({ host: jun, hostKind: "Mac; drop" }).runHost, null);
});

function single(thread: Thread): Request {
  const request = newRequest(thread.id, thread.projectId, thread.projectName, thread.instruction, 0);
  const proposal = { status: "one_agent" as const, readOnly: false, title: "", summary: "" };
  return updateLaneThread(approvePlan(withPlanProposal(request, proposal, null, 1), [thread.id], 2), thread);
}
const pullRequest = { number: 7, url: "https://github.com/acme/web/pull/7", branch: "vixentio/fix-1a2b" };

test("published requests with nothing left to do fold away; running and needs-you ones never do", () => {
  const done = single(apply(newThread("a", "web", "site", "Fix the header", 1000), "thread.task", { status: "complete", files: 1 }, 2000));
  const published = { ...done, publication: { status: "published", title: "t", body: "", draft: false, pullRequest } } as Request;
  const working = single(apply(newThread("b", "web", "site", "Fix the footer", 1000), "thread.task", { status: "applying" }, 2000));
  const runningAgain = { ...working, publication: published.publication } as Request;
  const ready = { ...done, publication: { status: "ready", title: "t", body: "", draft: false } } as Request;
  assert.equal(folds(published), true);
  assert.equal(folds(done), false, "finished but not published stays");
  assert.equal(folds(ready), false);
  assert.equal(folds(runningAgain), false, "a published request that is working again stays in the list");
  const { shown, folded } = foldPublished([working, published, ready]);
  assert.deepEqual(shown.map((r) => r.id), [working.id, ready.id]);
  assert.deepEqual(folded.map((r) => r.id), [published.id]);
});

test("a cloud request folds once the server delivered its pull request", () => {
  const thread = apply(newThread("c", "web", "site", "Cloud fix", 1000), "thread.task", { status: "complete", files: 1 }, 2000);
  const cloud = (pr: typeof pullRequest | null) => ({ work: "w", run: "r", agent: null, backend: null, mode: null, capMilli: null,
    costMilli: 10, ended: true, revision: 1, after: 0, trace: 0, questions: [], steering: null, pullRequest: pr });
  const base = single({ ...thread, cloud: cloud(null) } as Thread);
  const request = { ...base, cloud: { share: "s", teamTitle: "Acme", plan: false, work: "w" } } as Request;
  assert.equal(folds(request), false, "ended without a delivered pull request");
  const delivered = { ...request, lanes: request.lanes.map((lane) => ({ ...lane, thread: { ...lane.thread!, cloud: cloud(pullRequest) } })) } as Request;
  assert.equal(folds(delivered), true);
});
