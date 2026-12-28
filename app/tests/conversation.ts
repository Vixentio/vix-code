// A whole conversation in the store, with a planner on this computer that answers what a test says and agents that end when
// one says so: for the tests of what follows from what.

import type { AtWork } from "../src/model/routes.ts";
import assert from "node:assert/strict";

import { exchangeAt } from "../src/model/exchange.ts";
import { report } from "../src/model/finish.ts";
import type { Request } from "../src/model/request.ts";
import { createStore, type Ports } from "../src/store.ts";

export const projects = [{ id: "p1", name: "support", root: "/work/support" }, { id: "p2", name: "finance", root: "/work/finance" }];
export const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
export const agent = (name: string, dependsOn: string[] = []) => ({ name, responsibility: "implement", brief: `Build ${name}.`, depends_on: dependsOn, areas: [] });
export const several = (title: string, ...names: string[]) => ({ status: "planned", title, summary: `${title}.`, agents: names.map((name) => agent(name)), plan_first: false });
export const one = (more = {}) => ({ status: "one_agent", title: "One", summary: "", question: "", choices: [], read_only: false, agents: [], plan_first: false, ...more });

/** The whole store, with a planner on this computer that answers `plans` in order, and agents that end when a test says. */
export async function conversation({ plans = [] as object[], first = "Build a support app", ports = {} as Partial<Ports>, features = {}, mode = "auto", choice = undefined as never } = {}) {
  let time = 1_000, ids = 0;
  const calls: string[] = [], asked: { words: string; context?: string | null; followUp?: { after?: string[]; soFar: string; atWork?: true; agents?: AtWork[]; together?: boolean } }[] = [], starts: Record<string, { words: string; after: string[] }> = {}, said: Record<string, string[]> = {};
  const queue = [...plans];
  const store = createStore({
    accountState: async () => ({ signedIn: false }), signOut: async () => undefined, engineStatus: async () => ({ state: "ready", message: null }), listProjects: async () => projects, workList: async () => ({ work: [] }),
    planRequest: async () => { throw { reason: "offline", message: "" }; },
    herePlan: {
      make: async (plan: string, _project: string, words: string, context: string | null, followUp?: { after?: string[]; soFar: string; atWork?: true; agents?: AtWork[]; together?: boolean }) => {
        calls.push("plan"); asked.push({ words, context, ...(followUp ? { followUp } : {}) });
        const proposal = queue.shift() ?? one();
        const answer = typeof proposal === "function" ? await (proposal as () => Promise<object>)() : proposal;
        if ("answered" in answer) {
          if (answer.answered) store.notification("plan.hereActivity", { plan, kind: "message", text: answer.answered });
          return { plan, succeeded: true, answered: !!answer.answered, ...("route" in answer ? { route: answer.route } : {}) };
        }
        return { plan, succeeded: true, proposal: answer };
      },
      stop: async () => { calls.push("stop plan"); return {}; },
    },
    start: async (...args: Parameters<Ports["start"]>) => { calls.push(`start ${args[5]}`); starts[args[5]!] = { words: args[2], after: args[4] ?? [] }; return {}; },
    answer: async () => ({}), approvePlan: async () => ({}),
    steer: async (thread: string, text: string) => { calls.push(`tell ${nameOf(thread)}`); (said[nameOf(thread)] ??= []).push(text); return {}; },
    resume: async (thread: string, text?: string) => { calls.push(`resume ${nameOf(thread)}`); (said[nameOf(thread)] ??= []).push(text ?? ""); return {}; },
    stop: async (thread: string) => { calls.push(`stop ${nameOf(thread)}`); return {}; },
    newID: () => `t${++ids}`, now: () => ++time,
    environments: { inspect: async () => ({ trusted: true }), trust: async () => undefined, start: async () => undefined, open: async () => undefined, stop: async () => undefined, archive: async () => undefined },
    finishedApp: { run: async (app: string, _project: string, threads: string[]) => { calls.push(`join ${threads.length}`); apps.push(app); return { server: true, kept: [] }; } },
    ...ports,
  } as unknown as Ports);
  const apps: string[] = [];
  const nameOf = (thread: string) => Object.values(store.get().requests).flatMap((request) => request.lanes).find((lane) => lane.threadId === thread)?.name ?? thread;
  const on = Object.fromEntries(["laneBase", "finishedApp", "finishedChecks", "settles", "planHere", "planFollowUps", "retryFailed"].map((name) => [name, "available"]));
  store.engineStatus({ state: "ready", message: null, features: { ...store.get().engine.features, ...on, ...features } } as never);
  const id = await store.startRequest(projects[0]!, first, mode as never, undefined as never, choice);
  await tick();
  const now = (): Request => store.get().requests[id]!;
  const lane = (name: string) => now().lanes.find((each) => each.name === name)!;
  const state = async (name: string, task: object) => { store.notification("thread.task", { thread: lane(name).threadId, files: lane(name).thread?.task?.files ?? 0, added: lane(name).thread?.task?.added ?? 0, at: ++time, ...task }); await tick(); };
  const turns = new Map<string, { number: number; atMs: number; files: number; filesChanged: number }[]>();
  /** An agent works, says something and ends; it changed files unless `files` is 0. As with the engine, what the turn did
   *  is recorded a little after its end, when words for the next one may be there already. */
  const works = async (name: string, words = `${name} is done.`, task: object = {}) => {
    await state(name, { status: "applying" });
    store.notification("thread.activity", { thread: lane(name).threadId, kind: "narration", text: words, at: ++time });
    await state(name, { status: "needsReview", files: 1, added: 3, ...task });
    const thread = lane(name).threadId, before = turns.get(thread) ?? [], { files } = task as { files?: number };
    const own = [...before, { number: before.length + 1, atMs: ++time, files: files ?? 1, filesChanged: files === undefined ? 1 : Math.max(0, files - (before.at(-1)?.files ?? 0)) }];
    turns.set(thread, own);
    store.notification("thread.checkpoints", { thread, turns: own });
    await tick();
  };
  /** What an agent says and does on the way, without an end. */
  const does = async (name: string, ...events: object[]) => {
    for (const event of events) store.notification("thread.activity", { thread: lane(name).threadId, at: ++time, ...event });
    await tick();
  };
  const checked = async (state: "passed" | "failed" = "passed") => {
    store.notification("environment.state", { thread: now().finish!.app, state: "running", port: 41_030 });
    await tick();
    store.notification("request.checks", { app: now().finish!.app, done: true, checks: [{ name: "npm test", role: "test", state }] });
    await tick();
  };
  const reply = async (words: string) => { const sent = await store.reply(id, words); await tick(); return sent; };
  return { store, id, calls, asked, starts, said, apps, now, lane, state, works, does, checked, reply, at: (index: number) => exchangeAt(now(), index) };
}
/** A first request several agents built, checked and ready. */
export async function built(plans: object[] = [], more: object = {}) {
  const talk = await conversation({ plans: [several("Support app", "Tickets", "Customers"), ...plans], ...more });
  await talk.works("Tickets");
  await talk.works("Customers");
  await talk.checked();
  assert.equal(talk.now().finish?.phase, "ready");
  talk.calls.length = 0;
  return talk;
}
export const summary = (request: Request) => { const { lead, words } = report(request); return `${lead} ${words}`; };

export const reviewer = (name: string, dependsOn: string[] = []) => ({ name, responsibility: "review", brief: "Review how the warehouse data is kept.", depends_on: dependsOn, areas: [] });
export const FOUND = "I sent the same delivery twice.\n\n- [blocker] A delivery that is sent twice is counted twice\n  Where: src/deliveries.ts\n  Why: the amount is added again\n\n- [should-fix] An empty name is saved\n  Where: src/items.ts";
/** Two agents build while a third reviews, and nobody was told to wait for it. */
export async function stockroom(more: object = {}) {
  const talk = await conversation({ first: "Build a stock app", plans: [{ ...several("Stock app", "Deliveries", "Items"), agents: [agent("Deliveries"), agent("Items"), reviewer("Data review")] }], ...more });
  const wrote = (name: string, path: string) => talk.store.notification("thread.activity", { thread: talk.lane(name).threadId, kind: "tool", summary: `Edit ${path}`, path, writes: true, at: 1 });
  return { ...talk, wrote };
}
