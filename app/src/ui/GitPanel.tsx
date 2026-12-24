import { Tooltip } from "@vixentio/ui/affect/tooltip-clean";
import { Checkbox } from "@vixentio/ui/affect/checkbox-clean";
import { Button, ICON_TRIGGER, Select } from "@vixentio/ui";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, GitBranch, Plus, RefreshCw } from "lucide-react";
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
import { LaneBase } from "./BaseSync.tsx";
import { CodeBlock, DiffBlock } from "./Code.tsx";
import { codeLang } from "./codeColour.ts";
import { FilePath } from "./FilePath.tsx";
import { Markdown } from "./Markdown.tsx";
import { usePullPage } from "./usePullPage.ts";
import { useStore } from "./useStore.ts";

const section = "space-y-2 border-b border-hairline px-3 py-3";
const input = "selectable w-full rounded-control border border-hairline bg-surface-raised px-2 py-1.5 text-[13px]";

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
  const hunks = useMemo(() => shown?.diff ? parseUnifiedDiff(shown.diff) : [], [shown?.diff]);
  return <div className="min-h-0 flex-1 overflow-auto text-xs text-fg-secondary">
    <div className={section}>
      <div className="flex items-center gap-2">
        <h3 className="font-medium text-fg">Project folder</h3>
        <span className="min-w-0 flex-1 truncate">{thread.projectName}</span>
        <Tooltip><button className={ICON_TRIGGER} disabled={locked} aria-label="Refresh Git status" onClick={() => void refresh()}><RefreshCw size={14} /></button></Tooltip>
      </div>
      {status && <>
        <div className="flex items-center gap-2">
          <GitBranch size={14} />
          <Select label="Switch branch" size="sm" mono disabled={locked} className="min-w-0 flex-1" value={branch}
            options={[...new Set([branch, ...status.branches])].map(value => ({ value, label: value }))}
            onChange={value => { if (branch !== value) void change({ kind: "switch", name: value, create: false }, "Switched branches."); }} />
          <Button size="sm" variant="quiet" disabled={locked} onClick={() => rename(name === null ? "" : null)}><Plus size={13} />Branch</Button>
        </div>
        {name !== null && <div className="flex items-center gap-2">
          <input className={input + " min-w-0 font-mono"} placeholder="New branch name" aria-label="New branch name" value={name} onChange={e => rename(e.target.value)} />
          <Button size="sm" disabled={locked || !isBranchName(name) || name.startsWith("+") || status.branches.includes(name)}
            onClick={() => change({ kind: "switch", name, create: true }, "Created and switched branches.")}>Create</Button>
        </div>}
        <p className="wrap-anywhere">{status.upstream ? <><code>{status.upstream}</code> · {status.ahead} ahead · {status.behind} behind</> : status.remote ? "Not on origin yet" : "No remote yet"}</p>
        {pushable && <div className="flex flex-wrap items-center gap-1">
          <Button size="sm" variant="quiet" title="Pull from origin by fast-forward" disabled={locked} onClick={() => change({ kind: "pull" }, "Pulled from origin.")}><ArrowDown size={13} />Pull</Button>
          <Button size="sm" variant="quiet" disabled={locked} onClick={() => ask("push")}><ArrowUp size={13} />Push</Button>
          <code className="min-w-0 flex-1 truncate text-fg-tertiary">origin/{branch}</code>
        </div>}
        {confirm === "push" && <div className="space-y-2">
          <p className="break-all">Push local commits to <code>origin/{branch}</code>?</p>
          <div className="flex flex-wrap gap-1">
            <Button size="sm" disabled={locked} onClick={() => change({ kind: "push" }, "Pushed to origin.")}>Push commits</Button>
            <Button size="sm" variant="quiet" onClick={() => ask(null)}>Cancel</Button>
          </div>
        </div>}
      </>}
      {(locked || (error && !output.length) || note || !status) && <p role="status" className={error ? "text-warning" : ""}>
        {publication?.status === "publishing" ? "Waiting for Publish…" : busy || error || note || "Reading Git status…"}
      </p>}
    </div>
    {status && <>
      <div className={section}>
        <div className="flex items-center gap-2">
          {plain.length > 1 && <Checkbox aria-label={plain.length < entries.length ? "Include every file that isn’t private" : "Include every file"} disabled={locked}
            checked={included === plain.length} indeterminate={included > 0 && included < plain.length}
            onChange={() => { offer(""); choose(included === plain.length ? paths.filter(path => !plain.includes(path)) : [...new Set([...paths, ...plain])]); }} />}
          <h3 className="font-medium text-fg">{entries.length ? `Changes · ${entries.length}` : "No changes"}</h3>
        </div>
        {entries.slice(0, limit).map(([path, code]) => {
          const open = path === shown?.path;
          const Icon = open ? ChevronDown : ChevronRight;
          return <div key={path}>
            <div className="flex items-center gap-2 rounded-row hover:bg-hover">
              <Checkbox aria-label={`Include ${path}`} disabled={locked}
                checked={paths.includes(path)} onChange={() => { offer(""); choose(paths.includes(path) ? paths.filter(p => p !== path) : [...paths, path]); }} />
              <button className="flex h-6 min-w-0 flex-1 items-center gap-1 text-left" title={path} disabled={locked}
                onClick={() => open ? display(undefined) : run("Reading diff…", async () => display({ path, diff: await diff(path, true) }))}>
                <Icon size={13} className="shrink-0" /><FilePath path={path} className="flex-1" />
                <span className="font-mono text-[11px]">{status.protected.includes(path) ? "Private" : code === "??" ? "New" : code.trim()}</span>
              </button>
            </div>
            {open && (hunks.length
              ? <DiffBlock hunks={hunks} lang={codeLang(path)} label={path} wrap className="my-1" bodyClassName="selectable max-h-72" />
              : <div className="selectable max-h-72 overflow-auto">{shown.diff
                ? <CodeBlock value={shown.diff} lang="diff" highlight wrap /> : "No net change from the last commit."}</div>)}
          </div>;
        })}
        {entries.length > limit && <Button size="sm" variant="quiet" onClick={() => more(limit + 100)}>Show more</Button>}
      </div>
      {!!entries.length && <div className={section}>
        <p>Commit current contents of checked files. Other staged files stay staged.</p>
        <textarea className={input + " min-h-16 resize-y text-fg"} aria-label="Commit message" placeholder="Commit message" disabled={locked}
          value={message} onChange={e => write(e.target.value)} />
        {suggestion && <><Markdown text={suggestion} /><Button size="sm" variant="quiet" onClick={() => { write(suggestion); offer(""); }}>Use suggestion</Button></>}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={locked || !paths.length || paths.length > 200 || !message.trim()}
            onClick={() => change({ kind: "commit", paths, message }, "Committed the checked files.")}>Commit {paths.length || ""}</Button>
          {canSuggest && <Button size="sm" variant="quiet" disabled={locked || !paths.length || paths.some(p => status.protected.includes(p))}
            onClick={requestMessage} title="Ask Claude Code in a read-only side chat using the selected diff">Suggest a message</Button>}
        </div>
        {paths.length > 200 && <p>Choose up to 200 files.</p>}
        {output.length > 0 && <div role="alert" className="space-y-1">
          <p className="text-warning">{error}</p>
          <div className="selectable max-h-72 overflow-auto"><CodeBlock value={output.join("\n")} lang={null} highlight={false} wrap /></div>
          {canFix && (fixProblem ? <p>{fixProblem}</p> : <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Button size="sm" disabled={locked} title="Opens New request with these words and your changes. The agent starts when you send it."
              onClick={() => store.fixCommit(project, tried, output)}>Ask an agent to fix it</Button>
            <span className="min-w-0 flex-1 basis-40">It works in its own copy. Your files stay as they are.</span>
          </div>)}
        </div>}
      </div>}
      {!gone && <div className={section}>
        <h3 className="font-medium text-fg">Lane copy</h3>
        {request && page?.state === "merged" ? <>
          <p>Pull request #{page.number} merged.</p><ArchiveOffer request={request.id} number={page.number} />
        </> : !status.remote ? <p>No remote yet</p> : syncsBaseHere(state.engine) ? request && <LaneBase request={request} base={base} publishing={locked} /> : current ? <>
          <p className="truncate font-mono">origin/{current}</p>
          {active && <p>Wait for the agent to finish before updating its copy.</p>}
          {confirm === "sync" ? <>
            <p>Fast-forward this copy from origin. Overlapping edits or diverged history can block the update.</p>
            <Button size="sm" disabled={locked || active} onClick={() => change({ kind: "sync", lane: thread.id, base: current }, "Updated the lane copy.")}>Update copy</Button>
            <Button size="sm" variant="quiet" onClick={() => ask(null)}>Cancel</Button>
          </> : <Button size="sm" variant="quiet" disabled={locked || active} onClick={() => ask("sync")}>Bring in the latest base</Button>}
        </> : <p>Base branch unavailable.</p>}
      </div>}
    </>}
  </div>;
}
