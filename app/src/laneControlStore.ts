// A lane's side chat and pause, folded into the one store (store.ts): the engine's `thread.sideActivity` notifications,
// `thread.side`/`sideStop`, `thread.pause`/`continue`, and the pause the engine's list says (`thread.list`'s `pause`,
// read again through what already reads that list: the store's restore). Side chats live only in this window's
// memory, as the engine keeps them only while it runs.

import type { Failure } from "./ipc.ts";
import {
  emptySideChat, parsePauseAnswer, parseSideActivity, pauseRefusalWords, pauseWatched, sideActivity, sideAsked, sideDraft,
  sideInFlight, sideRefused, sideStarted, SIDE_ENGINE_STOPPED, SIDE_QUESTION_LIMIT, type PauseWord, type SideChat,
} from "./model/laneControls.ts";
import { idOf } from "./model/thread.ts";
import type { LaneStatus } from "./model/restore.ts";
import type { Ports, State } from "./store.ts";

export interface LaneControl {
  side?: SideChat;
  /** The engine's pause for this lane: asked for, holding, or past its limit (then the lane reads stopped). */
  pause?: PauseWord | null;
  /** Pause or Continue on its way. */
  pausing?: boolean;
  /** Why Pause or Continue didn't go, in plain words. */
  pauseProblem?: string | null;
}

export type LaneControls = Record<string, LaneControl>;

/** How often the window reads the engine's list while a pause is asked for or holds. */
export const PAUSE_READ_MS = 2_000;

export function createLaneControls(
  ports: Ports,
  read: () => State,
  set: (controls: LaneControls) => void,
  failureOf: (error: unknown) => Failure,
  deps: {
    /** Reads the engine's list again (the store's restore), whose statuses come back through `listed`. */
    reread(): Promise<void>;
    /** The lane's composer words, by thread. */
    draft(thread: string): string;
    setDraft(thread: string, text: string): void;
  },
) {
  const api = ports.lanes;
  const { schedule = setTimeout, cancel = clearTimeout } = ports.watchTimers ?? {};
  const get = (thread: string): LaneControl => read().laneControls[thread] ?? {};
  const update = (thread: string, change: (lane: LaneControl) => LaneControl) => {
    const lane = get(thread);
    const next = change(lane);
    if (next !== lane) set({ ...read().laneControls, [thread]: next });
  };
  const side = (thread: string, change: (chat: SideChat) => SideChat) =>
    update(thread, (lane) => {
      const chat = lane.side ?? emptySideChat;
      const next = change(chat);
      return next === chat ? lane : { ...lane, side: next };
    });

  /** Words typed after `/side ` in a lane's composer, handed to its side chat's own field once when it opens. */
  const sideDrafts = new Map<string, string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reading = false;
  const watching = () => Object.values(read().laneControls).some((lane) => pauseWatched(lane.pause));
  /** A 2 s read of the engine's list, only while some lane's pause is asked for or holds; it stops by itself. */
  function watch() {
    if (timer !== undefined || !watching()) return;
    timer = schedule(() => {
      timer = undefined;
      void readList().finally(watch);
    }, PAUSE_READ_MS);
  }
  async function readList() {
    if (reading) return;
    reading = true;
    try {
      await deps.reread();
    } catch {
      // The next tick or the lane's next notification tries again.
    } finally {
      reading = false;
    }
  }
  const setPause = (thread: string, pause: PauseWord | null) => {
    update(thread, (lane) => (lane.pause === pause ? lane : { ...lane, pause }));
    watch();
  };

  return {
    /** `thread.sideActivity`. */
    notification(params: Record<string, unknown>) {
      const activity = parseSideActivity(params);
      if (activity && read().laneControls[activity.thread]?.side) side(activity.thread, (chat) => sideActivity(chat, activity));
    },

    /** A lane's task notification: a pause asked for or holding is read again from the engine's list. */
    taskChanged(thread: string) {
      if (pauseWatched(get(thread).pause)) void readList();
    },

    /** The engine's list, read again (restore): each live lane's pause as it says it now. */
    listed(statuses: Record<string, LaneStatus>) {
      for (const [thread, status] of Object.entries(statuses)) {
        const known = get(thread).pause ?? null;
        // A pause that ended (Continue, Stop, the task's end) is simply gone from the list; a lane that isn't live (its
        // copy is gone, or the engine couldn't say) has no pause either, so the 2 s read stops.
        const pause = status.status === "live" ? status.lane.pause : null;
        if (known !== pause) setPause(thread, pause);
      }
    },

    /** The engine stopped: a side chat on its way ends, and a pause ends with the agent (the engine's list says again). */
    engineStopped() {
      for (const [thread, lane] of Object.entries(read().laneControls)) {
        const asking = sideInFlight(lane.side);
        if (asking) side(thread, (chat) => sideRefused(chat, asking.id, { reason: "engineStopped", message: SIDE_ENGINE_STOPPED }));
        if (lane.pause) setPause(thread, null);
      }
    },

    /** Opens the lane's side chat; `draft` is what was typed after `/side ` in the lane's composer. */
    openSide(thread: string, draft?: string) {
      if (draft) sideDrafts.set(thread, draft);
      update(thread, (lane) => (lane.side?.open ? lane : { ...lane, side: { ...(lane.side ?? emptySideChat), open: true } }));
    },

    /** What was typed after `/side `, for the side chat's field; read (twice under StrictMode), then cleared. */
    sideDraft(thread: string): string {
      return sideDrafts.get(thread) ?? "";
    },

    clearSideDraft(thread: string) {
      sideDrafts.delete(thread);
    },

    closeSide(thread: string) {
      update(thread, (lane) => (lane.side?.open ? { ...lane, side: { ...lane.side, open: false } } : lane));
    },

    /** Asks the lane's own agent, read-only. One at a time per lane, as the engine allows. */
    async ask(thread: string, question: string): Promise<boolean> {
      const words = question.trim();
      if (!api || !words || words.length > SIDE_QUESTION_LIMIT || sideInFlight(get(thread).side)) return false;
      const id = ports.newID();
      side(thread, (chat) => sideAsked(chat, id, words, ports.now()));
      try {
        const answer = await api.side(thread, words);
        const started = idOf((answer as Record<string, unknown> | null)?.side);
        if (started) side(thread, (chat) => sideStarted(chat, id, started));
        else side(thread, (chat) => sideRefused(chat, id, { reason: "engineError", message: "The engine’s answer couldn’t be read." }));
      } catch (error) {
        side(thread, (chat) => sideRefused(chat, id, failureOf(error)));
      }
      return true;
    },

    async stopSide(thread: string) {
      const asking = sideInFlight(get(thread).side);
      if (!api || !asking?.side) return;
      try {
        await api.sideStop(thread, asking.side);
      } catch {
        // It already ended: its `end` says how.
      }
    },

    /** "Send to the agent": the answer goes into the lane's composer as a draft, never sent by itself. */
    sendToAgent(thread: string, exchange: string) {
      const found = get(thread).side?.exchanges.find((item) => item.id === exchange);
      if (!found?.answer.trim()) return;
      deps.setDraft(thread, sideDraft(found, deps.draft(thread)));
    },

    async pause(thread: string) {
      if (!api || get(thread).pausing) return;
      update(thread, (lane) => ({ ...lane, pausing: true, pauseProblem: null }));
      try {
        const state = parsePauseAnswer(await api.pause(thread));
        update(thread, (lane) => ({ ...lane, pausing: false }));
        setPause(thread, state === "none" ? null : state ?? "requested");
      } catch (error) {
        update(thread, (lane) => ({ ...lane, pausing: false, pauseProblem: pauseRefusalWords(failureOf(error)) }));
      }
    },

    async continue(thread: string) {
      if (!api || get(thread).pausing) return;
      update(thread, (lane) => ({ ...lane, pausing: true, pauseProblem: null }));
      try {
        const state = parsePauseAnswer(await api.continue(thread));
        update(thread, (lane) => ({ ...lane, pausing: false }));
        setPause(thread, state === "none" || state === null ? null : state);
      } catch (error) {
        update(thread, (lane) => ({ ...lane, pausing: false, pauseProblem: failureOf(error).message }));
      }
    },

    /** A lane that went away (removed): its side chat and pause go with it. */
    forget(thread: string) {
      const { [thread]: _gone, ...rest } = read().laneControls;
      if (_gone) set(rest);
    },

    dispose() {
      cancel(timer);
      timer = undefined;
    },
  };
}

export type LaneControlActions = ReturnType<typeof createLaneControls>;
