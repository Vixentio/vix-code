// How a message's words come into view: what of them is drawn now (pace.ts), and when all of them are at once: when they were
// there already, when the person reaches for them, in a window nobody can see and under Reduce Motion. What is copied, found
// and kept is always the whole text, from the data.

import { useWindow } from "@vixentio/ui/window";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { replies } from "../../model/replies.ts";
import { FIND_REVEAL } from "../EventWindow.tsx";
import { pageVisible } from "../motion.ts";
import { all, begin, BEGINS, behind, follow, goesOn, step, STEP, type Drawn } from "./pace.ts";

/** What is read now of what each writer writes. The whole message goes on from there. */
const reached = new Map<string, string>();
/** Whole messages that were shown as they came. One that leaves the page and comes back (under its turn's line, and out from
 *  under it when the turn ends) is there at once. */
const met = new Set<string>();

interface Shown { id: string; writing: boolean; drawn: Drawn; /** The person reached for it: all of it, to its end. */ asked: boolean; enters: boolean }

/** `fresh`: a whole message that came while this was open. */
export function useReveal<Area extends HTMLElement>({ id, text, writing = false, fresh = false }: { id: string; text: string; writing?: boolean; fresh?: boolean }) {
  const win = useWindow();
  const area = useRef<Area>(null);
  const next = (before?: Shown): Shown => {
    const read = writing ? undefined : reached.get(replies.from(id) ?? id);
    const known = before?.id === id ? before : undefined, same = known && goesOn(known.drawn, text, writing);
    // What was read on its turn's line while it was written, before it stood here, isn't shown from its beginning again.
    const isNew = writing ? text.length <= BEGINS : fresh && !met.has(id) && !replies.wasRead(id);
    const asked = !!same && known.asked;
    const atOnce = asked || !win.requestAnimationFrame || !pageVisible(win) || win.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const drawn = atOnce ? all(text, writing) : same ? follow(known.drawn, text, writing, read)
      : (known ? writing : isNew || read !== undefined) ? begin(text, writing, read) : all(text, writing);
    return { id, writing, drawn, asked, enters: known ? known.enters : isNew && !atOnce && !read };
  };
  const [held, setHeld] = useState(next);
  let now = held;
  if (held.id !== id || held.drawn.text !== text || held.writing !== writing) setHeld(now = next(held));
  const shown = text.slice(0, now.drawn.to), busy = behind(now.drawn);

  useLayoutEffect(() => { if (writing) reached.set(id, shown); }, [id, writing, shown]);
  useLayoutEffect(() => { if (fresh && !writing) met.add(id); }, [id, writing, fresh]);
  // The whole message is drawn in the same go as this one leaves, before this runs.
  useLayoutEffect(() => () => { if (writing) reached.delete(id); }, [id, writing]);
  useEffect(() => {
    if (!busy) return;
    let last = win.performance.now(), frame = 0;
    const tick = (at: number) => {
      const ms = at - last;
      if (ms >= STEP - 2) {
        last = at;
        setHeld((each) => ({ ...each, drawn: step(each.drawn, each.writing, Math.min(ms, 4 * STEP)) }));
      }
      frame = win.requestAnimationFrame(tick);
    };
    frame = win.requestAnimationFrame(tick);
    const rest = (asked: boolean) => setHeld((each) => ({ ...each, asked, drawn: all(each.drawn.text, each.writing) }));
    const pressed = (event: Event) => { if (area.current?.contains(event.target as Node)) rest(true); };
    const keys = (event: KeyboardEvent) => { if ((event.metaKey || event.ctrlKey) && /^[acf]$/i.test(event.key)) rest(true); };
    const found = () => rest(true), hidden = () => { if (!pageVisible(win)) rest(false); };
    const page = win.document;
    page.addEventListener("pointerdown", pressed, true);
    page.addEventListener("keydown", keys, true);
    page.addEventListener(FIND_REVEAL, found, true);
    page.addEventListener("visibilitychange", hidden);
    return () => {
      win.cancelAnimationFrame(frame);
      page.removeEventListener("pointerdown", pressed, true);
      page.removeEventListener("keydown", keys, true);
      page.removeEventListener(FIND_REVEAL, found, true);
      page.removeEventListener("visibilitychange", hidden);
    };
  }, [busy, win]);
  return { area, shown, busy, enters: now.enters };
}
