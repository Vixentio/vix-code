import { Button } from "@vixentio/ui";
import { MessageSquare } from "lucide-react";

import { PLACE_WORDS, type DiffNote, type Placed } from "../model/diffNotes.ts";
import { ago } from "../model/words.ts";
import { Markdown } from "./Markdown.tsx";

/** The person's own comments on the diffs shown here, and how one is resolved or reopened. */
export interface OwnNotes {
  notes: readonly DiffNote[];
  resolve: (note: DiffNote, resolved: boolean) => void;
}

/** One of the person's own comments: under its line, or over the diff with what became of its line. */
export function OwnNote({ note, at = "line", path, resolve }: { note: DiffNote; at?: Placed["at"]; /** Names the file, where several are listed. */ path?: boolean; resolve: OwnNotes["resolve"] }) {
  const lines = note.end ? `lines ${note.line}–${note.end}` : `line ${note.line}`;
  return (
    <div className={`flex items-start gap-1.5 py-1 pr-2 pl-5 font-sans text-[13px] ${note.resolved ? "opacity-70" : ""}`}>
      <MessageSquare size={12} aria-hidden className="mt-1 shrink-0 text-fg-tertiary" />
      <div className="min-w-0 flex-1">
        <div className="flex min-h-6 flex-wrap items-center gap-x-1.5 text-xs text-fg-tertiary">
          <span className="font-medium text-fg">You</span>
          <span>{ago(note.at)}</span>
          {note.resolved && <span>· Resolved</span>}
          {at !== "line" && !path && <span className={at === "changed" && !note.resolved ? "text-warning" : ""}>· {PLACE_WORDS[at]}</span>}
          {path && <code className="min-w-0 truncate font-mono text-[11px]" title={note.path}>{note.path}</code>}
          <Button size="sm" variant="plain" className="ml-auto" onClick={() => resolve(note, !note.resolved)}
            aria-label={`${note.resolved ? "Reopen" : "Resolve"} your comment on ${note.whole ? note.path : lines}`}>{note.resolved ? "Reopen" : "Resolve"}</Button>
        </div>
        {at !== "line" && !note.whole && note.text.trim() && (
          <p className="truncate font-mono text-[11px] text-fg-tertiary" title={note.text}>{note.text.trim().split("\n")[0]}</p>
        )}
        {note.resolved ? <p className="truncate text-fg-secondary" title={note.words}>{note.words}</p>
          : <Markdown text={note.words} className="selectable text-fg-secondary" />}
      </div>
    </div>
  );
}
