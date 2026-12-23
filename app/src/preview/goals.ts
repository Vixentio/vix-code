// Development only: a goal over the sample requests of ?preview=tasks (it works over any preview with a project).
// &goal=busy       requests here and a teammate's, tasks not started, notes, a result to keep (&look=board, &note=1)
// &goal=empty      just made: nothing in it
// &goal=teammate   it waits on a teammate only
// &goal=start      New request for one of its tasks, the block open
// &goal=thread     over ?preview=threads: the open request is in the goal
// &goal=done       every task done
// &goal=new        the New goal sheet; &goal=remove the busy one's Remove goal
// &goal=limit      over ?preview=usage: a limit partly used, by agents that report a cost and one that doesn't;
//                  &goal=limited the same goal at its limit, &goal=blocked New request for one of its tasks then
// &goal=ready      New request for a task that is only a title, one running request in its files (&ready=…, places.ts)
// &goal=template   New goal, started from a template; &goal=save Save as template
// &goal=locked     a newer app's file: goals can't be read or changed
// &goal=team…      a goal shared with a team (./teamGoals.ts)
// Nothing is saved.

import { setTaskState } from "../model/goals.ts";
import { NO_WORDS } from "../goalStore.ts";
import type { Store } from "../store.ts";
import { requestTitle } from "../ui/selectors.ts";
import { previewGoalServer, previewUnsent, teamScene } from "./teamGoals.ts";

const search = () => new URLSearchParams(location.search);
const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function previewGoals(command: string): unknown {
  if (command === "goals_load") return { goals: [], setAside: false, locked: search().get("goal") === "locked" };
  return command === "goals_save" ? null : undefined;
}

async function press(name: string, among = "button") {
  for (let i = 0; i < 60; i += 1) {
    const found = [...document.querySelectorAll<HTMLElement>(among)].find((button) => (button.getAttribute("aria-label") ?? button.textContent ?? "").trim().startsWith(name));
    if (found) { found.click(); return; }
    await later(50);
  }
}

export async function seedGoals(store: Store) {
  const scene = search().get("goal");
  if (!scene || scene === "locked") return;
  for (let i = 0; i < 100 && !(store.get().loaded && !store.get().goals.locked && store.get().work.items.length); i += 1) await later(50);
  const { projects } = store.get();
  const project = projects[0]?.id ?? null;
  if (scene === "new" || scene === "template") {
    store.goals.sheet({ kind: "new", from: NO_WORDS });
    if (scene === "template") {
      await press("Start from");
      await press("A bug hunt", '[role="option"]');
    }
    return;
  }
  if (["limit", "limited", "blocked"].includes(scene)) await later(1_000);
  // The day falls a month ahead whenever the preview is opened.
  const due = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
  store.goals.create({ name: "Move billing to the new API", due, project,
    outcome: "Every invoice, refund and webhook goes through the new billing API, and the old client is gone from the code." });
  const { id } = store.get().goals.list[0]!;
  const add = (title: string, team = false) => {
    const { requests, work } = store.get();
    const here = team ? undefined : Object.values(requests).find((request) => request.title === title);
    const item = work.items.find((each) => each.title === title);
    if (here) store.goals.add(id, { id: here.id, share: null, title });
    else if (item) store.goals.add(id, { id: item.id, share: item.share, title });
  };
  const task = (text: string, done = false) => {
    store.goals.addTask(id, text);
    const made = store.get().goals.list[0]!.tasks.at(-1)!.id;
    if (done) store.goals.change(id, (goal) => setTaskState(goal, made, "done"));
  };
  if (teamScene()) return seedTeamGoal(store, id, scene);
  if (scene === "empty") return;
  if (scene === "limit" || scene === "limited" || scene === "blocked") {
    const { requests, order } = store.get();
    for (const each of order.slice(0, 5)) store.goals.add(id, { id: each, share: null, title: requestTitle(requests[each]!) });
    task("Remove the old billing client\nOnce nothing imports it. Search for `billing/legacy`.");
    store.goals.limit(id, scene === "limit" ? { dollars: 40, requests: 12 } : { dollars: 40, requests: 5 });
    if (scene === "blocked") store.goals.begin(id, store.get().goals.list[0]!.tasks.at(-1)!.id);
    return;
  }
  if (scene === "ready") {
    const running = Object.values(store.get().requests).find((request) => request.title === "Retry webhooks with capped backoff");
    running?.lanes[0]?.thread?.written.push("src/webhooks/retry.ts", "src/webhooks/queue.ts");
    task("Log each retry in `src/webhooks/`");
    store.goals.begin(id, store.get().goals.list[0]!.tasks.at(-1)!.id);
    return;
  }
  if (scene === "thread") {
    const { requests, order } = store.get();
    for (const each of order) store.goals.add(id, { id: each, share: null, title: requestTitle(requests[each]!) });
    store.show({ kind: "thread", id: order[0]! });
    return;
  }
  if (scene === "teammate") {
    add("Billing emails show the plan's name");
    add("Filter tests for the reports page", true);
    add("Rotate the session cookie secret");
    return;
  }
  if (scene === "done") {
    add("Billing emails show the plan's name");
    add("Move the chart tests to vitest");
    task("Tell support which invoices look different", true);
    store.goals.addNote(id, { title: "What we decided", text: "Old invoices keep their numbers.", kind: "decision", include: true });
    return;
  }
  add("Partial refunds for EU orders");
  add("Retry webhooks with capped backoff");
  add("Empty state for the orders table");
  add("Rate limit the export endpoint");
  add("Filter tests for the reports page");
  task("Remove the old billing client once nothing imports it");
  task("Write down how to roll back");
  task("Agree the cut-over day with support", true);
  store.goals.addNote(id, { title: "Refunds need the old client’s key", text: "The old client also signs refunds. Keep it until `refunds.sign` moves.", kind: "finding", include: true });
  store.goals.addNote(id, { title: "Both clients run until March", text: "## Decision\n\nBoth clients run side by side until the first full invoice run.\n\n- New invoices use the new API\n- Old ones stay readable\n- **No** double charges: the idempotency key is shared", kind: "decision", include: true });
  store.goals.addNote(id, { title: "Questions for finance", text: "Who signs off the first run?", kind: "note", include: false });
  if (scene === "save") store.goals.sheet({ kind: "template", id });
  if (scene === "remove") store.goals.sheet({ kind: "remove", id });
  if (scene === "start") {
    const next = store.get().goals.list[0]!.tasks.find((each) => each.text.startsWith("Remove the old"))!;
    store.goals.begin(id, next.id);
    await press("The agent also gets");
  }
  if (search().get("look") === "board") await press("Board");
  if (search().get("note") === "1") await press("Both clients run until March");
}

async function until(ready: () => boolean) {
  for (let i = 0; i < 100 && !ready(); i += 1) await later(50);
}

async function seedTeamGoal(store: Store, id: string, scene: string) {
  const goal = () => store.get().goals.list.find((each) => each.id === id)!;
  const team = () => store.get().goals.team;
  await until(() => Object.keys(team().shares).length > 0);
  const share = Object.keys(team().shares)[0]!;
  const here = Object.values(store.get().requests).find((request) => request.title === "Retry webhooks with capped backoff");
  if (here) store.goals.add(id, { id: here.id, share: null, title: here.title! });
  for (const item of store.get().work.items.filter((each) => each.share === share).slice(0, 2)) store.goals.add(id, { id: item.id, share, title: item.title });
  for (const words of ["Remove the old billing client once nothing imports it", "Write down how to roll back", "Agree the cut-over day with support"]) store.goals.addTask(id, words);
  store.goals.change(id, (each) => setTaskState(each, each.tasks.at(-1)!.id, "done"));
  store.goals.addNote(id, { title: "Refunds need the old client’s key", text: "The old client also signs refunds. Keep it until `refunds.sign` moves.", kind: "finding", include: true, ...(here ? { from: { request: here.id, item: "a:1" } } : {}) });
  store.goals.addNote(id, { title: "Both clients run until March", text: "Both clients run side by side until the first full invoice run.", kind: "decision", include: true });
  if (scene === "teamshare") { store.goals.sheet({ kind: "share", id }); return; }
  await store.goals.team.share(id, share, new Set([goal().notes[0]!.id]), new Set());
  const kept = previewGoalServer.goals.get(id)!, maya = { changedBy: "aaaa0000-aaaa-4aaa-8aaa-000000000003", changedByName: "Maya Chen" };
  kept.goal.updatedAt = new Date(Date.now() - 12 * 60_000).toISOString();
  kept.tasks.splice(2, 0, { id: "70000000-0000-4000-a000-0000000000d1", hidden: true, revision: 1 });
  kept.notes.unshift({ id: "70000000-0000-4000-a000-0000000000d2", title: "Finance signs off the first run", body: "Maya asks them on Thursday.", kind: "note", include: true, work: null, revision: 1, ...maya, createdAt: kept.goal.updatedAt });
  if (scene === "teamviewer") previewGoalServer.state.canEdit = false;
  if (scene === "teamarchived" || scene === "teamarchive") kept.goal.archived = true;
  await store.goals.team.open(id);
  const task = goal().tasks.find((each) => each.text.startsWith("Write down"))!;
  const write = (words: string) => store.goals.change(id, (each) => ({ ...each, tasks: each.tasks.map((one) => (one.id === task.id ? { ...one, text: words } : one)) }));
  if (scene === "teamunsent") { previewUnsent.on = true; write("Write down how to roll back, with who to call"); }
  if (scene === "teamrefused") {
    Object.assign(kept.tasks.find((each) => each.id === task.id)!, { words: "Write the rollback steps in the runbook", revision: 2, ...maya });
    write("Write down how to roll back, with who to call");
  }
  if (scene === "teamarchive") store.goals.sheet({ kind: "archived" });
}
