// Shared text file editor reused by FilesPanel (lane and project files) and Settings › Projects (CLAUDE.md and
// AGENTS.md). Keeps the exact version-checked save path (`filePanel`), CRLF preservation, Cmd+S shortcut, undo, and
// changed-on-disk protection so edits never overwrite concurrent disk writes.

import { Button } from "@vixentio/ui";
import { Undo2 } from "lucide-react";
import { useMemo, useState, type TextareaHTMLAttributes } from "react";

import type { TextFile } from "../model/files.ts";
import { Pieces, useHighlighter } from "./Code.tsx";

/** The highlighter's own limit (highlight.ts), known here before it's loaded. */
const MAX_COLOURED = 20_000;

export function TextFileEditor({
  file,
  draft,
  busy,
  undo,
  label = "File editor",
  lang = null,
  onChange,
  onSave,
  onUndo,
  onClose,
}: {
  file: TextFile;
  draft: string;
  busy: boolean;
  undo: string | null;
  label?: string;
  /** What the file is written in, for its colours (codeColour.ts `codeLang`). */
  lang?: string | null;
  onChange: (next: string) => void;
  onSave: (original: TextFile, value: string) => void;
  onUndo: () => void;
  onClose: () => void;
}) {
  const dirty = draft !== file.text;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-hairline px-3 py-2 text-xs">
        <Button size="sm" variant="primary" disabled={!dirty || busy} onClick={() => onSave(file, draft)}>Save</Button>
        <Button size="sm" variant="quiet" disabled={busy || (!dirty && undo === null)} onClick={onUndo}>
          <Undo2 size={13} aria-hidden />{dirty ? "Undo edits" : "Undo save"}
        </Button>
        <Button size="sm" variant="quiet" disabled={busy} onClick={onClose}>{dirty ? "Discard" : "Done"}</Button>
      </div>
      <Field language={lang} draft={draft}
        aria-label={label}
        spellCheck={false}
        disabled={busy}
        value={draft}
        wrap="soft"
        onChange={(e) => onChange(file.text.includes("\r\n") ? e.target.value.replace(/\n/g, "\r\n") : e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
            e.preventDefault();
            if (dirty && !busy) onSave(file, draft);
          }
        }}
      />
    </div>
  );
}

const TEXT = "font-mono text-[length:var(--vx-code-size,12px)] leading-5";

/** The text field. For a language Vix Code colours, a coloured copy with line numbers lies over the field, whose own
 *  text is clear: the field keeps the caret, the selection, undo and the input method, and the copy decides the height,
 *  so the two scroll as one. A long file, or one in another language, is the plain field. */
function Field({ language: lang, draft, ...props }: { language: string | null; draft: string } & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const known = !!lang && draft.length <= MAX_COLOURED;
  const module = useHighlighter(known);
  // While an input method composes, the field shows its own text: the marks under what's composed are the system's.
  const [composing, setComposing] = useState(false);
  const lines = useMemo(() => {
    if (!lang || !known || !module?.highlights(lang)) return null;
    const text = draft.replace(/\r\n?/g, "\n");
    const pieces = module.highlight(text, lang);
    return pieces && module.highlightedLines(pieces);
  }, [known, module, draft, lang]);
  // Losing the colours mid-edit (the file grew past the limit) must not take the field's focus or its undo with it, so
  // both are the same element in the same place.
  return (
    <div className={`min-h-48 flex-1 bg-surface-content ${lines ? "overflow-y-auto" : "flex"}`}>
      <div className={lines ? "relative min-h-full" : "flex min-w-0 flex-1"}>
        <textarea {...props} data-coloured={lines && !composing ? "" : undefined}
          onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
          onScroll={(event) => { if (lines) event.currentTarget.scrollTop = 0; }}
          className={`vx-field selectable resize-none text-fg outline-none ${TEXT} ${lines ? "vx-numbered absolute inset-0 size-full overflow-hidden" : "flex-1 p-3"}`} />
        {lines && <pre aria-hidden className={`vx-copy vx-numbered pointer-events-none relative text-fg ${composing ? "vx-composing" : ""} ${TEXT}`}>
          {lines.map((line, at) => <span key={at} data-n={at + 1}><Pieces pieces={line} />{"\n"}</span>)}
        </pre>}
      </div>
    </div>
  );
}
