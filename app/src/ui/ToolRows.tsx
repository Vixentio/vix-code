// What the agent did between two things it said (model/steps.ts): one quiet line in plain words ("Read 6 files, ran the
// tests"), opening to a card with a row a step. A row says what was done; what's behind it (the command, what it printed,
// the lines an edit changed) opens under it. Nothing opens by itself but what a failed command printed, inside its card.

import { BusyRing, OBJECT } from "@vixentio/ui";
import { ChevronRight, FileText, PencilLine, Plug, Search, SquareTerminal, type LucideIcon } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { checkpoints as engineCheckpoints, type Failure } from "../ipc.ts";
import { parseUnifiedDiff, REASON_WORD, type DiffHunk } from "../model/diff.ts";
import { callWords, stepNow, stepsTools, stepsWords, stepTools, type Steps } from "../model/steps.ts";
import { rowKey } from "../model/findInLane.ts";
import { ownChanges, type CommandOutput, type OwnChanges, type OwnFile } from "../model/toolResults.ts";
import { isCheck, lookWords, rowTools, sharedOutcome, soughtWords, toolVerb, toolWork, troubles, type MergedEdits, type RowChange, type ToolKind } from "../model/toolRows.ts";
import type { TurnFile } from "../model/turns.ts";
import type { Store } from "../store.ts";
import { laneView } from "../terminal/laneView.ts";
import { CodeBlock, DiffBlock } from "./Code.tsx";
import { codeLang } from "./codeColour.ts";
import { FilePath, LineCounts } from "./FilePath.tsx";
import { toolDuration, toolOutcome, type Tool } from "./selectors.ts";
import { useStore } from "./useStore.ts";

const ICONS: Record<ToolKind, LucideIcon> = { read: FileText, search: Search, edit: PencilLine, run: SquareTerminal, other: Plug };
const CHEVRON = "shrink-0 text-fg-tertiary transition-transform duration-150 ease-out motion-reduce:transition-none";

/** One row, and what it opens to. `open`/`toggle`: kept by the list, which draws only the rows near the reader; without
 *  them the row keeps its own. `icon`: in a card; a line of its own in the conversation has none. */
export function WorkRow({ verb, icon: Icon, children, right, title, body, startsOpen = false, open: turned, toggle }: {
  verb?: string; icon?: LucideIcon; children?: ReactNode; right?: ReactNode; title?: string;
  body?: (() => ReactNode) | null; startsOpen?: boolean; open?: boolean; toggle?: () => void;
}) {
  const [own, setOwn] = useState(false);
  const open = !!body && startsOpen !== (turned ?? own);
  const line = (
    <>
      {Icon && <Icon size={14} aria-hidden className="shrink-0 text-fg-tertiary" />}
      {verb && <span className="shrink-0">{verb}</span>}
      {children}
      {body && !Icon && <ChevronRight size={12} aria-hidden className={`${CHEVRON} ${open ? "rotate-90" : ""}`} />}
      <span className="ml-auto flex shrink-0 items-center gap-2 pl-3 text-xs">
        {right}
        {body && Icon && <ChevronRight size={12} aria-hidden className={`${CHEVRON} ${open ? "rotate-90" : ""}`} />}
      </span>
    </>
  );
  const row = `-mx-2 flex ${Icon ? "min-h-8" : "min-h-7"} items-center gap-2 rounded-control px-2 text-left text-[13px] text-fg-secondary`;
  return (
    <>
      {body
        ? <button type="button" aria-expanded={open} title={title} onClick={toggle ?? (() => setOwn(!own))} className={`${row} w-[calc(100%+16px)] hover:bg-hover`}>{line}</button>
        : <div className={row} title={title}>{line}</div>}
      {open && <div className={`animate-vx-fade ${Icon ? "pl-[22px]" : ""}`}>{body!()}</div>}
    </>
  );
}

/** What an agent did between two things it said. One step is its own row; several fold into one line that opens to a card.
 *  `opened`: the rows inside the reader turned. `asked`: the calls that wait for the person's answer. */
export function StepsRow({ steps, active, thread, changes, open, opened, asked, toggle }: {
  steps: Steps; active: boolean; thread: string | null; changes: ReadonlyMap<string, RowChange>;
  open: boolean; opened: ReadonlySet<string>; asked: ReadonlySet<string>; toggle: (key: string) => void;
}) {
  const card = steps.rows.length > 1;
  const row = (step: Steps["rows"][number]) => {
    const key = rowKey(step);
    const same = { active, card, open: opened.has(key), toggle: () => toggle(key) };
    return step.kind === "reads" ? <LookRow key={key} tools={step.tools} {...same} />
      : <ToolRow key={key} tool={step} thread={thread} change={changes.get(key)} waiting={rowTools(step).some((tool) => asked.has(tool.summary))} {...same} />;
  };
  if (!card) return row(steps.rows[0]!);
  const last = steps.rows.at(-1)!;
  const outcomes = stepsTools(steps).map((tool) => toolOutcome(tool, active));
  const running = stepTools(last).some((tool) => toolOutcome(tool, active) === "Running");
  const words = running ? stepNow(last) : stepsWords(steps);
  return (
    <>
      <button type="button" aria-expanded={open} onClick={() => toggle("steps" + steps.id)}
        className="-mx-2 flex min-h-7 max-w-[calc(100%+16px)] items-center gap-2 rounded-control px-2 text-left text-[13px] text-fg-secondary hover:bg-hover hover:text-fg">
        {running && <BusyRing />}
        <span key={running ? words : "done"} className={`min-w-0 py-1 leading-5 ${running ? "animate-vx-fade" : ""}`}>{words}</span>
        {troubles(outcomes) && <span className="shrink-0 text-xs text-fg-tertiary">{troubles(outcomes)}</span>}
        <ChevronRight size={12} aria-hidden className={`${CHEVRON} ${open ? "rotate-90" : ""}`} />
      </button>
      {open && <div className={`${OBJECT} animate-vx-enter mt-1 mb-2 px-4 py-1.5`}>{steps.rows.map(row)}</div>}
    </>
  );
}

const Trouble = ({ children }: { children: ReactNode }) => <span className="text-danger">{children}</span>;

/** A call, or one file's edits made one after another. `change`: what its ended turn recorded for the file. */
export function ToolRow({ tool, active, card = false, waiting = false, thread, change, open, toggle }: {
  tool: Tool | MergedEdits; active: boolean; card?: boolean; waiting?: boolean; thread?: string | null; change?: RowChange; open?: boolean; toggle?: () => void;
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
  const failed = outcome === "Failed";
  const sought = kind === "search" ? soughtWords(tool) : "";
  const denied = outcome === "Denied";
  const asks = waiting && outcome === "Running";
  // Worth a word only when it took a while.
  const duration = (kind === "run" || kind === "other") && (tool.durationMs ?? 0) >= 10_000 ? tool.durationMs : undefined;
  const name = `min-w-0 truncate ${card ? "text-fg" : ""}`;
  // A command and an app's tool say what they were for; files and searches name what they were about.
  const said = kind === "run" || kind === "other" ? (asks ? `Waiting for you: ${callWords(tool, "Running")}` : callWords(tool, outcome)) : null;
  return (
    <WorkRow icon={card ? ICONS[kind] : undefined} verb={said !== null ? undefined : kind === "edit" && outcome === "Done" && only && only.change !== "modified" ? DID[only.change] : asks ? "Waiting" : toolVerb(action, outcome)}
      title={said !== null ? undefined : sought ? `${sought} in ${target}` : paths.length === 1 ? undefined : target || undefined} open={open} toggle={toggle}
      body={reasons.length || file || own || kind === "run" ? () => (
        <>
          {reasons.map((one) => <p key={one.id} className="selectable py-1 text-xs text-fg-secondary">{one.reason}</p>)}
          {own ? <OwnFiles own={own} change={file} /> : file && <FileChange thread={file.thread} turn={file.turn} path={file.file.path} />}
          {kind === "run" && <Command command={target} output={output} failed={failed} />}
        </>
      ) : null}
      right={<>
        {outcome === "Running" && !asks && <BusyRing />}
        {tools.length > 1 && <span className="text-fg-tertiary">{tools.length} edits</span>}
        {denied ? <Trouble>Denied</Trouble> : failed ? <Trouble>{kind === "run" ? "Didn’t work" : outcome}</Trouble> : troubles(outcomes) && <Trouble>{troubles(outcomes)}</Trouble>}
        {outcome === "No result" && <span>{outcome}</span>}
        {outcome === "Done" && kind === "run" && isCheck(target) && <span>Passed</span>}
        {duration !== undefined && <span className="text-fg-tertiary tabular-nums">{toolDuration(duration)}</span>}
        {own ? <LineCounts added={own.added} removed={own.removed} /> : file && <LineCounts added={file.file.added} removed={file.file.removed} />}
      </>}>
      {said !== null ? <span className={`min-w-0 truncate ${card ? "text-fg" : ""}`}>{said}</span> : sought ? <><span className={name}>{sought}</span><span className="min-w-0 truncate text-xs text-fg-tertiary">in {target}</span></>
        : paths.length === 1 ? <FilePath path={paths[0]!} />
        : paths.length > 1 ? <><span className={name + " shrink-0"}>{paths.length} files</span><span className="min-w-0 truncate text-xs text-fg-tertiary">{target}</span></>
        : target && <span className={name}>{target}</span>}
    </WorkRow>
  );
}

/** Reads and searches made in a row: "Read 6 files", opening to each one. */
export function LookRow({ tools, active, card = false, open, toggle }: { tools: Tool[]; active: boolean; card?: boolean; open?: boolean; toggle?: () => void }) {
  if (tools.length === 1) return <ToolRow tool={tools[0]!} active={active} card={card} open={open} toggle={toggle} />;
  const outcomes = tools.map((tool) => toolOutcome(tool, active));
  const outcome = sharedOutcome(outcomes);
  const words = lookWords(tools);
  return (
    <WorkRow icon={card ? ICONS[words.action === "Read" ? "read" : "search"] : undefined} verb={toolVerb(words.action, outcome)} open={open} toggle={toggle}
      body={() => <div className="pb-1">{tools.map((tool) => <ToolRow key={tool.id} tool={tool} active={active} card />)}</div>}
      right={<>
        {outcome === "Running" && <BusyRing />}
        {troubles(outcomes) && <Trouble>{troubles(outcomes)}</Trouble>}
        {outcome === "No result" && <span>{outcome}</span>}
      </>}>
      <span className={`max-w-full shrink-0 truncate ${card ? "text-fg" : ""}`}>{words.name}</span>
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
      {left > 0 && <li><button type="button" className={LINK} onClick={() => showTurn(store, thread, turn)}>{left} more {left === 1 ? "file" : "files"} in Changes</button></li>}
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

/** What's behind a command's words: the command itself, and what it printed, closed unless it didn't work. */
function Command({ command, output, failed }: { command: string; output?: CommandOutput; failed: boolean }) {
  const [shown, setShown] = useState(failed);
  const printed = !!output && !!(output.text || output.hidden);
  const code = output?.exitCode ? ` (code ${output.exitCode})` : "";
  return (
    <div className="mt-0.5 mb-2 flex flex-col gap-1.5">
      <CodeBlock lang="bash" highlight value={command} title="Command" label="The command" wrap className="selectable" />
      {failed && <p className="text-xs text-fg-secondary">It ended with an error{code}.{!printed && " It printed nothing."}</p>}
      {printed && (
        <div>
          <button type="button" aria-expanded={shown} onClick={() => setShown(!shown)} className={`${LINK} -ml-1.5 inline-flex items-center gap-1`}>
            <ChevronRight size={12} aria-hidden className={`${CHEVRON} ${shown ? "rotate-90" : ""}`} />What it printed
          </button>
          {shown && <Printed output={output} />}
        </div>
      )}
    </div>
  );
}

/** The end of what a command printed. */
function Printed({ output }: { output: CommandOutput }) {
  const [all, setAll] = useState(false);
  const lines = output.text?.split("\n") ?? [];
  return (
    <div className="mt-1">
      {output.text
        ? <CodeBlock lang={null} highlight={false} value={(all ? lines : lines.slice(-SHOWN_LINES)).join("\n")} title="Output" label="The end of its output" wrap className="selectable" />
        : <p className="py-1 text-xs text-fg-secondary">{output.hidden ? HIDDEN_OUTPUT[output.hidden] : ""}</p>}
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
