// Compare a race's lanes (gap 4.7, model/race.ts): each agent's result side by side (its status, what it changed, the
// checks it ran and the tokens it reported), then one file's diff as each lane wrote it. The person picks a winner; the
// others are archived through the archive path, their changes saved as a patch, and the request goes on to Review as
// the winner's alone. Only what the engine and the agents reported: nothing is scored or estimated.

import { Button, PaneTabs, Segmented, Select, StatusDot } from "@vixentio/ui";
import { Columns3, ListOrdered, Trophy } from "lucide-react";
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";

import { threads as engineThreads, type Failure } from "../ipc.ts";
import { changedFiles, parseUnifiedDiff, type ChangedFile, type DiffHunk } from "../model/diff.ts";
import { canWin, checksWords, laneChecks, pickWords } from "../model/race.ts";
import { laneAgent, type Lane, type Request } from "../model/request.ts";
import { tokenMeter } from "../model/usage.ts";
import { taskStatusWord } from "../model/words.ts";
import { ProductMark } from "./AgentMarks.tsx";
import type { ChangeReader, WalkthroughTarget } from "../model/walkthrough.ts";
import { usage } from "./usageRead.ts";
import { useWalkthrough, Walkthrough } from "./Walkthrough.tsx";
import { useStore } from "./useStore.ts";

const capitalized = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

type Files = { files: ChangedFile[] | null; error: string | null };

/** One column per lane; three fit a 1024 px window (the page scrolls sideways past their least width). */
const COLUMNS = [
  "grid-cols-[minmax(260px,1fr)]",
  "grid-cols-[repeat(2,minmax(260px,1fr))]",
  "grid-cols-[repeat(3,minmax(208px,1fr))]",
  "grid-cols-[repeat(4,minmax(208px,1fr))]",
] as const;

export function RaceCompare({ request, leading, actions }: { request: Request; leading?: ReactNode; actions?: ReactNode }) {
  const [, store] = useStore();
  const lanes = request.lanes.filter((lane) => lane.started && !lane.cancelled);
  const [files, setFiles] = useState<Record<string, Files>>({});
  const [path, setPath] = useState<string | null>(null);
  const [picking, setPicking] = useState<Lane | null>(null);
  const [tab, setTab] = useState<"compare" | "walkthrough">("compare");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const meters = useSyncExternalStore(usage.subscribe, usage.get).meters;

  // Each lane's changed files once, and its tokens as its agent reported them.
  const key = lanes.map((lane) => `${lane.threadId}:${lane.thread?.written ?? 0}`).join(",");
  useEffect(() => {
    let active = true;
    for (const lane of lanes) {
      void usage.readLane(lane.threadId);
      if (lane.gone) { setFiles((all) => ({ ...all, [lane.threadId]: { files: [], error: "No longer on this computer." } })); continue; }
      engineThreads.diff(lane.threadId).then((answer) => {
        if (active) setFiles((all) => ({ ...all, [lane.threadId]: { files: changedFiles(answer).files, error: null } }));
      }, (error: Failure) => { if (active) setFiles((all) => ({ ...all, [lane.threadId]: { files: null, error: error.message } })); });
    }
    return () => { active = false; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  // Every file any lane changed, the ones most lanes touched first.
  const paths = useMemo(() => {
    const count = new Map<string, number>();
    for (const lane of lanes) for (const file of files[lane.threadId]?.files ?? []) count.set(file.path, (count.get(file.path) ?? 0) + 1);
    return [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([each]) => each);
  }, [files, key]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = path && paths.includes(path) ? path : paths[0] ?? null;

  const pick = async () => {
    if (!picking || busy) return;
    setBusy(true);
    setProblem(null);
    const error = await store.pickRaceWinner(request.id, picking.id);
    setBusy(false);
    if (error) setProblem(error);
    setPicking(null);
  };

  const columns = COLUMNS[Math.min(Math.max(lanes.length, 1), 4) - 1];
  return (
    <section aria-label="Compare the race" className="flex h-full min-h-0 flex-col">
      <PaneTabs label="Compare" value={tab} onChange={setTab} drag leading={leading}
        tabs={[{ value: "compare", label: `Compare ${lanes.length} agents`, icon: <Columns3 size={14} aria-hidden /> },
          { value: "walkthrough", label: "Walkthrough", icon: <ListOrdered size={14} aria-hidden /> }]}
        trailing={<div className="flex items-center gap-1">{actions}</div>} />
      {tab === "walkthrough" ? <LaneWalkthrough lanes={lanes} /> : <div className="min-h-0 flex-1 overflow-auto px-6 py-5">
        <p className="mb-4 max-w-[720px] text-fg-secondary">
          Each agent ran the same request in its own copy. Pick the one to keep; the others are archived with their changes saved as a patch.
        </p>
        <div role="list" aria-label="The agents' results" className={`grid gap-3 ${columns}`}>
          {lanes.map((lane) => (
            <LaneSummary key={lane.threadId} lane={lane} files={files[lane.threadId]} tokens={tokenMeter(meters[lane.threadId]).line}
              reported={lane.threadId in meters} choose={() => { setPicking(lane); setProblem(null); }} />
          ))}
        </div>
        {paths.length > 0 && (
          <div className="mt-6">
            <div className="mb-2 flex min-w-0 items-center gap-2">
              <span className="text-xs text-fg-tertiary">File</span>
              <Select label="File to compare" size="sm" mono width="min-w-72" value={shown ?? ""} onChange={setPath}
                options={paths.map((each) => ({ value: each, label: each }))} />
              <span className="text-xs text-fg-tertiary">{paths.length === 1 ? "1 file changed in all" : `${paths.length} files changed in all`}</span>
            </div>
            <div className={`grid gap-3 ${columns}`}>
              {lanes.map((lane) => <LaneDiff key={lane.threadId} lane={lane} path={shown} files={files[lane.threadId]} />)}
            </div>
          </div>
        )}
      </div>}
      {(picking || problem) && (
        <div role={problem ? "alert" : "dialog"} aria-label={problem ? undefined : "Keep one agent's changes"}
          className="flex shrink-0 flex-wrap items-center gap-3 border-t border-hairline bg-surface-chrome px-6 py-3">
          {problem ? <p className="min-w-0 flex-1 text-danger">{problem}</p> : picking && (
            <>
              <p className="min-w-0 flex-1 text-fg-secondary">{pickWords(request, picking)}</p>
              <Button variant="quiet" disabled={busy} onClick={() => setPicking(null)}>Cancel</Button>
              <Button variant="primary" disabled={busy} onClick={() => void pick()}>{busy ? "Archiving the others…" : `Keep ${picking.name}`}</Button>
            </>
          )}
          {problem && <Button variant="quiet" onClick={() => setProblem(null)}>Dismiss</Button>}
        </div>
      )}
    </section>
  );
}

/** One lane's change as a story, told by its own agent; the lane is chosen above it. */
function LaneWalkthrough({ lanes }: { lanes: Lane[] }) {
  const [chosen, setChosen] = useState<string | null>(null);
  const lane = lanes.find((each) => each.threadId === chosen) ?? lanes.find((each) => laneAgent(each) === "claudeCode") ?? lanes[0];
  const target = useMemo<WalkthroughTarget | null>(() => lane ? { thread: lane.threadId, scope: "agent", turn: null } : null, [lane?.threadId]);
  const reader = useMemo<ChangeReader | null>(() => !lane ? null : {
    list: async () => changedFiles(await engineThreads.diff(lane.threadId)), file: (path) => engineThreads.fileDiff(lane.threadId, path),
  }, [lane?.threadId]);
  const run = useWalkthrough(target, reader, JSON.stringify([lane?.thread?.task?.status, lane?.thread?.task?.added, lane?.thread?.task?.removed, lane?.thread?.written]));
  if (!lane || !target || !reader) return null;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-10 shrink-0 items-center px-3 py-1.5 text-xs">
        <Segmented label="Agent" value={lane.threadId} onChange={setChosen} options={lanes.map((each) => ({ value: each.threadId, label: each.name }))} />
      </div>
      <Walkthrough key={lane.threadId} target={target} reader={reader} run={run} lanes={[lane]} />
    </div>
  );
}

function LaneSummary({ lane, files, tokens, reported, choose }: { lane: Lane; files: Files | undefined; tokens: string; reported: boolean; choose: () => void }) {
  const task = lane.thread?.task;
  const status = lane.gone ? { word: "No longer here", tone: "done" as const } : task ? taskStatusWord(task.status, task.attention) : { word: "Didn’t start", tone: "failed" as const };
  const checks = laneChecks(lane.thread ?? null);
  const list = files?.files;
  return (
    <article role="listitem" aria-label={lane.name} className="flex min-w-0 flex-col rounded-panel border border-hairline bg-surface-raised p-4">
      <header className="flex min-w-0 items-center gap-2">
        <ProductMark kind={laneAgent(lane)} size={15} />
        <h3 className="min-w-0 flex-1 truncate font-medium text-fg">{lane.name}</h3>
        <StatusDot tone={status.tone} word={status.word} wordClassName="text-xs" />
      </header>
      {(lane.model ?? task?.model) && <code className="mt-1 truncate font-mono text-xs text-fg-tertiary">{lane.model ?? task?.model}</code>}
      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        <dt className="text-fg-tertiary">Changes</dt>
        <dd className="tabular-nums text-fg">{task ? <>{task.files === 1 ? "1 file" : `${task.files} files`} <span className="text-success">+{task.added}</span> <span className="text-danger">−{task.removed}</span></> : "None"}</dd>
        <dt className="text-fg-tertiary">Checks</dt>
        <dd className={checks.failed ? "text-danger" : checks.passed ? "text-fg" : "text-fg-tertiary"} title={checks.list.map((each) => `${each.passed ? "Passed" : "Failed"}: ${each.summary}`).join("\n") || undefined}>{checksWords(checks)}</dd>
        <dt className="text-fg-tertiary">Tokens</dt>
        <dd className={`tabular-nums ${reported ? "text-fg-secondary" : "text-fg-tertiary"}`}>{reported ? capitalized(tokens.replace(/^Tokens /, "")) : "Reading…"}</dd>
      </dl>
      {files?.error && <p className="mt-3 text-xs text-fg-tertiary">{files.error}</p>}
      {list && list.length > 0 && (
        <ul aria-label={`Files ${lane.name} changed`} className="mt-3 max-h-36 overflow-y-auto border-t border-hairline pt-2">
          {list.slice(0, 40).map((file) => (
            <li key={file.path} className="flex min-w-0 items-center gap-2 py-0.5 text-xs">
              <code className="min-w-0 flex-1 truncate font-mono text-fg-secondary" title={file.path}>{file.path}</code>
              {file.added !== null && <span className="shrink-0 tabular-nums text-success">+{file.added}</span>}
              {file.removed !== null && <span className="shrink-0 tabular-nums text-danger">−{file.removed}</span>}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-auto pt-4">
        <Button className="w-full justify-center" disabled={!canWin(lane)} onClick={choose}
          title={canWin(lane) ? undefined : "Only an agent that finished with changes can be kept."}>
          <Trophy size={14} aria-hidden />Keep {lane.name}
        </Button>
      </div>
    </article>
  );
}

function LaneDiff({ lane, path, files }: { lane: Lane; path: string | null; files: Files | undefined }) {
  const [diff, setDiff] = useState<{ path: string; hunks: DiffHunk[] | null; reason: string | null } | null>(null);
  const changed = !!path && !!files?.files?.some((file) => file.path === path);
  useEffect(() => {
    if (!path || !changed || lane.gone) return setDiff(null);
    let active = true;
    engineThreads.fileDiff(lane.threadId, path).then((answer) => {
      if (active) setDiff({ path, hunks: answer.diff ? parseUnifiedDiff(answer.diff) : null, reason: answer.diff ? null : answer.reason ?? "No text to show." });
    }, (error: Failure) => { if (active) setDiff({ path, hunks: null, reason: error.message }); });
    return () => { active = false; };
  }, [lane.threadId, path, changed, lane.gone]);
  const shown = diff?.path === path ? diff : null;
  return (
    <div aria-label={`${lane.name}: ${path ?? ""}`} className="min-w-0 overflow-hidden rounded-panel border border-hairline bg-surface-content">
      <div className="flex items-center gap-2 border-b border-hairline px-3 py-1.5 text-xs text-fg-secondary">
        <ProductMark kind={laneAgent(lane)} size={12} />{lane.name}
      </div>
      <div className="max-h-[420px] overflow-auto py-1 font-mono text-xs leading-[20px]">
        {!changed ? <p className="px-3 py-2 font-sans text-fg-tertiary">Not changed by {lane.name}.</p>
          : !shown ? <p className="px-3 py-2 font-sans text-fg-tertiary">Reading…</p>
            : shown.reason ? <p className="px-3 py-2 font-sans text-fg-tertiary">{shown.reason}</p>
              : shown.hunks!.map((hunk, index) => (
                <div key={index}>
                  <p className="bg-hover px-3 text-fg-tertiary">{hunk.header}</p>
                  {hunk.lines.map((line, at) => (
                    <div key={at} className={`flex ${line.kind === "context" ? "text-fg-secondary" : "text-fg"}`}>
                      <span aria-hidden className={`w-5 shrink-0 select-none text-center ${line.kind === "added" ? "text-success" : "text-danger"}`}>
                        {line.kind === "added" ? "+" : line.kind === "removed" ? "−" : " "}
                      </span>
                      <span className="min-w-0 whitespace-pre-wrap wrap-anywhere pr-2">{line.text}</span>
                    </div>
                  ))}
                </div>
              ))}
      </div>
    </div>
  );
}
