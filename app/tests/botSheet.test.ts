import assert from "node:assert/strict";
import { test } from "node:test";

import { createBots, emptyBots, type Bots } from "../src/botStore.ts";
import type { AccountSummary } from "../src/ipc.ts";
import type { TeamProject } from "../src/model/cloud.ts";
import { emptyDraft, type RoutineDraft } from "../src/model/routineEdit.ts";

const SHARE = "7a6b5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d";
const PROJECT = "1d2c3b4a-5f6e-4d7c-8b9a-0f1e2d3c4b5a";
const OTHER_PROJECT = "3d2c3b4a-5f6e-4d7c-8b9a-0f1e2d3c4b5a";
const ME = "2e3d4c5b-6a7f-4e8d-9c0b-1a2f3e4d5c6b";
const NEW = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const SWEEP = "5b1c0a9e-3f4d-4e2a-9c1b-7d8e6f5a4b3c";
const links: TeamProject[] = [{ share: SHARE, project: PROJECT, name: "web", teamTitle: "Northwind", role: "editor" }];

type Call = { action: string; body: Record<string, unknown> };

function harness(answer: (action: string, body: Record<string, unknown>) => unknown | Promise<unknown>) {
  const calls: Call[] = [];
  let ids = 0;
  const state: { bots: Bots; account: AccountSummary; teamProjects: TeamProject[] } = {
    bots: emptyBots, account: { signedIn: true, userId: ME, email: "ada@example.test" }, teamProjects: links,
  };
  const bots = createBots(
    {
      sharing: async (action, body) => {
        calls.push({ action, body: body as Record<string, unknown> });
        return answer(action, body as Record<string, unknown>);
      },
      newID: () => (ids++ === 0 ? NEW : `00000000-0000-4000-8000-00000000000${ids}`),
      now: () => 1000,
    },
    () => state,
    (change) => { state.bots = { ...state.bots, ...change }; },
  );
  return { bots, calls, state, sets: () => calls.filter((c) => c.action === "triggerSet") };
}

const sweep = (change: Record<string, unknown> = {}) => ({
  id: SWEEP, kind: "schedule", enabled: false, owner: ME, ownerName: "Ada", autoStart: null, pausedBy: ME, pausedByName: "Ada",
  config: { cadence: "weekly", weekday: 0, hour: 22, preset: "dependencies", title: "Nightly sweep", brief: "Update dependencies.\nRun the checks." },
  ...change,
});

function server(rows: () => unknown[]) {
  return (action: string) => {
    switch (action) {
      case "triggerList": return { triggers: rows(), events: [], canEdit: true };
      case "teamAgents": return { agents: [] };
      case "budgetsRead": return { budgets: { canPause: true, canResume: false, paused: null } };
      case "triggerSet": return { trigger: { id: NEW, kind: "schedule", enabled: true, config: {} } };
      case "triggerDelete": return { deleted: true };
      default: return {};
    }
  };
}

const draft: RoutineDraft = { ...emptyDraft(PROJECT), title: " Nightly sweep ", brief: "Update dependencies.", cadence: "daily", hour: 8 };
const NEW_YORK = -300;

test("a new routine is made on, with the sheet's one id, in UTC, and never with an auto-start", async () => {
  const h = harness(server(() => []));
  h.bots.openNew(SHARE);
  assert.equal(h.state.bots.sheet?.trigger, NEW);
  await Promise.all([h.bots.save(draft, NEW_YORK), h.bots.save(draft, NEW_YORK)]);
  assert.equal(h.sets().length, 1, "a double press makes one routine");
  assert.deepEqual(h.sets()[0]!.body, {
    trigger: NEW, share: SHARE, project: PROJECT, kind: "schedule", enabled: true,
    config: { cadence: "daily", hour: 13, title: "Nightly sweep", brief: "Update dependencies." },
  });
  assert.equal(h.state.bots.sheet, null);
  assert.deepEqual(h.state.bots.result, { id: NEW, tone: "done", work: null, word: "Made. Each run makes a Draft until the team’s owner lets it run by itself." });
  assert.ok(h.calls.some((c) => c.action === "triggerList"), "the team is read again after the save");
});

test("a refused save keeps the sheet and its id, and says why; a second try sends the same id", async () => {
  let refuse = true;
  const h = harness((action) => {
    if (action === "triggerSet" && refuse) throw { reason: "too_many_triggers" };
    return server(() => [])(action);
  });
  h.bots.openNew(SHARE);
  await h.bots.save(draft, 0);
  assert.equal(h.state.bots.sheet?.problem, "This project already has 10 schedule routines. Delete one first.");
  assert.equal(h.state.bots.sheet?.saving, false);
  refuse = false;
  await h.bots.save(draft, 0);
  assert.deepEqual(h.sets().map((c) => c.body.trigger), [NEW, NEW]);
  assert.equal(h.state.bots.sheet, null);
});

test("the sheet's own checks stop a save before anything is sent", async () => {
  const h = harness(server(() => []));
  h.bots.openNew(SHARE);
  await h.bots.save({ ...draft, title: "  " }, 0);
  assert.equal(h.state.bots.sheet?.problem, "Give it a title: the title of each request it makes.");
  await h.bots.save({ ...draft, project: OTHER_PROJECT }, 0);
  assert.equal(h.state.bots.sheet?.problem, "Choose the project it makes requests in.");
  assert.equal(h.sets().length, 0);
});

test("changing a routine reads its brief, keeps its project, its pause and its preset", async () => {
  const h = harness(server(() => [sweep()]));
  await h.bots.load();
  const routine = h.state.bots.teams[0]!.routines[0]!;
  await h.bots.openEdit(routine);
  const sheet = h.state.bots.sheet!;
  assert.equal(sheet.trigger, SWEEP);
  assert.equal(sheet.editing?.form.brief, "Update dependencies.\nRun the checks.");
  await h.bots.save({ ...draft, project: OTHER_PROJECT, title: "Weekly sweep", cadence: "weekly", weekday: 1, hour: 1 }, 180);
  assert.deepEqual(h.sets()[0]!.body, {
    trigger: SWEEP, share: SHARE, project: PROJECT, kind: "schedule", enabled: false,
    config: { cadence: "weekly", weekday: 0, hour: 22, title: "Weekly sweep", brief: "Update dependencies.", preset: "dependencies" },
  });
  assert.equal(h.state.bots.result?.word, "Saved.");
});

test("a routine paused or let run by itself while its sheet was open is saved as the server holds it now", async () => {
  // Opened while on; paused meanwhile (by someone on the web, or by its budget): Save must not turn it back on.
  let row = sweep({ enabled: true, pausedBy: null, pausedByName: null });
  const h = harness(server(() => [row]));
  await h.bots.load();
  await h.bots.openEdit(h.state.bots.teams[0]!.routines[0]!);
  assert.equal(h.state.bots.sheet?.editing?.form.enabled, true);
  row = sweep({ enabled: false });
  await h.bots.save({ ...draft, title: "Weekly sweep" }, 0);
  assert.equal(h.sets().length, 1);
  assert.equal(h.sets()[0]!.body.enabled, false, "still paused");

  // Opened as an ordinary routine; the owner let it run by itself meanwhile: nothing is sent.
  let other = sweep({ enabled: true });
  const g = harness(server(() => [other]));
  await g.bots.load();
  await g.bots.openEdit(g.state.bots.teams[0]!.routines[0]!);
  other = sweep({ enabled: true, autoStart: { place: "cloud" } });
  await g.bots.save({ ...draft, title: "Weekly sweep" }, 0);
  assert.equal(g.sets().length, 0);
  assert.ok(g.state.bots.sheet?.problem, "the sheet stays and says why");
});

test("a routine that runs by itself or was written as cron isn't saved from here", async () => {
  for (const [change, word] of [
    [{ autoStart: { target: "cloud", capMilli: 200000 } }, "It runs by itself now, so it’s changed on the web."],
    [{ config: { cadence: "cron", cron: "0 9 * * 1", title: "C", brief: "x" } }, "This schedule was written as cron on the web. Change it there."],
  ] as const) {
    const h = harness(server(() => [sweep(change)]));
    await h.bots.load();
    await h.bots.openEdit(h.state.bots.teams[0]!.routines[0]!);
    await h.bots.save(draft, 0);
    assert.equal(h.state.bots.sheet?.problem, word);
    // Resume reads the routine again and refuses the same way.
    await h.bots.resume(h.state.bots.teams[0]!.routines[0]!);
    assert.equal(h.state.bots.result?.word, word);
    assert.equal(h.sets().length, 0);
  }
});

test("Resume sends the routine back as the server holds it, turned on", async () => {
  const h = harness(server(() => [sweep()]));
  await h.bots.load();
  await h.bots.resume(h.state.bots.teams[0]!.routines[0]!);
  assert.deepEqual(h.sets()[0]!.body, {
    trigger: SWEEP, share: SHARE, project: PROJECT, kind: "schedule", enabled: true,
    config: { cadence: "weekly", weekday: 0, hour: 22, title: "Nightly sweep", brief: "Update dependencies.\nRun the checks.", preset: "dependencies" },
  });
  assert.equal(h.state.bots.result?.word, "Resumed.");
});

test("Delete sends the routine's id alone and says so on its team", async () => {
  let rows = [sweep()];
  const h = harness((action) => {
    if (action === "triggerDelete") rows = [];
    return server(() => rows)(action);
  });
  await h.bots.load();
  await h.bots.remove(h.state.bots.teams[0]!.routines[0]!);
  const removed = h.calls.find((c) => c.action === "triggerDelete")?.body as { trigger: string; share: string; project: string };
  assert.equal(removed.trigger, SWEEP);
  assert.equal(removed.share, SHARE);
  assert.ok(removed.project, "Rust reads the project's triggers before it deletes");
  assert.deepEqual(Object.keys(removed).sort(), ["project", "share", "trigger"]);
  assert.deepEqual(h.state.bots.result, { id: SHARE, word: "Deleted “Nightly sweep”. The requests it made stay.", tone: "done", work: null });
  assert.deepEqual(h.state.bots.teams[0]?.routines, []);
});

test("a refused change reads in words; closing the sheet waits for a save in flight", async () => {
  let release: () => void = () => undefined;
  const h = harness((action) => {
    if (action === "triggerSet") return new Promise((_, reject) => { release = () => reject({ reason: "trigger_owner_only" }); });
    return server(() => [sweep()])(action);
  });
  await h.bots.load();
  await h.bots.openEdit(h.state.bots.teams[0]!.routines[0]!);
  const saving = h.bots.save(draft, 0);
  await new Promise((resolve) => setTimeout(resolve, 0));
  h.bots.closeSheet();
  assert.ok(h.state.bots.sheet, "the sheet stays while it saves");
  release();
  await saving;
  assert.equal(h.state.bots.sheet?.problem, "Only its owner or the team’s owner changes it.");
  h.bots.closeSheet();
  assert.equal(h.state.bots.sheet, null);
});
