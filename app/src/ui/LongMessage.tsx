// A long message of the person's, folded to its first lines, with Show more under it. Only its drawing: every word stays in
// the page, so copying, a screen reader and find (FindBar.tsx, which opens the fold) have the whole message.

import { useWindow } from "@vixentio/ui/window";
import { ChevronDown } from "lucide-react";
import { useContext, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type FocusEvent, type ReactNode } from "react";

import { StreamArea } from "./EventWindow.tsx";
import { foldedHeight, unfolded } from "./messageFold.ts";

/** The part of a folded message's height that fades out. */
const FADE = 44;

/** `id`: the message's own, the same wherever and whenever it is drawn. `children`: its words, as they show anyway. */
export function LongMessage({ id, children }: { id: string; children: ReactNode }) {
  const win = useWindow();
  const stream = useContext(StreamArea);
  const boxID = useId();
  const root = useRef<HTMLDivElement>(null);
  const words = useRef<HTMLDivElement>(null);
  const [limit, setLimit] = useState<number | null>(null);
  const open = useSyncExternalStore(unfolded.subscribe, () => unfolded.has(id), () => unfolded.has(id));

  // Before the first paint, so a long message never shows whole and then folds; and again whenever its words take another
  // height (the window's width, the text size, a font that arrives).
  useLayoutEffect(() => {
    const node = words.current!;
    const measure = () => setLimit(foldedHeight(node.offsetHeight, parseFloat(win.getComputedStyle(node.firstElementChild ?? node).lineHeight)));
    measure();
    const watch = new win.ResizeObserver(measure);
    watch.observe(node);
    return () => watch.disconnect();
  }, [id, win]);

  const turned = useRef(false);
  const turn = () => { turned.current = true; unfolded.set(id, !open); };
  // Folding a message read to its end leaves the person at that message, and its new height doesn't take a stream that
  // follows its newest row to the end.
  useLayoutEffect(() => {
    if (!turned.current) return;
    turned.current = false;
    if (!open) root.current!.scrollIntoView({ block: "nearest" });
    const area = stream?.area.current;
    if (!stream || !area) return;
    stream.following.current = area.scrollHeight - area.clientHeight - area.scrollTop < 1;
    stream.settled?.();
  }, [open, stream]);

  const folded = limit !== null && !open;
  // The keyboard can't be on a link or button that the fold hides: the message opens.
  const onFocus = ({ target }: FocusEvent) => {
    if (folded && target.getBoundingClientRect().bottom - words.current!.getBoundingClientRect().top > limit - FADE) turn();
  };
  return (
    <div ref={root} className="scroll-mt-14">
      <div id={boxID} onFocus={onFocus} className={folded ? "overflow-y-clip [mask-image:linear-gradient(to_top,transparent,black_44px)]" : undefined} style={folded ? { maxHeight: limit } : undefined}>
        <div ref={words}>{children}</div>
      </div>
      {limit !== null && (
        <button type="button" data-find-skip="" data-long-message="" aria-expanded={open} aria-controls={boxID} onClick={turn}
          className="-ml-1.5 mt-1 flex h-6 items-center gap-1 rounded-control px-1.5 text-xs text-fg-secondary select-none hover:bg-hover hover:text-fg">
          {open ? "Show less" : "Show more"}
          <ChevronDown size={13} aria-hidden className={`transition-transform duration-150 ${open ? "rotate-180" : ""}`} />
        </button>
      )}
    </div>
  );
}
