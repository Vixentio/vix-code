// The demo (`?preview=demo`, and what the Vix Code Demo app opens: demo/README.md): the fullest window, made from the
// other scenarios' fixtures. Nothing here is real and nothing leaves the window: the core is the preview's mock.
//   Restored, as `requests_restore` answers after a restart: realData.ts's eight projects and their requests (without
//   its stress cases), usage.ts's requests with what their agents reported, and pages.ts's pull requests and outcomes
//   for the same requests.
//   Started when the window opens (seedDemo): the refunds plan approved and running in Split (the request it opens on),
//   a cloud plan of Acme's, a plan to approve, a request waiting on a question, one working, one failed and one
//   stopped. preview.ts adds hosting (an ask and a hosted run), the team's work, the bots and the teams' routines.
//   &view=grid, &open=usage|work|bots|review: see the end of seedDemo.

import type { Store } from "../store.ts";
import type { Request } from "../model/request.ts";
import { previewPages } from "./pages.ts";
import { LONG_TITLE, previewRealData } from "./realData.ts";
import { previewUsage, previewUsageCalls } from "./usage.ts";

type Step = [number, string, Record<string, unknown>];
interface LaneEntry { status: string; lane?: Record<string, unknown> }
interface Restored {
  saved: { version: number; requests: Request[]; layouts: Record<string, unknown>; selected: string | null };
  lanes: Record<string, LaneEntry>;
  orphans: unknown[];
  setAside: boolean;
  engine: boolean;
}

/** Acme's acme-web as the team's project (preview.ts's PROJ_WEB): cloud requests are grouped by it. */
const ACME_WEB = "22222222-2222-4222-8222-222222222222";
/** Restored requests the demo leaves out: the refunds request starts live instead, and webhook retries appear enough elsewhere. */
const STARTED_LIVE = new Set(["Partial refunds for EU orders", "Retry webhooks with capped backoff"]);
/** realData.ts's stress cases: a 300-character word in the long request and in the question of the one that asks. */
const STRESS = new Set([LONG_TITLE, "Run the archive tests on the signer"]);
/** What three of realData.ts's requests from earlier today reported, so the status bar and Usage have today's figures. */
const REPORTED_TODAY: Record<string, { activeMs: number; costUSD: number; turns: number }> = {
  "Fix rounding": { activeMs: 6 * 60_000 + 40_000, costUSD: 0.31, turns: 2 },
  "Explain why the March VAT report differs from the ledger by 0.02": { activeMs: 4 * 60_000 + 10_000, costUSD: 0.22, turns: 1 },
  "Tests for the credit note email": { activeMs: 12 * 60_000, costUSD: 0.64, turns: 3 },
};
/** Lanes given REPORTED_TODAY's figures, for `thread_usage`: thread → its figures and when its request started. */
const reported = new Map<string, { usage: { activeMs: number; costUSD: number; turns: number }; at: number }>();

function restored(): Restored {
  const usage = previewUsage("requests_restore") as Restored;
  const pages = previewPages("requests_restore") as Restored;
  const real = previewRealData("requests_restore", {}) as Restored;
  const pageOf = new Map(pages.saved.requests.map((request) => [request.title, request]));
  const requests: Request[] = [];
  const lanes: Record<string, LaneEntry> = {};
  // Usage's requests carry what their agents reported; Tasks' copies of the same requests carry their pull requests and
  // outcomes (one waits for review, one failed). The cloud request is Tasks' copy, which has its pull request.
  for (const request of usage.saved.requests) {
    if (STARTED_LIVE.has(request.title)) continue;
    const page = pageOf.get(request.title);
    if (request.cloud) {
      // Under Acme's acme-web (preview.ts's team project), so it shares a folder with the cloud plan started live.
      requests.push({ ...(page ?? request), projectId: ACME_WEB });
      continue;
    }
    const merged: Request = {
      ...request,
      ...(page?.publication ? { publication: page.publication } : {}),
      lanes: request.lanes.map((lane) => {
        const outcome = page?.lanes.find((theirs) => theirs.name === lane.name)?.thread?.task;
        if (!outcome || !lane.thread?.task) return lane;
        return { ...lane, thread: { ...lane.thread, task: { ...lane.thread.task, state: outcome.state, status: outcome.status } } };
      }),
    };
    requests.push(merged);
    for (const lane of merged.lanes) {
      const entry = usage.lanes[lane.threadId];
      if (entry) lanes[lane.threadId] = entry.lane ? { ...entry, lane: { ...entry.lane, state: lane.thread?.task } } : entry;
    }
  }
  for (const request of real.saved.requests) {
    if (STRESS.has(request.title)) continue;
    requests.push(request);
    const usageToday = REPORTED_TODAY[request.title];
    for (const lane of request.lanes) {
      const entry = real.lanes[lane.threadId];
      if (!entry) continue;
      if (usageToday && entry.lane) reported.set(lane.threadId, { usage: usageToday, at: request.createdAt });
      lanes[lane.threadId] = usageToday && entry.lane ? { ...entry, lane: { ...entry.lane, usage: usageToday } } : entry;
    }
  }
  return { saved: { version: 1, requests, layouts: {}, selected: null }, lanes, orphans: [], setAside: false, engine: true };
}

/** `thread.usage` for a lane with REPORTED_TODAY's figures: its turns as calls, each with its share. */
function reportedCalls(thread: string): unknown {
  const known = reported.get(thread);
  if (!known) return previewUsageCalls(thread);
  const { usage, at } = known;
  const each = Math.round(usage.activeMs / usage.turns);
  const invocations = Array.from({ length: usage.turns }, (_, i) => ({
    model: "claude-sonnet-5-5", step: i === 0 ? "analyze" : "execute", startedAt: at + i * each, durationMs: each,
    costUSD: Math.round((usage.costUSD / usage.turns) * 100) / 100,
  }));
  return { thread, invocations, turns: usage.turns, activeMs: usage.activeMs, costUSD: usage.costUSD, agent: "claudeCode" };
}

/** A second plan, waiting for approval: three agents on the admin sign-in. */
const TWO_FACTOR_ASK = "Require two-factor sign-in for admin accounts, with recovery codes, without changing sign-in for customers.";
const TWO_FACTOR = {
  status: "planned",
  title: "Two-factor sign-in for admins",
  summary: "I’ll build enrolment and the sign-in check together. The recovery code tests wait for the enrolment API.",
  agents: [
    { name: "Enrolment", responsibility: "implement", brief: "Let an admin add an authenticator app and confirm it with a code.",
      areas: ["Admin settings", "Authenticator secrets"], depends_on: [] },
    { name: "Sign-in check", responsibility: "implement", brief: "Ask admins for a code after their password; customers sign in as before.",
      areas: ["Sign-in flow", "Session"], depends_on: [] },
    { name: "Recovery codes", responsibility: "test", brief: "Cover one-time use, regeneration and a lost authenticator.",
      areas: ["Recovery codes", "Sign-in tests"], depends_on: ["Enrolment"] },
  ],
};

/** The demo's answer to a core command, or undefined to let the preview's usual answer stand. */
export function previewDemo(command: string, args: Record<string, unknown>): unknown {
  switch (command) {
    case "requests_restore":
      return restored();
    case "projects_list":
      return previewRealData("projects_list", args);
    case "thread_usage":
      return reportedCalls(String(args.thread));
    default:
      return undefined;
  }
}

/** The planner's proposal for an instruction of the demo's own, or undefined for the preview's usual one. */
export function demoPlan(instruction: string): unknown {
  return instruction === TWO_FACTOR_ASK ? TWO_FACTOR : undefined;
}

interface Script {
  play: (thread: string, steps: Step[]) => void;
  task: (status: string, extra?: Record<string, unknown>) => Record<string, unknown>;
  /** The refunds request's words, as the plan and lanes scenarios start it. */
  refunds: string;
  /** The revenue chart request's words and its scripted run (the threads scenario's working request). */
  chart: { ask: string; steps: Step[] };
  /** The threads scenario's failed and stopped requests (`&states=1`). */
  states: (store: Store, project: Parameters<Store["startThread"]>[0]) => Promise<void>;
}

/** Starts the demo's live requests, oldest first, and opens the refunds request in Split. */
export async function seedDemo(store: Store, { play, task, refunds, chart, states }: Script) {
  await store.loadTeams();
  const projects = store.get().projects;
  const web = projects.find((project) => project.id === "p-web") ?? projects[0];
  const api = projects.find((project) => project.id === "p-api") ?? web;
  if (!web || !api) return;
  await Promise.all([store.loadWork(), store.bots.load(), store.localBots.load()]);

  await states(store, web);
  const asking = await store.startThread(web, "Add accessibility checks to the checkout tests", "alwaysAsk");
  play(asking, [
    [30, "thread.task", task("applying", { title: "Accessibility checks for checkout" })],
    [60, "thread.activity", { kind: "narration", text: "The checkout tests run in Playwright. I’ll add axe to them as a dev dependency first." }],
    [90, "thread.question", { question: "q-axe", summary: "Claude Code wants to run `pnpm add -D @axe-core/playwright`",
      reason: "Always Ask asks before every command that changes the project.", offersAlwaysAllow: true }],
    [100, "thread.task", task("applying", { title: "Accessibility checks for checkout", state: "awaitingPermission", attention: "permission" })],
  ]);
  const running = await store.startThread(web, chart.ask, "auto");
  play(running, chart.steps);
  await store.startRequest(api, TWO_FACTOR_ASK, "alwaysAsk");

  // Acme's cloud plan: two agents in the cloud, one asking to run its tests (as `?preview=cloudplan`).
  const webTeam = store.get().teamProjects.find((project) => project.name === "acme-web");
  if (webTeam) {
    await store.startCloud(webTeam, "Switch billing webhook retries to capped exponential backoff and add idempotency tests.", { model: "", cap: "200", plan: true });
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    const cloud = store.get().order[0];
    if (cloud) {
      await store.approveCloudPlan(cloud, webTeam, {
        agents: {
          "webhook-api": { backend: "claude-code", model: "claude-sonnet-5-5", cap: "250" },
          "retry-tests": { backend: "claude-code", model: "claude-haiku-5-5", cap: "200" },
        },
      });
    }
  }

  // The refunds plan, approved: Claude Code on the API, Gemini CLI on the dialog, Codex on the VAT tests (as `?preview=lanes`).
  const split = await store.startRequest(web, refunds, "alwaysAsk");
  await store.refreshAgents(true);
  const proposal = store.get().requests[split]?.proposal;
  const slugs = proposal?.status === "planned" ? proposal.agents.map((agent) => agent.slug) : [];
  if (slugs[1]) store.chooseLaneAgent(split, slugs[1], { agent: "gemini", model: null });
  if (slugs[2]) store.chooseLaneAgent(split, slugs[2], { agent: "codex", model: null });
  await store.approveRequest(split);
  store.show({ kind: "thread", id: split });

  // `&view=grid` shows it in Grid; `&open=usage|work|bots` opens that place, `&open=review` reviews the orders table's
  // empty state (ready for review), `&open=lane` follows a request with one agent (its right panel beside it). The
  // rail's `&page=…` works too (preview.ts).
  const params = new URLSearchParams(location.search);
  if (params.get("view") === "grid") store.setLayout(split, "grid");
  const open = params.get("open");
  if (open === "usage" || open === "work" || open === "bots") store.show({ kind: open });
  // The revenue chart's request: one agent, working.
  if (open === "lane") store.show({ kind: "thread", id: running });
  if (open === "review") {
    const waiting = Object.values(store.get().requests).find((request) => request.title === "Empty state for the orders table");
    if (waiting) await store.review(waiting.id);
  }
}
