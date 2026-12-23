import { useWindow, type AppWindow } from "@vixentio/ui/window";
import { Button } from "@vixentio/ui";
import { Quote } from "lucide-react";
import { useEffect, useState } from "react";

import { quoteInto, quotedWords } from "../model/quote.ts";

// Quote in message (model/quote.ts): while the person has words selected in one of this lane's agent messages (rows
// Events marks with `data-quote` and their thread), a quiet line over the composer offers to quote them into it.

/** The words selected inside this thread's agent messages, or null. */
function selectedIn(thread: string, win: AppWindow): string | null {
  const selection = win.document.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const owner = (node: Node | null) => (node instanceof win.Element ? node : node?.parentElement)?.closest("[data-quote]")?.getAttribute("data-quote");
  if (owner(selection.anchorNode) !== thread || owner(selection.focusNode) !== thread) return null;
  const text = selection.toString();
  return quotedWords(text) ? text : null;
}

export function QuoteBar({ thread, draft, setDraft, limit, composer }: {
  thread: string; draft: string; setDraft: (text: string) => void; limit: number;
  /** Where the lane's composer is, to put the caret under the quote. */
  composer: () => HTMLTextAreaElement | null | undefined;
}) {
  const win = useWindow();
  const [selected, setSelected] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    const read = () => { setSelected(selectedIn(thread, win)); setProblem(null); };
    win.document.addEventListener("selectionchange", read);
    return () => win.document.removeEventListener("selectionchange", read);
  }, [thread, win]);
  if (!selected && !problem) return null;
  const quote = () => {
    if (!selected) return;
    const made = quoteInto(draft, selected, limit);
    if ("error" in made) { setProblem(made.error); return; }
    setDraft(made.text);
    win.document.getSelection()?.removeAllRanges();
    setSelected(null);
    win.requestAnimationFrame(() => {
      const field = composer();
      field?.focus();
      field?.setSelectionRange(made.text.length, made.text.length);
    });
  };
  const preview = selected ? quotedWords(selected, 120)!.replace(/\s+/g, " ") : "";
  return (
    <div className="mb-2 flex min-h-8 min-w-0 items-center gap-2 pr-0.5 pl-3.5 text-xs" role="group" aria-label="Quote the selected words">
      <Quote size={12} aria-hidden className="shrink-0 text-fg-tertiary" />
      {problem ? <p role="alert" className="min-w-0 flex-1 text-warning">{problem}</p>
        : <span className="min-w-0 flex-1 truncate text-fg-tertiary" title={selected ?? undefined}>{preview}</span>}
      {selected && (
        <Button size="sm" className="shrink-0" onMouseDown={(event) => event.preventDefault()} onClick={quote}>Quote in message</Button>
      )}
    </div>
  );
}
