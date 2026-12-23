// Making and changing a schedule routine from the Bots page: who may (the server's rule, `private.trigger_set`, shown
// ahead of time), the person's own time against the UTC hour the server keeps, the sheet's checks (the server's bounds,
// `private.trigger_config_clean`, and the ones Rust checks again: src-tauri/src/backend.rs `SCHEDULE_CONFIG`), and the
// body `triggerSet` is sent with. Only daily and weekly schedules: cron, webhooks and auto-start stay on the web.

import { scheduleOf, type Preset, type Routine, type Schedule, type TeamBots } from "./bots.ts";

type Row = Record<string, unknown>;

export type Cadence = "daily" | "weekly";

/** The server's bounds on a routine's words (`trigger_config_clean`) and its options together (the `sharing` function). */
export const MAXIMUM_TITLE = 200;
export const MAXIMUM_BRIEF = 3_000;
export const MAXIMUM_CONFIG = 6_000;

export const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/** The sheet lists the week from Monday. */
export const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

const DAY = 1_440;
const WEEK = 7 * DAY;
const mod = (n: number, m: number) => ((n % m) + m) % m;

// MARK: - Time

/** The person's offset from UTC at a moment, in minutes east (UTC+05:30 is 330). */
export function zoneAt(at: number): number {
  return -new Date(at).getTimezoneOffset() || 0;
}

/** Whether the person's clocks change in the year of a moment (the offset in January and July differ). */
export function zoneShifts(at: number): boolean {
  const year = new Date(at).getFullYear();
  return zoneAt(new Date(year, 0, 1).getTime()) !== zoneAt(new Date(year, 6, 1).getTime());
}

export interface Slot { weekday: number | null; hour: number }

/**
 * The UTC hour (and weekday, when weekly) the server keeps for a whole hour of the person's own time. A zone that isn't
 * a whole number of hours from UTC rounds to the nearest UTC hour, half up (UTC+05:30's 08:00 is 02:30 UTC: 03:00 UTC).
 */
export function toUTC(cadence: Cadence, local: Slot, zone: number): Slot {
  const span = cadence === "weekly" ? WEEK : DAY;
  const at = mod(Math.floor(((cadence === "weekly" ? (local.weekday ?? 0) * DAY : 0) + local.hour * 60 - zone + 30) / 60) * 60, span);
  return { weekday: cadence === "weekly" ? Math.floor(at / DAY) : null, hour: Math.floor(mod(at, DAY) / 60) };
}

/** When a UTC hour is in the person's own time, to the minute (UTC+05:30 sees 03:00 UTC at 08:30). */
export function fromUTC(cadence: Cadence, utc: Slot, zone: number): Slot & { minute: number } {
  const span = cadence === "weekly" ? WEEK : DAY;
  const at = mod((cadence === "weekly" ? (utc.weekday ?? 0) * DAY : 0) + utc.hour * 60 + zone, span);
  return { weekday: cadence === "weekly" ? Math.floor(at / DAY) : null, hour: Math.floor(mod(at, DAY) / 60), minute: at % 60 };
}

/**
 * The whole hour of the person's time the sheet shows for a UTC hour: rounded half down, so that saving it unchanged
 * gives back the same UTC hour through `toUTC` in every zone.
 */
export function sheetSlot(cadence: Cadence, utc: Slot, zone: number): Slot {
  const span = cadence === "weekly" ? WEEK : DAY;
  const local = fromUTC(cadence, utc, zone);
  const minutes = (cadence === "weekly" ? (local.weekday ?? 0) * DAY : 0) + local.hour * 60 + local.minute;
  const at = mod(Math.ceil((minutes - 30) / 60) * 60, span);
  return { weekday: cadence === "weekly" ? Math.floor(at / DAY) : null, hour: Math.floor(mod(at, DAY) / 60) };
}

const clock = (hour: number, minute = 0) => `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;

/**
 * The line under the time control: the person's time and the UTC hour the server keeps ("08:00 your time · 13:00 UTC").
 * When the zone can't hold the hour exactly it says when it really runs ("08:30 your time · 03:00 UTC").
 */
export function timeLine(cadence: Cadence, local: Slot, zone: number): { line: string; rounded: boolean } {
  const utc = toUTC(cadence, local, zone);
  const runs = fromUTC(cadence, utc, zone);
  const rounded = runs.minute !== 0 || runs.hour !== local.hour || runs.weekday !== local.weekday;
  const day = (weekday: number | null) => (cadence === "weekly" && weekday !== null ? `${WEEKDAY_NAMES[weekday]} ` : "");
  return { line: `${day(runs.weekday)}${clock(runs.hour, runs.minute)} your time · ${day(utc.weekday)}${clock(utc.hour)} UTC`, rounded };
}

// MARK: - Who may

export interface RoutineRights {
  /** The sheet opens: "change" to save, "view" read-only (a cron schedule); null not at all. */
  edit: "change" | "view" | null;
  resume: boolean;
  remove: boolean;
  /** Why the person can't change it here, when they're an editor and can't. */
  why: string | null;
}

/** Run now asks for an editor (`triggerList`'s `canEdit`) and a routine that's on in a team that isn't paused. */
export function canRunNow(routine: Routine, team: TeamBots): boolean {
  return team.canEdit && routine.enabled && !team.pause?.paused;
}

/**
 * What this person may do with a routine from here. The server decides on every call (`trigger_set`, `trigger_delete`:
 * its owner or the team's owner); this only keeps from offering what it would refuse or what stays on the web. A
 * routine that runs by itself isn't changed or resumed here: `triggerSet` carries no auto-start, and the server reads
 * that as turning it off (the team's owner) or refuses it (anyone else).
 */
export function routineRights(routine: Routine, team: TeamBots, userId: string | null): RoutineRights {
  const none: RoutineRights = { edit: null, resume: false, remove: false, why: null };
  if (!team.canEdit) return none;
  if (routine.routineKind === "webhook") return { ...none, why: "Webhook routines are changed on the web." };
  if (!routine.schedule) return none;
  const mine = (!!userId && routine.owner === userId) || team.role === "owner";
  if (!mine) return { ...none, why: "Only its owner or the team’s owner changes it." };
  if (routine.schedule.cadence === "cron") {
    return { edit: "view", resume: false, remove: true, why: "This schedule was written as cron on the web." };
  }
  if (routine.autoStart) return { edit: null, resume: false, remove: true, why: "It runs by itself, so it’s changed on the web." };
  return { edit: "change", resume: !routine.enabled, remove: true, why: null };
}

// MARK: - The sheet

export interface RoutineDraft {
  project: string;
  title: string;
  brief: string;
  cadence: Cadence;
  /** The person's own weekday and whole hour; the UTC hour is worked out when it's saved. */
  weekday: number;
  hour: number;
}

/** A routine as read for the sheet: its words, its schedule and whether it's on (the list keeps no brief). */
export interface RoutineForm {
  title: string;
  brief: string;
  schedule: Schedule;
  enabled: boolean;
  runsByItself: boolean;
}

const characters = (text: string) => [...text].length;
const controls = (text: string) => [...text].some((c) => /[\u0000-\u001f\u007f-\u009f]/.test(c));

/** The options `triggerSet` is sent with, the way Rust and the server check them. */
export function routineConfig(draft: RoutineDraft, zone: number, preset: Preset | null): Row {
  const utc = toUTC(draft.cadence, { weekday: draft.cadence === "weekly" ? draft.weekday : null, hour: draft.hour }, zone);
  return {
    cadence: draft.cadence, ...(draft.cadence === "weekly" ? { weekday: utc.weekday } : {}), hour: utc.hour,
    title: draft.title.trim(), brief: draft.brief.trim(), ...(preset ? { preset } : {}),
  };
}

/** What stops the sheet from saving, in words; null when it may be sent. */
export function draftProblem(draft: RoutineDraft, projects: readonly string[], zone: number): string | null {
  const title = draft.title.trim(), brief = draft.brief.trim();
  if (!projects.includes(draft.project)) return "Choose the project it makes requests in.";
  if (!title) return "Give it a title: the title of each request it makes.";
  if (characters(title) > MAXIMUM_TITLE) return `Keep the title to ${MAXIMUM_TITLE} characters.`;
  if (controls(title)) return "Keep the title on one line.";
  if (!brief) return "Say what the agent should do each time.";
  if (characters(brief) > MAXIMUM_BRIEF) return `Keep the brief to ${MAXIMUM_BRIEF.toLocaleString("en-US")} characters.`;
  if ([...brief].some((c) => c !== "\n" && c !== "\r" && c !== "\t" && controls(c))) return "The brief holds a character that can’t be saved. Take it out.";
  if (!Number.isInteger(draft.hour) || draft.hour < 0 || draft.hour > 23) return "Choose the hour it runs.";
  if (draft.cadence === "weekly" && !(Number.isInteger(draft.weekday) && draft.weekday >= 0 && draft.weekday <= 6)) return "Choose the day it runs.";
  if (JSON.stringify(routineConfig(draft, zone, "dependencies")).length > MAXIMUM_CONFIG) return "The brief is too long once saved. Shorten it a little.";
  return null;
}

/** A sheet that starts empty, at 09:00 of the person's time, in the team's first project. */
export function emptyDraft(project: string): RoutineDraft {
  return { project, title: "", brief: "", cadence: "daily", weekday: 1, hour: 9 };
}

/** A sheet filled from a routine as read, in the person's time. A cron schedule has no daily or weekly hour to show. */
export function draftOf(form: RoutineForm, project: string, zone: number): RoutineDraft {
  const draft = { ...emptyDraft(project), title: form.title, brief: form.brief };
  if (form.schedule.cadence === "cron") return draft;
  const local = sheetSlot(form.schedule.cadence, { weekday: form.schedule.weekday, hour: form.schedule.hour }, zone);
  return { ...draft, cadence: form.schedule.cadence, hour: local.hour, weekday: local.weekday ?? draft.weekday };
}

function isObject(value: unknown): value is Row {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The options of a routine as it is now, to send back unchanged but for `enabled` (Resume). */
export function configOf(form: RoutineForm): Row | null {
  const s = form.schedule;
  if (s.cadence === "cron") return null;
  return { cadence: s.cadence, ...(s.cadence === "weekly" ? { weekday: s.weekday } : {}), hour: s.hour, title: form.title,
    brief: form.brief, ...(s.preset ? { preset: s.preset } : {}) };
}

/**
 * One routine of a `triggerList` answer, read for the sheet or for Resume: its title and brief as the server keeps them
 * (the brief keeps its line breaks), its schedule, and whether it runs by itself. Throws when it isn't there or isn't
 * a schedule.
 */
export function routineForm(answer: unknown, id: string): RoutineForm {
  const triggers = isObject(answer) && Array.isArray(answer.triggers) ? answer.triggers : null;
  if (!triggers) throw { reason: "invalid_answer" };
  const row = triggers.find((t): t is Row => isObject(t) && typeof t.id === "string" && t.id.toLowerCase() === id);
  if (!row) throw { reason: "routine_not_found" };
  const config = isObject(row.config) ? row.config : null;
  const schedule = row.kind === "schedule" && config ? scheduleOf(config) : null;
  const title = typeof config?.title === "string" ? config.title.trim() : "";
  const brief = typeof config?.brief === "string" ? config.brief.trim() : "";
  if (!schedule || typeof row.enabled !== "boolean" || !title || characters(title) > MAXIMUM_TITLE || characters(brief) > MAXIMUM_BRIEF) {
    throw { reason: "invalid_answer" };
  }
  return { title, brief, schedule, enabled: row.enabled, runsByItself: row.autoStart !== null && row.autoStart !== undefined };
}

export {
  defaultEventConfig,
  eventConfigFromTrigger,
  eventTriggerConfigBody,
  eventTriggerProblem,
  eventTriggerRights,
  type EventTrigger,
  type EventTriggerConfig,
  type EventTriggerKind,
  type EventTriggerRights,
} from "./routineTriggers.ts";
