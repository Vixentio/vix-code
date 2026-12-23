// Shared text file editor reused by FilesPanel (lane and project files) and Settings › Projects (CLAUDE.md and
// AGENTS.md). Keeps the exact version-checked save path (`filePanel`), CRLF preservation, Cmd+S shortcut, undo, and
// changed-on-disk protection so edits never overwrite concurrent disk writes.

import { Button } from "@vixentio/ui";
import { Undo2 } from "lucide-react";

import type { TextFile } from "../model/files.ts";

export function TextFileEditor({
  file,
  draft,
  busy,
  undo,
  label = "File editor",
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
      <textarea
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
        className="selectable min-h-48 flex-1 resize-none bg-surface-content p-3 font-mono text-[length:var(--vx-code-size,12px)] leading-5 text-fg outline-none"
      />
    </div>
  );
}
