// The instruction files' editor in Settings › Projects (CLAUDE.md, AGENTS.md and GEMINI.md). Keeps the exact version-checked save path (`filePanel`), CRLF preservation, Cmd+S shortcut, undo, and
// changed-on-disk protection so edits never overwrite concurrent disk writes.

import { Button } from "@vixentio/ui";
import { Undo2 } from "lucide-react";

import { diskText, editorText } from "../fileStore.ts";
import type { TextFile } from "../model/files.ts";
import { CodeEditor } from "./CodeEditor.tsx";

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
      <CodeEditor id={`settings:${label}`} label={label} lang={lang} locked={busy} wrap value={editorText(draft)} className="min-h-64 flex-1"
        onChange={(next) => onChange(diskText(file.text, next))} onSave={() => { if (dirty && !busy) onSave(file, draft); }} />
    </div>
  );
}
