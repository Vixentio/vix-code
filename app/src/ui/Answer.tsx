// A finished answer: what the person wants to know, and the technical part one press away (model/answer.ts). Every answer in a
// conversation is drawn by this one component. Copy, find and quoting read the message itself, which stays whole.

import { ChevronRight } from "lucide-react";
import { useId, useMemo, useState, type ReactNode } from "react";

import { DETAILS, splitAnswer, type Folds } from "../model/answer.ts";
import { useReply } from "./LiveReply.tsx";
import { useCopy, type CodeAction } from "./Markdown.tsx";
import { Words } from "./stream/Words.tsx";

/** One quiet line that opens to what is behind it. `aside`: at its end while it's open. */
export function Fold({ label, open, toggle, aside, className = "mt-2", children }: { label: string; open: boolean; toggle: () => void; aside?: ReactNode; className?: string; children: ReactNode }) {
  const id = useId();
  return (
    <div className={className}>
      <div className="flex min-h-6 items-center gap-2" data-find-skip="">
        <button type="button" className="-ml-1 flex min-h-6 items-center gap-1 rounded-row px-1 text-xs text-fg-secondary hover:text-fg" aria-expanded={open} aria-controls={open ? id : undefined} onClick={toggle}>
          <ChevronRight size={14} aria-hidden className={`transition-transform duration-150 motion-reduce:transition-none ${open ? "rotate-90" : ""}`} />{label}
        </button>
        {open && aside}
      </div>
      {open && <div id={id} className="mt-1 animate-vx-fade">{children}</div>}
    </div>
  );
}

function CopyPart({ text }: { text: string }) {
  const { copied, refused, copy } = useCopy(text);
  return <button type="button" className="rounded-row px-1 text-xs text-fg-tertiary hover:text-fg" aria-label="Copy the details" onClick={copy}>{copied ? "Copied" : refused ? "Couldn’t copy" : "Copy"}</button>;
}

/** `folds`: what of it may fold (model/answer.ts `foldsFor`). `fresh`: it came while this was open. `open` and `toggle`: from a
 *  list that keeps what was opened; without them it keeps that itself. */
export function Answer({ id, text, folds, fresh, action, className, open, toggle }: {
  id: string; text: string; folds: Folds; fresh?: boolean; action?: CodeAction; className?: string; open?: boolean; toggle?: () => void;
}) {
  const { main, details } = useMemo(() => splitAnswer(text, { folds }), [text, folds]);
  const [own, setOwn] = useState(false);
  return <>
    <Words id={id} text={main} fresh={fresh} action={action} className={className} />
    {details && <Fold label={DETAILS} open={open ?? own} toggle={toggle ?? (() => setOwn(!own))} aside={<CopyPart text={details} />}>
      <Words id={`${id}:details`} text={details} action={action} className="selectable md-talk text-fg-secondary" />
    </Fold>}
  </>;
}

/** The same while it is written: what will fold is named, and opens once it's whole. A screen reader hears the whole message,
 *  once. */
export function LiveAnswer({ of, folds }: { of: string; folds: Folds }) {
  const text = useReply(of);
  const { main, details } = useMemo(() => splitAnswer(text, { folds, writing: true }), [text, folds]);
  if (!text) return null;
  return (
    <div aria-hidden="true" data-find-skip="" data-writing="">
      <Words id={of} text={main} writing />
      {details && <div className="mt-2 flex min-h-6 items-center gap-1 text-xs text-fg-tertiary"><ChevronRight size={14} aria-hidden />{DETAILS}</div>}
    </div>
  );
}
