// Mermaid diagrams from agents' words, drawn in a worker of their own: one at a time, stopped after a few seconds, so no
// diagram can hold up the window. What comes back is an SVG, and it's only ever shown as a picture (ui/Diagram.tsx).

export interface Drawing { svg: string; width: number; height: number }
export interface DrawingRequest { id: number; source: string; colours: Record<string, string> }

/** Longer sources, and bigger pictures, are shown as their source. */
export const MAX_SOURCE = 20_000;
const MAX_SVG = 2_000_000;
const DEADLINE = 6_000;
const KEPT = 60;

const kept = new Map<string, Drawing | null>();
let worker: Worker | null = null;
let count = 0;
let line: Promise<unknown> = Promise.resolve();

function draw(source: string, colours: Record<string, string>): Promise<Drawing | null> {
  return new Promise((resolve) => {
    const id = (count += 1);
    const current = (worker ??= new Worker(new URL("./drawing.worker.ts", import.meta.url), { type: "module" }));
    const finish = (drawing: Drawing | null, stop = false) => {
      clearTimeout(timer);
      current.onmessage = current.onerror = null;
      if (stop) {
        current.terminate();
        if (worker === current) worker = null;
      }
      resolve(drawing && drawing.svg.length <= MAX_SVG && drawing.width > 0 && drawing.height > 0 ? drawing : null);
    };
    const timer = setTimeout(() => finish(null, true), DEADLINE);
    current.onmessage = (event: MessageEvent<{ id: number; drawing: Drawing | null }>) => { if (event.data.id === id) finish(event.data.drawing); };
    current.onerror = () => finish(null, true);
    current.postMessage({ id, source, colours } satisfies DrawingRequest);
  });
}

/** The diagram as a picture, or null when it can't be drawn. */
export function drawing(source: string, colours: Record<string, string>): Promise<Drawing | null> {
  if (!source.trim() || source.length > MAX_SOURCE) return Promise.resolve(null);
  const key = JSON.stringify([source, colours]);
  const next = line.then(async () => {
    const known = kept.get(key);
    if (known !== undefined) return known;
    const drawn = await draw(source, colours);
    if (kept.size >= KEPT) kept.delete(kept.keys().next().value!);
    kept.set(key, drawn);
    return drawn;
  });
  line = next.catch(() => null);
  return next;
}
