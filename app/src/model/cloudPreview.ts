// A cloud run's live preview as the window knows it: Rust asks the server for it and opens it in the built-in browser
// (src-tauri/src/cloud_preview.rs), and answers only a state word and the lane it opened in. The preview's address and its
// one-time ticket never come here.

export type CloudPreviewAnswer =
  | { state: "open"; lane: string; endsAt: number }
  | { state: "asleep" | "sleeping" | "waking" | "starting" | "host" | "server" | "ended" };

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WORDS = {
  asleep: "The run is asleep. Wake it on the web to see its app.",
  sleeping: "The run is going to sleep.",
  waking: "The run is waking. Try again in a few seconds.",
  starting: "The app is still starting. Try again in a few seconds.",
  host: "This run’s host can’t share its app.",
  server: "Live previews aren’t on this server yet.",
  ended: "The preview ended with its run.",
} as const;

export function parseCloudPreview(value: unknown): CloudPreviewAnswer | null {
  if (typeof value !== "object" || value === null) return null;
  const { state, lane, endsAt } = value as Record<string, unknown>;
  if (state === "open") {
    return typeof lane === "string" && ID.test(lane) && typeof endsAt === "number" && Number.isFinite(endsAt) ? { state, lane, endsAt } : null;
  }
  return typeof state === "string" && Object.hasOwn(WORDS, state) ? { state: state as keyof typeof WORDS } : null;
}

/** Why nothing opened, in one line. */
export function previewWords(answer: Exclude<CloudPreviewAnswer, { state: "open" }>): string {
  return WORDS[answer.state];
}

export interface CloudPreviewEntry {
  busy: boolean;
  /** The lane it opened in and when the server's session for it ends; null when it isn't open. */
  open: { lane: string; endsAt: number } | null;
  /** Why it didn't open. */
  words: string | null;
}
export const NO_PREVIEW: CloudPreviewEntry = { busy: false, open: null, words: null };

/** Each run's preview for this session of the app. `failed` words a refusal. */
export function createCloudPreviews(ports: { open: (run: string) => Promise<unknown>; failed: (error: unknown) => string }) {
  let runs: Record<string, CloudPreviewEntry> = {};
  const listeners = new Set<() => void>();
  const put = (run: string, entry: CloudPreviewEntry) => {
    runs = { ...runs, [run]: entry };
    for (const listener of listeners) listener();
  };
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    get: (run: string): CloudPreviewEntry => runs[run] ?? NO_PREVIEW,
    async open(run: string) {
      const before = runs[run] ?? NO_PREVIEW;
      if (before.busy) return;
      put(run, { ...before, busy: true, words: null });
      try {
        const answer = parseCloudPreview(await ports.open(run));
        // Anything but a new tab leaves the one that was open as it is.
        put(run, !answer ? { ...before, busy: false, words: "Vixentio’s answer about the preview wasn’t readable." }
          : answer.state === "open" ? { busy: false, open: { lane: answer.lane, endsAt: answer.endsAt }, words: null }
          : { ...before, busy: false, words: previewWords(answer) });
      } catch (error) {
        put(run, { ...before, busy: false, words: ports.failed(error) });
      }
    },
  };
}
