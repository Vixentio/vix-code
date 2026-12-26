import { Tooltip } from "@vixentio/ui/affect/tooltip-clean";
import { Checkbox } from "@vixentio/ui/affect/checkbox-clean";
import { Button, FIELD, ICON_TRIGGER, Select, StateGlyph } from "@vixentio/ui";
import { ArrowDown, ArrowUp, ChevronDown, FileSymlink, GitBranch, GitBranchPlus, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { gitPanel, isFailure, threads } from "../ipc.ts";
import { problem } from "../fileStore.ts";
import { rememberOffer, showOffer, suggest } from "../gitStore.ts";
import { parseUnifiedDiff } from "../model/diff.ts";
import { laneFeature, syncsBaseHere } from "../model/engineFeatures.ts";
import { commitFixProblem } from "../model/commitFix.ts";
import type { GitAction, GitStatus } from "../model/files.ts";
import { isBranchName } from "../model/publishBase.ts";
import type { Thread } from "../model/thread.ts";
import { laneView } from "../terminal/laneView.ts";
import { LaneBase } from "./BaseSync.tsx";
import { CodeBlock, DiffBlock } from "./Code.tsx";
import { codeLang } from "./codeColour.ts";
import { COMPOSER_BOX } from "./Composer.tsx";
import { FilePath } from "./FilePath.tsx";
import { Markdown } from "./Markdown.tsx";
import { usePullPage } from "./usePullPage.ts";
import { useStore } from "./useStore.ts";

/** A line under the branch: what's happening, a name to type, a question to answer. */
const strip = "flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-hairline px-4 py-2 text-xs text-fg-secondary";
const TITLE = "text-xs font-medium text-fg-secondary";

/** What git calls a change, as a letter a list can be scanned by, and in words. */
function changeMark(code: string, own: boolean): { letter: string; word: string; tone: string } {
  if (own) return { letter: "Private", word: "May hold passwords or keys", tone: "text-warning" };
  if (code === "??" || code.includes("A")) return { letter: "New", word: "New file", tone: "text-success" };
  if (code.includes("D")) return { letter: "Deleted", word: "Deleted file", tone: "text-danger" };
  if (code.includes("R")) return { letter: "Moved", word: "Renamed or moved file", tone: "text-fg-tertiary" };
  if (code.includes("U")) return { letter: "Conflict", word: "Both sides changed it", tone: "text-danger" };
  return { letter: "Edited", word: "Edited file", tone: "text-fg-tertiary" };
}

export function ArchiveOffer({ request, number }: { request: string; number: number }) {
  const [state, store] = useStore();
  const [visible, setVisible] = useState(() => showOffer(request, number));
  if (!visible || state.requests[request]?.archived || state.workspaces.settings?.archiveOnMerge) return null;
  const done = () => { rememberOffer(request, number); setVisible(false); };
  return <div className="mt-2 flex flex-wrap items-center gap-1">
    <Button size="sm" onClick={() => { done(); store.workspaces.ask(request); }}>Archive the request…</Button>
    <Button size="sm" variant="quiet" onClick={done}>Dismiss</Button>
  </div>;
}

export function GitPanel({ thread, gone, active }: { thread: Thread; gone: boolean; active: boolean }) {
  const [state, store] = useStore();
  const project = thread.projectId;
  const request = Object.values(state.requests).find(r => r.lanes.some(lane => lane.threadId === thread.id));
  const publication = request?.publication;
  const { page } = usePullPage(publication?.pullRequest?.url);
  const [base, setBase] = useState("");
  const [status, set] = useState<GitStatus>();
  const [busy, wait] = useState("");
  const [error, fail] = useState("");
  const [output, hear] = useState<string[]>([]);
  // The files of the commit that failed, for the agent that may fix it.
  const [tried, keep] = useState<string[]>([]);
  const [note, say] = useState("");
  const [name, rename] = useState<string | null>(null);
  const [paths, choose] = useState<string[]>([]);
  const [message, write] = useState("");
  const [suggestion, offer] = useState("");
  const [shown, display] = useState<{ path: string; diff: string }>();
  const [limit, more] = useState(100);
  const [confirm, ask] = useState<"push" | "sync" | null>(null);
  const branch = status?.branch ?? "";
  const locked = !!busy || publication?.status === "publishing";
  const start = request?.startPoint;
  const current = page?.base ?? publication?.base ?? (!start ? thread.branch : undefined) ?? base;
  useEffect(() => {
    let live = true;
    const from = start?.kind === "branch" ? start.reference.replace(/^refs\/(heads|remotes\/origin)\//, "") : null;
    if (from) setBase(from);
    else if (!gone) void threads.baseBranch(thread.id).then(b => { if (live) setBase(b); }, () => {});
    return () => { live = false; };
  }, [thread.id, start, gone]);
  const read = () => gitPanel<GitStatus>(project, null, { kind: "status" });
  useEffect(() => {
    let live = true;
    void read().then(value => { if (live) set(value); }, e => { if (live) fail(problem(e)); });
    return () => { live = false; };
  }, [project]);
  const run = async (label: string, action: () => Promise<void>) => {
    wait(label); fail(""); hear([]); say(""); ask(null);
    try { await action(); } catch (e) { fail(problem(e)); hear(isFailure(e) ? e.lines ?? [] : []); } finally { wait(""); }
  };
  const reload = async () => {
    const fresh = await read();
    display(undefined); offer(""); choose([]); set(fresh);
  };
  const pushable = !!status?.remote && branch !== "(detached)" && isBranchName(branch) && !status.unborn;
  // The files are read even when origin can't be reached; then the panel says that the counts are older.
  const refresh = () => run("Checking origin…", async () => {
    let unreached: unknown;
    if (pushable) await gitPanel(project, branch, { kind: "fetch" }).catch((e: unknown) => { unreached = e; });
    await reload();
    if (unreached) throw unreached;
  });
  const change = (action: GitAction, success: string) => run("Working…", async () => {
    if (action.kind === "commit") keep(action.paths);
    await gitPanel(project, branch, action);
    if (action.kind === "commit") write("");
    rename(null);
    // What was shown is over: it goes when it can't be read again.
    try { await reload(); } catch (e) { set(undefined); throw e; }
    say(success);
  });
  const diff = (path: string, reveal = false) => gitPanel<string>(project, branch, { kind: "diff", path, reveal });
  const canSuggest = !gone && laneFeature(state.engine, "sideChat") && (thread.agent ?? "claudeCode") === "claudeCode";
  const requestMessage = () => run("Asking Claude Code…", async () => {
    const parts: string[] = [];
    for (const path of paths) {
      const patch = await diff(path);
      if (!patch || patch.includes("Binary files ")) throw Error("Choose text changes for a suggestion.");
      parts.push(patch);
      if (parts.join("\n").length > 4000) throw Error("Choose a smaller diff for a suggestion.");
    }
    offer(await suggest(thread.id, parts));
  });
  const canFix = tried.length > 0 && laneFeature(state.engine, "restorePatch") && state.projects.some((each) => each.id === project);
  const fixProblem = commitFixProblem(tried, status?.protected ?? []);
  const entries = Object.entries(status?.changes ?? {});
  // Every file at once leaves the private ones out: each of those is included only by its own box.
  const plain = entries.flatMap(([path]) => status?.protected.includes(path) ? [] : [path]);
  const included = plain.filter(path => paths.includes(path)).length;
  const canCreate = !locked && !!status && name !== null && isBranchName(name) && !name.startsWith("+") && !status.branches.includes(name);
  const hunks = useMemo(() => shown?.diff ? parseUnifiedDiff(shown.diff) : [], [shown?.diff]);
  const said = publication?.status === "publishing" ? "Waiting for Publish…" : busy || (output.length ? "" : error) || note || (status ? "" : "Reading Git status…");
  const ready = !locked && paths.length > 0 && paths.length <= 200 && !!message.trim();
  const commit = () => change({ kind: "commit", paths, message }, `Committed ${paths.length === 1 ? "one file" : `${paths.length} files`}.`);
  const place = !status ? "" : status.upstream ?? (status.remote ? "Not on origin yet" : "No remote yet");
  return <div className="flex min-h-0 flex-1 flex-col text-[13px]">
    <header className="flex shrink-0 items-center gap-1 border-b border-hairline py-2.5 pr-2.5 pl-2">
      <div className="min-w-0 flex-1">
        {status ? <Select label="Switch branch" title="Switch branch" disabled={locked} value={branch} width="w-72" find={status.branches.length > 8 ? "Find a branch" : undefined}
          className="max-w-full" triggerClassName="flex h-7 max-w-full min-w-0 items-center gap-2 rounded-control px-2 hover:bg-hover aria-expanded:bg-hover disabled:opacity-50"
          trigger={<><GitBranch size={15} aria-hidden className="shrink-0 text-fg-secondary" /><span className="min-w-0 truncate text-[14px] font-semibold text-fg">{branch}</span><ChevronDown size={13} aria-hidden className="shrink-0 text-fg-tertiary" /></>}
          options={[...new Set([branch, ...status.branches])].map(value => ({ value, label: value }))}
          onChange={value => { if (branch !== value) void change({ kind: "switch", name: value, create: false }, "Switched branches."); }} />
          : <div className="flex h-7 items-center gap-2 px-2 text-fg-tertiary"><GitBranch size={15} aria-hidden />Branch</div>}
        <p className="truncate px-2 text-xs text-fg-tertiary" title={`${thread.projectName}, your project folder${place && `. ${place}`}`}>{thread.projectName}, your project folder{place && <> · {place}</>}</p>
      </div>
      {pushable && <>
        <Tooltip content={status.behind ? `Pull ${status.behind} from origin` : "Pull from origin"}><button type="button" className={SYNC} aria-label={status.behind ? `Pull ${status.behind} from origin` : "Pull from origin"} disabled={locked}
          onClick={() => change({ kind: "pull" }, "Pulled from origin.")}><ArrowDown size={14} aria-hidden />{status.behind || null}</button></Tooltip>
        <Tooltip content={status.ahead ? `Push ${status.ahead} to origin` : "Push to origin"}><button type="button" className={SYNC} aria-label={status.ahead ? `Push ${status.ahead} to origin` : "Push to origin"} disabled={locked} aria-expanded={confirm === "push"}
          onClick={() => ask(confirm === "push" ? null : "push")}><ArrowUp size={14} aria-hidden />{status.ahead || null}</button></Tooltip>
      </>}
      {status && <Tooltip><button type="button" className={ICON_TRIGGER} aria-label="New branch" aria-expanded={name !== null} disabled={locked} onClick={() => rename(name === null ? "" : null)}><GitBranchPlus size={15} aria-hidden /></button></Tooltip>}
      <Tooltip><button type="button" className={ICON_TRIGGER} disabled={locked} aria-label="Refresh Git status" onClick={() => void refresh()}><RefreshCw size={14} aria-hidden /></button></Tooltip>
    </header>
    {status && name !== null && <form className={strip} onSubmit={e => { e.preventDefault(); if (canCreate) void change({ kind: "switch", name, create: true }, "Created and switched branches."); }}>
      <input autoFocus className={`${FIELD} min-w-32 flex-1 font-mono text-xs`} placeholder="New branch name" aria-label="New branch name" value={name} onChange={e => rename(e.target.value)}
        onKeyDown={e => { if (e.key === "Escape") { e.stopPropagation(); rename(null); } }} />
      <Button size="sm" variant="primary" type="submit" disabled={!canCreate}>Create</Button>
      <Button size="sm" variant="plain" onClick={() => rename(null)}>Cancel</Button>
    </form>}
    {confirm === "push" && <div className={strip}>
      <p className="min-w-40 flex-1 wrap-anywhere">Push {status?.ahead ? <strong className="font-medium text-fg">{status.ahead === 1 ? "one commit" : `${status.ahead} commits`}</strong> : "your commits"} to <code className="font-mono text-fg">origin/{branch}</code>?</p>
      <Button size="sm" variant="primary" disabled={locked} onClick={() => change({ kind: "push" }, "Pushed to origin.")}>Push commits</Button>
      <Button size="sm" variant="plain" onClick={() => ask(null)}>Cancel</Button>
    </div>}
    <p role="status" className={said ? `${strip} ${error ? "text-warning!" : ""}` : "sr-only"}>{said}</p>
    <div className="min-h-0 flex-1 overflow-auto pb-4">
      {status && <section aria-label="Changes" className="pt-2">
        {entries.length ? <div className="flex h-8 items-center gap-2.5 px-4">
          {plain.length > 1 && <Checkbox aria-label={plain.length < entries.length ? "Include every file that isn’t private" : "Include every file"} disabled={locked}
            checked={included === plain.length} indeterminate={included > 0 && included < plain.length}
            onChange={() => { offer(""); choose(included === plain.length ? paths.filter(path => !plain.includes(path)) : [...new Set([...paths, ...plain])]); }} />}
          <h3 className={TITLE}>Changes <span className="ml-0.5 font-normal text-fg-tertiary tabular-nums">{entries.length}</span></h3>
        </div> : <div className="flex flex-col items-center gap-1 px-6 py-14 text-center">
          <StateGlyph kind="done" /><p className="mt-1.5 font-medium text-fg">Nothing to commit</p>
          <p className="text-xs text-fg-secondary">Your project folder matches its last commit.</p>
        </div>}
        <ul>{entries.slice(0, limit).map(([path, code]) => {
          const open = path === shown?.path;
          const mark = changeMark(code, status.protected.includes(path));
          return <li key={path}>
            <div className={`group/file mx-2 flex h-8 items-center gap-2.5 rounded-row pr-1 pl-2 hover:bg-hover ${open ? "bg-hover" : ""}`}>
              <Checkbox aria-label={`Include ${path}`} disabled={locked}
                checked={paths.includes(path)} onChange={() => { offer(""); choose(paths.includes(path) ? paths.filter(p => p !== path) : [...paths, path]); }} />
              <button type="button" className="flex h-full min-w-0 flex-1 items-center gap-2 text-left" title={path} aria-expanded={open} disabled={locked}
                onClick={() => open ? display(undefined) : run("Reading diff…", async () => display({ path, diff: await diff(path, true) }))}>
                <FilePath path={path} className="flex-1" />
              </button>
              {!code.includes("D") && <Tooltip><button type="button" aria-label={`Open ${path} in Files`} onClick={() => laneView.editFile(thread.id, path, true)}
                className={`${ICON_TRIGGER} size-6! opacity-0 group-focus-within/file:opacity-100 group-hover/file:opacity-100`}><FileSymlink size={13} aria-hidden /></button></Tooltip>}
              <span className={`shrink-0 pr-1 text-xs ${mark.tone}`} title={mark.word}>{mark.letter}</span>
            </div>
            {open && (hunks.length
              ? <DiffBlock hunks={hunks} lang={codeLang(path)} label={path} wrap className="mx-4 my-1.5" bodyClassName="selectable max-h-96" />
              : <div className="selectable mx-4 my-1.5 max-h-96 overflow-auto text-xs text-fg-secondary">{shown.diff
                ? <CodeBlock value={shown.diff} lang="diff" highlight wrap /> : "No net change from the last commit."}</div>)}
          </li>;
        })}</ul>
        {entries.length > limit && <Button size="sm" variant="plain" className="mx-3 mt-1" onClick={() => more(limit + 100)}>Show more</Button>}
      </section>}
      {status && !gone && <section aria-label="Agent’s copy" className="mx-4 mt-4 space-y-2 border-t border-hairline pt-4 text-xs text-fg-secondary">
        <h3 className={TITLE}>The agent’s copy</h3>
        {request && page?.state === "merged" ? <>
          <p>Pull request #{page.number} merged.</p><ArchiveOffer request={request.id} number={page.number} />
        </> : !status.remote ? <p>No remote yet</p> : syncsBaseHere(state.engine) ? request && <LaneBase request={request} base={base} publishing={locked} /> : current ? <>
          <p className="truncate font-mono">origin/{current}</p>
          {active && <p>Wait for the agent to finish before updating its copy.</p>}
          {confirm === "sync" ? <>
            <p>Fast-forward this copy from origin. Overlapping edits or diverged history can block the update.</p>
            <Button size="sm" disabled={locked || active} onClick={() => change({ kind: "sync", lane: thread.id, base: current }, "Updated the agent’s copy.")}>Update copy</Button>
            <Button size="sm" variant="quiet" onClick={() => ask(null)}>Cancel</Button>
          </> : <Button size="sm" variant="quiet" disabled={locked || active} onClick={() => ask("sync")}>Bring in the latest base</Button>}
        </> : <p>Base branch unavailable.</p>}
      </section>}
    </div>
    {!!entries.length && <footer className="shrink-0 px-3 pb-3">
      {output.length > 0 && <div role="alert" className="mb-2 space-y-2 rounded-card border border-hairline p-3 text-xs">
        <p className="text-warning">{error}</p>
        <div className="selectable max-h-48 overflow-auto"><CodeBlock value={output.join("\n")} lang={null} highlight={false} wrap /></div>
        {canFix && (fixProblem ? <p>{fixProblem}</p> : <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-fg-secondary">
          <Button size="sm" disabled={locked} title="Opens New request with these words and your changes. The agent starts when you send it."
            onClick={() => store.fixCommit(project, tried, output)}>Ask an agent to fix it</Button>
          <span className="min-w-0 flex-1 basis-40">It works in its own copy. Your files stay as they are.</span>
        </div>)}
      </div>}
      {suggestion && <div className="mb-2 flex items-center gap-2 rounded-card border border-hairline py-1.5 pr-1.5 pl-3 text-xs">
        <Markdown className="min-w-0 flex-1" text={suggestion} /><Button size="sm" onClick={() => { write(suggestion); offer(""); }}>Use suggestion</Button>
      </div>}
      <div className={COMPOSER_BOX}>
        <textarea className="selectable block min-h-15 w-full resize-none bg-transparent px-3 pt-2.5 pb-1 leading-5 text-fg outline-none placeholder:text-fg-tertiary" rows={2}
          aria-label="Commit message" placeholder={paths.length ? "What changed?" : "Choose files above, then say what changed"} disabled={locked}
          value={message} onChange={e => write(e.target.value)}
          onKeyDown={e => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && ready) { e.preventDefault(); void commit(); } }} />
        <div className="flex items-center gap-2 px-2 pb-2">
          {canSuggest && <Button size="md" variant="plain" disabled={locked || !paths.length || paths.some(p => status!.protected.includes(p))}
            onClick={requestMessage} title="Ask Claude Code in a read-only side chat using the selected diff">Suggest a message</Button>}
          {paths.length > 200 && <span className="text-xs text-warning">Choose up to 200 files.</span>}
          <Button size="md" variant="primary" className="ml-auto" title="Commits the checked files as they are now (⌘Return). Other staged files stay staged." disabled={!ready} onClick={commit}>
            {paths.length ? `Commit ${paths.length} ${paths.length === 1 ? "file" : "files"}` : "Commit"}</Button>
        </div>
      </div>
    </footer>}
  </div>;
}

const SYNC = "flex h-7 min-w-7 items-center justify-center gap-0.5 rounded-control px-1.5 text-xs text-fg-secondary tabular-nums hover:bg-hover hover:text-fg aria-expanded:bg-hover disabled:pointer-events-none disabled:opacity-40";
