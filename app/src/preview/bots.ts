// Development only: the Bots page's server answers in the preview (`?preview=bots`), in the shapes the `sharing`
// function answers (`trigger_json`, `routine_runs`, `team_agents_read`, and Pause all's state as Rust narrows it).
// `&bots=empty` for a team with no bots, `&bots=readonly` for a viewer (no controls offered), `&bots=refused` for an
// editor whose role changed since the list was read (Run now is pressed and the server refuses it), `&bots=paused` for
// a team whose agents are paused. `&select=agent` opens the first team agent. `&sheet=new` opens a new routine's
// sheet, `&sheet=edit` changes Ada's own weekly routine, `&sheet=cron` opens her cron routine read-only, and
// `&sheet=refused` saves her weekly routine and the server refuses it (a secret in its words). `&select=mine` opens her
// weekly routine (Edit, Delete), `&select=mine-paused` the same paused (Resume), and `&confirm=delete` asks to delete it.

import type { Store } from "../store.ts";
import { draftOf, routineForm, zoneAt } from "../model/routineEdit.ts";

const SHARE_ACME = "11111111-1111-4111-8111-111111111111";
const PROJ_WEB = "22222222-2222-4222-8222-222222222222";
const PROJ_API = "33333333-3333-4333-8333-333333333333";
const TRIAGE = "bbbb0000-bbbb-4bbb-8bbb-000000000001";
const SWEEP = "bbbb0000-bbbb-4bbb-8bbb-000000000002";
const DEPLOY = "bbbb0000-bbbb-4bbb-8bbb-000000000003";
const NOTES = "bbbb0000-bbbb-4bbb-8bbb-000000000004";
const DEPS = "bbbb0000-bbbb-4bbb-8bbb-000000000005";
const CHANGELOG = "bbbb0000-bbbb-4bbb-8bbb-000000000006";
/** The preview's signed-in person (preview.ts). */
const ADA = "aaaa0000-aaaa-4aaa-8aaa-000000000001";
const MIRA = "aaaa0000-aaaa-4aaa-8aaa-000000000002";
const AGENT_REVIEW = "cccc0000-cccc-4ccc-8ccc-000000000001";
const AGENT_DOCS = "cccc0000-cccc-4ccc-8ccc-000000000002";
const WORK = (n: number) => `dddd0000-aaaa-4aaa-8aaa-00000000010${n}`;

const hours = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString();
/** The next time the clock reads hour:minute UTC on one of the given weekdays, as the server's schedule would set it. */
function nextUTC(hour: number, minute: number, weekdays = [0, 1, 2, 3, 4, 5, 6]): string {
  const at = new Date();
  at.setUTCHours(hour, minute, 0, 0);
  while (at.getTime() <= Date.now() || !weekdays.includes(at.getUTCDay())) at.setUTCDate(at.getUTCDate() + 1);
  return at.toISOString();
}
const RUN = (n: number) => `ffff0000-ffff-4fff-8fff-00000000000${n}`;

function variant(): string | null {
  const search = new URLSearchParams(location.search);
  return search.get("bots") ?? (search.get("empty") === "1" ? "empty" : null);
}

/** Routines saved or deleted in this preview, over the scripted ones. */
const saved = new Map<string, { project: string; row: Record<string, unknown> }>();
const deleted = new Set<string>();

const triggers = (project: string) => {
  const rows = scripted(project).filter((row) => !deleted.has(row.id) && !saved.has(row.id));
  return [...rows, ...[...saved.values()].filter((s) => s.project === project).map((s) => s.row)];
};

const scripted = (project: string): ({ id: string } & Record<string, unknown>)[] => {
  const paused = new Set<string>(pausedRoutines);
  const on = (id: string) => !paused.has(id);
  if (project === PROJ_WEB) {
    return [
      { id: TRIAGE, kind: "schedule", enabled: on(TRIAGE), owner: MIRA, ownerName: "Mira Santos",
        config: { cadence: "cron", cron: "30 8 * * 1-5", title: "Morning triage", brief: "Triage the issues opened since yesterday." },
        autoStart: { target: "cloud", capMilli: 200_000 }, nextRunAt: on(TRIAGE) ? nextUTC(8, 30, [1, 2, 3, 4, 5]) : null, lastFiredAt: hours(-10),
        pausedBy: on(TRIAGE) ? null : "aaaa0000-aaaa-4aaa-8aaa-000000000001", pausedByName: on(TRIAGE) ? null : "Ada", today: { made: 1, skipped: 0 } },
      { id: DEPS, kind: "schedule", enabled: on(DEPS), owner: ADA, ownerName: "Ada",
        config: { cadence: "weekly", weekday: 1, hour: 7, preset: "dependencies", title: "Weekly dependency update",
          brief: "Update the dependencies to their latest minor versions.\nRun the checks and fix what breaks." },
        autoStart: null, nextRunAt: on(DEPS) ? nextUTC(7, 0, [1]) : null, lastFiredAt: hours(-120),
        pausedBy: on(DEPS) ? null : ADA, pausedByName: on(DEPS) ? null : "Ada", today: { made: 0, skipped: 0 } },
      { id: SWEEP, kind: "schedule", enabled: false, owner: "aaaa0000-aaaa-4aaa-8aaa-000000000003", ownerName: "Jun Ortiz", pausedReason: "budget_reached",
        config: { cadence: "weekly", weekday: 1, hour: 6, title: "Dependency sweep", brief: "Sweep the lockfile." }, autoStart: { target: "runners", capMilli: null },
        nextRunAt: null, lastFiredAt: hours(-80), today: { made: 0, skipped: 1 } },
      { id: "eeee0000-eeee-4eee-8eee-000000000001", kind: "github_issue", enabled: true, config: { label: "vixentio" } },
    ];
  }
  if (project === PROJ_API) {
    return [
      { id: DEPLOY, kind: "webhook", enabled: on(DEPLOY), owner: ADA, ownerName: "Ada", hasSecret: true, config: { title: "Failed deploy follow-up", brief: "Find why the deploy failed." },
        autoStart: null, nextRunAt: null, lastFiredAt: hours(-30), today: { made: 0, skipped: 0 } },
      { id: CHANGELOG, kind: "schedule", enabled: on(CHANGELOG), owner: ADA, ownerName: "Ada",
        config: { cadence: "cron", cron: "0 7 * * 1-5", preset: "custom", title: "Changelog check", brief: "Check that every merged change has a changelog line." },
        autoStart: null, nextRunAt: on(CHANGELOG) ? nextUTC(7, 0, [1, 2, 3, 4, 5]) : null, lastFiredAt: hours(-26), today: { made: 0, skipped: 0 } },
      { id: NOTES, kind: "schedule", enabled: on(NOTES), owner: "aaaa0000-aaaa-4aaa-8aaa-000000000004", ownerName: "Maya Chen",
        config: { cadence: "daily", hour: 17, title: "Release notes draft", brief: "Draft the release notes." },
        autoStart: { target: "plan", capMilli: 400_000 }, nextRunAt: on(NOTES) ? nextUTC(17, 0) : null, lastFiredAt: hours(-19), today: { made: 0, skipped: 0 } },
    ];
  }
  return [];
};

const events = (project: string) => project === PROJ_WEB
  ? [{ id: RUN(6), trigger: TRIAGE, kind: "schedule", outcome: "created", start: "started", at: hours(-10) },
    { id: RUN(7), trigger: SWEEP, kind: "schedule", outcome: "refused", code: "budget_reached", at: hours(-80) }]
  : project === PROJ_API
    ? [{ id: RUN(8), trigger: DEPLOY, kind: "webhook", outcome: "already_open", at: hours(-30) },
      { id: RUN(9), trigger: NOTES, kind: "schedule", outcome: "created", start: "start_failed", startCode: "credit_insufficient", at: hours(-19) }]
    : [];

const runs = (routine: string) => routine === TRIAGE ? [
  { id: RUN(1), at: hours(-10), outcome: "created", from: "schedule", start: "started", work: WORK(1), workTitle: "Triage new issues for Dec 18", workState: "needs_review", costMilli: 4_100 },
  { id: RUN(2), at: hours(-34), outcome: "created", from: "manual", actorName: "Jun Ortiz", start: "started", work: WORK(2), workTitle: "Triage new issues for Dec 17", workState: "delivered", costMilli: 9_000 },
  { id: RUN(3), at: hours(-58), outcome: "already_open", from: "schedule" },
  { id: RUN(4), at: hours(-82), outcome: "created", from: "schedule", start: "started", work: WORK(3), workTitle: "Triage new issues for Dec 15", workState: "closed", costMilli: 2_000 },
] : routine === NOTES ? [
  { id: RUN(5), at: hours(-19), outcome: "created", from: "schedule", start: "start_failed", startCode: "credit_insufficient", work: WORK(4), workTitle: "Release notes for 2.0.4", workState: "draft" },
] : [];

let pausedRoutines: string[] = [];
let teamPaused: { at: string; byName: string } | null = null;

/** The bots' answer to a `sharing` action, or undefined for any other action. */
export function botsPreview(body: Record<string, unknown>): unknown {
  const action = String(body.action ?? "");
  const mode = variant();
  if (teamPaused === null && mode === "paused") teamPaused = { at: hours(-2), byName: "Jun Ortiz" };
  const readOnly = mode === "readonly";
  const refused = mode === "refused" || readOnly;
  switch (action) {
    case "triggerList": {
      const project = String(body.project ?? "");
      return { triggers: mode === "empty" ? [] : triggers(project), events: mode === "empty" ? [] : events(project), canEdit: !readOnly, canAutoStart: false, protocol: 1 };
    }
    case "routineRuns":
      return { routine: null, runs: runs(String(body.routine ?? "")), protocol: 1 };
    case "routineRunNow":
      if (refused) throw { reason: "team_role_not_allowed", message: "Vixentio refused the request." };
      if (pausedRoutines.includes(String(body.routine))) throw { reason: "routine_paused", message: "Vixentio refused the request." };
      return { outcome: "created", work: WORK(9), code: null, start: "started", startCode: null, protocol: 1 };
    case "triggerSet": {
      if (mode === "readonly") throw { reason: "team_role_not_allowed", message: "Vixentio refused the request." };
      if (new URLSearchParams(location.search).get("sheet") === "refused") throw { reason: "secret_in_text", message: "Vixentio refused the request." };
      const id = String(body.trigger), project = String(body.project), config = body.config as Record<string, unknown>;
      const before = triggers(project).find((row) => row.id === id) as Record<string, unknown> | undefined;
      const row = { ...(before ?? { kind: "schedule", owner: ADA, ownerName: "Ada", autoStart: null, today: { made: 0, skipped: 0 } }), id,
        enabled: body.enabled === true, config, pausedBy: body.enabled === true ? null : ADA, pausedByName: body.enabled === true ? null : "Ada",
        nextRunAt: body.enabled === true ? nextUTC(Number(config.hour), 0, typeof config.weekday === "number" ? [config.weekday] : undefined) : null };
      pausedRoutines = pausedRoutines.filter((r) => r !== id);
      saved.set(id, { project, row });
      return { trigger: row, protocol: 1 };
    }
    case "triggerDelete":
      deleted.add(String(body.trigger));
      saved.delete(String(body.trigger));
      return { deleted: true, protocol: 1 };
    case "routinePause":
      if (refused) throw { reason: "team_role_not_allowed", message: "Vixentio refused the request." };
      pausedRoutines = [...pausedRoutines, String(body.routine)];
      return { trigger: null, protocol: 1 };
    case "teamAgents":
      return mode === "empty" ? { agents: [] } : { agents: [
        { id: AGENT_REVIEW, share: SHARE_ACME, name: "Reviewer", role: "Reads every pull request Vixentio opens and leaves review notes.", ownerName: "Mira Santos",
          active: true, hasKey: true, grants: [{ kind: "project", access: "read" }, { kind: "project", access: "read" }, { kind: "connection", access: "write" }] },
        { id: AGENT_DOCS, share: SHARE_ACME, name: "Docs writer", role: "Keeps the API reference in step with the code.", ownerName: "Ada",
          active: true, hasKey: false, grants: [{ kind: "project", access: "write" }, { kind: "memory", access: "read" }] },
      ] };
    case "budgetsRead":
      return { budgets: { canPause: !readOnly, canResume: !readOnly, paused: teamPaused } };
    case "teamAgentsPause":
      teamPaused = { at: new Date().toISOString(), byName: "Ada" };
      return { stopped: 1, budgets: { canPause: true, canResume: true, paused: teamPaused } };
    case "teamAgentsResume":
      teamPaused = null;
      return { budgets: { canPause: true, canResume: true, paused: null } };
    default:
      return undefined;
  }
}

/** After the page opened: presses Run now for `&bots=refused`, opens the first team agent for `&select=agent`. */
export async function seedBots(store: Store) {
  await store.bots.load();
  const search = new URLSearchParams(location.search);
  if (search.get("bots") === "refused") await store.bots.runNow(TRIAGE);
  const sheet = search.get("sheet");
  const find = (id: string) => store.get().bots.teams.flatMap((t) => t.routines).find((r) => r.id === id);
  if (sheet === "new") store.bots.openNew(SHARE_ACME);
  if (sheet === "edit" || sheet === "refused") {
    const routine = find(DEPS);
    if (routine) await store.bots.openEdit(routine);
  }
  if (sheet === "refused") {
    const zone = zoneAt(Date.now());
    const form = routineForm({ triggers: triggers(PROJ_WEB) }, DEPS);
    await store.bots.save(draftOf(form, PROJ_WEB, zone), zone);
  }
  if (sheet === "cron") {
    const routine = find(CHANGELOG);
    if (routine) await store.bots.openEdit(routine);
  }
  if (search.get("select") === "mine" || search.get("select") === "mine-paused") {
    if (search.get("select") === "mine-paused") {
      pausedRoutines = [...pausedRoutines, DEPS];
      await store.bots.load();
    }
    setTimeout(() => {
      document.querySelector<HTMLElement>(`[data-row="routine:${DEPS}"]`)?.click();
      if (search.get("confirm") === "delete") {
        setTimeout(() => document.querySelector<HTMLElement>('[aria-label="Delete Weekly dependency update"]')?.click(), 200);
      }
    }, 300);
  }
  if (search.get("select") === "agent") {
    setTimeout(() => document.querySelector<HTMLElement>(`[data-row="agent:${AGENT_REVIEW}"]`)?.click(), 300);
  }
}
