// The Bots page's state: a team's routines and team agents, read through `sharing` (Rust's allowlist,
// `src-tauri/src/backend.rs`), and the controls the server already offers this person: Run now and Pause on a routine,
// Pause all and Resume for the team's agents, and their own daily and weekly schedule routines made, changed, resumed
// and deleted (`triggerSet`, `triggerDelete`). The server decides who may each time; a refusal reads in words.

import type { Tone } from "@vixentio/ui";

import type { AccountSummary } from "./ipc.ts";
import {
  botRefusal, parsePause, parseRoutineRuns, parseRoutines, parseTeamAgents, runNowWord, teamsOf,
  type PauseState, type Routine, type RoutineRun, type TeamAgent, type TeamBots,
} from "./model/bots.ts";
import type { Sharing, TeamProject } from "./model/cloud.ts";
import { cloudWords } from "./model/cloudWords.ts";
import { configOf, draftProblem, routineConfig, routineForm, type RoutineDraft, type RoutineForm } from "./model/routineEdit.ts";

/** At most this many team projects are read for routines, one call each. */
export const MAXIMUM_PROJECTS = 60;

export interface RoutineRuns { loading: boolean; runs: RoutineRun[]; error: string | null }

/** The sheet that makes or changes a schedule routine, beside the list. */
export interface RoutineSheet {
  mode: "new" | "edit";
  share: string;
  /** The routine's id: a new one is made once when the sheet opens, so pressing Save twice saves one routine. */
  trigger: string;
  /** Changing a routine: its project and what the server holds now (the list keeps no brief); null for a new one. */
  editing: { project: string; form: RoutineForm } | null;
  loading: boolean;
  saving: boolean;
  problem: string | null;
}

export interface Bots {
  loading: boolean;
  loadedAt: number | null;
  teams: TeamBots[];
  /** A sentence when nothing could be read. */
  failure: string | null;
  /** More team projects than are read. */
  truncated: boolean;
  /** Recent runs, by routine id, read when a routine is opened. */
  runs: Record<string, RoutineRuns>;
  /** The routine or team (its share) a control is working on. */
  pending: string | null;
  /** The last control's answer, on the routine or team it was for. */
  result: { id: string; word: string; tone: Tone; work: string | null } | null;
  sheet: RoutineSheet | null;
}

export const emptyBots: Bots = {
  loading: false, loadedAt: null, teams: [], failure: null, truncated: false, runs: {}, pending: null, result: null, sheet: null,
};

type Context = { bots: Bots; account: AccountSummary | null; teamProjects: TeamProject[] };

/** A refusal in words: the bots' own first, then the cloud's. */
export function botWords(error: unknown): string {
  return botRefusal(error) ?? cloudWords(error);
}

export function createBots(
  ports: { sharing?: Sharing; newID(): string; now(): number },
  get: () => Context,
  patch: (change: Partial<Bots>) => void,
) {
  let reading = 0;

  async function readTeam(team: ReturnType<typeof teamsOf>[number], call: Sharing): Promise<TeamBots> {
    const problems: string[] = [];
    const settle = async <T>(work: Promise<T>): Promise<T | null> => {
      try {
        return await work;
      } catch (error) {
        const words = botWords(error);
        if (!problems.includes(words)) problems.push(words);
        return null;
      }
    };
    const [lists, agents, pause] = await Promise.all([
      Promise.all(team.projects.map((link) => settle(call("triggerList", { share: link.share, project: link.project })
        .then((answer) => parseRoutines(answer, link))))),
      settle(call("teamAgents", { share: team.share }).then((answer) => parseTeamAgents(answer, team.share))),
      settle(call("budgetsRead", { share: team.share }).then(parsePause)),
    ]);
    const routines: Routine[] = lists.flatMap((list) => list?.routines ?? []);
    return {
      share: team.share, teamTitle: team.teamTitle, role: team.role, routines, agents: agents ?? [] as TeamAgent[], pause,
      canEdit: lists.some((list) => list?.canEdit), problems,
    };
  }

  async function load() {
    const { account, teamProjects } = get();
    const call = ports.sharing;
    if (!account?.signedIn || !call) return;
    const attempt = ++reading;
    patch({ loading: true });
    const links = teamProjects.slice(0, MAXIMUM_PROJECTS);
    try {
      const teams = await Promise.all(teamsOf(links).map((team) => readTeam(team, call)));
      if (attempt !== reading || get().account !== account) return;
      const everything = teams.length > 0 && teams.every((team) => team.problems.length && !team.routines.length && !team.agents.length);
      patch({ loading: false, loadedAt: ports.now(), teams, truncated: teamProjects.length > links.length,
        failure: everything ? teams[0]?.problems[0] ?? null : null });
    } catch (error) {
      if (attempt === reading && get().account === account) patch({ loading: false, failure: botWords(error) });
    }
  }

  async function runs(routine: string) {
    const call = ports.sharing;
    if (!call || get().bots.runs[routine]?.loading) return;
    const before = get().bots.runs[routine];
    patch({ runs: { ...get().bots.runs, [routine]: { loading: true, runs: before?.runs ?? [], error: null } } });
    let next: RoutineRuns;
    try {
      next = { loading: false, runs: parseRoutineRuns(await call("routineRuns", { routine })), error: null };
    } catch (error) {
      next = { loading: false, runs: before?.runs ?? [], error: botWords(error) };
    }
    patch({ runs: { ...get().bots.runs, [routine]: next } });
  }

  /** Runs one control at a time, then reads the team again so every row says what the server now holds. */
  async function control(id: string, work: (call: Sharing) => Promise<{ word: string; tone: Tone; work: string | null } | null>) {
    const call = ports.sharing;
    const { account, bots } = get();
    if (!call || !account?.signedIn || bots.pending) return;
    patch({ pending: id, result: null });
    let result: Bots["result"] = null;
    try {
      const done = await work(call);
      result = done && { id, ...done };
    } catch (error) {
      result = { id, word: botWords(error), tone: "failed", work: null };
    }
    if (get().account !== account) return;
    patch({ pending: null, result });
    await load();
  }

  /** The team projects a routine may be made in: the team's, as the page lists them. */
  const projectsOf = (share: string) => get().teamProjects.filter((link) => link.share === share).map((link) => link.project);

  const patchSheet = (change: Partial<RoutineSheet>) => {
    const sheet = get().bots.sheet;
    if (sheet) patch({ sheet: { ...sheet, ...change } });
  };

  /** The routine as the server holds it now, from its project's list (the brief, and whether it runs by itself). */
  async function readForm(call: Sharing, routine: Routine): Promise<RoutineForm> {
    return routineForm(await call("triggerList", { share: routine.share, project: routine.project }), routine.id);
  }

  function openNew(share: string) {
    if (!get().account?.signedIn || get().bots.sheet?.saving) return;
    patch({ sheet: { mode: "new", share, trigger: ports.newID(), editing: null, loading: false, saving: false, problem: null }, result: null });
  }

  async function openEdit(routine: Routine) {
    const call = ports.sharing;
    if (!call || !get().account?.signedIn || get().bots.sheet?.saving) return;
    const sheet: RoutineSheet = { mode: "edit", share: routine.share, trigger: routine.id, editing: null, loading: true, saving: false, problem: null };
    patch({ sheet, result: null });
    try {
      const form = await readForm(call, routine);
      if (get().bots.sheet?.trigger === routine.id) patchSheet({ loading: false, editing: { project: routine.project, form } });
    } catch (error) {
      if (get().bots.sheet?.trigger === routine.id) patchSheet({ loading: false, problem: botWords(error) });
    }
  }

  /**
   * Saves the sheet: a new routine is made on, as the web makes it, and makes a Draft each time until the team's owner
   * lets it run by itself on the web; a changed one keeps whether it's on. No auto-start is ever sent.
   */
  async function save(draft: RoutineDraft, zone: number) {
    const call = ports.sharing;
    const { account, bots } = get();
    const sheet = bots.sheet;
    if (!call || !account?.signedIn || !sheet || sheet.saving || sheet.loading) return;
    const editing = sheet.editing;
    if (editing && (editing.form.schedule.cadence === "cron" || editing.form.runsByItself)) {
      patchSheet({ problem: botWords(editing.form.runsByItself ? "runs_by_itself" : "schedule_is_cron") });
      return;
    }
    const project = editing ? editing.project : draft.project;
    const problem = draftProblem({ ...draft, project }, projectsOf(sheet.share), zone);
    if (problem) {
      patchSheet({ problem });
      return;
    }
    patchSheet({ saving: true, problem: null });
    const preset = editing ? editing.form.schedule.preset : null;
    try {
      // Whether it's on is read again now: a routine paused meanwhile (by someone, or by its budget) stays paused,
      // and one that was let run by itself meanwhile is left alone.
      let enabled = true;
      if (editing) {
        const now = routineForm(await call("triggerList", { share: sheet.share, project }), sheet.trigger);
        if (now.runsByItself) throw { reason: "runs_by_itself" };
        enabled = now.enabled;
      }
      await call("triggerSet", {
        trigger: sheet.trigger, share: sheet.share, project, kind: "schedule", enabled,
        config: routineConfig({ ...draft, project }, zone, preset),
      });
    } catch (error) {
      if (get().account === account && get().bots.sheet?.trigger === sheet.trigger) patchSheet({ saving: false, problem: botWords(error) });
      return;
    }
    if (get().account !== account) return;
    patch({
      sheet: null,
      result: { id: sheet.trigger, tone: "done", work: null,
        word: editing ? "Saved." : "Made. Each run makes a Draft until the team’s owner lets it run by itself." },
    });
    await load();
  }

  return {
    load,
    runs,
    openNew,
    openEdit,
    save,
    closeSheet: () => {
      if (!get().bots.sheet?.saving) patch({ sheet: null });
    },
    /** Turns a paused routine on again, as it is (its owner or the team's owner; whoever resumes becomes its owner). */
    resume: (routine: Routine) => control(routine.id, async (call) => {
      const form = await readForm(call, routine);
      const config = configOf(form);
      if (form.runsByItself || !config) throw { reason: form.runsByItself ? "runs_by_itself" : "schedule_is_cron" };
      await call("triggerSet", { trigger: routine.id, share: routine.share, project: routine.project, kind: "schedule", enabled: true, config });
      return { word: "Resumed.", tone: "review", work: null };
    }),
    /** Deletes a schedule routine; its requests stay. The word goes on the team, since the routine is gone. */
    remove: (routine: Routine) => control(routine.share, async (call) => {
      await call("triggerDelete", { trigger: routine.id, share: routine.share, project: routine.project });
      return { word: `Deleted “${routine.title}”. The requests it made stay.`, tone: "done", work: null };
    }),
    runNow: (routine: string) => control(routine, async (call) => {
      const answer = runNowWord(await call("routineRunNow", { routine, operation: ports.newID() }));
      void runs(routine);
      return answer;
    }),
    pause: (routine: string) => control(routine, async (call) => {
      await call("routinePause", { routine });
      return { word: "Paused. It makes no requests until it’s resumed.", tone: "done", work: null };
    }),
    pauseAll: (share: string) => control(share, async (call) => {
      const answer = await call("teamAgentsPause", { share });
      parsePause(answer);
      const stopped = (answer as { stopped?: unknown }).stopped;
      const n = typeof stopped === "number" && Number.isSafeInteger(stopped) ? stopped : 0;
      return { word: n ? `Paused. ${n} ${n === 1 ? "run" : "runs"} stopped.` : "Paused. Nothing was running.", tone: "done", work: null };
    }),
    resumeAll: (share: string) => control(share, async (call) => {
      parsePause(await call("teamAgentsResume", { share }));
      return { word: "Resumed. The team’s agents can start again.", tone: "review", work: null };
    }),
    dismiss: () => patch({ result: null }),
  };
}

export type BotControls = ReturnType<typeof createBots>;
export type { PauseState };
