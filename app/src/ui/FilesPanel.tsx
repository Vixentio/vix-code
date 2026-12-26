// A lane's Files: a tree of its copy or of the project folder, and the files opened from it as tabs, each one text to
// type in at once (CodeEditor.tsx). ⌘S saves through the version check (`filePanel`), so an edit never overwrites what an
// agent or another program wrote meanwhile without being asked.

import { Button, FIELD, ICON_TRIGGER, Menu, MenuItem, Segmented } from "@vixentio/ui";
import { Tooltip } from "@vixentio/ui/affect/tooltip-clean";
import { useWindow } from "@vixentio/ui/window";
import { ChevronRight, Ellipsis, FileText, FilePlus2, FolderTree, RefreshCw, Search, X } from "lucide-react";
import { lazy, Suspense, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { attachFile, checkedText, diskText, editorText, edits, fileKey, openFiles, problem, type OpenFile } from "../fileStore.ts";
import { filePanel, isFailure } from "../ipc.ts";
import { kindOf } from "../model/attachments.ts";
import { toDraft, type Preview, type TextFile } from "../model/files.ts";
import { findFiles, folderIndex, foldersOf, treeRows } from "../model/fileTree.ts";
import { numbered } from "../model/lineAuthors.ts";
import { QUEUED_TEXT_LIMIT } from "../model/queue.ts";
import type { Thread } from "../model/thread.ts";
import { laneView } from "../terminal/laneView.ts";
import { CodeBlock } from "./Code.tsx";
import { CodeEditor, forgetEditor, type CodeEditorHandle } from "./CodeEditor.tsx";
import type { Caret } from "./codeEditor.ts";
import { codeLang } from "./codeColour.ts";
import { EmptyState } from "./EmptyState.tsx";
import { FilePath } from "./FilePath.tsx";
import { AuthorMark, useLineAuthors } from "./LineAuthors.tsx";
import { treeNavKey } from "./treeKeys.ts";
import { useStore } from "./useStore.ts";

const Markdown = lazy(() => import("./Markdown.tsx").then(({ Markdown }) => ({ default: Markdown })));

const STRIP = "flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-hairline px-3 py-2 text-xs text-fg-secondary";
/** Narrower than this, the tree and a file take turns. */
const BESIDE = 560;
const ROWS = 400;
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const COPY_WORD = { copy: "Agent’s copy", project: "Project folder" } as const;

export function FilesPanel({ thread, gone }: { thread: Thread; gone: boolean }) {
  const win = useWindow();
  const [, redraw] = useState(0);
  const open = openFiles.get(thread.id) ?? { files: [], shown: null };
  const shown = open.files.find((file) => fileKey(thread.id, file) === open.shown) ?? null;
  const [project, setProject] = useState(shown?.project ?? gone);
  const lane = project ? null : thread.id;
  const [files, setFiles] = useState<string[] | null>(null);
  const [changes, setChanges] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [ignored, setIgnored] = useState(false);
  const [stamp, reread] = useState(0);
  const [tree, setTree] = useState(true);
  const [closing, setClosing] = useState<OpenFile | null>(null);
  const page = useRef<HTMLDivElement>(null);
  const set = useCallback((next: { files: OpenFile[]; shown: string | null }) => { openFiles.set(thread.id, next); redraw((n) => n + 1); }, [thread.id]);
  const show = useCallback((file: OpenFile) => {
    const key = fileKey(thread.id, file);
    const now = openFiles.get(thread.id)?.files ?? [];
    set({ files: now.some((each) => fileKey(thread.id, each) === key) ? now : [...now, file], shown: key });
    if ((page.current?.clientWidth ?? 0) < BESIDE) setTree(false);
  }, [set, thread.id]);
  // Back on a narrow panel: the file that was open, not the list over it.
  useLayoutEffect(() => {
    if (openFiles.get(thread.id)?.shown && (page.current?.clientWidth ?? 0) < BESIDE) setTree(false);
  }, [thread.id]);
  const drop = (file: OpenFile) => {
    const key = fileKey(thread.id, file);
    const at = open.files.findIndex((each) => fileKey(thread.id, each) === key);
    const left = open.files.filter((_, index) => index !== at);
    edits.delete(key);
    forgetEditor(key);
    const next = open.shown === key ? left[Math.min(at, left.length - 1)] : shown;
    set({ files: left, shown: next ? fileKey(thread.id, next) : null });
    setClosing(null);
    if (!left.length) setTree(true);
  };
  const close = (file: OpenFile) => { if (edits.has(fileKey(thread.id, file))) { set({ ...open, shown: fileKey(thread.id, file) }); setClosing(file); } else drop(file); };

  // A file asked for from elsewhere (Edit file in Changes, Git's list).
  const asked = laneView.edit(thread.id);
  useEffect(() => {
    if (!asked) return;
    laneView.clearEdit(thread.id);
    setProject(asked.project || gone);
    show({ path: asked.path, project: asked.project || gone });
  }, [asked, gone, show, thread.id]);

  // Read again as the agent works in its copy, and when the person comes back from another program.
  const steps = thread.items.length;
  const status = thread.task?.status;
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    const later = win.setTimeout(() => reread((n) => n + 1), 700);
    return () => win.clearTimeout(later);
  }, [steps, status, win]);
  useEffect(() => {
    const back = () => reread((n) => n + 1);
    win.addEventListener("focus", back);
    return () => win.removeEventListener("focus", back);
  }, [win]);
  useEffect(() => { setFiles(null); setChanges({}); }, [thread.projectId, lane, ignored]);
  useEffect(() => {
    let live = true;
    void filePanel<string[]>(thread.projectId, lane, { kind: "list", ignored })
      .then((paths) => { if (live) { setFiles(paths); setError(""); } }, (e) => { if (live) setError(problem(e)); });
    void filePanel<Record<string, string>>(thread.projectId, lane, { kind: "changes" })
      .then((found) => { if (live) setChanges(found); }, () => undefined);
    return () => { live = false; };
  }, [thread.projectId, lane, ignored, stamp]);

  const unsaved = (file: OpenFile) => edits.has(fileKey(thread.id, file));
  return (
    <div ref={page} className="flex min-h-0 flex-1 flex-col text-[13px]">
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-hairline px-2">
        <Tooltip><button type="button" className={ICON_TRIGGER} aria-label={tree ? "Hide the file list" : "Show the file list"} aria-expanded={tree} disabled={!open.files.length} onClick={() => setTree(!tree)}><FolderTree size={15} aria-hidden /></button></Tooltip>
        <div role="tablist" aria-label="Open files" className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]">
          {open.files.map((file) => <FileTab key={fileKey(thread.id, file)} file={file} chosen={file === shown} unsaved={unsaved(file)}
            twin={open.files.some((each) => each !== file && nameOf(each.path) === nameOf(file.path))}
            onShow={() => { setProject(file.project); show(file); }} onClose={() => close(file)} />)}
          {!open.files.length && <span className="px-1.5 text-fg-tertiary">Choose a file to open it</span>}
        </div>
      </div>
      {closing && <div role="alert" className={STRIP}>
        <span className="min-w-32 flex-1"><strong className="font-medium text-fg">{nameOf(closing.path)}</strong> has changes that aren’t saved.</span>
        <Button size="sm" variant="danger" onClick={() => drop(closing)}>Close without saving</Button>
        <Button size="sm" variant="plain" onClick={() => setClosing(null)}>Keep editing</Button>
      </div>}
      <div className="flex min-h-0 flex-1">
        {(tree || !shown) && <Tree className={shown ? "w-full shrink-0 border-r border-hairline @min-[560px]:w-56" : "w-full"}
          files={files} changes={changes} error={error} shown={shown?.project === project ? shown.path : null} openPath={(path) => show({ path, project })}
          source={gone ? null : <Segmented label="Files of" value={project ? "project" : "copy"} onChange={(next) => { setProject(next === "project"); setIgnored(false); }}
            options={[{ label: COPY_WORD.copy, value: "copy" }, { label: COPY_WORD.project, value: "project" }]} />}
          ignored={ignored} onIgnored={() => setIgnored(!ignored)} onRefresh={() => reread((n) => n + 1)}
          create={async (path) => { await filePanel(thread.projectId, lane, { kind: "create", path, text: "" }); reread((n) => n + 1); show({ path, project }); }} />}
        {shown && <FileView key={open.shown!} thread={thread} file={shown} stamp={stamp} hidden={tree} saved={() => { setClosing(null); reread((n) => n + 1); }} edited={() => redraw((n) => n + 1)} />}
      </div>
    </div>
  );
}

function FileTab({ file, chosen, unsaved, twin, onShow, onClose }: { file: OpenFile; chosen: boolean; unsaved: boolean; twin: boolean; onShow: () => void; onClose: () => void }) {
  const name = nameOf(file.path);
  const tab = useRef<HTMLDivElement>(null);
  useEffect(() => { if (chosen) tab.current?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [chosen]);
  return (
    <div ref={tab} role="presentation" onAuxClick={(event) => { if (event.button === 1) onClose(); }}
      className={`group/tab flex h-7 max-w-52 shrink-0 items-center rounded-control ${chosen ? "bg-selection text-fg" : "text-fg-secondary hover:bg-hover hover:text-fg"}`}>
      <button type="button" role="tab" aria-selected={chosen} title={`${file.path}, ${file.project ? "project folder" : "agent’s copy"}`} onClick={onShow}
        className="flex h-full min-w-0 items-center gap-1.5 rounded-control pl-2.5">
        <span className={`truncate ${chosen ? "font-medium" : ""}`}>{name}</span>
        {(twin || file.project) && <span className="max-w-24 truncate text-xs text-fg-tertiary">{twin ? file.project ? "project" : foldersOf(file.path).at(-1) ?? "copy" : "project"}</span>}
        {unsaved && <span className="sr-only">, not saved</span>}
      </button>
      <button type="button" aria-label={`Close ${name}`} title={`Close ${name}`} onClick={onClose} className="mx-1 grid size-5 shrink-0 place-items-center rounded-control text-fg-tertiary hover:bg-fill hover:text-fg">
        {unsaved && <span aria-hidden className="size-2 rounded-full bg-fg group-hover/tab:hidden" />}
        <X size={12} aria-hidden className={unsaved ? "hidden group-hover/tab:block" : chosen ? "" : "opacity-0 group-focus-within/tab:opacity-100 group-hover/tab:opacity-100"} />
      </button>
    </div>
  );
}

const MARKS: Record<string, { letter: string; tone: string; word: string }> = {
  new: { letter: "N", tone: "text-success", word: "New" }, edited: { letter: "E", tone: "text-fg-secondary", word: "Edited" },
};
const markOf = (change: string) => MARKS[change === "??" || change.includes("A") ? "new" : "edited"]!;

function Tree({ files, changes, error, shown, openPath, source, ignored, onIgnored, onRefresh, create, className }: {
  files: string[] | null; changes: Record<string, string>; error: string; shown: string | null; openPath: (path: string) => void;
  source: ReactNode; ignored: boolean; onIgnored: () => void; onRefresh: () => void; create: (path: string) => Promise<void>; className: string;
}) {
  const [query, setQuery] = useState("");
  const asked = useDeferredValue(query);
  const [folders, setFolders] = useState<ReadonlySet<string>>(() => new Set(shown ? foldersOf(shown) : []));
  const [onlyChanged, setOnlyChanged] = useState(false);
  const [limit, setLimit] = useState(ROWS);
  const [naming, setNaming] = useState<{ path: string; error: string } | null>(null);
  const [at, setAt] = useState<string | null>(shown);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { if (shown) { setAt(shown); setFolders((before) => new Set([...before, ...foldersOf(shown)])); } }, [shown]);
  const paths = useMemo(() => (onlyChanged ? (files ?? []).filter((path) => Object.hasOwn(changes, path)) : files ?? []), [files, changes, onlyChanged]);
  const index = useMemo(() => folderIndex(paths), [paths]);
  const all = useMemo(() => (onlyChanged ? new Set(index.keys()) : folders), [onlyChanged, index, folders]);
  const rows = useMemo(() => treeRows(index, all, changes), [index, all, changes]);
  const found = useMemo(() => findFiles(paths, asked, 200), [paths, asked]);
  const count = Object.keys(changes).length;
  const drawn = rows.slice(0, limit);
  const toggle = (path: string) => setFolders((before) => { const next = new Set(before); if (!next.delete(path)) next.add(path); return next; });
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const from = (event.target as HTMLElement).dataset.row;
    const act = treeNavKey(event.key, drawn.map(({ depth, open, name }) => ({ level: depth, expanded: open, name })), drawn.findIndex(({ path }) => path === from));
    if (!act) return;
    event.preventDefault();
    if ("focus" in act) { const { path } = drawn[act.focus]!; setAt(path); list.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(path)}"]`)?.focus(); }
    else if ("expand" in act) toggle(drawn[act.expand]!.path);
    else { const row = drawn[act.activate]!; if (row.open === null) openPath(row.path); else toggle(row.path); }
  };
  const add = () => {
    const path = naming!.path.trim().replace(/^\/+/u, "");
    if (!path) return;
    create(path).then(() => setNaming(null), (e) => setNaming({ path, error: problem(e) }));
  };
  const focusable = drawn.some(({ path }) => path === at) ? at : drawn[0]?.path;
  return (
    <aside aria-label="Files" className={`flex min-h-0 flex-col ${className}`}>
      <div className="flex shrink-0 flex-col gap-2 px-2 pt-2 pb-1.5">
        {source}
        <div className="flex items-center gap-1">
          <label className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-control border border-hairline bg-surface-raised px-2 text-fg-tertiary focus-within:border-control">
            <Search size={13} aria-hidden className="shrink-0" /><input className="min-w-0 flex-1 bg-transparent text-fg outline-none placeholder:text-fg-tertiary" type="search" placeholder="Find a file" aria-label="Find a file" spellCheck={false}
              value={query} onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => { if (event.key === "Enter" && found.found[0]) { openPath(found.found[0]); setQuery(""); } if (event.key === "Escape" && query) { event.stopPropagation(); setQuery(""); } }} />
          </label>
          <Menu label="File list options" triggerClassName={ICON_TRIGGER} trigger={<Ellipsis size={15} aria-hidden />} place="below-right" width="w-52">
            <MenuItem onClick={() => setNaming({ path: "", error: "" })}><FilePlus2 size={14} aria-hidden />New file…</MenuItem>
            <MenuItem onClick={onRefresh}><RefreshCw size={14} aria-hidden />Read again</MenuItem>
            <MenuItem onClick={onIgnored}>{ignored ? "Hide ignored files" : "Show ignored files"}</MenuItem>
          </Menu>
        </div>
      </div>
      {naming && <form className="flex shrink-0 flex-col gap-1.5 px-2 pb-2" onSubmit={(event) => { event.preventDefault(); add(); }}>
        <input autoFocus className={`${FIELD} font-mono text-xs`} aria-label="New file’s path" placeholder="src/new-file.ts" spellCheck={false} value={naming.path} aria-invalid={!!naming.error}
          onChange={(event) => setNaming({ path: event.target.value, error: "" })} onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); setNaming(null); } }} />
        {naming.error && <p role="alert" className="text-xs text-danger">{naming.error}</p>}
        <div className="flex gap-1"><Button size="sm" variant="primary" type="submit" disabled={!naming.path.trim()}>Create</Button><Button size="sm" variant="plain" onClick={() => setNaming(null)}>Cancel</Button></div>
      </form>}
      {count > 0 && !asked && <button type="button" aria-pressed={onlyChanged} onClick={() => setOnlyChanged(!onlyChanged)}
        className="mx-2 flex h-7 shrink-0 items-center justify-between rounded-row px-2 text-xs text-fg-secondary hover:bg-hover hover:text-fg aria-pressed:bg-selection aria-pressed:font-medium aria-pressed:text-fg">
        Changed files<span className="font-normal text-fg-tertiary tabular-nums">{count}</span></button>}
      {error && <p role="alert" className="px-4 py-2 text-xs text-warning">{error}</p>}
      <div ref={list} className="min-h-0 flex-1 overflow-auto px-2 pt-0.5 pb-6" {...(asked ? {} : { role: "tree", "aria-label": "Files", onKeyDown: onKey })}>
        {asked ? <>
          {found.found.map((path) => <button key={path} type="button" title={path} onClick={() => { openPath(path); setQuery(""); }} className="flex h-7 w-full items-center rounded-row px-2 text-left hover:bg-hover"><FilePath path={path} className="flex-1" /></button>)}
          {!found.found.length && <p className="px-2 py-2 text-xs text-fg-secondary">No file has that name.</p>}
          {found.more > 0 && <p className="px-2 py-2 text-xs text-fg-tertiary">{found.more} more. Type more of the name.</p>}
        </> : <>
          {drawn.map(({ path, name, depth, open, change }) => {
            const mark = open === null && change ? markOf(change) : null;
            return (
              <button key={path} type="button" role="treeitem" data-row={path} aria-level={depth + 1} aria-expanded={open ?? undefined} aria-selected={path === shown} tabIndex={path === focusable ? 0 : -1} title={path}
                onFocus={() => setAt(path)} onClick={() => (open === null ? openPath(path) : toggle(path))}
                className={`relative flex h-[26px] w-full items-center gap-1.5 rounded-row pr-2 text-left outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--vx-focus)] ${INDENT[Math.min(depth, INDENT.length - 1)]} ${path === shown ? "bg-selection font-medium text-fg" : "hover:bg-hover"}`}>
                {open === null ? <span className="w-3.5 shrink-0" /> : <ChevronRight size={14} aria-hidden className={`shrink-0 text-fg-tertiary ${open ? "rotate-90" : ""}`} />}
                <span className={`min-w-0 flex-1 truncate ${open === null && path !== shown ? "text-fg-secondary" : "text-fg"}`}>{name}</span>
                {mark && <span className={`shrink-0 text-[11px] font-medium ${mark.tone}`} title={mark.word}>{mark.letter}</span>}
                {open !== null && change && <span title="Has changed files" className="size-1.5 shrink-0 rounded-full bg-fg-tertiary" />}
              </button>
            );
          })}
          {rows.length > limit && <Button size="sm" variant="plain" onClick={() => setLimit(limit + ROWS)}>Show more</Button>}
          {!rows.length && !error && <p className="px-2 py-2 text-xs text-fg-secondary">{!files ? "Reading files…" : onlyChanged ? "No changed files." : "No files here."}</p>}
        </>}
      </div>
    </aside>
  );
}
const INDENT = ["pl-1", "pl-4", "pl-7", "pl-10", "pl-13", "pl-16", "pl-19", "pl-22"];

/** One file: its text to type in, or what it is when it isn't text. */
function FileView({ thread, file: at, stamp, hidden, saved, edited }: { thread: Thread; file: OpenFile; stamp: number; hidden: boolean; saved: () => void; edited: () => void }) {
  const [, store] = useStore();
  const win = useWindow();
  const { path, project } = at;
  const id = fileKey(thread.id, at);
  const lane = project ? null : thread.id;
  const kept = edits.get(id);
  const [file, setFile] = useState<Preview | undefined>(kept?.original);
  const [draft, write] = useState(kept?.draft ?? "");
  const [reveal, setReveal] = useState(false);
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, say] = useState("");
  const [error, fail] = useState("");
  const [stale, setStale] = useState(false);
  const [caret, setCaret] = useState<Caret | null>(null);
  const editor = useRef<CodeEditorHandle | null>(null);
  const text = file?.kind === "text" ? file : null;
  const original = useMemo(() => (text ? editorText(text.text) : ""), [text]);
  const dirty = !!text && draft !== original;
  const markdown = /\.(md|markdown|mdx)$/iu.test(path);
  const lang = codeLang(path);
  const lines = useMemo(() => (text ? numbered(text.text) : null), [text]);
  const authorship = useLineAuthors(project || dirty ? undefined : thread, path, {}, lines, thread.task?.status);
  const { authors } = authorship;
  const lead = useMemo(() => authors && ((line: number) => <AuthorMark authors={authors} line={line} />), [authors]);
  const read = useCallback(() => filePanel<Preview>(thread.projectId, lane, { kind: "read", path, reveal }), [thread.projectId, lane, path, reveal]);
  const take = useCallback((next: Preview) => {
    setFile((before) => (before?.kind === "text" && next.kind === "text" && before.version === next.version ? before : next));
    if (next.kind === "text") write(editorText(next.text));
  }, []);
  // On opening, and again whenever the page reads its files again: an unsaved edit stays, and says so once the file moved on.
  useEffect(() => {
    let live = true;
    read().then((next) => {
      if (!live) return;
      const mine = edits.get(id);
      if (!mine) { take(next); setStale(false); } else if (next.kind === "text" && next.version !== mine.original.version) setStale(true);
      fail("");
    }, (e) => { if (live && !edits.has(id)) fail(problem(e)); });
    return () => { live = false; };
  }, [read, take, id, stamp]);
  useEffect(() => {
    if (!note) return;
    const gone = setTimeout(() => say(""), 4_000);
    return () => clearTimeout(gone);
  }, [note]);
  const run = async (action: () => Promise<void>) => {
    setBusy(true); fail(""); say("");
    try { await action(); } catch (e) { if (isFailure(e) && e.reason === "changedSince") setStale(true); else fail(problem(e)); } finally { setBusy(false); }
  };
  const change = (value: string) => {
    if (!text) return;
    const had = edits.has(id);
    if (value === original) edits.delete(id); else edits.set(id, { original: text, draft: value });
    write(value);
    if (had !== edits.has(id)) edited();
  };
  const keep = async (version: string) => {
    const next = await filePanel<TextFile>(thread.projectId, lane, { kind: "save", path, version, text: diskText(text!.text, draft) });
    edits.delete(id);
    setStale(false);
    take(next);
    say("Saved");
    saved();
  };
  const save = () => { if (dirty && !busy) void run(() => keep(text.version)); };
  const saveOver = () => void run(async () => {
    const now = await filePanel<Preview>(thread.projectId, lane, { kind: "read", path, reveal: true });
    if (now.kind !== "text") throw Error("This file isn’t text any more.");
    await keep(now.version);
  });
  const reload = () => { edits.delete(id); setStale(false); edited(); void run(async () => take(await read())); };
  const add = () => run(async () => {
    if (!file) return;
    const selected = caret?.selected?.text;
    if (selected && text) {
      await checkedText(`${path}\n${reveal ? text.text : selected}`);
      const current = store.get();
      const request = Object.values(current.requests).find((each) => each.lanes.some((one) => one.threadId === thread.id));
      if (!request) throw Error("This agent has no message box.");
      store.editDraft(request.id, thread.id, toDraft(current.drafts[request.id]?.[thread.id] ?? "", path, selected, QUEUED_TEXT_LIMIT));
      say("Added to your message");
    } else if (file.kind === "text" || file.kind === "image" || file.kind === "pdf") {
      const name = nameOf(path);
      if (reveal && file.kind !== "text") throw Error("This private file cannot be scanned as text.");
      if (file.kind === "text") await checkedText(`${path}\n${file.text}`);
      const bytes = file.kind === "text" ? file.text : Uint8Array.from(atob(file.kind === "pdf" ? file.data : file.src.split(",")[1]!), (c) => c.charCodeAt(0));
      attachFile(thread.id, new File([bytes], file.kind === "text" && kindOf(name) !== "file" ? `${name}.txt` : name));
      say("Attached to your message");
    }
  });
  const attachable = file?.kind === "text" || file?.kind === "image" || file?.kind === "pdf";
  const showing = authorship.on && lead && !dirty ? "authors" : markdown && preview ? "preview" : "editor";
  const chosen = caret?.selected;
  return (
    <div className={`min-h-0 min-w-0 flex-1 flex-col ${hidden ? "hidden @min-[560px]:flex" : "flex"}`}>
      {stale && <div role="alert" className={STRIP}>
        <span className="min-w-40 flex-1"><strong className="font-medium text-fg">This file changed on disk</strong> while you edited it.</span>
        <Button size="sm" disabled={busy} onClick={reload}>Use the new version</Button>
        <Button size="sm" variant="danger" disabled={busy} onClick={saveOver}>Save mine over it</Button>
      </div>}
      {error && <p role="alert" className={`${STRIP} text-warning!`}>{error}</p>}
      {text ? showing === "editor" ? (
        <CodeEditor id={id} value={draft} label={path} lang={lang} locked={busy} wrap={markdown} className="flex-1" handle={editor} onChange={change} onSave={save} onCaret={setCaret} />
      ) : (
        <div className="selectable min-h-0 flex-1 overflow-auto p-4">
          {showing === "preview" ? <Suspense fallback={null}><Markdown text={draft} /></Suspense>
            : <CodeBlock value={text.text} lang={lang} title={nameOf(path)} label={path} highlight numbers wrap lead={lead} />}
        </div>
      ) : (
        <div className="selectable min-h-0 flex-1 overflow-auto p-4">
          {file?.kind === "image" && <img src={file.src} alt={path} className="mx-auto max-w-full" />}
          {file?.kind === "pdf" && <><p className="text-xs text-fg-secondary">The first three pages at most</p>
            {file.pages.map((src, n) => <img key={n} className="mt-3 w-full" alt={`Page ${n + 1}`} src={src} />)}</>}
          {file?.kind === "hidden" && <EmptyState icon={FileText} title="This file may hold passwords or keys" action={<Button size="sm" onClick={() => { setFile(undefined); setReveal(true); }}>Show contents</Button>} />}
          {file?.kind === "large" && <EmptyState icon={FileText} title="Too big to open here">Text up to 512 KB, and pictures and PDFs up to 8 MB.</EmptyState>}
          {file?.kind === "binary" && <EmptyState icon={FileText} title="Not a text file">Vix Code can’t show what’s in it.</EmptyState>}
          {file?.kind === "unsupported" && <EmptyState icon={FileText} title="This PDF can’t be shown on this computer" />}
          {!file && !error && <p className="text-xs text-fg-tertiary">Reading the file…</p>}
        </div>
      )}
      <footer className="flex h-8 shrink-0 items-center gap-2 border-t border-hairline pr-1.5 pl-3 text-xs text-fg-tertiary">
        <span role="status" className="min-w-0 truncate">{busy ? "Saving…" : note || (dirty ? "Not saved" : project ? COPY_WORD.project : COPY_WORD.copy)}</span>
        {dirty && <Button size="sm" variant="primary" title="Save (⌘S)" disabled={busy} onClick={save}>Save</Button>}
        <span className="ml-auto" />
        {chosen && <Button size="sm" variant="plain" disabled={busy} onMouseDown={(event) => event.preventDefault()} onClick={() => void add()}>Add {chosen.from === chosen.to ? `line ${chosen.from}` : `lines ${chosen.from} to ${chosen.to}`} to message</Button>}
        {text && showing === "editor" && caret && !chosen && <span className="shrink-0 tabular-nums">Line {caret.line}, column {caret.column}</span>}
        {markdown && text && <Button size="sm" variant="plain" aria-pressed={preview} onClick={() => setPreview(!preview)}>{preview ? "Edit" : "Preview"}</Button>}
        <Menu label="File actions" triggerClassName={ICON_TRIGGER} trigger={<Ellipsis size={15} aria-hidden />} place="above-right" width="w-56">
          {attachable && <MenuItem onClick={() => void add()}>Attach file to message</MenuItem>}
          {text && showing === "editor" && <MenuItem onClick={() => editor.current?.find()}>Find in file<kbd className="ml-auto text-fg-tertiary">⌘F</kbd></MenuItem>}
          {text && authorship.offered && <MenuItem onClick={authorship.toggle}>{authorship.on ? "Hide who wrote each line" : "Who wrote each line"}</MenuItem>}
          {dirty && <MenuItem onClick={reload}>Discard my changes</MenuItem>}
          <MenuItem onClick={() => { void win.navigator.clipboard?.writeText(path); say("Path copied"); }}>Copy path</MenuItem>
        </Menu>
      </footer>
    </div>
  );
}
