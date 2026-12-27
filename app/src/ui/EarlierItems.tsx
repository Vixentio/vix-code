// The top of a long lane's conversation when its earlier messages are on disk only (src-tauri/src/lane_history.rs):
// a quiet row that reads the next page back when the person scrolls up to it, or presses it. The list keeps the
// reader's place while the page comes in above (EventWindow.tsx's anchor), and the arrival motion stays off for it.

import { useWindow } from "@vixentio/ui/window";
import { useContext, useEffect, useRef } from "react";

import { StreamArea } from "./EventWindow.tsx";
import { useActions, useStoreValue } from "./useStore.ts";

/** Read a page a little before the row comes into view, so scrolling up rarely waits. */
const AHEAD = "600px 0px 0px 0px";

export function EarlierItems({ thread }: { thread: string }) {
  const store = useActions();
  const count = useStoreValue((state) => state.threads[thread]?.earlier ?? 0);
  const reading = useStoreValue((state) => state.earlier[thread]);
  const stream = useContext(StreamArea);
  const win = useWindow();
  const row = useRef<HTMLLIElement>(null);

  useEffect(() => {
    const element = row.current;
    const root = stream?.area.current;
    // After a failed read it waits for Try again, so a broken file isn't asked for on every scroll.
    if (!element || !root || !count || reading || typeof win.IntersectionObserver === "undefined") return;
    const watch = new win.IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) void store.loadEarlier(thread);
    }, { root, rootMargin: AHEAD });
    watch.observe(element);
    return () => watch.disconnect();
  }, [thread, count, reading, stream, store, win]);

  if (!count) return null;
  const words = count === 1 ? "1 earlier message" : `${count.toLocaleString()} earlier messages`;
  return (
    <li ref={row} data-find-skip="" className="my-2 flex min-h-7 items-center justify-center gap-2 text-xs text-fg-secondary">
      {reading === "loading" ? (
        <span role="status">Loading earlier messages…</span>
      ) : reading === "failed" ? (
        <>
          <span role="alert">Vix Code couldn’t load the earlier messages.</span>
          <button type="button" className="rounded-control px-1.5 py-0.5 font-medium text-fg hover:bg-hover" onClick={() => void store.loadEarlier(thread)}>
            Try again
          </button>
        </>
      ) : (
        <button type="button" className="rounded-control px-1.5 py-0.5 hover:bg-hover hover:text-fg" onClick={() => void store.loadEarlier(thread)}>
          Show {words}
        </button>
      )}
    </li>
  );
}
