// What the agent did, one flat row a call (ui/Events.tsx, the Activity list, a subagent's steps): the verb in grey, the
// file in ink with its folder in grey after it, and at the right only what's worth reading. Reads and searches in a row
// fold into one, edits of one file share one, and an edit opens to its own change as soon as the engine says it
// (model/toolResults.ts), else to the file's change once its turn recorded it. A command that failed opens to the end of
// what it printed. The words are model/toolRows.ts.

import { BusyRing } from "@vixentio/ui";
import { ChevronRight } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { checkpoints as engineCheckpoints, type Failure } from "../ipc.ts";
import { parseUnifiedDiff, REASON_WORD, type DiffHunk } from "../model/diff.ts";
import { ownChanges, type CommandOutput, type OwnChanges, type OwnFile } from "../model/toolResults.ts";
import { isCheck, lookWords, rowTools, sharedOutcome, soughtWords, toolVerb, toolWork, troubles, type MergedEdits, type RowChange } from "../model/toolRows.ts";
import type { TurnFile } from "../model/turns.ts";
import type { Store } from "../store.ts";
import { laneView } from "../terminal/laneView.ts";
import { CodeBlock, DiffBlock } from "./Code.tsx";
import { codeLang } from "./codeColour.ts";
import { FilePath, LineCounts } from "./FilePath.tsx";
import { toolDuration, toolOutcome, type Tool } from "./selectors.ts";
import { useStore } from "./useStore.ts";

/** One row, and what it opens to. `open`/`toggle`: kept by the list, which draws only the rows near the reader; without
 *  them the row keeps its own. */
export function WorkRow({ verb, children, right, title, body, startsOpen = false, open: turned, toggle }: {
  verb: string; children?: ReactNode; right?: ReactNode; title?: string;
  body?: (() => ReactNode) | null; startsOpen?: boolean; open?: boolean; toggle?: () => void;
}) {
  const [own, setOwn] = useState(false);
  const open = !!body && startsOpen !== (turned ?? own);
  const line = (
    <>
      <span className="min-w-15 shrink-0 text-fg-tertiary">{verb}</span>
      {children}
      <span className="ml-auto flex shrink-0 items-center gap-2 pl-3 text-xs">
        {right}
        {body && <ChevronRight size={12} aria-hidden className={`shrink-0 text-fg-tertiary transition-transform duration-150 ease-out ${open ? "rotate-90" : ""}`} />}
      </span>
    </>
  );
  const row = "-mx-2 flex min-h-7 items-center gap-2 rounded-control px-2 text-left text-[13px] text-fg-secondary";
  return (
    <>
      {body
        ? <button type="button" aria-expanded={open} title={title} onClick={toggle ?? (() => setOwn(!own))} className={`${row} w-[calc(100%+16px)] hover:bg-hover`}>{line}</button>
        : <div className={row} title={title}>{line}</div>}
      {open && body!()}
    </>
  );
}

const Trouble = ({ children }: { children: ReactNode }) => <span className="text-danger">{children}</span>;

/** A call, or one file's edits made one after another. `change`: what its ended turn recorded for the file. */
export function ToolRow({ tool, active, waiting = false, thread, change, open, toggle }: {
  tool: Tool | MergedEdits; active: boolean; waiting?: boolean; thread?: string | null; change?: RowChange; open?: boolean; toggle?: () => void;
}) {
  const tools = rowTools(tool);
  const outcomes = tools.map((one) => toolOutcome(one, active));
  const outcome = sharedOutcome(outcomes);
  const { kind, action, target, paths } = toolWork(tool.summary);
  // The guard's bare word for a call it let through says nothing the row doesn't.
  const reasons = tools.filter((one) => one.reason && one.reason !== "Allowed.");
  const file = change && thread ? { thread, ...change } : null;
  const own = ownChanges(tools);
  const only = own?.files.length === 1 && !own.more ? own.files[0]! : null;
  const output = kind === "run" ? tool.result?.output : undefined;
  const printed = output && (output.text || output.hidden || output.exitCode) ? output : null;
  const sought = kind === "search" ? soughtWords(tool) : "";
  const denied = outcome === "Denied";
  const asks = waiting && outcome === "Running";
  const duration = kind === "run" || kind === "other" ? tool.durationMs : undefined;
  const name = "min-w-0 truncate font-medium text-fg";
  return (
    <WorkRow verb={kind === "edit" && outcome === "Done" && only && only.change !== "modified" ? DID[only.change] : asks ? "Waiting" : toolVerb(action, outcome)}
      title={sought ? `${sought} in ${target}` : paths.length === 1 ? undefined : target || undefined} open={open} toggle={toggle}
      startsOpen={denied || (outcome === "Failed" && !!printed)}
      body={reasons.length || file || own || printed ? () => (
        <>
          {reasons.map((one) => <p key={one.id} className="selectable py-1 pl-[68px] text-xs text-fg-secondary">{one.reason}</p>)}
          {own ? <OwnFiles own={own} change={file} /> : file && <FileChange thread={file.thread} turn={file.turn} path={file.file.path} />}
          {printed && <Printed output={printed} />}
        </>
      ) : null}
      right={<>
        {outcome === "Running" && !asks && <BusyRing />}
        {tools.length > 1 && <span className="text-fg-tertiary">{tools.length} edits</span>}
        {denied || outcome === "Failed" ? <Trouble>{outcome}</Trouble> : troubles(outcomes) && <Trouble>{troubles(outcomes)}</Trouble>}
        {outcome === "No result" && <span>{outcome}</span>}
        {outcome === "Done" && kind === "run" && isCheck(target) && <span>Passed</span>}
        {duration !== undefined && <span className="text-fg-tertiary tabular-nums">{toolDuration(duration)}</span>}
        {own ? <LineCounts added={own.added} removed={own.removed} /> : file && <LineCounts added={file.file.added} removed={file.file.removed} />}
      </>}>
      {sought ? <><span className={name}>{sought}</span><span className="min-w-0 truncate text-xs text-fg-tertiary">in {target}</span></>
        : paths.length === 1 ? <FilePath path={paths[0]!} />
        : paths.length > 1 ? <><span className={name + " shrink-0"}>{paths.length} files</span><span className="min-w-0 truncate text-xs text-fg-tertiary">{target}</span></>
        : target && <span className={name}>{target}</span>}
    </WorkRow>
  );
}

/** Reads and searches made in a row: "Read 6 files", opening to each one. */
export function LookRow({ tools, active, open, toggle }: { tools: Tool[]; active: boolean; open?: boolean; toggle?: () => void }) {
  if (tools.length === 1) return <ToolRow tool={tools[0]!} active={active} open={open} toggle={toggle} />;
  const outcomes = tools.map((tool) => toolOutcome(tool, active));
  const outcome = sharedOutcome(outcomes);
  const words = lookWords(tools);
  return (
    <WorkRow verb={toolVerb(words.action, outcome)} open={open} toggle={toggle}
      body={() => <div className="pb-1 pl-4">{tools.map((tool) => <ToolRow key={tool.id} tool={tool} active={active} />)}</div>}
      right={<>
        {outcome === "Running" && <BusyRing />}
        {troubles(outcomes) && <Trouble>{troubles(outcomes)}</Trouble>}
        {outcome === "No result" && <span>{outcome}</span>}
      </>}>
      <span className="max-w-full shrink-0 truncate font-medium text-fg">{words.name}</span>
      <span className="min-w-0 truncate text-xs text-fg-tertiary">{words.detail}</span>
    </WorkRow>
  );
}

const DID = { created: "Created", modified: "Edited", deleted: "Deleted" };
/** How many of a turn's files its line lists; the rest are in Changes. */
const LISTED = 5;

/** The files a finished turn changed, each opening to its change. `more`: how many it recorded without naming them. */
export function TurnFiles({ thread, turn, files, more }: { thread: string; turn: number; files: TurnFile[]; more: number }) {
  const [, store] = useStore();
  const left = Math.max(0, more) + Math.max(0, files.length - LISTED);
  return (
    <ul aria-label={`Files changed in turn ${turn}`}>
      {files.slice(0, LISTED).map((file) => (
        <li key={file.path}>
          <WorkRow verb={DID[file.change]} right={<LineCounts added={file.added} removed={file.removed} />}
            body={() => <FileChange thread={thread} turn={turn} path={file.path} />}><FilePath path={file.path} /></WorkRow>
        </li>
      ))}
      {left > 0 && <li><button type="button" className={`${LINK} ml-15`} onClick={() => showTurn(store, thread, turn)}>{left} more {left === 1 ? "file" : "files"} in Changes</button></li>}
    </ul>
  );
}

const LINK = "rounded-control px-1.5 py-0.5 text-xs text-fg-secondary hover:bg-hover hover:text-fg";

/** Changes, showing one turn, at one of its files when given. */
function showTurn(store: Store, thread: string, turn: number, path?: string) {
  store.checkpoints.setScope(thread, "turn", turn);
  if (path) laneView.openFile(thread, path);
  laneView.setTab(thread, "Diff");
}

/** What a row's own calls changed: one file's lines, or each file on a row of its own. `change`: the row's file as its
 *  ended turn recorded it, for the way to Changes. */
function OwnFiles({ own, change }: { own: OwnChanges; change: ({ thread: string } & RowChange) | null }) {
  if (own.files.length === 1 && !own.more) return <OwnChange file={own.files[0]!} change={change} />;
  return (
    <div className="pb-1 pl-4">
      {own.files.map((file) => (
        <WorkRow key={file.path} verb={DID[file.change]} right={<LineCounts added={file.added} removed={file.removed} />}
          body={() => <OwnChange file={file} change={null} />}><FilePath path={file.path} /></WorkRow>
      ))}
      {own.more > 0 && <p className="py-1 text-xs text-fg-tertiary">{own.more} more {own.more === 1 ? "file" : "files"}</p>}
    </div>
  );
}

function OwnChange({ file, change }: { file: OwnFile; change: ({ thread: string } & RowChange) | null }) {
  const [, store] = useStore();
  const hunks = useMemo(() => file.diffs.flatMap(parseUnifiedDiff), [file.diffs.join("\n")]); // eslint-disable-line react-hooks/exhaustive-deps
  return <ChangeLines hunks={hunks} path={file.path} label={file.path} reason={file.omitted}
    toChanges={change ? () => showTurn(store, change.thread, change.turn, file.path) : undefined} />;
}

/** The end of what a command printed, and the code it ended with. */
function Printed({ output }: { output: CommandOutput }) {
  const [all, setAll] = useState(false);
  const lines = output.text?.split("\n") ?? [];
  const code = output.exitCode === undefined ? "" : `Exit code ${output.exitCode}`;
  return (
    <div className="mt-0.5 mb-2">
      {output.text
        ? <CodeBlock lang={null} highlight={false} value={(all ? lines : lines.slice(-SHOWN_LINES)).join("\n")} title={code || "Output"} label="The end of its output" wrap className="selectable" />
        : <p className="py-1 text-xs text-fg-secondary">{[code, output.hidden ? HIDDEN_OUTPUT[output.hidden] : ""].filter(Boolean).join(". ")}</p>}
      {(lines.length > SHOWN_LINES || output.truncated) && (
        <div className="-ml-1.5 flex items-center gap-1 pt-1">
          {lines.length > SHOWN_LINES && <button type="button" aria-expanded={all} className={LINK} onClick={() => setAll(!all)}>{all ? "Show fewer lines" : `Show the last ${lines.length} lines`}</button>}
          {output.truncated && <span className="px-1.5 text-xs text-fg-tertiary">Earlier lines aren’t kept.</span>}
        </div>
      )}
    </div>
  );
}

const HIDDEN_OUTPUT = { secret: "Its output isn’t shown: it may hold a secret.", sensitive: "Its output isn’t shown: it shows a file that can hold secrets." };

/** The lines an opened change shows before "Show all". */
const SHOWN_LINES = 10;
type Read = { diff?: string; reason?: string };
/** The last changes read, so a row that scrolls away and back opens at once. A recorded turn's change doesn't change. */
const reads = new Map<string, Read>();
const KEPT_READS = 40;

/** One file's change in one recorded turn, as the conversation shows it: its first lines, all of them on request, and the
 *  way to Changes. */
export function FileChange({ thread, turn, path }: { thread: string; turn: number; path: string }) {
  const [, store] = useStore();
  const key = `${thread}\n${turn}\n${path}`;
  const [read, setRead] = useState<Read | null>(() => reads.get(key) ?? null);
  useEffect(() => {
    if (reads.has(key)) return setRead(reads.get(key)!);
    let current = true;
    engineCheckpoints.turnFileDiff(thread, turn, path).then(({ diff, reason }) => {
      reads.set(key, { diff, reason });
      if (reads.size > KEPT_READS) reads.delete(reads.keys().next().value!);
      if (current) setRead({ diff, reason });
    }, (error: Failure) => current && setRead({ reason: error.message }));
    return () => { current = false; };
  }, [key, thread, turn, path]);
  const hunks = useMemo(() => (read?.diff ? parseUnifiedDiff(read.diff) : []), [read?.diff]);
  return <ChangeLines hunks={hunks} path={path} label={`${path}, turn ${turn}`} reading={!read} reason={read?.reason} toChanges={() => showTurn(store, thread, turn, path)} />;
}

/** A file's changed lines, or why there are none. */
function ChangeLines({ hunks, path, label, reading = false, reason, toChanges }: {
  hunks: DiffHunk[]; path: string; label: string; reading?: boolean; reason?: string; toChanges?: () => void;
}) {
  const [all, setAll] = useState(false);
  const lines = hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0);
  return (
    <div className="mt-0.5 mb-2">
      {reading ? <p className="py-1 text-xs text-fg-tertiary" role="status">Reading the change…</p>
        : hunks.length ? <DiffBlock hunks={hunks} lang={codeLang(path)} label={label} limit={all ? undefined : SHOWN_LINES} bodyClassName={all ? "max-h-96" : undefined} />
        : <p className="py-1 text-xs text-fg-secondary">{reason ? REASON_WORD[reason] ?? reason : "No text changes to show."}</p>}
      <div className="-ml-1.5 flex gap-1 pt-1">
        {lines > SHOWN_LINES && <button type="button" aria-expanded={all} className={LINK} onClick={() => setAll(!all)}>{all ? "Show fewer lines" : `Show all ${lines} lines`}</button>}
        {toChanges && <button type="button" className={LINK} onClick={toChanges}>Open in Changes</button>}
      </div>
    </div>
  );
}
