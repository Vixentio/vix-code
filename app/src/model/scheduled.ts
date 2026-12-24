// Scheduled tasks: words an agent gets every hour, day, week or month in one project, with no bot. A run is an ordinary
// request there: its own copy, and its change waits in Needs you. Pure; src-tauri/src/scheduled.rs keeps the file.

import { DEFAULT_AGENT, type AgentKind } from "./agents.ts";
import { clockWord } from "./localBots.ts";
import { summariseRequest, type Request } from "./request.ts";
import type { ModeID, StateWord } from "./words.ts";

export type Repeat = "hourly" | "daily" | "weekdays" | "weekly" | "monthly";
export const REPEATS: readonly { value: Repeat; label: string }[] = [
  { value: "hourly", label: "Every hour" }, { value: "daily", label: "Every day" }, { value: "weekdays", label: "Weekdays" },
  { value: "weekly", label: "Every week" }, { value: "monthly", label: "Every month" },
];
export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
/** The bounds Rust checks again. */
export const SCHEDULED_LIMITS = { tasks: 50, runs: 20, title: 120, text: 8_000 } as const;

/** One time it was due. `busy`: the run before was still at work; `gone`: its project left Vix Code. */
export interface ScheduledRun { at: number; request: string | null; why: "busy" | "gone" | null }

export interface ScheduledTask {
  id: string;
  title: string;
  text: string;
  project: string;
  agent: AgentKind;
  /** Never "Never ask": nobody is there to say yes to it. */
  mode: Exclude<ModeID, "bypassPermissions">;
  repeat: Repeat;
  hour: number;
  minute: number;
  /** 0 is Sunday. */
  weekday: number;
  /** Of the month; a shorter month runs on its last day. */
  day: number;
  enabled: boolean;
  createdAt: number;
  nextAt: number;
  /** Newest first. */
  runs: ScheduledRun[];
}

/** A few to start from. */
export const EXAMPLES: readonly { title: string; text: string; repeat: Repeat }[] = [
  { title: "Update dependencies", repeat: "weekly", text: "Update the dependencies to their latest compatible versions. Run the tests and fix what the updates break. Leave out major versions, and list the ones that are waiting." },
  { title: "Fix flaky tests", repeat: "weekly", text: "Run the test suite a few times and find tests that don’t give the same result every time. Fix the cause, not the symptom, and say what made each one flaky." },
  { title: "Remove dead code", repeat: "monthly", text: "Find code, files and dependencies nothing uses any more. Remove only what you can show is unused, and keep the build and the tests passing." },
  { title: "Keep the docs right", repeat: "weekly", text: "Compare the README and the docs with the code as it is now. Correct what is no longer true. Change only documentation." },
];

export const newTask = (id: string, project: string, now: number): ScheduledTask => schedule({
  id, title: "", text: "", project, agent: DEFAULT_AGENT, mode: "auto", repeat: "weekly", hour: 9, minute: 0, weekday: 1, day: 1,
  enabled: true, createdAt: now, nextAt: now, runs: [],
}, now);

/** The first time after `from` that the task is due, in the person's own time. */
export function nextRun(task: Pick<ScheduledTask, "repeat" | "hour" | "minute" | "weekday" | "day">, from: number): number {
  const at = new Date(from);
  if (task.repeat === "hourly") {
    at.setMinutes(task.minute, 0, 0);
    if (at.getTime() <= from) at.setHours(at.getHours() + 1);
    return at.getTime();
  }
  if (task.repeat === "monthly") {
    const month = (n: number) => {
      const year = at.getFullYear(), days = new Date(year, at.getMonth() + n + 1, 0).getDate();
      return new Date(year, at.getMonth() + n, Math.min(task.day, days), task.hour, task.minute).getTime();
    };
    return month(0) > from ? month(0) : month(1);
  }
  at.setHours(task.hour, task.minute, 0, 0);
  const wanted = (date: Date) => task.repeat === "daily" || (task.repeat === "weekly" ? date.getDay() === task.weekday : date.getDay() % 6 !== 0);
  while (at.getTime() <= from || !wanted(at)) at.setDate(at.getDate() + 1);
  return at.getTime();
}

export const schedule = (task: ScheduledTask, now: number): ScheduledTask => ({ ...task, nextAt: nextRun(task, now) });

/** A task's name: what the person called it, else its first line. */
export const titleOf = (title: string, text: string): string =>
  (title.trim() || text.trim().split("\n")[0]!.trim()).slice(0, SCHEDULED_LIMITS.title).replace(/[\ud800-\udbff]$/u, "");

/** Why it can't be saved, or null. */
export function taskProblem(task: ScheduledTask, projects: readonly { id: string }[]): string | null {
  if (!task.text.trim()) return "Say what the agent should do.";
  if (task.text.length > SCHEDULED_LIMITS.text) return `Keep it under ${SCHEDULED_LIMITS.text.toLocaleString("en")} characters.`;
  if (!projects.some((project) => project.id === task.project)) return "Choose a project.";
  return null;
}

/** "Mondays 09:00", "Every month on the 1st, 09:00". */
export function whenWords(task: Pick<ScheduledTask, "repeat" | "hour" | "minute" | "weekday" | "day">): string {
  const time = clockWord(task.hour, task.minute);
  switch (task.repeat) {
    case "hourly": return task.minute ? `Every hour at :${String(task.minute).padStart(2, "0")}` : "Every hour";
    case "daily": return `Every day ${time}`;
    case "weekdays": return `Weekdays ${time}`;
    case "weekly": return `${WEEKDAYS[task.weekday]}s ${time}`;
    case "monthly": return `Monthly on the ${ordinal(task.day)}, ${time}`;
  }
}

export function ordinal(day: number): string {
  const tens = day % 100 >= 11 && day % 100 <= 13;
  return `${day}${tens ? "th" : ["th", "st", "nd", "rd"][day % 10] ?? "th"}`;
}

type Requests = Readonly<Record<string, Request | undefined>>;

/** What came of a run, from its request as it is now. */
export function runWord(run: ScheduledRun, requests: Requests): StateWord {
  if (run.why === "busy") return { word: "Skipped, the last run was still working", tone: "done" };
  if (run.why === "gone") return { word: "Its project isn’t in Vix Code any more", tone: "failed" };
  const request = run.request ? requests[run.request] : undefined;
  if (!request) return { word: "Started a request", tone: "done" };
  const { state } = summariseRequest(request);
  return state.tone === "review" ? { word: "Finished, to review", tone: "review" } : state;
}

/** Its agent still works, waits for its turn, or asks. */
export const working = (request: Request | undefined): boolean => !!request && ["running", "needs-you", "waiting"].includes(summariseRequest(request).state.tone);

export type Due = { kind: "start" } | { kind: "skip"; why: "busy" | "gone" };

/** What a task that is due does now; null when it isn't. Times missed while Vix Code was closed make one run, not many. */
export function due(task: ScheduledTask, now: number, projects: readonly { id: string }[], requests: Requests): Due | null {
  if (!task.enabled || task.nextAt > now) return null;
  if (!projects.some((project) => project.id === task.project)) return { kind: "skip", why: "gone" };
  const last = task.runs.find((run) => run.request);
  return last && working(requests[last.request!]) ? { kind: "skip", why: "busy" } : { kind: "start" };
}

/** The task after a run, or a time it left out. */
export const ran = (task: ScheduledTask, run: ScheduledRun, now: number): ScheduledTask =>
  ({ ...(task.nextAt <= now ? schedule(task, now) : task), runs: [run, ...task.runs].slice(0, SCHEDULED_LIMITS.runs) });

/** Rust's answer, checked already; a task that can't be read is left out. */
export function parseScheduled(raw: unknown): { tasks: ScheduledTask[]; locked: boolean } {
  const answer = (raw ?? {}) as { tasks?: unknown; locked?: unknown };
  const tasks = Array.isArray(answer.tasks) ? answer.tasks.filter((task): task is ScheduledTask =>
    !!task && typeof task === "object" && typeof task.id === "string" && typeof task.text === "string" && typeof task.nextAt === "number" && Array.isArray(task.runs)) : [];
  return { tasks, locked: answer.locked === true };
}
