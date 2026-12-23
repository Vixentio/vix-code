// A run's live hints (`work:<share>:<work>`, event `run`, `{run, state, seq}`): content-free nudges that a run changed,
// so a lane reads `runEvents` now instead of on its next poll. `seq` is the run's revision, at least its newest event's
// seq. Hints can arrive late, twice or out of order, and some never arrive: a hint at or below what the lane already
// holds does nothing, and polling goes on (more slowly while hints arrive), so a missed one is caught by the next poll.

/** What a lane holds of its run: the highest seq read or hinted, and when a hint last came. */
export interface HintState {
  held: number;
  lastHintAt: number | null;
}

export const EMPTY_HINTS: HintState = { held: 0, lastHintAt: null };

/** How long after a hint polling stays slow: the hints are arriving. */
export const HINTS_LIVE_FOR = 60_000;
/** The slowest the lane polls while hints arrive (the server sends at most one a second, and always the run's end). */
export const HINTED_POLL = 20_000;

const ENDED = new Set(["finished", "failed", "lost", "stopped"]);

/**
 * One hint: whether to read now (`read`: its seq is above what the lane holds, or the run ended), and the lane's new
 * state. A hint at or below `held` is out of date (out of order, or already read) and only marks hints as arriving.
 */
export function acceptHint(state: HintState, hint: { seq: number; state: string }, now: number): { state: HintState; read: boolean; ended: boolean } {
  const ended = ENDED.has(hint.state);
  if (!Number.isSafeInteger(hint.seq) || hint.seq < 0) return { state, read: false, ended: false };
  const newer = hint.seq > state.held;
  return { state: { held: Math.max(state.held, hint.seq), lastHintAt: now }, read: newer || ended, ended };
}

/** After a read: the lane holds at least what it read (the run's revision, its newest event's seq). */
export function heldAfterRead(state: HintState, read: number): HintState {
  return Number.isSafeInteger(read) && read > state.held ? { ...state, held: read } : state;
}

/** The next poll's delay: as computed without hints, but no faster than `HINTED_POLL` while hints arrive (a missed hint
 *  is still caught then). Failures keep their own back-off. */
export function hintedDelay(delay: number, state: HintState, now: number, failing = false): number {
  if (failing || state.lastHintAt === null || now - state.lastHintAt > HINTS_LIVE_FOR) return delay;
  return Math.max(delay, HINTED_POLL);
}

/** A `work-presence` run hint, checked: ids lowercase, a state word, a whole seq. Null for anything else. */
export function runHintOf(value: unknown): { run: string; state: string; seq: number } | null {
  const hint = (value ?? {}) as Record<string, unknown>;
  const run = typeof hint.run === "string" && /^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(hint.run) ? hint.run.toLowerCase() : null;
  const state = typeof hint.state === "string" && /^[a-z_]{1,32}$/.test(hint.state) ? hint.state : null;
  const seq = typeof hint.seq === "number" && Number.isSafeInteger(hint.seq) && hint.seq >= 0 ? hint.seq : null;
  return run && state && seq !== null ? { run, state, seq } : null;
}
