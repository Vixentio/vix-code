import { Check, Copy } from "lucide-react";

import { useCopy } from "./Markdown.tsx";
import { clockTime } from "./selectors.ts";

/** The box of a message that can be copied: its Copy shows while the pointer is over it. */
export const COPYABLE = "group/said relative";

/** Copies a message's whole text, as it was written. It stands in the column's right margin, so it covers no words and nothing
 *  moves when it shows: while the pointer is over the message (`COPYABLE`, the element around both), on keyboard focus, and
 *  `always` at the newest answer. In a long message it stays in view while the message is read. */
export function CopyMessage({ text, at, always = false }: { text: string; at?: number; always?: boolean }) {
  const { copied, refused, copy } = useCopy(text);
  const word = copied ? "Copied" : refused ? "Couldn’t copy. Select the words instead." : "";
  if (!text.trim()) return null;
  return (
    <span data-find-skip="" className="pointer-events-none absolute inset-y-0 left-full z-10 w-6 select-none">
      <span className={`sticky top-6 flex h-6 items-center justify-end ${always || word ? "" : "opacity-0 group-hover/said:opacity-100 has-focus-visible:opacity-100"}`}>
        {word && <span role={refused ? "alert" : undefined} aria-hidden={copied || undefined} className="animate-vx-fade shrink-0 rounded-control bg-surface-content px-1.5 py-1 text-xs whitespace-nowrap text-fg-secondary">{word}</span>}
        <button type="button" aria-label={copied ? "Copied" : "Copy message"} title={copied ? "Copied" : at === undefined ? "Copy message" : `Copy message, ${clockTime(at, Date.now())}`} onClick={copy}
          className="pointer-events-auto grid size-6 shrink-0 place-items-center rounded-control text-fg-tertiary hover:bg-hover hover:text-fg">
          {copied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
        </button>
      </span>
    </span>
  );
}
