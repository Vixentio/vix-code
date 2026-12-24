// Development only: Coordinate (`?preview=coordinator`, model/coordinator.ts). The store starts a coordinator through
// its real path (Rust's `coordinator_start` answered here) and the scripted engine plays `coordinator.activity` and the
// lanes' own notifications. &stage=running (the default): its plan and three lanes, one working, one waiting for
// review, one asking the person. &stage=limit: it reached its limit of lanes. &stage=stopped: the person stopped it
// (its lanes keep working). &stage=failed: Claude Code isn't signed in. New request for one is a goal's
// Coordinate (?preview=goals).
// &open=lane opens the first agent on the right, which shows the coordinator's message in the lane's conversation.
// Nothing here runs anything.

import { rightPanel } from "../ui/rightPanel.ts";
import { emit } from "@tauri-apps/api/event";

import type { Store } from "../store.ts";

const PROJECT = { id: "p-web", name: "acme-web", root: "/Users/ada/code/acme-web" };
const WORDS = "Split checkout into three steps (address, delivery and payment) and keep the old /checkout link working.";
const LANES = [
  { id: "7c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e01", name: "Steps", agent: "claudeCode" },
  { id: "7c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e02", name: "Router", agent: "codex" },
  { id: "7c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e03", name: "Tests", agent: "gemini" },
] as const;
const BRIEFS: Record<string, string> = {
  Steps: "Split src/checkout/CheckoutPage.tsx into three step components: Address, Delivery and Payment. Keep the form state in useCheckout.",
  Router: "Add routes /checkout/address, /checkout/delivery and /checkout/payment. Redirect /checkout to the first step.",
  Tests: "Add Playwright tests that walk the three steps and check the old /checkout link still lands on the first step.",
};
const PLAN = [
  "Here's how I'll split this:",
  "",
  "1. **Steps**: Claude Code splits the page into three step components.",
  "2. **Router**: Codex adds a route per step and keeps `/checkout` working.",
  "3. **Tests**: Gemini CLI writes end-to-end tests once the routes exist.",
  "",
  "I'll read each lane as it works and message it when the others change what it needs.",
].join("\n");

const stage = () => new URLSearchParams(location.search).get("stage") ?? "running";
let coordinator = "";
let at = Date.now();

const notify = (method: string, params: Record<string, unknown>) => emit("engine://notification", { method, params });
const activity = (params: Record<string, unknown>) => notify("coordinator.activity", { coordinator, at: (at += 1500), ...params });
const task = (status: string, extra: Record<string, unknown> = {}) =>
  ({ task: "k", title: null, state: status === "needsReview" ? "readyForReview" : "executing", status, attention: null, isDraft: false, files: 0, added: 0, removed: 0, ...extra });

/** Rust's answers for the coordinator, or undefined for any other command. */
export function previewCoordinator(command: string, args: Record<string, unknown>): unknown {
  switch (command) {
    case "coordinator_start":
      coordinator = String(args.coordinator);
      return { coordinator, model: "claude-opus-5-5", limits: args.limits, agents: args.agents };
    case "coordinator_stop":
      // Its end comes before the answer, as the engine sends it.
      return activity({ kind: "end", succeeded: false, reason: "stopped", model: "claude-opus-5-5", usage: { inputTokens: 41_200, outputTokens: 3_900 } })
        .then(() => ({ ok: true }));
    default:
      return undefined;
  }
}

export const COORDINATOR_COMMANDS = ["coordinator_start", "coordinator_stop"];

async function startLane(spec: typeof LANES[number], used: number) {
  await activity({ kind: "lane", lane: spec.id, name: spec.name, agent: spec.agent, instruction: BRIEFS[spec.name], mode: "auto",
    project: PROJECT, used: { lanes: used, messages: 0 } });
  await notify("thread.startProgress", { thread: spec.id, step: "copying" });
  await activity({ kind: "laneStarted", lane: spec.id, task: `task-${spec.name}`, copy: `/Users/ada/Library/Application Support/ai.vixentio.code/Engine/Agents/thread-${spec.id}`,
    branch: `vixentio/${spec.name.toLowerCase()}-${spec.id.slice(-4)}`, agent: spec.agent });
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function play(store: Store, id: string) {
  const word = stage();
  if (word === "failed") {
    await activity({ kind: "end", succeeded: false, reason: "notSignedIn", model: "claude-opus-5-5" });
    return;
  }
  const [steps, router, tests] = LANES;
  await activity({ kind: "message", text: PLAN });
  await startLane(steps, 1);
  await notify("thread.task", { thread: steps.id, ...task("applying", { title: "Split checkout into steps", agent: "claudeCode" }) });
  await notify("thread.activity", { thread: steps.id, kind: "narration", text: "I'll move the address fields into their own component first." });
  await notify("thread.activity", { thread: steps.id, kind: "tool", id: "s1", text: "Read src/checkout/CheckoutPage.tsx" });
  await notify("thread.activity", { thread: steps.id, kind: "toolFinished", id: "s1", succeeded: true });
  await startLane(router, 2);
  await notify("thread.task", { thread: router.id, ...task("applying", { title: "Routes for each checkout step", agent: "codex" }) });
  await notify("thread.activity", { thread: router.id, kind: "narration", text: "Added the three routes and a redirect from /checkout." });
  await notify("thread.task", { thread: router.id, ...task("needsReview", { title: "Routes for each checkout step", files: 2, added: 24, removed: 3, agent: "codex" }) });
  await startLane(tests, 3);
  await notify("thread.task", { thread: tests.id, ...task("applying", { title: "End-to-end tests for checkout steps", agent: "gemini" }) });
  await notify("thread.question", { thread: tests.id, question: "q-tests", summary: "Gemini CLI wants to run npx playwright install chromium", reason: "Auto asks before commands it doesn't know." });
  await notify("thread.task", { thread: tests.id, ...task("applying", { title: "End-to-end tests for checkout steps", state: "awaitingPermission", attention: "permission", agent: "gemini" }) });
  await activity({ kind: "tool", tool: "read_lane", lane: router.id, ok: true, used: { lanes: 3, messages: 0 } });
  await activity({ kind: "sent", lane: steps.id, text: "Router now serves `/checkout/address`. Export the step components from `src/checkout/steps/index.ts` so it can import them.",
    delivery: "steered", used: { lanes: 3, messages: 1 } });
  await activity({ kind: "tool", tool: "wait", ok: true, seconds: 45, used: { lanes: 3, messages: 1 } });
  await activity({ kind: "message", text: "Router is ready for review. Steps is moving the forms, and Tests is waiting for you to allow a command." });
  if (word === "limit") {
    await activity({ kind: "tool", tool: "start_lane", ok: false, note: "It reached its limit of 3 lanes.", used: { lanes: 3, messages: 1 } });
    await activity({ kind: "limit", limit: "lanes", allowed: 3, used: { lanes: 3, messages: 1 } });
    await activity({ kind: "end", succeeded: false, reason: "limit", limit: "lanes", model: "claude-opus-5-5", usage: { inputTokens: 52_800, outputTokens: 4_100, costUSD: 0.86 } });
  }
  if (word === "stopped") {
    await pause(200);
    await store.stopCoordinator(id, "keep");
  }
}

const click = (selector: string, text: string) => {
  const found = [...document.querySelectorAll<HTMLElement>(selector)].find((el) => el.textContent?.trim().includes(text));
  found?.click();
  return !!found;
};

/** Starts the coordinator through the store once the window is ready, then plays its activity. */
export function seedCoordinator(store: Store) {
  const word = stage();
  let tries = 0;
  const timer = setInterval(async () => {
    if (++tries > 60) return clearInterval(timer);
    const state = store.get();
    if (state.engine.features?.coordinate !== "available" || !state.projects.some((p) => p.id === PROJECT.id)) return;
    clearInterval(timer);
    at = Date.now();
    const limits = word === "limit" ? { lanes: 3, messages: 20, minutes: 60 } : { lanes: 4, messages: 20, minutes: 60 };
    const id = await store.startCoordinator(PROJECT, WORDS, "auto", { agents: ["claudeCode", "codex", "gemini"], limits, model: null });
    if (!id) return;
    await play(store, id);
    if (new URLSearchParams(location.search).get("open") === "lane") rightPanel.openAgent(store, id, LANES[0].id);
  }, 150);
}
