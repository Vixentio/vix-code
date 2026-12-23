// A pattern search that can't freeze the window: its own worker, stopped after a second or by the next search.

import type { FindOptions, Row, Span } from "./find.ts";

const LONGEST_MS = 1_000;

type FindWorker = Pick<Worker, "postMessage" | "terminate" | "onmessage" | "onerror">;
const start = (): FindWorker => new Worker(new URL("./find.worker.ts", import.meta.url), { type: "module" });

let stop: (() => void) | null = null;

/** The matches, or null: it took too long, or a newer search took its place. */
export function searchPattern(rows: readonly Row[], query: string, cols: number, options: FindOptions, make = start, longest = LONGEST_MS): Promise<Span[] | null> {
  stop?.();
  return new Promise((resolve) => {
    const worker = make();
    const end = (found: Span[] | null) => {
      if (stop === quit) stop = null;
      clearTimeout(late);
      worker.terminate();
      resolve(found);
    };
    const quit = () => end(null);
    const late = setTimeout(quit, longest);
    stop = quit;
    worker.onmessage = ({ data }) => end(data as Span[]);
    worker.onerror = quit;
    worker.postMessage({ rows, query, cols, options });
  });
}
