// Development only: the Usage page (`?preview=usage`). Rust's request store answers saved requests from the last few
// weeks and the engine's lanes, as `requests_restore` would, each lane with the `usage` engine `usageV1` sends:
//   &engine=old     an older engine: its lanes carry no usage (the page says what it can't show)
//   &engine=none    the engine didn't answer
//   &signedout=1    signed out, using Vix Code locally (the teams' section is one sentence)
//   &team=none      signed in, but no team's month read yet
//   &requests=none  nothing started here yet (the empty state)
//   &expand=1       the refunds request and the chart tests opened, with their calls (`thread.usage`)
//   &extras=1       the refunds request was coordinated (its coordinator reported a cost) and one lane had an AI review;
//                   a race whose losers were freed keeps the cost each reported (the engine lists only the winner)
// Signed in, Team work is read first, as a person would have opened it, so Acme's month of Vix is held.

import type { Store } from "../store.ts";
import { newThread, type ChatItem } from "../model/thread.ts";
import { newRequest, type Lane, type Request } from "../model/request.ts";

const thread = (n: number) => `9e5c0000-1a2b-4c3d-8e4f-0000000000${String(n).padStart(2, "0")}`;
const requestId = (n: number) => `7b4d0000-1a2b-4c3d-8e4f-0000000000${String(n).padStart(2, "0")}`;
/** Today at hour:00, or earlier today when that hour hasn't come yet, so "Today" always has rows. */
function today(hour: number): number {
  const at = new Date();
  at.setHours(Math.min(hour, at.getHours()), 0, 0, 0);
  return at.getTime();
}
const daysAgo = (n: number, hour = 11) => {
  const at = new Date();
  at.setDate(at.getDate() - n);
  at.setHours(hour, 20, 0, 0);
  return at.getTime();
};

const task = (title: string, files: number, model: string | null) =>
  ({ task: `k-${title.length}`, title, state: "complete", status: "complete", attention: null, isDraft: false, failure: null, files, added: files * 9, removed: files * 2, model, plan: null });

interface Spec { n: number; name: string; agent?: string; model: string | null; files: number; turns: number; activeMs: number; costUSD: number | null }

function lane(spec: Spec, instruction: string, at: number): Lane {
  const id = thread(spec.n);
  const base = newThread(id, "p-web", "acme-web", instruction, at, spec.agent);
  const turns: ChatItem[] = Array.from({ length: spec.turns }, (_, i) => ({ kind: "turn", id: `${id}:turn:${i + 1}`, thread: id, number: i + 1 }));
  return {
    id: spec.name.toLowerCase().replace(/\s+/g, "-"), threadId: id, name: spec.name, responsibility: "implement", writes: true, brief: instruction,
    dependsOn: [], dependsOnLaneIds: [], areas: [], started: true, ...(spec.agent ? { agent: spec.agent } : {}), model: spec.model,
    thread: { ...base, updatedAt: at + spec.activeMs, task: task(instruction, spec.files, spec.model), items: [...base.items, ...turns] },
  };
}

function request(n: number, title: string, at: number, specs: Spec[]): { request: Request; specs: Spec[] } {
  const lanes = specs.map((spec) => lane(spec, title, at));
  return { request: { ...newRequest(requestId(n), "p-web", "acme-web", title, at), title, phase: "active", followed: lanes[0]!.threadId, lanes }, specs };
}

const SAVED = () => [
  request(1, "Partial refunds for EU orders", today(10), [
    { n: 1, name: "Refund API", model: "claude-sonnet-5-5", files: 6, turns: 5, activeMs: 14 * 60_000 + 20_000, costUSD: 1.37 },
    { n: 2, name: "Refund dialog", model: "claude-sonnet-5-5", files: 4, turns: 3, activeMs: 9 * 60_000, costUSD: 0.86 },
    { n: 3, name: "VAT tests", agent: "codex", model: null, files: 2, turns: 2, activeMs: 6 * 60_000 + 40_000, costUSD: null },
  ]),
  request(2, "Keyboard focus on the date picker", today(9), [
    { n: 4, name: "Claude", model: "claude-haiku-5-5", files: 1, turns: 1, activeMs: 2 * 60_000 + 10_000, costUSD: 0.08 },
  ]),
  request(3, "Empty state for the orders table", daysAgo(1, 16), [
    { n: 5, name: "Codex", agent: "codex", model: null, files: 3, turns: 2, activeMs: 11 * 60_000, costUSD: null },
  ]),
  request(4, "Move the chart tests to vitest", daysAgo(4), [
    { n: 6, name: "Claude", model: "claude-opus-5-5", files: 9, turns: 4, activeMs: 38 * 60_000, costUSD: 4.12 },
  ]),
  request(5, "Filter tests for the reports page", daysAgo(12), [
    { n: 7, name: "Gemini", agent: "gemini", model: null, files: 1, turns: 1, activeMs: 3 * 60_000, costUSD: null },
  ]),
];

/** `&extras=1`: a coordinator's and an AI review's reported costs, and a decided race whose freed lanes kept theirs. */
function withExtras(saved: ReturnType<typeof SAVED>): ReturnType<typeof SAVED> {
  const [first, ...rest] = saved;
  if (!first) return saved;
  const at = first.request.createdAt;
  const coordinated: Request = {
    ...first.request,
    coordinator: { id: "c0c0c0c0-0000-4000-8000-000000000001", agents: ["claudeCode", "codex"], limits: { lanes: 4, messages: 20, minutes: 60 },
      model: "claude-opus-5-5", state: "ended", startedAt: at, endedAt: at + 30 * 60_000, used: { lanes: 3, messages: 4 }, entries: [],
      end: { reason: null, succeeded: true, usage: { inputTokens: 41_000, outputTokens: 3_200, costUSD: 0.41 } } },
    lanes: first.request.lanes.map((lane, i) => i === 0 ? { ...lane, reviewCosts: [{ at: at + 20 * 60_000, costUSD: 0.12 }] } : lane),
  };
  const race = request(6, "Sticky header on scroll", today(8), [
    { n: 8, name: "Claude", model: "claude-sonnet-5-5", files: 2, turns: 2, activeMs: 4 * 60_000, costUSD: 0.31 },
    { n: 9, name: "Claude 2", model: "claude-sonnet-5-5", files: 3, turns: 3, activeMs: 5 * 60_000, costUSD: 0.44 },
  ]);
  const loser = race.request.lanes[1]!;
  race.request = { ...race.request, race: { lanes: 2, winner: race.request.lanes[0]!.id },
    lanes: [race.request.lanes[0]!, { ...loser, gone: "copy", usage: { activeMs: 5 * 60_000, costUSD: 0.44, turns: 3 } }] };
  return [{ ...first, request: coordinated }, ...rest, race];
}

const SHARE_ACME = "11111111-1111-4111-8111-111111111111";

/** A cloud request of Acme's this month whose run ended and reported its Vix, as Team work keeps it. */
function cloudRequest(): Request {
  const at = daysAgo(2, 14);
  const id = thread(20);
  const instruction = "Nightly flaky test sweep";
  const base = newThread(id, "p-web", "acme-web", instruction, at);
  const cloud = { work: requestId(20), run: "c0c0c0c0-1a2b-4c3d-8e4f-000000000020", agent: null, backend: "claude_code", mode: "auto",
    capMilli: 400_000, costMilli: 31_420, ended: true, revision: 1, after: 0, trace: 0, questions: [], steering: null };
  const lane: Lane = {
    id: "main", threadId: id, name: "Claude", responsibility: "implement", writes: true, brief: instruction, dependsOn: [], dependsOnLaneIds: [],
    areas: [], started: true, thread: { ...base, task: task(instruction, 5, "claude-sonnet-5-5"), cloud } as Lane["thread"],
  };
  return { ...newRequest(requestId(20), "p-web", "acme-web", instruction, at), title: instruction, phase: "active", followed: id, lanes: [lane],
    cloud: { share: SHARE_ACME, teamTitle: "Acme", plan: false, work: requestId(20) } };
}

/** `requests_restore` for `?preview=usage`, or undefined for any other command. */
export function previewUsage(command: string): unknown {
  if (command !== "requests_restore") return undefined;
  const engine = new URLSearchParams(location.search).get("engine");
  const params = new URLSearchParams(location.search);
  const saved = params.get("requests") === "none" ? [] : params.get("extras") === "1" ? withExtras(SAVED()) : SAVED();
  // A freed lane isn't the engine's any more: it isn't listed.
  const lanes = Object.fromEntries(saved.flatMap(({ request, specs }) => request.lanes.flatMap((l, i) => l.gone ? [] : [[l, i] as const]).map(([l, i]) => {
    const spec = specs[i]!;
    const usage = engine === "old" ? {} : { usage: { activeMs: spec.activeMs, costUSD: spec.costUSD, turns: spec.turns } };
    return [l.threadId, { status: "live", lane: { thread: l.threadId, project: { id: "p-web", name: "acme-web" }, task: l.thread!.task!.task,
      agentName: l.name, mode: "auto", createdAt: new Date(request.createdAt).toISOString(), state: l.thread!.task, stoppedByRestart: false, ...usage } }];
  })));
  const requests = [...saved.map(({ request }) => request), ...(engine === "none" ? [] : [cloudRequest()])];
  if (engine === "none") return { saved: { version: 1, requests, layouts: {}, selected: null }, lanes: {}, orphans: [], setAside: false, engine: false };
  return { saved: { version: 1, requests, layouts: {}, selected: null }, lanes, orphans: [], setAside: false, engine: true };
}

export async function seedUsage(store: Store) {
  const params = new URLSearchParams(location.search);
  if (params.get("signedout") === "1") {
    store.useLocally();
  } else if (params.get("team") !== "none") {
    await store.loadTeams();
    store.show({ kind: "work" });
    await store.loadWork();
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  store.show({ kind: "usage" });
  if (params.get("expand") !== "1") return;
  // The window renders once seeding is done: open the rows after that.
  void (async () => {
    for (const title of ["Partial refunds for EU orders", "Move the chart tests to vitest"]) {
      for (let i = 0; i < 100; i += 1) {
        const row = [...document.querySelectorAll<HTMLButtonElement>('section[aria-label="Usage"] li > button')].find((b) => b.textContent?.includes(title));
        if (row) { row.click(); break; }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
  })();
}

/** `thread.usage` for one lane of `?preview=usage`: its turns as calls (planning first), each with its share of the
 *  lane's time and reported cost. The chart tests' last follow-up ran today, so its time counts today once read. */
export function previewUsageCalls(threadId: string): unknown {
  const found = SAVED().flatMap(({ request, specs }) => specs.map((spec) => ({ request, spec }))).find(({ spec }) => thread(spec.n) === threadId);
  if (!found) throw { reason: "threadNotFound", message: "That thread isn't running here." };
  const { request: { createdAt }, spec } = found;
  const each = Math.round(spec.activeMs / spec.turns);
  const invocations = Array.from({ length: spec.turns }, (_, i) => ({
    model: spec.model ?? (spec.agent === "codex" ? "gpt-6.3" : spec.agent === "gemini" ? "gemini-4" : null),
    step: i === 0 ? "analyze" : i === 1 ? "execute" : "refine",
    // Never later than now: the page counts calls that ran up to now.
    startedAt: spec.n === 6 && i === spec.turns - 1 ? today(9) : Math.min(createdAt + i * (each + 90_000), Date.now() - (spec.turns - i) * 60_000),
    durationMs: each,
    costUSD: spec.costUSD === null ? null : Math.round((spec.costUSD / spec.turns) * 100) / 100,
  }));
  return { thread: threadId, invocations, turns: spec.turns, activeMs: spec.activeMs, costUSD: spec.costUSD, agent: spec.agent ?? "claudeCode" };
}
