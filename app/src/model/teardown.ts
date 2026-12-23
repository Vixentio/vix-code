// The project file's teardown (`teardownV1`): how it went in a copy that is gone, and its log (src-tauri/src/teardown.rs).
// Pure: every field is checked here, and nothing is said that the core didn't.

export type TeardownState = "done" | "failed" | "tooLong" | "refused" | "fileChanged" | "scriptsChanged";

export interface TeardownLog { thread: string; project: string; at: number; state: TeardownState; lines: string[] }

const WORDS: Record<TeardownState, string> = {
  done: "Finished",
  failed: "Failed",
  tooLong: "Stopped after 2 minutes",
  refused: "Couldn’t start",
  fileChanged: "Didn’t run: the project file changed since you trusted it",
  scriptsChanged: "Didn’t run: the copy’s package scripts weren’t the project’s own",
};

const isState = (value: unknown): value is TeardownState => typeof value === "string" && Object.hasOwn(WORDS, value);

export const teardownWords = (state: TeardownState): string => WORDS[state];

/** The kept logs, newest first; anything that isn't one is left out. */
export function teardownLogsOf(value: unknown): TeardownLog[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 20).flatMap((item) => {
    const raw = (item ?? {}) as Record<string, unknown>;
    if (typeof raw.thread !== "string" || typeof raw.project !== "string" || typeof raw.at !== "number" || !isState(raw.state) || !Array.isArray(raw.lines)) return [];
    return [{ thread: raw.thread, project: raw.project, at: raw.at, state: raw.state, lines: raw.lines.filter((line): line is string => typeof line === "string") }];
  });
}

/** What to say when a copy went and its teardown didn't finish; null when there was none or it did. */
export function teardownProblem(answer: unknown): string | null {
  const state = ((answer as { teardown?: { state?: unknown } | null } | null)?.teardown)?.state;
  if (!isState(state) || state === "done") return null;
  const words = WORDS[state];
  return `The copy is removed, but its teardown command didn’t finish. ${words}. Its log is in Settings, Workspaces.`;
}
