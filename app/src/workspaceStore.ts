// Workspaces on this computer (model/workspaces.ts, src-tauri/src/workspaces.rs): the archive settings and the archive
// itself (keep the copies, or free them with their changes saved as a patch; removed after the set days; archive on
// merge), each lane's run actions and shared dependencies. The core decides what runs, where, and what is deleted;
// this keeps what to draw and asks it.

import type { Failure } from "./ipc.ts";
import type { Request } from "./model/request.ts";
import { laneFeature } from "./model/engineFeatures.ts";
import {
  archiveRecord, dependenciesOf, dueCopies, restorableLanes, runsOf, workingLanes, type ArchivedLane, type Dependencies, type RunsFile,
} from "./model/workspaces.ts";
import { teardownLogsOf, teardownProblem, type TeardownLog } from "./model/teardown.ts";
import type { Ports, State } from "./store.ts";

export interface WorkspaceSettings { archiveDays: number; archiveOnMerge: boolean; dependenciesOff: string[] }

export interface ProjectRuns {
  file?: RunsFile;
  trusted: boolean;
  error?: string;
  busy?: boolean;
  /** The trusted project file's setup command, when it has one (Setup again runs it). */
  setup?: string;
  /** Its teardown command, which runs in a copy before the copy is removed. */
  teardown?: string;
}

export interface Workspaces {
  /** null until Rust answered (or without the core). */
  settings: WorkspaceSettings | null;
  /** Each lane's dependencies, once asked. */
  dependencies: Record<string, Dependencies>;
  /** Each project's run actions, as last read. */
  runs: Record<string, ProjectRuns>;
  /** Archive's sheet: the request it's for. */
  archiving: { id: string; busy: boolean; error: string | null } | null;
  /** A sentence about an archived request (a copy that couldn't be freed), by request. */
  notes: Record<string, string>;
  /** Requests whose copies are being freed. */
  freeing: Record<string, boolean>;
  /** The last teardowns' logs, newest first. */
  teardowns: TeardownLog[];
}

export const EMPTY_WORKSPACES: Workspaces = { settings: null, dependencies: {}, runs: {}, archiving: null, notes: {}, freeing: {}, teardowns: [] };

export interface WorkspaceHooks {
  save(request: Request): void;
  /** Stops a lane's dev server (an archive keeps its copy but releases its ports). */
  stopServer(thread: string): Promise<void>;
  /** Ends the checks of a request's finished app, and closes it. */
  closeApp(id: string): Promise<void>;
  /** Leaves the request's view if it's on screen. */
  leave(id: string): void;
  /** Brings lanes freed with their changes saved back as new copies with them (`restorePatchV1`). */
  bringBack(id: string, threads: readonly string[]): Promise<void>;
  /** The lanes' reported figures, read before they're freed, so Usage still counts them. */
  keepUsage(threads: readonly string[]): Promise<Record<string, import("./model/request.ts").KeptUsage>>;
  /** Says a sentence in the window's banner. */
  say(words: string): void;
}

export function createWorkspaces(
  ports: Ports,
  read: () => State,
  set: (change: Partial<Workspaces>) => void,
  failureOf: (error: unknown) => Failure,
  hooks: WorkspaceHooks,
) {
  const api = ports.workspaces;
  const get = () => read().workspaces;
  /** Requests archived on merge already this session (so restoring one isn't undone). */
  const mergedSeen = new Set<string>();

  function note(id: string, text: string | null) {
    const notes = { ...get().notes };
    if (text) notes[id] = text;
    else delete notes[id];
    set({ notes });
  }

  async function loadSettings() {
    if (!api) return;
    try {
      const raw = (await api.settings()) as Partial<WorkspaceSettings> | null;
      set({
        settings: {
          archiveDays: typeof raw?.archiveDays === "number" ? raw.archiveDays : 7,
          archiveOnMerge: raw?.archiveOnMerge === true,
          dependenciesOff: Array.isArray(raw?.dependenciesOff) ? raw.dependenciesOff.filter((id): id is string => typeof id === "string") : [],
        },
      });
    } catch { /* The page says nothing it doesn't know. */ }
  }

  async function changeSettings(change: Partial<Pick<WorkspaceSettings, "archiveDays" | "archiveOnMerge">>): Promise<string | null> {
    const settings = get().settings;
    if (!api || !settings) return null;
    const next = { ...settings, ...change };
    try {
      await api.setSettings(next.archiveDays, next.archiveOnMerge);
      set({ settings: next });
      return null;
    } catch (error) {
      return failureOf(error).message;
    }
  }

  /** A copy went: what its teardown said, when it didn't finish (`answer`: the core's to the removal). */
  function wentAway(answer: unknown) {
    const problem = teardownProblem(answer);
    if (problem) hooks.say(problem);
  }

  /** Frees one archived request's kept copies, each saved as a patch first; a lane that can't be freed stays kept. */
  async function free(id: string): Promise<boolean> {
    const request = read().requests[id];
    const archived = request?.archived;
    if (!api || !request || !archived || get().freeing[id]) return false;
    set({ freeing: { ...get().freeing, [id]: true } });
    const lanes: Record<string, ArchivedLane> = { ...archived.lanes };
    let problem: string | null = null;
    const kept = await hooks.keepUsage(Object.entries(archived.lanes).filter(([, state]) => state === "kept").map(([thread]) => thread));
    for (const [thread, state] of Object.entries(archived.lanes)) {
      if (state !== "kept") continue;
      try {
        const answer = await api.free(thread);
        lanes[thread] = answer?.patch ? "patch" : "clean";
        wentAway(answer);
      } catch (error) {
        const failure = failureOf(error);
        // The engine no longer has it (an earlier run removed it): nothing left to free.
        if (failure.reason === "threadNotFound") lanes[thread] = "none";
        else problem = failure.message;
      }
    }
    const current = read().requests[id];
    if (current?.archived) {
      const gone = (thread: string) => lanes[thread] !== "kept" && current.archived!.lanes[thread] === "kept";
      hooks.save({
        ...current,
        archived: { ...current.archived, lanes },
        lanes: current.lanes.map((lane) => gone(lane.threadId) ? { ...lane, gone: "copy" as const, ...(kept[lane.threadId] ? { usage: kept[lane.threadId] } : {}) } : lane),
      });
    }
    const freeing = { ...get().freeing };
    delete freeing[id];
    set({ freeing });
    note(id, problem);
    return !problem;
  }

  async function archive(id: string, how: "keep" | "free", merged = false): Promise<string | null> {
    const request = read().requests[id];
    if (!request || request.archived) return null;
    const working = workingLanes(request);
    if (working.length) return `Stop ${working.join(", ")} first: an agent is still working.`;
    await hooks.closeApp(id);
    const record = archiveRecord(request, ports.now(), merged);
    for (const [thread, state] of Object.entries(record.lanes)) {
      if (state === "kept" && read().environments.lanes[thread]?.state === "running") await hooks.stopServer(thread);
    }
    const current = read().requests[id];
    if (!current) return null;
    hooks.save({ ...current, archived: record, pinned: undefined });
    hooks.leave(id);
    if (how === "free") await free(id);
    return null;
  }

  const self = {
    loadSettings,
    wentAway,

    /** The last teardowns' logs, read when Settings shows them. */
    async loadTeardowns() {
      if (!api?.teardowns) return;
      try {
        set({ teardowns: teardownLogsOf(await api.teardowns()) });
      } catch { /* The page shows none. */ }
    },

    setArchiveDays: (archiveDays: number) => changeSettings({ archiveDays }),
    setArchiveOnMerge: (archiveOnMerge: boolean) => changeSettings({ archiveOnMerge }),

    async setDependencies(project: string, on: boolean): Promise<string | null> {
      const settings = get().settings;
      if (!api || !settings) return null;
      try {
        await api.setDependencies(project, on);
        const off = settings.dependenciesOff.filter((each) => each !== project);
        set({ settings: { ...settings, dependenciesOff: on ? off : [...off, project] } });
        return null;
      } catch (error) {
        return failureOf(error).message;
      }
    },

    /** The lane's dependencies against its project folder (cloned in when that's safe). */
    async dependencies(thread: string) {
      if (!api) return;
      try {
        const value = dependenciesOf(await api.dependencies(thread));
        if (value) set({ dependencies: { ...get().dependencies, [thread]: value } });
      } catch { /* No copy yet, or not here any more: the row stays out. */ }
    },

    /** Reads a project's run actions again (the project file's inspection carries them). */
    async loadRuns(project: string) {
      const inspect = ports.environments?.inspect;
      if (!inspect) return;
      try {
        const inspection = await inspect(project);
        const file = runsOf(inspection.runs);
        const trusted = inspection.trusted ? inspection.file : undefined;
        const setup = trusted?.setup || undefined, teardown = trusted?.teardown || undefined;
        set({ runs: { ...get().runs, [project]: { file, trusted: inspection.runsTrusted === true, error: inspection.runsError, setup, ...(teardown ? { teardown } : {}) } } });
      } catch (error) {
        set({ runs: { ...get().runs, [project]: { trusted: false, error: failureOf(error).message } } });
      }
    },

    /** Trust the run actions as shown (a native dialog in Rust; the page can only ask). */
    async trustRuns(project: string) {
      const current = get().runs[project];
      const trust = ports.environments?.trust;
      if (!trust || !current?.file || current.busy) return;
      set({ runs: { ...get().runs, [project]: { ...current, busy: true, error: undefined } } });
      try {
        await trust(project, null, current.file.sha256);
        set({ runs: { ...get().runs, [project]: { ...current, trusted: true, busy: false } } });
      } catch (error) {
        const failure = failureOf(error);
        set({ runs: { ...get().runs, [project]: { ...current, busy: false, error: failure.reason === "trustDeclined" ? undefined : failure.message } } });
        if (failure.reason === "projectFileChanged") await self.loadRuns(project);
      }
    },

    /** Starts a run action (or setup again) in the lane's copy: the terminal tab it opened, or the reason it didn't. */
    async run(thread: string, project: string, action: string | null, cols: number, rows: number): Promise<{ id: string; title: string } | { error: string }> {
      if (!api) return { error: "Run actions need Vix Code’s core." };
      try {
        return action === null ? await api.setup(thread, cols, rows) : await api.run(thread, action, cols, rows);
      } catch (error) {
        const failure = failureOf(error);
        if (failure.reason === "runsChanged" || failure.reason === "noRunAction") await self.loadRuns(project);
        return { error: failure.message };
      }
    },

    ask(id: string) {
      if (read().requests[id] && !read().requests[id]!.archived) set({ archiving: { id, busy: false, error: null } });
    },
    cancelAsk() {
      if (!get().archiving?.busy) set({ archiving: null });
    },
    async confirm(how: "keep" | "free") {
      const asked = get().archiving;
      if (!asked || asked.busy) return;
      set({ archiving: { ...asked, busy: true, error: null } });
      const error = await archive(asked.id, how);
      set({ archiving: error ? { ...asked, busy: false, error } : null });
    },
    archive,
    free,

    /** Back in the sidebar. Lanes whose copies were freed with their changes saved come back with them when the engine
     *  takes a saved patch (`restorePatchV1`), waiting for a message; otherwise they say their copy is gone. */
    restore(id: string) {
      const request = read().requests[id];
      if (!request?.archived) return;
      const saved = laneFeature(read().engine, "restorePatch") ? restorableLanes(request) : [];
      const { archived: _, ...rest } = request;
      hooks.save({ ...rest, updatedAt: ports.now() });
      note(id, null);
      if (saved.length) void hooks.bringBack(id, saved);
    },

    async revealPatch(thread: string): Promise<string | null> {
      if (!api) return null;
      try {
        await api.reveal(thread);
        return null;
      } catch (error) {
        return failureOf(error).message;
      }
    },

    /** Archive on merge: a request whose pull request merged (its page or Keep it moving saw it), once, when the setting is on. */
    merged(id: string) {
      const request = read().requests[id];
      if (!get().settings?.archiveOnMerge || !request || request.archived || mergedSeen.has(id) || workingLanes(request).length) return;
      mergedSeen.add(id);
      void archive(id, "keep", true);
    },

    /** Keep it moving’s merged pull requests, matched to their requests by address. */
    watchShips() {
      if (!get().settings?.archiveOnMerge) return;
      const { ships, requests } = read();
      for (const [url, ship] of Object.entries(ships)) {
        if (ship.phase !== "merged") continue;
        const request = Object.values(requests).find((each) => each.publication?.pullRequest?.url === url);
        if (request) self.merged(request.id);
      }
    },

    /** Frees kept copies whose days have passed (their changes saved first). */
    async sweep() {
      const settings = get().settings;
      if (!settings) return;
      const due = new Set(dueCopies(read().requests, ports.now(), settings.archiveDays).map(([request]) => request));
      for (const id of due) await free(id);
    },
  };
  return self;
}
