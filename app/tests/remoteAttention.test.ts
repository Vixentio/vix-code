import assert from "node:assert/strict";
import { test } from "node:test";

import { keyOf, TRAY_ITEMS } from "../src/attention.ts";
import { linkAttention } from "../src/attentionLink.ts";
import { placeName, plain, remoteInbox, remoteLooking, remoteSignals } from "../src/remote/attention.ts";
import { createRemotes, type RemoteRef } from "../src/remote/remotes.ts";
import type { State, View } from "../src/store.ts";
import { activityClearable, activitySections } from "../src/ui/activity.ts";
import { inboxItems } from "../src/ui/selectors.ts";

const STUDIO = "00000000-0000-4000-8000-0000000000c2", MINI = "00000000-0000-4000-8000-0000000000c3";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const HOSTS: Record<string, string> = { [STUDIO]: "studio", [MINI]: "mini" };
const hostOf = (machine: string) => HOSTS[machine] ?? "that machine";
const task = (state: string, status: string, more = {}) => ({ task: "t", state, status, title: "Add hi", files: 2, added: 1, removed: 0, ...more });
const RUNNING = task("running", "applying"), REVIEW = task("readyForReview", "needsReview"), STOPPED = task("interrupted", "stopped");
const settle = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); };

/** The remote store and the link the app makes, with a local store that has nothing in it. */
async function wired(kept: Record<string, unknown> = {}, notifications = true) {
  let made = 0, clock = 1000, focused = false;
  let lanes: unknown[] = [];
  const later: (() => void)[] = [];
  const remotes = createRemotes({
    connected: async () => [], check: async () => ({ refused: null, ready: true, size: 1, folder: "" }), setUp: async () => { throw new Error(); }, removeEngine: async () => {},
    connect: async () => ({ agents: [], lanes }), disconnect: async () => {}, start: async () => ({}), ask: async () => ({}),
    known: async (machine) => kept[machine] ?? null, keep: async (machine, known) => { kept[machine] = JSON.parse(JSON.stringify(known)); },
    now: () => (clock += 1), newId: () => id(++made + Object.keys(kept).length * 1000), later: (run) => void later.push(run),
  });
  let state = {
    order: [], requests: {}, checkpoints: {}, ships: {}, view: { kind: "new" }, notifications: { on: notifications, available: true }, localOnly: true, account: null,
    projects: [], environments: { prompts: [] }, moves: { asks: [] }, inboxDone: [],
    host: { live: { incoming: [], tasks: [], questions: [] }, enabled: false, supported: false },
  } as unknown as State;
  const shown: View[] = [];
  const reports: Parameters<Parameters<typeof linkAttention>[1]["report"]>[0][] = [];
  const link = linkAttention({ get: () => state, subscribe: () => () => {}, show: (view: View) => { shown.push(view); }, hosting: {}, openWork: () => {} } as never, {
    report: async (report) => { reports.push(report); }, focused: () => focused,
    remote: {
      signals: () => remoteSignals(remotes.all(), hostOf), looking: (view) => remoteLooking(remotes.all(), view),
      saw: (keys) => remotes.saw(new Set([...keys].map((key) => key.slice("remote:".length)))),
      page: (notice) => { const ref = remotes.named(notice); return ref && { kind: "remote", ...ref }; },
    },
  });
  remotes.subscribe(link.update);
  link.update();
  const told = () => reports.flatMap((report) => report.notices.map((notice) => `${notice.title} ${notice.event}`));
  return {
    remotes, link, reports, shown, kept, told,
    bell: () => inboxItems({ ...state, remote: remoteInbox(remotes.all(), hostOf) }),
    saveNow: () => { while (later.length) later.shift()!(); },
    list: (next: unknown[]) => { lanes = next; },
    look: (view: View) => { focused = true; state = { ...state, view }; link.update(); },
    away: () => { focused = false; link.update(); },
    start: (machine = STUDIO, folder = "~/code/acme"): RemoteRef => remotes.start(machine, { folder, instruction: "Add hi", mode: "auto", agent: "claudeCode" }, () => assert.fail())!,
    hear: (ref: RemoteRef, method: string, params: object) => remotes.hear({ machine: ref.machine, method, params: { thread: ref.thread, ...params } }),
    lose: (machine = STUDIO) => remotes.hear({ machine, method: "remote.away", params: { message: "studio didn’t answer." } }),
  };
}

test("a question, a plan and a finished change there reach the notification, the Dock's count and the bell, with the machine's name", async () => {
  const there = await wired();
  await there.remotes.open(STUDIO);
  const ref = there.start();
  there.hear(ref, "thread.task", RUNNING);
  assert.deepEqual([there.reports.at(-1)!.running, there.reports.at(-1)!.localAgents, there.told()], [1, 0, []]);
  there.hear(ref, "thread.question", { question: id(501), summary: "Run `npm test`" });
  assert.deepEqual(there.told(), ["acme on studio needsYou"]);
  assert.deepEqual([there.reports.at(-1)!.needsYou, there.reports.at(-1)!.items[0]!.title], [1, "acme on studio"]);
  assert.deepEqual(there.bell().map(({ group, title, asked, project }) => [group, title, asked, project]), [["questions", "Add hi", "On studio: Run `npm test`", "acme"]]);

  there.hear(ref, "thread.questionResolved", { question: id(501) });
  assert.deepEqual([there.reports.at(-1)!.needsYou, there.bell()], [0, []]);
  there.hear(ref, "thread.task", task("awaitingPlanApproval", "readyToApply", { attention: "planApproval" }));
  assert.deepEqual([there.told().at(-1), there.told().length, there.bell()[0]!.group, there.reports.at(-1)!.needsYou], ["acme on studio needsYou", 2, "plans", 1]);
  there.hear(ref, "thread.task", RUNNING);
  there.hear(ref, "thread.task", REVIEW);
  assert.deepEqual([there.told().at(-1), there.told().length, there.reports.at(-1)!.needsYou], ["acme on studio needsReview", 3, 0]);
  assert.equal(there.bell()[0]!.asked, "On studio: Finished: 2 files to review");

  // The next turn's end is news again, and so is a failure.
  there.hear(ref, "thread.task", RUNNING);
  there.hear(ref, "thread.task", REVIEW);
  there.hear(ref, "thread.task", RUNNING);
  there.hear(ref, "thread.task", task("failed", "failed", { failure: { code: "x", message: "The agent isn’t signed in there." } }));
  assert.deepEqual(there.told().slice(3), ["acme on studio needsReview", "acme on studio failed"]);
  assert.equal(there.bell()[0]!.asked, "On studio: The agent isn’t signed in there.");
});

test("nothing is said about the request on screen, or with notifications off; what was looked at leaves the bell", async () => {
  const there = await wired();
  await there.remotes.open(STUDIO);
  const ref = there.start();
  there.hear(ref, "thread.task", RUNNING);
  there.look({ kind: "remote", ...ref });
  there.hear(ref, "thread.task", REVIEW);
  assert.deepEqual([there.told(), there.bell()], [[], []]);
  there.away();
  assert.deepEqual([there.told(), there.bell()], [[], []]);

  // Another request of that machine isn't on screen.
  const other = there.start();
  there.hear(other, "thread.task", RUNNING);
  there.look({ kind: "remote", ...ref });
  there.hear(other, "thread.task", REVIEW);
  assert.deepEqual([there.told().length, there.bell().length], [1, 1]);
  there.look({ kind: "remote", ...other });
  assert.deepEqual(there.bell(), []);

  const off = await wired({}, false);
  await off.remotes.open(STUDIO);
  const quiet = off.start();
  off.hear(quiet, "thread.task", REVIEW);
  assert.deepEqual([off.told(), off.bell().length], [[], 1]);
});

test("a notice opens its request by machine and thread together, and one that's gone opens nothing", async () => {
  const there = await wired();
  await there.remotes.open(STUDIO);
  await there.remotes.open(MINI);
  const [first, second] = [there.start(STUDIO), there.start(MINI)];
  for (const ref of [first, second]) there.hear(ref, "thread.task", REVIEW);
  assert.deepEqual(there.told(), ["acme on studio needsReview", "acme on mini needsReview"]);
  const notices = there.reports.flatMap((report) => report.notices);
  there.link.open("remote", notices[1]!.id);
  there.link.open("remote", notices[0]!.id);
  // Neither its thread nor the same id under another kind is a way in.
  there.link.open("remote", first.thread);
  there.link.open("request", notices[0]!.id);
  assert.deepEqual(there.shown, [{ kind: "remote", ...second }, { kind: "remote", ...first }]);
  await there.remotes.remove(first);
  there.link.open("remote", notices[0]!.id);
  assert.equal(there.shown.length, 2);
});

test("no list, report or local action holds a thread or question id from another machine", async () => {
  const there = await wired();
  await there.remotes.open(STUDIO);
  const [asks, done] = [there.start(), there.start()];
  there.hear(asks, "thread.task", RUNNING);
  there.hear(done, "thread.task", REVIEW);
  const news = () => JSON.stringify([there.bell(), there.reports]);
  there.hear(asks, "thread.question", { question: id(501), summary: "Run it" });
  for (const hidden of [asks.thread, done.thread, id(501)]) assert.ok(!news().includes(hidden));
  // The row's own answer would go to the engine here (`store.answer`), so a question there is only opened.
  assert.ok(there.bell().every((item) => item.question === undefined && item.target.kind === "remote" && item.action !== "Allow"));
  // Mark as seen keeps rows by their id in the local store: a finished one's has no thread in it.
  const { done: clearable } = activityClearable(activitySections(there.bell(), []));
  assert.equal(clearable.length, 1);
  assert.ok(!clearable[0]!.includes(done.thread));
});

test("a connection that ended while agents worked there is told once, and Reconnect brings no storm", async () => {
  const there = await wired();
  await there.remotes.open(STUDIO);
  const [older, asking, finished] = [there.start(), there.start(), there.start()];
  there.hear(older, "thread.task", RUNNING);
  there.hear(asking, "thread.task", RUNNING);
  there.hear(asking, "thread.question", { question: id(501), summary: "Run it" });
  there.hear(finished, "thread.task", REVIEW);
  const before = there.told().length;
  there.lose();
  there.lose();
  assert.deepEqual(there.told().slice(before), ["acme on studio away"]);
  assert.equal(there.reports.at(-1)!.needsYou, 0, "a question there can’t be answered now");
  assert.deepEqual(there.bell().map((item) => item.asked), ["On studio: Finished: 2 files to review", "On studio: the connection ended while an agent worked there"]);
  // A Reconnect that fails says nothing new; one that works finds them stopped, which the person asked for.
  there.lose();
  there.list([older, asking].map((ref) => ({ thread: ref.thread, name: "acme", task: STOPPED, stopped: true })).concat([{ thread: finished.thread, name: "acme", task: REVIEW, stopped: false }] as never));
  await there.remotes.connect(STUDIO);
  assert.equal(there.told().length, before + 1);
  assert.equal(there.bell().length, 1);

  // Again later is news again. With nothing at work, or after Disconnect, there's nothing to tell.
  there.hear(older, "thread.task", RUNNING);
  there.lose();
  assert.equal(there.told().length, before + 2);
  await there.remotes.connect(STUDIO);
  there.lose();
  assert.equal(there.told().length, before + 2);
});

test("a change that finished there while the connection was away is told on Reconnect", async () => {
  const there = await wired();
  await there.remotes.open(STUDIO);
  const ref = there.start();
  there.hear(ref, "thread.task", RUNNING);
  there.lose();
  there.list([{ thread: ref.thread, name: "acme", task: REVIEW, stopped: false }]);
  await there.remotes.connect(STUDIO);
  assert.deepEqual(there.told(), ["acme on studio away", "acme on studio needsReview"]);
});

test("kept requests come back without a notice, and only what the person hasn't seen is in the bell", async () => {
  const there = await wired();
  await there.remotes.open(STUDIO);
  const [seen, unseen, working] = [there.start(), there.start(), there.start()];
  there.hear(seen, "thread.task", REVIEW);
  there.hear(unseen, "thread.task", REVIEW);
  there.hear(working, "thread.task", RUNNING);
  there.look({ kind: "remote", ...seen });
  there.saveNow();
  const notice = there.remotes.request(unseen)!.notice;

  const again = await wired(there.kept);
  again.list([seen, unseen].map((ref) => ({ thread: ref.thread, name: "acme", task: REVIEW, stopped: false })).concat([{ thread: working.thread, name: "acme", task: STOPPED, stopped: true }] as never));
  await again.remotes.load(STUDIO);
  assert.deepEqual(again.bell().map((item) => item.target), [{ kind: "remote", notice }]);
  await again.remotes.open(STUDIO);
  await settle();
  assert.deepEqual([again.told(), again.bell().length], [[], 1]);
  // A notification from before the restart still finds its request.
  again.link.open("remote", notice);
  assert.deepEqual(again.shown, [{ kind: "remote", ...unseen }]);
});

test("words from another machine are one bounded, plain line, and its name is never cut off", () => {
  assert.equal(plain("  Do\u0000 it\u202E now\n\u200Bplease ", 40), "Do it now please");
  assert.equal(plain("a".repeat(50), 10), "a".repeat(9) + "…");
  const long = placeName("a-very-long-project-name-indeed", "a-very-long-machine-name.example");
  assert.ok(Array.from(long).length <= 48 && /… on a-very-long-machin/.test(long), long);
  assert.equal(placeName("\n", "studio"), "A request on studio");
  assert.equal(keyOf({ kind: "remote", id: "n" }), "remote:n");
  assert.ok(TRAY_ITEMS <= 8);
});
