// A change read as a story (model/walkthrough.ts), beside the file list in Review and over a race's lanes: what nobody
// explained first, then the steps in order, each with why it was done and its exact lines. The lane's own agent writes
// it when the person asks, on the person's own usage, and only for the diff it read: once the change moves on, it says
// it was written for an earlier version.

import { Tooltip } from "@vixentio/ui/affect/tooltip-clean";
import { useWindow } from "@vixentio/ui/window";
import { Button, FIELD, StatusDot } from "@vixentio/ui";
import { ArrowLeft, Check, ChevronLeft, ChevronRight, Copy, ListOrdered, RotateCw, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { pendingRevert } from "../checkpointStore.ts";
import { agentName } from "../model/agents.ts";
import { reviewInFlight, usageWords } from "../model/aiReview.ts";
import { splitPath } from "../model/diff.ts";
import { laneFeature } from "../model/engineFeatures.ts";
import { laneAgent, type Lane } from "../model/request.ts";
import { isRunning } from "../model/thread.ts";
import {
  coveredWords, excerpt, fileTurns, inFlight, stepsByLine, unexplained, unexplainedWords, walkthroughKey, walkthroughMarkdown,
  type ChangePart, type ChangeReader, type CoveredFile, type WalkthroughRun, type WalkthroughTarget, type Written,
} from "../model/walkthrough.ts";
import { SCOPE_WORDS } from "./AiReview.tsx";
import { DiffLines, type LineSteps } from "./DiffLines.tsx";
import { InlineMarkdown, Markdown, useCopy } from "./Markdown.tsx";
import { useStore } from "./useStore.ts";

const ICON_BUTTON = "grid size-7 shrink-0 place-items-center rounded-control text-fg-secondary outline-none hover:bg-hover hover:text-fg focus-visible:shadow-[0_0_0_2px_var(--vx-focus)] aria-disabled:opacity-40";
const REASON: Record<string, string> = { binary: "Binary, no text to show", tooLarge: "Too large to show", unavailable: "Its contents weren’t kept", noText: "No changed lines to show" };
/** How many of a long entry's files open with their lines; the rest are listed closed. */
const OPEN_FILES = 8;

/** The walkthrough of the change on screen, kept true to it: read again when `signal` says the change may have moved. */
export function useWalkthrough(target: WalkthroughTarget | null, reader: ChangeReader | null, signal: string): WalkthroughRun | undefined {
  const [state, store] = useStore();
  const key = target ? walkthroughKey(target) : null;
  const run = key ? state.walkthroughs[key] : undefined;
  const now = useRef({ target, reader });
  now.current = { target, reader };
  const win = useWindow();
  const [focus, setFocus] = useState(0);
  // The lane's copy can also be edited outside Vix Code: look again when the person comes back to the window.
  const outside = target?.scope === "base";
  useEffect(() => {
    if (!outside) return;
    const back = () => setFocus((count) => count + 1);
    win.addEventListener("focus", back);
    return () => win.removeEventListener("focus", back);
  }, [outside, win]);
  useEffect(() => {
    if (!key || !run?.written) return;
    const timer = window.setTimeout(() => {
      const { target, reader } = now.current;
      if (target && reader) void store.walkthroughs.check(target, reader);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [key, run?.written, signal, focus, store]);
  return run;
}

/** Why this change can't be explained now, or null when it can. */
function blockedWords(state: ReturnType<typeof useStore>[0], target: WalkthroughTarget, lanes: readonly Lane[]): string | null {
  const lane = lanes.find((each) => each.threadId === target.thread);
  if (!lane?.thread || lane.gone) return "This lane’s copy of the project isn’t here any more, so its change can’t be explained.";
  if (laneAgent(lane) !== "claudeCode") return `Walkthroughs work with Claude Code lanes. This one ran ${agentName(laneAgent(lane))}.`;
  if (!laneFeature(state.engine, "aiReview")) return "Update the engine to have your agent explain a change.";
  if (target.scope !== "turn" && lanes.some((each) => each.thread && isRunning(each.thread))) return "The change is still being written. Explain it once the agent stops.";
  if (lanes.some((each) => pendingRevert(state.checkpoints[each.threadId]))) return laneFeature(state.engine, "revertFile") ? "A revert is under way. Explain the change once it’s done."
    : "You reverted part of this change. Explain it once the agent has updated the file.";
  if (reviewInFlight(state.aiReviews[target.thread])) return "A review is running in this lane. Explain the change once it ends.";
  return null;
}

/** `lanes`: the lanes whose change this is (one, or with the whole request each writer). */
export function Walkthrough({ target, reader, run, lanes, first = null }: { target: WalkthroughTarget; reader: ChangeReader; run: WalkthroughRun | undefined; lanes: readonly Lane[];
  /** The step to open on, when the person came from one of its lines. */
  first?: number | null }) {
  const [state, store] = useStore();
  const agent = agentName("claudeCode");
  const busy = inFlight(run);
  const blocked = blockedWords(state, target, lanes);
  const written = run?.written ?? null;
  const cost = usageWords((written && run?.status === "idle" ? written.usage : run?.usage) ?? null);
  const start = () => void store.walkthroughs.start(target, reader);
  const [editing, setEditing] = useState(false);
  // A hunk the person took back isn't in what they see any more, though the lane's recorded change still has it.
  const reverted = target.scope !== "base" && lanes.some((lane) => pendingRevert(state.checkpoints[lane.threadId]));
  const stale = !!written && (run!.now === "moved" || reverted);

  const progress = busy && (
    <div role="status" className="flex min-h-9 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-hairline px-4 py-1.5 text-xs">
      <StatusDot tone="running" word={run!.status === "starting" ? "Reading the change" : `${agent} is explaining ${SCOPE_WORDS[target.scope]}`} />
      {run!.reads > 0 && <span className="text-fg-tertiary tabular-nums">{run!.reads} {run!.reads === 1 ? "read" : "reads"}</span>}
      {run!.model && <code className="font-mono text-[11px] text-fg-tertiary">{run!.model}</code>}
      <Button size="sm" variant="plain" className="ml-auto" disabled={!run!.review} onClick={() => void store.walkthroughs.stop(target.thread)}>Stop</Button>
    </div>
  );
  const ended = !busy && (run?.status === "failed" || run?.status === "stopped") && (
    <p role="status" className={`shrink-0 border-b border-hairline px-4 py-2 text-xs ${run.status === "failed" ? "text-warning" : "text-fg-secondary"}`}>
      {run.status === "failed" ? run.problem : "Stopped."}{cost && ` ${agent} reported ${cost}.`}
    </p>
  );

  if (!written) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {progress}{ended}
        {!busy && (
          <div className="flex max-w-[560px] flex-col items-start gap-3 px-4 py-4 text-[13px]">
            <p className="text-fg-secondary">
              {agent} reads {SCOPE_WORDS[target.scope]} and tells it in steps: what each part does, why, and which lines it covers. Lines no step explains are listed first.
            </p>
            <Button variant="quiet" disabled={!!blocked} onClick={start}><ListOrdered size={14} aria-hidden />Explain this change</Button>
            <p className="text-xs text-fg-tertiary">{blocked ?? "Read-only, on your own usage. An explanation, not a check."}</p>
          </div>
        )}
      </div>
    );
  }

  return (
    <section aria-label="Walkthrough" className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-hairline pr-2 pl-4 text-xs">
        <span className="shrink-0 font-medium text-fg" title={written.model ?? undefined}>Written by {agent}</span>
        {written.model && <code className="min-w-0 truncate font-mono text-[11px] text-fg-tertiary @max-[620px]:hidden">{written.model}</code>}
        {cost && run!.status === "idle" && <span className="min-w-0 truncate text-fg-tertiary" title={`What ${agent} reported this walkthrough cost: ${cost}`}>{cost}</span>}
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {!editing && <Button size="sm" variant="quiet" disabled={stale} title={stale ? "Written for an earlier version of the change" : "Edit it, then copy it for a pull request’s description"}
            onClick={() => setEditing(true)}><Copy size={12} aria-hidden /><span className="@max-[500px]:sr-only">Copy as Markdown</span></Button>}
          {!stale && !busy && <Button size="sm" variant="plain" disabled={!!blocked} title={blocked ?? "Write it again"} onClick={start}><RotateCw size={12} aria-hidden /><span className="@max-[620px]:sr-only">Write it again</span></Button>}
          {!busy && <Tooltip><button type="button" className={ICON_BUTTON} aria-label="Clear the walkthrough" onClick={() => store.walkthroughs.clear(target)}><X size={13} aria-hidden /></button></Tooltip>}
        </span>
      </div>
      {progress}{ended}
      {stale && (
        <div role="status" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-hairline px-4 py-2 text-xs">
          <StatusDot tone="waiting" word="Written for an earlier version" />
          <span className="text-fg-secondary">{busy ? "A new one is on its way." : blocked ?? "The change has moved on. These are the lines it was written for."}</span>
          {!busy && <Button size="sm" variant="quiet" className="ml-auto" disabled={!!blocked} onClick={start}>Write it again</Button>}
        </div>
      )}
      {!stale && run!.now === "unknown" && (
        <p role="status" className="shrink-0 border-b border-hairline px-4 py-2 text-xs text-warning">The change can’t be read now, so Vix Code can’t tell whether this is still about it.</p>
      )}
      {editing && !stale ? <MarkdownDraft written={written} close={() => setEditing(false)} /> : 
        <Story written={written} lanes={lanes} turn={target.scope === "turn" ? target.turn : null} first={first} />}
    </section>
  );
}

/** The walkthrough as Markdown, for the person to edit: it goes nowhere until they copy it, and only to the clipboard. */
function MarkdownDraft({ written, close }: { written: Written; close: () => void }) {
  const [text, setText] = useState(() => walkthroughMarkdown(written.change, written.steps));
  const { copied, copy } = useCopy(text);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Button size="sm" variant="plain" onClick={close}><ArrowLeft size={12} aria-hidden />Back to the steps</Button>
        <span className="text-fg-secondary">Edit it before you copy it.</span>
        <Button size="sm" variant="quiet" className="ml-auto" disabled={!text.trim()} onClick={copy}>
          {copied ? <><Check size={12} aria-hidden />Copied</> : <><Copy size={12} aria-hidden />Copy</>}
        </Button>
      </div>
      <textarea autoFocus aria-label="Walkthrough as Markdown" spellCheck value={text} onChange={(event) => setText(event.target.value)}
        className={`${FIELD} min-h-0 w-full flex-1 resize-none py-2 font-mono text-xs leading-[1.6]`} />
    </div>
  );
}

/** The reading itself: the entries in order, then the chosen one with its lines. Entry 0 is what nobody explained. */
function Story({ written, lanes, turn, first }: { written: Written; lanes: readonly Lane[]; turn: number | null; first: number | null }) {
  const { change, steps, dropped } = written;
  const left = useMemo(() => unexplained(change, steps), [change, steps]);
  const leftWords = unexplainedWords(left);
  const entries = [...(leftWords ? [0] : []), ...steps.map((step) => step.number)];
  const [chosen, setChosen] = useState(first ?? entries[0] ?? 0);
  // A new walkthrough of the change opens at its own start.
  const last = useRef(written);
  useEffect(() => {
    if (last.current !== written) setChosen(entries[0] ?? 0);
    last.current = written;
  }, [written]); // eslint-disable-line react-hooks/exhaustive-deps
  const at = Math.max(0, entries.indexOf(chosen));
  const step = steps.find((each) => each.number === entries[at]);
  const scroll = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const open = (number: number) => {
    setChosen(number);
    if (scroll.current) scroll.current.scrollTop = 0;
    list.current?.querySelector(`[data-entry="${number}"]`)?.scrollIntoView({ block: "nearest" });
  };
  const parts = useMemo(() => new Map(change.files.map((part) => [part.path, part])), [change]);
  const covered = step ? step.files : left.files;
  const row = "flex min-h-7 w-full min-w-0 items-center gap-2 rounded-row px-2 text-left text-[13px] outline-none hover:bg-hover focus-visible:shadow-[inset_0_0_0_2px_var(--vx-focus)] aria-[current]:bg-selection";
  return <>
    <ol ref={list} aria-label="Steps" className="max-h-[36%] shrink-0 overflow-y-auto px-2 py-1.5">
      {leftWords && (
        <li>
          <button type="button" data-entry={0} aria-current={!step ? "step" : undefined} className={row} onClick={() => open(0)}>
            <span aria-hidden className="w-5 shrink-0 text-center font-mono text-[11px] text-warning">?</span>
            <span className="shrink-0 font-medium text-fg">Not explained</span>
            <span className="min-w-0 truncate text-xs text-warning tabular-nums">{leftWords}</span>
          </button>
        </li>
      )}
      {steps.map((each) => (
        <li key={each.number}>
          <button type="button" data-entry={each.number} aria-current={each === step ? "step" : undefined} className={row} onClick={() => open(each.number)}>
            <span className={`w-5 shrink-0 text-center font-mono text-[11px] tabular-nums ${each === step ? "text-accent" : "text-fg-tertiary"}`}>{each.number}</span>
            <span className="min-w-0 flex-1 truncate text-fg"><InlineMarkdown text={each.title} compact /></span>
            <span className="shrink-0 text-xs text-fg-tertiary tabular-nums">{each.files.length === 1 ? splitPath(each.files[0]!.path)[1] : `${each.files.length} files`}</span>
          </button>
        </li>
      ))}
    </ol>
    {(dropped > 0 || change.truncated) && (
      <p className="shrink-0 px-4 pb-2 text-xs text-fg-tertiary">
        {[
          dropped > 0 && `${dropped === 1 ? "1 step was left out: its lines aren’t" : `${dropped} steps were left out: their lines aren’t`} in this change, or couldn’t be read.`,
          change.truncated && "Only part of the change could be read, so files past it aren’t counted here.",
        ].filter(Boolean).join(" ")}
      </p>
    )}
    <div className="flex h-9 shrink-0 items-center gap-2 border-y border-hairline bg-surface-chrome pr-2 pl-4 text-xs">
      <span aria-live="polite" className="font-medium text-fg tabular-nums">{step ? `Step ${step.number} of ${steps.length}` : "Not explained"}</span>
      <div className="ml-auto flex">
        <Tooltip><button type="button" className={ICON_BUTTON} aria-disabled={at === 0} aria-label="Previous step"
          onClick={() => at > 0 && open(entries[at - 1]!)}><ChevronLeft size={15} aria-hidden /></button></Tooltip>
        <Tooltip><button type="button" className={ICON_BUTTON} aria-disabled={at >= entries.length - 1} aria-label="Next step"
          onClick={() => at < entries.length - 1 && open(entries[at + 1]!)}><ChevronRight size={15} aria-hidden /></button></Tooltip>
      </div>
    </div>
    <div ref={scroll} className="selectable min-h-0 flex-1 overflow-auto">
      <div className="flex max-w-[720px] flex-col gap-1 px-4 pt-3 pb-2 text-[13px]">
        {step ? <>
          <h3 className="font-medium text-fg"><InlineMarkdown text={step.title} /></h3>
          <div className="text-fg-secondary"><Markdown text={step.why} /></div>
        </> : (
          <p className="text-fg-secondary">
            {left.lines === left.of && left.of > 0 ? "No step covers any changed line." : "No step covers these lines. Read them yourself, or ask the agent about them."}
          </p>
        )}
      </div>
      {covered.map((file, index) => (
        <FileLines key={`${entries[at]}:${file.path}`} part={parts.get(file.path)!} lines={file} written={written} current={step?.number ?? null}
          lanes={lanes} turn={turn} start={index < OPEN_FILES} go={open} />
      ))}
      {!step && left.noLines.map((part) => (
        <div key={part.path} className="flex min-h-8 min-w-0 items-center gap-2 border-t border-hairline px-4 text-xs">
          <PathWords path={part.path} />
          <span className="ml-auto shrink-0 text-fg-tertiary">{part.from ? `Renamed from ${splitPath(part.from)[1]}` : REASON[part.reason!] ?? "No changed lines to show"}</span>
        </div>
      ))}
    </div>
  </>;
}

function PathWords({ path }: { path: string }) {
  const [folder, name] = splitPath(path);
  return <code className="min-w-0 truncate font-mono text-[11px]" title={path}><span className="text-fg-tertiary">{folder}</span><span className="text-fg">{name}</span></code>;
}

/** One file of an entry: its lines, and who changed it when the lane's own record says. */
function FileLines({ part, lines, written, current, lanes, turn, start, go }: {
  part: ChangePart; lines: CoveredFile; written: Written; current: number | null; lanes: readonly Lane[]; turn: number | null; start: boolean; go: (step: number) => void;
}) {
  const [shown, setShown] = useState(start);
  const hunks = useMemo(() => excerpt(part.hunks, lines), [part, lines]);
  const steps = useMemo<LineSteps>(() => ({ by: stepsByLine(written.steps, part.path), current, titles: written.steps.map((step) => step.title), go }), [written, part.path, current]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="border-t border-hairline [&_section:last-child]:border-b-0">
      <button type="button" aria-expanded={shown} onClick={() => setShown(!shown)}
        className="flex min-h-8 w-full min-w-0 items-center gap-2 px-4 text-left text-xs outline-none hover:bg-hover focus-visible:shadow-[inset_0_0_0_2px_var(--vx-focus)]">
        <ChevronRight size={12} aria-hidden className={`shrink-0 text-fg-tertiary ${shown ? "rotate-90" : ""}`} />
        <PathWords path={part.path} />
        <span className="ml-auto max-w-[45%] shrink-0 truncate text-fg-tertiary tabular-nums" title={coveredWords(lines)}>{coveredWords(lines)}</span>
      </button>
      {shown && <>
        <Provenance path={part.path} lanes={lanes} turn={turn} />
        <div className="font-mono text-xs leading-[21px]">
          <DiffLines path={part.path} hunks={hunks} remarks={NONE} split={false} ignoreSpace={false} drafts={NO_DRAFTS} add={nothing} steps={steps} />
        </div>
      </>}
    </div>
  );
}
const NO_ITEMS = { items: [] }, NONE = {}, NO_DRAFTS: never[] = [], nothing = () => {};

/** Whose turn changed the file and the message it answered, from the lanes' own checkpoints. Nothing when they don't say. */
function Provenance({ path, lanes, turn }: { path: string; lanes: readonly Lane[]; turn: number | null }) {
  const [state, store] = useStore();
  useEffect(() => {
    for (const { threadId, thread } of lanes) {
      const kept = state.checkpoints[threadId];
      if (thread && !thread.cloud && !kept?.turns && !kept?.unsupported) void store.checkpoints.load(threadId);
    }
  }, [lanes.map((lane) => lane.threadId).join(",")]); // eslint-disable-line react-hooks/exhaustive-deps
  const said = lanes.flatMap((lane) => fileTurns(lane.thread ?? NO_ITEMS, state.checkpoints[lane.threadId]?.turns ?? undefined, path)
    .filter((each) => turn === null || each.turn === turn).map((each) => ({ ...each, name: lane.name, id: lane.threadId })));
  if (!said.length) return null;
  return (
    <ul aria-label="Who changed this file" className="px-4 pb-1.5 text-xs text-fg-tertiary">
      {said.slice(0, 3).map((each) => (
        <li key={`${each.id}:${each.turn}`} className="truncate" title={each.message ?? undefined}>
          Changed in {each.name}’s turn {each.turn}{each.message && <>, after {each.planner ? "the plan’s message " : ""}“{each.message}”</>}
          {each.more > 0 && ` and ${each.more} more ${each.more === 1 ? "message" : "messages"}`}
        </li>
      ))}
      {said.length > 3 && <li>And in {said.length - 3} earlier {said.length === 4 ? "turn" : "turns"}</li>}
    </ul>
  );
}
