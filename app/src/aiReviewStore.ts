// AI review of a lane's change, folded into the one store (store.ts): `thread.review`/`reviewStop` and the engine's
// `thread.reviewActivity` notifications (model/aiReview.ts), and the person's review preferences per project, kept on
// this computer. Reviews live only in this window's memory, as the engine keeps them only while it runs.

import type { Failure } from "./ipc.ts";
import {
  cleanPreferences, parseReviewActivity, reviewActivity, reviewEngineStopped, reviewInFlight, reviewPreferencesKey, reviewRefused,
  reviewStarted, reviewStarting, setFinding, type AiFinding, type AiReviewRun, type AiReviewScope,
} from "./model/aiReview.ts";
import type { Ports, State } from "./store.ts";

export type AiReviews = Record<string, AiReviewRun>;

export interface ReviewRequest {
  scope: AiReviewScope;
  turn?: number | null;
  /** With the whole request: its local writers, this lane among them. */
  threads?: string[];
  /** The project whose review preferences go with it. */
  project?: string | null;
}

export function createAiReviews(
  ports: Ports,
  read: () => State,
  set: (change: Partial<Pick<State, "aiReviews" | "reviewPreferences">>) => void,
  failureOf: (error: unknown) => Failure,
  /** The lane's agent is busy with a walkthrough (walkthroughStore.ts): the engine runs one of the two at a time. */
  busy: (thread: string) => boolean = () => false,
) {
  const api = ports.aiReview;
  const update = (thread: string, change: (run: AiReviewRun) => AiReviewRun) => {
    const run = read().aiReviews[thread];
    if (!run) return;
    const next = change(run);
    if (next !== run) set({ aiReviews: { ...read().aiReviews, [thread]: next } });
  };

  /** What this window has, else what this computer kept (read only: safe while rendering). */
  const preferences = (project: string): string => {
    const known = read().reviewPreferences[project];
    if (known !== undefined) return known;
    try {
      return cleanPreferences(ports.preferences?.getItem(reviewPreferencesKey(project)) ?? "");
    } catch {
      return "";
    }
  };

  return {
    /** `thread.reviewActivity`. */
    notification(params: Record<string, unknown>) {
      const activity = parseReviewActivity(params);
      if (activity) update(activity.thread, (run) => reviewActivity(run, activity));
    },

    /** The engine stopped: a review on its way ends with it. */
    engineStopped() {
      for (const [thread, run] of Object.entries(read().aiReviews)) if (reviewInFlight(run)) update(thread, reviewEngineStopped);
    },

    /** The project's review preferences ("focus on security, ignore style"), as kept on this computer. */
    preferences,

    setPreferences(project: string, value: string) {
      const words = value.slice(0, 500);
      set({ reviewPreferences: { ...read().reviewPreferences, [project]: words } });
      try {
        ports.preferences?.setItem(reviewPreferencesKey(project), cleanPreferences(words));
      } catch {
        // They still apply in this window.
      }
    },

    /** The lane's own agent reviews the change on screen, read-only. One at a time per lane, as the engine allows. */
    async start(thread: string, request: ReviewRequest): Promise<boolean> {
      if (!api || reviewInFlight(read().aiReviews[thread]) || busy(thread)) return false;
      const turn = request.scope === "turn" ? request.turn ?? null : null;
      set({ aiReviews: { ...read().aiReviews, [thread]: reviewStarting(request.scope, turn) } });
      const words = request.project ? cleanPreferences(preferences(request.project)) : "";
      try {
        const answer = await api.review(thread, {
          scope: request.scope, turn, threads: request.scope === "whole" ? request.threads ?? [thread] : null, preferences: words || null,
        });
        update(thread, (run) => {
          const next = reviewStarted(run, answer);
          return next === run && run.status === "starting" ? reviewRefused(run, "engineError", "The engine’s answer couldn’t be read.") : next;
        });
      } catch (error) {
        const failure = failureOf(error);
        update(thread, (run) => (run.status === "starting" ? reviewRefused(run, failure.reason, failure.message) : run));
      }
      return true;
    },

    async stop(thread: string) {
      const run = read().aiReviews[thread];
      if (!api || !reviewInFlight(run) || !run?.review) return;
      try {
        await api.reviewStop(thread, run.review);
      } catch {
        // It already ended: its `end` says how.
      }
    },

    dismiss(thread: string, finding: AiFinding["id"]) {
      update(thread, (run) => setFinding(run, finding, { dismissed: true }));
    },

    /** The finding went into the comments for the agent (the diff's batch); it isn't offered again. */
    drafted(thread: string, finding: AiFinding["id"]) {
      update(thread, (run) => setFinding(run, finding, { drafted: true }));
    },

    /** Clears the lane's finished review. */
    clear(thread: string) {
      const { [thread]: run, ...rest } = read().aiReviews;
      if (run && !reviewInFlight(run)) set({ aiReviews: rest });
    },

    /** A lane that went away (removed): its review goes with it. */
    forget(thread: string) {
      const { [thread]: run, ...rest } = read().aiReviews;
      if (run) set({ aiReviews: rest });
    },
  };
}
