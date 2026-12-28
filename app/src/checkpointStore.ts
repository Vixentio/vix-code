// Each local lane's turns and Rewind to here, folded into the one store (store.ts): the engine's `thread.checkpoints`
// notifications, the confirmation's preview, the rewind, Undo rewind and the Diff tab's "This turn" scope.

import { laneFeature } from "./model/engineFeatures.ts";
import type { LaneScope } from "./model/diff.ts";
import type { Failure } from "./ipc.ts";
import { parseRewind, parseTurns, rewindBlocker, undoDestination, type LaneTurns, type RewindOutcome } from "./model/turns.ts";
import type { Ports, State } from "./store.ts";

/** Where the person asked to rewind: the thread column (a one-lane request's conversation) or the lane's agent pane. */
export type RewindColumn = "thread" | "lane";

interface ReviewEdit {
  path: string;
  turn: number;
  scope: string;
  hunk: number | null;
  diff?: string;
  /** The engine's record of the lane's change has it (`revertFileV1`), so nothing waits for it. */
  recorded?: true;
  /** From before that engine, in a file the person edited since: theirs now, and Publish has the agent's version. */
  kept?: true;
}

export interface LaneCheckpoints {
  /** The person's edits to a checkpoint are separate from the engine's immutable history. */
  reverts?: ReviewEdit[];
  reverting?: boolean;
  /** Unset until the engine recorded a first turn or answered the list. */
  turns?: LaneTurns;
  /** The engine keeps no checkpoints (it answered protocolMismatch). */
  unsupported?: boolean;
  /** Rewind to here, waiting for the person: what would move, once the engine previewed it. */
  confirm?: { turn: number; preview?: RewindOutcome; error?: string };
  /** The latest rewind and where the lane was before it, for its result line and Undo rewind. */
  last?: { outcome: RewindOutcome | Pick<RewindOutcome, "turn">; from: number; undone?: boolean };
  /** Where the confirmation and, after it, the result line are drawn: the column the person asked from, at the turn
   * they chose. The same lane is shown in both columns, so without it they'd be drawn twice. */
  at?: { column: RewindColumn; turn: number };
  busy?: boolean;
  error?: string;
  /** The Diff tab's scope for this lane, and the turn it shows. */
  scope?: LaneScope;
  chosen?: number;
}

export type Checkpoints = Record<string, LaneCheckpoints>;

/** Reverts the engine's stored patch doesn't have: an older engine records them once a later turn edits the file. */
function unrecorded(lane: LaneCheckpoints | undefined): ReviewEdit[] {
  return lane?.reverts?.filter(edit => !edit.recorded && !lane.turns?.turns.some(turn =>
    turn.state === "current" && turn.number > edit.turn && turn.files.some(file => file.path === edit.path))) ?? [];
}

/** Files with an old revert the engine couldn't take over: Publish has the agent's version of them. */
export function keptReverts(lane: LaneCheckpoints | undefined): string[] {
  return [...new Set(unrecorded(lane).filter(edit => edit.kept).map(edit => edit.path))];
}

/** Publish reads the engine's stored patch, so it waits while that lacks a revert. */
export function pendingRevert(lane: LaneCheckpoints | undefined): boolean {
  return !!lane?.reverting || unrecorded(lane).some(edit => !edit.kept);
}

/** Refusals that say nothing about the file: a revert the engine should take over is asked for again. */
const RETRIED = new Set(["laneRunning", "engineNotReady", "engineStopped", "engineTimeout", "engineUnavailable"]);

/** Where a lane's reverted files are noted on this computer. */
export const reviewKey = (thread: string) => `vix.reverts.${thread}`;

export function createCheckpoints(
  ports: Ports,
  read: () => State,
  set: (checkpoints: Checkpoints) => void,
  failureOf: (error: unknown) => Failure,
  /** The lane's change moved without a turn: a revert, or its undo. */
  changed: (thread: string) => void = () => {},
) {
  const api = ports.checkpoints;
  function restoreNotes(thread: string): ReviewEdit[] {
    try {
      const raw = JSON.parse(ports.preferences?.getItem(reviewKey(thread)) ?? "[]");
      if (!Array.isArray(raw)) return [];
      return raw.flatMap(item => item && typeof item.path === "string" && item.path.length <= 1024 &&
        Number.isInteger(item.turn) && item.turn >= 0 && (item.hunk === null || Number.isInteger(item.hunk)) &&
        typeof item.scope === "string" ? [{ path: item.path, turn: item.turn, scope: item.scope, hunk: item.hunk,
          ...(item.recorded === true ? { recorded: true as const } : {}), ...(item.kept === true ? { kept: true as const } : {}) }] : []);
    } catch { return []; }
  }
  /** Keeps the checkpoint notes, never the patch or file contents. */
  function keepNotes(thread: string, reverts: ReviewEdit[]) {
    try {
      ports.preferences?.setItem(reviewKey(thread), JSON.stringify(reverts.map(({ path, turn, scope, hunk, recorded, kept }) =>
        ({ path, turn, scope, hunk, ...(recorded ? { recorded } : {}), ...(kept ? { kept } : {}) }))));
    } catch { /* The in-memory record still protects this session. */ }
  }
  const follows = () => laneFeature(read().engine, "revertFile");
  const get = (thread: string): LaneCheckpoints => read().checkpoints[thread] ?? {};
  const update = (thread: string, change: Partial<LaneCheckpoints> | ((lane: LaneCheckpoints) => LaneCheckpoints)) => {
    const lane = get(thread);
    set({ ...read().checkpoints, [thread]: typeof change === "function" ? change(lane) : { ...lane, ...change } });
  };
  const blocker = (thread: string, turn: number) => {
    const lane = get(thread);
    return rewindBlocker({ lane: lane.turns, unsupported: !!lane.unsupported, taskState: read().threads[thread]?.task?.state ?? null,
      busy: !!lane.busy || !!lane.reverting }, turn);
  };
  const remember = (thread: string, error: unknown) => {
    const failure = failureOf(error);
    if (failure.reason === "protocolMismatch") update(thread, { unsupported: true, busy: false });
    return failure;
  };

  async function rewind(thread: string, turn: number, from: number, undo: boolean) {
    if (!api) return;
    update(thread, { busy: true, error: undefined });
    try {
      const outcome = parseRewind(await api.rewind(thread, turn, false));
      if (!outcome) throw { reason: "internal", message: "The engine's answer couldn't be read." } satisfies Failure;
      update(thread, (lane) => ({ ...lane, busy: false, confirm: undefined, last: { outcome, from, undone: undo } }));
    } catch (error) {
      const failure = remember(thread, error);
      // A failed rewind keeps its confirmation open with the reason; a failed undo says it under the last result.
      update(thread, (lane) => undo ? { ...lane, busy: false, error: failure.message }
        : { ...lane, busy: false, confirm: { turn, preview: lane.confirm?.preview, error: failure.message } });
    }
  }

  /** The files of reverts made with an engine that never heard of them, which this one can take over. */
  function owed(thread: string): string[] {
    if (!api || !follows()) return [];
    if (!get(thread).reverts) {
      const notes = restoreNotes(thread);
      if (notes.length) update(thread, { reverts: notes });
    }
    return [...new Set(unrecorded(get(thread)).filter(edit => !edit.kept).map(edit => edit.path))];
  }

  /** Takes them over, so Publish has them. A file the person also edited stays theirs, as every file they edit does.
   *  Throws why the engine couldn't be asked now (the agent is working, the engine is down); then they're still owed. */
  async function carry(thread: string) {
    const paths = owed(thread);
    if (!paths.length || get(thread).reverting) return;
    update(thread, { reverting: true });
    const settled = new Map<string, "recorded" | "kept">();
    try {
      for (const path of paths) {
        try {
          await api!.carryRevert(thread, path);
          settled.set(path, "recorded");
        } catch (error) {
          if (RETRIED.has(failureOf(error).reason)) throw failureOf(error);
          settled.set(path, "kept");
        }
      }
    } finally {
      const reverts = (get(thread).reverts ?? []).map(edit => {
        const how = settled.get(edit.path);
        return how && !edit.recorded ? { ...edit, [how]: true as const } : edit;
      });
      update(thread, { reverting: false, reverts });
      keepNotes(thread, reverts);
    }
  }

  return {
    owed,
    carry,

    /** The person took part of this lane's change back in Review, or rewound it. */
    tookBack(thread: string): boolean {
      const { reverts, last } = get(thread);
      return (reverts ?? restoreNotes(thread)).length > 0 || (!!last && !last.undone);
    },

    notification(thread: string, params: Record<string, unknown>) {
      const turns = parseTurns(params);
      if (turns) update(thread, { turns });
    },

    /** The list, asked of the engine (when a lane is shown and no notification arrived yet). */
    async load(thread: string) {
      if (!get(thread).reverts) {
        const notes = restoreNotes(thread);
        if (notes.length) update(thread, { reverts: notes });
      }
      if (!api || get(thread).unsupported) return;
      const before = get(thread).turns;
      try {
        const answer = await api.turns(thread);
        const turns = parseTurns(answer);
        const lane = get(thread);
        // A notification or another read won the race. Never replace it with an older list.
        if (!turns || lane.turns !== before || !read().threads[thread]) return;
        // parseTurns tolerates a missing current and drops invalid rows for display. Don't infer
        // an undo target from an incomplete history.
        const raw = answer as Record<string, unknown>;
        const intact = raw.current === turns.current && Array.isArray(raw.turns) && raw.turns.length === turns.turns.length;
        const from = intact && !before && !lane.last && !lane.confirm && !lane.busy
          ? undoDestination(turns, ports.now()) : null;
        if (from === null) update(thread, { turns });
        else update(thread, {
          turns,
          last: { outcome: { turn: turns.current }, from },
          at: { column: defaultRewindColumn(read().requests, thread), turn: turns.current },
        });
      } catch (error) {
        remember(thread, error);
      }
    },

    /** Why rewinding to `turn` can't happen now, or null. */
    blocker,

    /** Rewind to here: first the engine's preview, so the confirmation says exactly what moves and what stays. */
    async ask(thread: string, turn: number, asked?: RewindColumn) {
      if (!api || blocker(thread, turn)) return;
      const column = asked ?? defaultRewindColumn(read().requests, thread);
      update(thread, { confirm: { turn }, at: { column, turn }, error: undefined });
      try {
        const preview = parseRewind(await api.rewind(thread, turn, true));
        if (get(thread).confirm?.turn !== turn) return;
        update(thread, preview ? { confirm: { turn, preview } } : { confirm: { turn, error: "The engine's answer couldn't be read." } });
      } catch (error) {
        const failure = remember(thread, error);
        if (get(thread).confirm?.turn === turn) update(thread, { confirm: { turn, error: failure.message } });
      }
    },

    cancel(thread: string) {
      update(thread, { confirm: undefined });
    },

    async confirm(thread: string) {
      const lane = get(thread);
      const turn = lane.confirm?.turn;
      if (turn === undefined || !lane.turns || blocker(thread, turn)) return;
      await rewind(thread, turn, lane.turns.current, false);
    },

    /** Undo rewind: back to the checkpoint the lane was at, which the rewind left listed. */
    async undo(thread: string) {
      const lane = get(thread);
      const last = lane.last;
      if (!last || last.undone || !lane.turns || blocker(thread, last.from)) return;
      await rewind(thread, last.from, lane.turns.current, true);
    },

    dismiss(thread: string) {
      update(thread, { last: undefined, error: undefined });
    },

    reverting(thread: string, reverting: boolean) {
      update(thread, { reverting, confirm: undefined });
    },

    reverted(thread: string, edit: ReviewEdit) {
      const recorded = follows();
      const reverts = [...(get(thread).reverts ?? restoreNotes(thread)), recorded ? { ...edit, recorded: true as const } : edit];
      update(thread, { reverting: false, confirm: undefined, reverts });
      keepNotes(thread, reverts);
      if (recorded) changed(thread);
    },

    /** Puts back a file's latest revert, while the agent has taken no turn since. Throws the engine's reason. */
    async undoRevert(thread: string, path: string) {
      if (!api || get(thread).reverting) return;
      update(thread, { reverting: true, confirm: undefined });
      try {
        await api.undoRevert(thread, path);
      } catch (error) {
        update(thread, { reverting: false });
        throw failureOf(error);
      }
      const reverts = [...(get(thread).reverts ?? restoreNotes(thread))];
      const last = reverts.findLastIndex(edit => edit.path === path);
      if (last >= 0) reverts.splice(last, 1);
      update(thread, { reverting: false, reverts });
      keepNotes(thread, reverts);
      changed(thread);
    },

    /** The Diff tab's scope; "Show this turn's changes" picks the turn too. */
    setScope(thread: string, scope: LaneScope, chosen?: number) {
      update(thread, (lane) => ({ ...lane, scope, chosen: chosen ?? lane.chosen }));
    },
  };
}

export type CheckpointActions = ReturnType<typeof createCheckpoints>;

/** From the menu bar or the palette: the thread column, which shows a one-lane request's lane; a plan's lanes are
 * only in their agent panes. */
export function defaultRewindColumn(requests: State["requests"], thread: string): RewindColumn {
  const request = Object.values(requests).find((r) => r.lanes.some((lane) => lane.threadId === thread));
  return request?.lanes.length === 1 ? "thread" : "lane";
}

/** Where a lane's Rewind confirmation or result goes in one column: after the divider of the turn it's about, at the
 * end when that turn has no divider here (the start), or nowhere when it belongs to the other column or there's none. */
export function rewindSpot(lane: LaneCheckpoints | undefined, column: RewindColumn, dividers: number[]): number | "end" | null {
  if (!lane || (!lane.confirm && !lane.last && !lane.error)) return null;
  const at = lane.at ?? { column: "thread" as const, turn: lane.confirm?.turn ?? -1 };
  if (at.column !== column) return null;
  return dividers.includes(at.turn) ? at.turn : "end";
}
