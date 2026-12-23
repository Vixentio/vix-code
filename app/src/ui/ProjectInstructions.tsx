// Project instruction files (CLAUDE.md, AGENTS.md and GEMINI.md) in Settings › Projects.
// Reads and writes directly in the project's own folder through `filePanel` (reusing TextFileEditor and its version
// checks: a file changed on disk meanwhile is never overwritten). Missing files are created only on the person's press.

import { Button, Segmented } from "@vixentio/ui";
import { FilePlus, Pencil, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";

import { filePanel } from "../ipc.ts";
import { problem } from "../fileStore.ts";
import type { Preview, TextFile } from "../model/files.ts";
import { TextFileEditor } from "./FileEditor.tsx";
import { CodeBlock, Markdown } from "./Markdown.tsx";

export type InstructionFile = "CLAUDE.md" | "AGENTS.md" | "GEMINI.md";

export const INSTRUCTION_FILES: readonly {
  path: InstructionFile;
  readers: string;
  template: string;
}[] = [
  {
    path: "CLAUDE.md",
    readers: "Read by Claude Code.",
    template: "# Project instructions\n\n",
  },
  {
    path: "AGENTS.md",
    readers: "Read by Codex and OpenCode.",
    template: "# Agent instructions\n\n",
  },
  {
    path: "GEMINI.md",
    readers: "Read by Gemini CLI.",
    template: "# Agent instructions\n\n",
  },
];

export function ProjectInstructions({ projectId, projectName }: { projectId: string; projectName: string }) {
  const [selected, setSelected] = useState<InstructionFile>("CLAUDE.md");
  const [file, setFile] = useState<Preview | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [undo, setUndo] = useState<string | null>(null);
  const [raw, setRaw] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);

  const info = INSTRUCTION_FILES.find((item) => item.path === selected)!;
  const textFile = file?.kind === "text" ? file : null;
  const dirty = Boolean(textFile && draft !== textFile.text);

  useEffect(() => {
    let live = true;
    setFile(null);
    setEditing(false);
    setDraft("");
    setUndo(null);
    setNote("");
    setError("");
    void filePanel<Preview>(projectId, null, { kind: "readOptional", path: selected })
      .then((result) => {
        if (!live) return;
        setFile(result);
        if (result.kind === "text") setDraft(result.text);
      }, (e) => {
        if (live) setError(problem(e));
      });
    return () => { live = false; };
  }, [projectId, selected, reloadKey]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNote("");
    try {
      await action();
    } catch (e) {
      setError(problem(e));
    } finally {
      setBusy(false);
    }
  }

  function handleSave(original: TextFile, value: string) {
    void run(async () => {
      const saved = await filePanel<TextFile>(projectId, null, {
        kind: "save",
        path: selected,
        version: original.version,
        text: value,
      });
      setUndo(original.text);
      setFile(saved);
      setDraft(saved.text);
      setNote("Saved.");
    });
  }

  function handleCreate() {
    void run(async () => {
      const created = await filePanel<TextFile>(projectId, null, {
        kind: "create",
        path: selected,
        text: info.template,
      });
      setUndo(null);
      setFile(created);
      setDraft(created.text);
      setEditing(true);
      setNote(`Created ${selected}.`);
    });
  }

  return (
    <div role="group" data-setting="Instruction files" aria-label={`Instruction files for ${projectName}`} className="border-t border-hairline bg-surface-raised/40 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented<InstructionFile>
          label={`Instruction file for ${projectName}`}
          value={selected}
          options={[
            { value: "CLAUDE.md", label: "CLAUDE.md" },
            { value: "AGENTS.md", label: "AGENTS.md" },
            { value: "GEMINI.md", label: "GEMINI.md" },
          ]}
          onChange={(next) => {
            if (!dirty) setSelected(next);
          }}
        />
        <span className="min-w-0 flex-1 text-xs text-fg-secondary">{info.readers}</span>
        <Button size="sm" variant="plain" disabled={busy || dirty} aria-label={`Reload ${selected}`} onClick={() => setReloadKey((n) => n + 1)}>
          <RefreshCw size={12} aria-hidden />Reload
        </Button>
      </div>

      <div className="mt-3 overflow-hidden rounded-panel border border-edge bg-surface-content">
        {file === null && !error ? (
          <p className="px-3 py-4 text-xs text-fg-secondary">Reading {selected}…</p>
        ) : file?.kind === "missing" ? (
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-4">
            <div className="min-w-0 flex-1">
              <p className="font-medium text-fg">Not in this folder yet</p>
            </div>
            <Button size="sm" variant="primary" disabled={busy} onClick={handleCreate}>
              <FilePlus size={13} aria-hidden />Create {selected}
            </Button>
          </div>
        ) : textFile && editing ? (
          <TextFileEditor
            file={textFile}
            draft={draft}
            busy={busy}
            undo={undo}
            label={`Edit ${selected} in ${projectName}`}
            onChange={(value) => { setDraft(value); setNote(""); }}
            onSave={handleSave}
            onUndo={() => (dirty ? setDraft(textFile.text) : undo !== null ? handleSave(textFile, undo) : undefined)}
            onClose={() => { setDraft(textFile.text); setEditing(false); setError(""); setNote(""); }}
          />
        ) : textFile ? (
          <>
            <div className="flex flex-wrap items-center gap-2 border-b border-hairline px-3 py-2 text-xs">
              <code className="font-mono text-fg-secondary">{selected}</code>
              <span className="ml-auto" />
              <Button size="sm" variant="quiet" onClick={() => setRaw((v) => !v)}>{raw ? "Preview" : "Source"}</Button>
              <Button size="sm" variant="quiet" onClick={() => setEditing(true)}>
                <Pencil size={12} aria-hidden />Edit
              </Button>
            </div>
            <div className="selectable max-h-72 overflow-auto p-3">
              {raw ? (
                <div className="md [&_pre]:whitespace-pre-wrap! [&_pre]:wrap-anywhere!">
                  <CodeBlock value={textFile.text} lang="md" highlight />
                </div>
              ) : (
                <Markdown text={textFile.text} />
              )}
            </div>
          </>
        ) : file ? (
          <p className="px-3 py-4 text-xs text-warning">
            {file.kind === "large" ? `${selected} is too large to edit here (over 512 KB).`
              : file.kind === "binary" ? `${selected} isn’t a plain text file.`
              : `${selected} can’t be opened here.`}
          </p>
        ) : null}
      </div>

      {(error || note) && (
        <p role={error ? "alert" : "status"} className={`mt-2 text-xs ${error ? "text-warning" : "text-fg-secondary"}`}>
          {error || note}
        </p>
      )}
    </div>
  );
}
