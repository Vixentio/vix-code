// Development only: the person's variables for a project (settings&section=projects).
//   &variables=none   nothing set yet; &variables=agents   agents can read them; &variables=missing   one lost its value
//   &shell=on     some come from the login shell; &shell=direnv the project's .envrc isn't allowed
//   Import .env… offers a sample file's names.
// Rust's answers are mocked here, so a value typed on the page goes nowhere.
// And the night shift, over ?preview=tasks (its page, or with &page=needsyou its report there):
//   &night=empty     no draft and no goal task
//   &night=plan      three in the queue, two more to add
//   &night=on        one working, one finished, one waiting for its agent's reset, one left
//   &night=slept     it waits for Continue; &night=late its end time has passed too
//   &night=done      the report: finished, asking, stopped and not started
//   &night=locked    a newer app's file

import type { Night, NightItem } from "../model/night.ts";
import type { Store } from "../store.ts";

const variant = () => new URLSearchParams(location.search).get("variables");
let kept: { variables: { name: string; set: boolean }[]; agents: boolean } | null = null;

const state = () => kept ??= {
  variables: variant() === "none" ? [] : ["DATABASE_URL", "SENTRY_DSN", "STRIPE_SECRET_KEY"].map((name) => ({ name, set: !(variant() === "missing" && name === "SENTRY_DSN") })),
  agents: variant() === "agents",
};
const put = (names: readonly string[]) => {
  const now = state();
  kept = { ...now, variables: [...now.variables.filter((each) => !names.includes(each.name)), ...names.map((name) => ({ name, set: true }))].sort((a, b) => a.name.localeCompare(b.name)) };
  return kept;
};

const SHELL = [
  { name: "ANDROID_HOME" }, { name: "AWS_REGION", direnv: true }, { name: "GITHUB_TOKEN", credential: true }, { name: "HOMEBREW_PREFIX" }, { name: "JAVA_HOME" },
  { name: "SENTRY_DSN", credential: true }, { name: "STAGE", direnv: true },
];
let shell: string[] | null = null;
const shellState = () => {
  shell ??= new URLSearchParams(location.search).get("shell") === "on" ? ["AWS_REGION", "HOMEBREW_PREFIX", "JAVA_HOME"] : [];
  return { available: true, names: shell.map((name) => ({ name, direnv: name === "AWS_REGION" || name === "STAGE", set: name !== "HOMEBREW_PREFIX" })) };
};

export function previewVariables(command: string, a: Record<string, unknown>): unknown {
  switch (command) {
    case "project_shell_variables":
      return shellState();
    case "project_shell_read": {
      const blocked = new URLSearchParams(location.search).get("shell") === "direnv";
      return { id: "7a4f7e2c-1d3b-4c5a-9e8f-0a1b2c3d4e5f", direnv: blocked ? "notAllowed" : "read", refused: ["ANTHROPIC_API_KEY", "GIT_EDITOR", "NODE_OPTIONS"],
        names: SHELL.filter((each) => !blocked || !each.direnv).map((each) => ({ direnv: false, credential: false, ...each, chosen: shell?.includes(each.name) ?? false })) };
    }
    case "project_shell_take":
      if ((a.names as string[]).length) shell = a.names as string[];
      return shellState();
    case "project_shell_off":
      shell = [];
      return shellState();
    case "project_variables":
      return state();
    case "project_variable_set": {
      const name = String(a.name);
      if (["PATH", "NODE_OPTIONS"].includes(name)) {
        throw { reason: "variableName", message: "That name isn't allowed: it could change which programs run, or Vix Code sets it itself." };
      }
      if (a.value !== null) return put([name]);
      const variables = state().variables.filter((each) => each.name !== name);
      return kept = { variables, agents: state().agents && variables.length > 0 };
    }
    case "project_variable_reference": {
      const name = String(a.name);
      const variables = [...state().variables.filter((each) => each.name !== name), { name, set: true, reference: String(a.reference) }];
      return kept = { ...state(), variables: variables.sort((x, y) => x.name.localeCompare(y.name)) };
    }
    case "project_variables_agents":
      return kept = { ...state(), agents: a.agents === true };
    case "project_variables_pick":
      return { id: "8a4f7e2c-1d3b-4c5a-9e8f-0a1b2c3d4e5f", file: ".env.local", refused: ["NODE_OPTIONS", "TLS_CERT"],
        names: ["API_URL", "DATABASE_URL", "NODE_ENV", "S3_BUCKET"].map((name) => ({ name, replaces: state().variables.some((each) => each.name === name) })) };
    case "project_variables_import":
      return put((a.names as string[]) ?? []);
    default:
      return undefined;
  }
}

const scene = () => new URLSearchParams(location.search).get("night");
const uuid = (kind: number, n: number) => `${String(kind).repeat(8)}-1a2b-4c3d-8e4f-0000000000${String(n).padStart(2, "0")}`;
// The sample requests of ?preview=tasks (pages.ts): a failed one, one that works and one to review.
const REQUEST = (n: number) => `7b4d1111-1a2b-4c3d-8e4f-0000000000${String(n).padStart(2, "0")}`;
const THREAD = (n: number) => `9e5c1111-1a2b-4c3d-8e4f-0000000000${String(n).padStart(2, "0")}`;

function sample(): Night | null {
  const which = scene();
  if (which !== "on" && which !== "slept" && which !== "late" && which !== "done") return null;
  const now = Date.now(), hour = 3_600_000, on = which === "on";
  const start = on ? now - 2.4 * hour : now - 9 * hour;
  const item = (n: number, title: string, more: Partial<NightItem>): NightItem => ({
    id: uuid(4, n), todo: uuid(5, n), goal: null, task: null, project: "p-web", title, mode: "auto", agent: "claudeCode", ran: null, request: null, thread: null,
    startedAt: null, endedAt: null, cost: null, activeMs: null, stage: null, waitUntil: null, stop: null, ...more,
  });
  const ran = (request: number, thread: number, after: number, minutes: number, more: Partial<NightItem>): Partial<NightItem> =>
    ({ request: REQUEST(request), thread: THREAD(thread), startedAt: start + after * hour, endedAt: start + after * hour + minutes * 60_000, activeMs: minutes * 60_000, ...more });
  const last = on ? now : start + 5.1 * hour;
  return {
    id: uuid(3, 1), phase: on ? "on" : which === "done" ? "done" : "paused", start: "now", end: "07:00", atOnce: 1, maxRequests: 10, maxCost: 20, other: null, read: false,
    startAt: start, startedAt: start, endAt: on || which === "slept" ? now + 3 * hour : which === "late" ? null : now - 2 * hour, endedAt: which === "done" ? now - 2 * hour : null, seenAt: last,
    why: on ? null : which === "done" ? "end" : which === "slept" ? "restarted" : "slept",
    items: [
      item(1, "Empty state for the orders table", ran(4, 6, 0, 24, { agent: "codex", stage: "review" })),
      item(2, "Retry webhooks with capped backoff", ran(2, 4, 0, 71, { cost: 2.86, stage: which === "done" ? "waiting" : "running" })),
      item(3, "Filter tests for the reports page", ran(6, 8, 1.3, 12, { agent: "gemini", cost: 0.41, stage: "failed", ...(on ? { waitUntil: now + 0.7 * hour } : { stop: "limit" }) })),
      item(4, "Write down how to roll back the billing cut-over", which === "done" ? { stop: "end" } : {}),
    ],
  };
}

export function previewNight(command: string): unknown {
  if (command === "night_load") return { night: sample(), setAside: false, locked: scene() === "locked" };
  return command === "night_save" || command === "night_watch" ? null : undefined;
}

export async function seedNight(store: Store) {
  const which = scene();
  if (!which) return;
  for (let i = 0; i < 100 && !(store.get().loaded && store.get().night.loaded && !store.get().goals.locked); i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  if (which === "done") {
    store.notification("thread.question", { thread: THREAD(4), question: uuid(6, 1), summary: "Run `npm run db:reset -- --local`", reason: "It drops the local database." });
  }
  if (which === "on") {
    // Read as after a restart, so it goes on as it does when the person presses Continue.
    store.notification("thread.task", { thread: THREAD(8), task: "k", title: "Filter tests for the reports page", state: "failed", status: "failed", attention: null, isDraft: false,
      failure: { code: "usageLimited", message: "Gemini CLI reached its usage limit.", resetsAt: Date.now() + 42 * 60_000 }, files: 0, added: 0, removed: 0, model: null, plan: null });
    await store.night.goOn();
  }
  if (which === "plan") {
    const project = store.get().projects.find((each) => each.id === "p-web") ?? store.get().projects[0]!;
    for (const text of ["Shorten the retry wait to 30 seconds", "Explain the checkout error codes in the docs", "Fix the flaky date picker test"]) store.todo.add(project.id, text);
    store.goals.create({ name: "Move billing to the new API", outcome: "Every invoice goes through the new billing API.", due: null, project: project.id });
    const goal = () => store.get().goals.list[0]!;
    store.goals.addTask(goal().id, "Webhooks answer within two seconds");
    store.goals.addTask(goal().id, "Remove the old billing client once nothing imports it");
    const { todos } = store.get();
    store.night.add({ todo: todos[0]!.id }, project.id, todos[0]!.text);
    store.night.add({ goal: goal().id, task: goal().tasks[0]!.id }, project.id, goal().tasks[0]!.text);
    store.night.add({ todo: todos[1]!.id }, project.id, todos[1]!.text);
  }
  if (new URLSearchParams(location.search).get("page") !== "needsyou") store.show({ kind: "tasks", tab: "night" });
}
