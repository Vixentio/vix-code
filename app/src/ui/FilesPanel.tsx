import { Tooltip } from "@vixentio/ui/affect/tooltip-clean";
import { useWindow } from "@vixentio/ui/window";
import { Button, ICON_TRIGGER, Segmented, SwitchTrack } from "@vixentio/ui";
import { Breadcrumb } from "@vixentio/ui/affect/breadcrumb-clean";
import { ChevronLeft, FileCode, Folder, Pencil, RefreshCw, Search } from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";

import { filePanel } from "../ipc.ts";
import { numbered } from "../model/lineAuthors.ts";
import { attachFile, checkedText, edits, problem } from "../fileStore.ts";
import { children, toDraft, type Preview, type TextFile } from "../model/files.ts";
import { kindOf } from "../model/attachments.ts";
import { QUEUED_TEXT_LIMIT } from "../model/queue.ts";
import type { Thread } from "../model/thread.ts";
import { laneView } from "../terminal/laneView.ts";
import { TextFileEditor } from "./FileEditor.tsx";
import { FilePath } from "./FilePath.tsx";
import { AuthorMark, useLineAuthors } from "./LineAuthors.tsx";
import { CodeBlock } from "./Code.tsx";
import { codeLang } from "./codeColour.ts";
import { Markdown } from "./Markdown.tsx";
import { useStore } from "./useStore.ts";

const bar = "flex shrink-0 flex-wrap items-center gap-2 border-b border-hairline px-3 py-2 text-xs";

/** A path's folders, each opening it when `go` is given, then its own name. */
const crumbs = (path: string, go?: (folder: string) => void) => {
  const names = path.split("/");
  return names.map((label, index) => ({ label, onClick: go && index < names.length - 1 ? () => go(names.slice(0, index + 1).join("/")) : undefined }));
};
const moreFolders = (count: number) => `Show ${count} more ${count === 1 ? "folder" : "folders"}`;

export function FilesPanel({ thread, gone }: { thread: Thread; gone: boolean }) {
  const pending = edits.get(thread.id);
  const quick = laneView.edit(thread.id);
  const [project, setProject] = useState(pending?.project ?? gone);
  const lane = project ? null : thread.id;
  const [folder, setFolder] = useState("");
  const [query, setQuery] = useState("");
  const filter = useDeferredValue(query);
  const [ignored, setIgnored] = useState(false);
  const [path, setPath] = useState(pending?.path ?? quick ?? null);
  const [files, setFiles] = useState<string[] | null>(null);
  const [changes, setChanges] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [refresh, reload] = useState(0);
  const [limit, setLimit] = useState(150);
  useEffect(() => { laneView.clearEdit(thread.id); }, [thread.id]);
  useEffect(() => {
    let live = true;
    setError("");
    setFiles(null);
    setChanges({});
    void filePanel<string[]>(thread.projectId, lane, { kind: "list", ignored })
      .then(paths => { if (live) setFiles(paths); }, e => { if (live) setError(problem(e)); });
    void filePanel<Record<string, string>>(thread.projectId, lane, { kind: "changes" })
      .then(result => { if (live) setChanges(result); }, () => { if (live) setError("Change markers unavailable."); });
    return () => { live = false; };
  }, [thread.projectId, lane, ignored, refresh]);
  const rows = useMemo(() => children(files ?? [], changes, folder, filter), [files, changes, folder, filter]);
  const go = (next: string) => { setFolder(next); setQuery(""); setLimit(150); };
  return <div className="flex min-h-0 flex-1 flex-col text-[13px]">
    <div className={bar}>
      {path || gone ? <strong className="font-medium">{project ? "Project folder" : "Lane copy"}</strong> :
        <Segmented label="Browse files in" value={project ? "project" : "lane"}
          options={[{ label: "Lane copy", value: "lane" }, { label: "Project folder", value: "project" }]}
          onChange={choice => { go(""); setProject(choice === "project"); setIgnored(false); }} />}
      <span className="min-w-16 flex-1 truncate text-fg-secondary" title={thread.projectName}>{thread.projectName}</span>
      {!path && <Tooltip><button className={ICON_TRIGGER} aria-label="Refresh files" onClick={() => reload(n => n + 1)}><RefreshCw size={14} /></button></Tooltip>}
    </div>
    {path ? <FileView key={path} thread={thread} project={project} path={path} quick={!!quick}
      back={folder => { setPath(null); reload(n => n + 1); if (folder !== undefined) go(folder); }} /> : <>
      <div className="space-y-2 px-3 py-2">
        <label className="flex items-center gap-2 rounded-control bg-surface-raised px-2 py-1.5 text-fg-tertiary">
          <Search size={14} /><input className="min-w-0 flex-1 text-fg outline-none" type="search" placeholder="Filter by name" aria-label="Filter by name"
            value={query} onChange={e => { setQuery(e.target.value); setLimit(150); }} />
        </label>
        <button role="switch" aria-checked={ignored} className="flex items-center gap-2 text-xs text-fg-secondary"
          onClick={() => setIgnored(!ignored)}><SwitchTrack on={ignored} />Show ignored</button>
      </div>
      {folder && !filter && <div className={bar}>
        <Tooltip><button className={ICON_TRIGGER} aria-label="Up one folder" onClick={() => go(folder.split("/").slice(0, -1).join("/"))}><ChevronLeft size={16} /></button></Tooltip>
        <Breadcrumb className="flex-1" label="Folder" moreLabel={moreFolders} items={[{ label: "All files", onClick: () => go("") }, ...crumbs(folder, go)]} />
      </div>}
      {error && <p role="alert" className="p-3 text-warning">{error}</p>}
      {files && files.length > 200000 && <p className="px-3 text-xs text-warning">Showing part of this repository.</p>}
      {!rows.length && !error && <p className="p-3 text-fg-secondary">{files ? "No matching files." : "Reading files…"}</p>}
      <div className="min-h-0 flex-1 overflow-auto px-2" key={folder + filter}>
        {rows.slice(0, limit).map(row => {
          const Icon = row.directory ? Folder : FileCode;
          return <button key={row.path} className="flex h-7 w-full items-center gap-2 rounded-row px-2 text-left hover:bg-hover"
            title={row.path} onClick={() => row.directory ? go(row.path) : setPath(row.path)}>
            <Icon size={14} className="shrink-0 text-fg-tertiary" />
            {filter ? <FilePath path={row.path} className="flex-1" /> : <span className="min-w-0 flex-1 truncate">{row.path.split("/").at(-1)}</span>}
            {row.changed && <span className="text-[11px] text-warning">Changed</span>}
          </button>;
        })}
        {limit < rows.length && <Button variant="quiet" onClick={() => setLimit(limit + 150)}>Show more</Button>}
      </div>
    </>}
  </div>;
}

function FileView({ thread, project, path, quick, back }: {
  thread: Thread; project: boolean; path: string; quick: boolean; back(folder?: string): void;
}) {
  const [, store] = useStore();
  const lane = project ? null : thread.id;
  const pending = edits.get(thread.id);
  const [file, setFile] = useState<Preview | undefined>(pending?.original);
  const [editing, edit] = useState(quick || !!pending);
  const [draft, write] = useState(pending?.draft ?? "");
  const [undo, setUndo] = useState<string | null>(null);
  const [reveal, show] = useState(false);
  const [raw, source] = useState(false);
  const [busy, wait] = useState(false);
  const [note, say] = useState("");
  const [error, fail] = useState("");
  const [selection, select] = useState("");
  const win = useWindow();
  const content = useRef<HTMLDivElement>(null);
  const text = file?.kind === "text" ? file : null;
  const dirty = text && draft !== text.text;
  const markdown = /\.(md|markdown)$/i.test(path);
  const shown = useMemo(() => text ? numbered(text.text) : null, [text]);
  const authorship = useLineAuthors(project || (markdown && !raw) ? undefined : thread, path, {}, shown, thread.task?.status);
  const authors = authorship.authors;
  const lead = useMemo(() => authors && ((line: number) => <AuthorMark authors={authors} line={line} />), [authors]);
  useEffect(() => {
    if (edits.has(thread.id)) return;
    fail("");
    let live = true;
    void filePanel<Preview>(thread.projectId, lane, { kind: "read", path, reveal })
      .then(result => {
        if (!live) return;
        setFile(result);
        if (result.kind === "text") write(result.text);
      }, e => { if (live) fail(problem(e)); });
    return () => { live = false; };
  }, [thread.id, thread.projectId, lane, path, reveal]);
  useEffect(() => {
    const changed = () => {
      const range = win.getSelection();
      select(range && content.current?.contains(range.anchorNode) && content.current.contains(range.focusNode) ? range.toString() : "");
    };
    win.document.addEventListener("selectionchange", changed);
    return () => win.document.removeEventListener("selectionchange", changed);
  }, [win]);
  const change = (value: string) => {
    if (!text) return;
    if (value === text.text) edits.delete(thread.id);
    else edits.set(thread.id, { project, path, original: text, draft: value });
    write(value);
    say("");
  };
  const run = async (action: () => Promise<void>) => {
    wait(true); fail(""); say("");
    try { await action(); } catch (e) { fail(problem(e)); } finally { wait(false); }
  };
  const save = (original: TextFile, value: string) => run(async () => {
    const saved = await filePanel<TextFile>(thread.projectId, lane, { kind: "save", path, version: original.version, text: value });
    edits.delete(thread.id);
    setUndo(original.text);
    setFile(saved);
    write(saved.text);
    say("Saved.");
  });
  const add = () => run(async () => {
    if (!file) return;
    if (selection && text) {
      await checkedText(path + "\n" + (reveal ? text.text : selection));
      const current = store.get();
      const request = Object.values(current.requests).find(r => r.lanes.some(l => l.threadId === thread.id));
      if (!request) throw Error("This lane has no message box.");
      store.editDraft(request.id, thread.id, toDraft(current.drafts[request.id]?.[thread.id] ?? "", path, selection, QUEUED_TEXT_LIMIT));
      say("Added selection to your message.");
    } else if (file.kind === "text" || file.kind === "image" || file.kind === "pdf") {
      const name = path.split("/").at(-1)!;
      if (reveal && file.kind !== "text") throw Error("This private file cannot be scanned as text.");
      if (file.kind === "text") await checkedText(path + "\n" + file.text);
      const bytes = file.kind === "text" ? file.text : Uint8Array.from(atob(file.kind === "pdf" ? file.data : file.src.split(",")[1]!), c => c.charCodeAt(0));
      attachFile(thread.id, new File([bytes], file.kind === "text" && kindOf(name) !== "file" ? name + ".txt" : name));
      say("Check the attachment in your message.");
    }
  });
  return <>
    <div className={bar}>
      <Tooltip><button aria-label="Back to files" className={ICON_TRIGGER} disabled={!!dirty || busy} onClick={() => back()}><ChevronLeft size={16} /></button></Tooltip>
      <Breadcrumb className="flex-1" label="File" moreLabel={moreFolders} items={crumbs(path, dirty || busy ? undefined : back)} />
      {text && !editing && <Button size="sm" variant="quiet" onClick={() => edit(true)}><Pencil size={13} />Quick edit</Button>}
    </div>
    {text && editing ? (
      <TextFileEditor
        file={text}
        draft={draft}
        busy={busy}
        undo={undo}
        label="Quick edit"
        lang={codeLang(path)}
        onChange={change}
        onSave={(original, value) => void save(original, value)}
        onUndo={() => (dirty ? change(text.text) : void save(text, undo!))}
        onClose={() => { change(text.text); edit(false); fail(""); }}
      />
    ) : <>
      {(text || file?.kind === "image" || file?.kind === "pdf") && <div className={bar}>
        <Button size="sm" variant="quiet" disabled={busy} onMouseDown={e => e.preventDefault()} onClick={add}>
          {selection ? "Add selection to message" : "Add to message"}
        </Button>
        {markdown && <Button size="sm" variant="quiet" onClick={() => source(!raw)}>{raw ? "Preview" : "Source"}</Button>}
        {text && authorship.offered && <Button size="sm" variant="quiet" aria-pressed={authorship.on} className="aria-pressed:bg-selection aria-pressed:text-accent" onClick={authorship.toggle}>Who wrote each line</Button>}
      </div>}
      <div className="selectable min-h-0 flex-1 overflow-auto p-3" ref={content}>
        {text && (markdown && !raw ? <Markdown text={text.text} /> : <CodeBlock value={text.text} lang={codeLang(path)} title={path.split("/").at(-1)} label={path} highlight numbers wrap lead={lead} />)}
        {file?.kind === "image" && <img src={file.src} alt={path} className="mx-auto max-w-full" />}
        {file?.kind === "pdf" && <><p className="text-xs text-fg-secondary">Preview · up to three pages</p>
          {file.pages.map((src, i) => <img key={i} className="mt-3 w-full" alt={`Page ${i + 1}`} src={src} />)}</>}
        {file?.kind === "hidden" && <><p className="mb-3 text-warning">This file may contain passwords or keys.</p>
          <Button size="sm" onClick={() => { setFile(undefined); show(true); }}>Show contents</Button></>}
        {file?.kind === "large" && "Too big to preview. Text up to 512 KB and media up to 8 MB."}
        {file?.kind === "binary" && "Binary file or unsupported text encoding."}
        {file?.kind === "unsupported" && "PDF preview unavailable for this document on this computer."}
        {!file && !error && "Reading file…"}
      </div>
    </>}
    {(error || note) && <p role="status" className={bar + (error ? " text-warning" : " text-fg-secondary")}>{error || note}
      {editing && error && <Button size="sm" variant="quiet" onClick={() => { edits.delete(thread.id); back(); }}>Discard and return to files</Button>}</p>}
  </>;
}
