import { Button, OBJECT, StateGlyph, type GlyphKind } from "@vixentio/ui";
import { ChevronRight, ExternalLink } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { laneFeature } from "../model/engineFeatures.ts";
import { cutOff, isOver, making, passing, stoppable, type Verdict } from "../model/finish.ts";
import { stateOf, unconfirmed, wordsOn, type Finding, type FindingState } from "../model/findings.ts";
import { plainLine } from "../model/markdown.ts";
import { MARK, requestProgress, type Progress, type Stage, type StageID } from "../model/requestProgress.ts";
import { laneStage, laneStateWord, missed, type Lane, type Request } from "../model/request.ts";
import { taskStatusWord } from "../model/words.ts";
import { Markdown } from "./Markdown.tsx";
import { useAppeared } from "./motion.ts";
import { rightPanel } from "./rightPanel.ts";
import { stuckAgent } from "./stuck.ts";
import { StuckButtons } from "./StuckAgent.tsx";
import { PlanCost } from "./PlanCost.tsx";
import { toMessageBox } from "./messageBox.ts";
import { useActions, useStoreValue } from "./useStore.ts";

const names = new Intl.ListFormat("en", { type: "conjunction" });
const ROW = "flex min-h-8 w-full min-w-0 items-center gap-2.5 px-3 text-left";
const INNER = "flex min-h-7 w-full min-w-0 items-center gap-2.5 rounded-row px-2 -mx-2 text-left text-xs";

/** Where a request several agents work on stands: one block for the whole of it, changed in place and never said again.
 *  Each stage opens to what is behind it: the tasks, the agents and what they handed on, the files that were settled, the
 *  checks. Once everything is done it's one line, and so is one of an earlier message (`past`), however that ended. */
export function RunProgress({ request, past = false }: { request: Request; past?: boolean }) {
  const store = useActions(), engine = useStoreValue((state) => state.engine), environments = useStoreValue((state) => state.environments);
  const finish = request.finish;
  // Its app may be a newer one's by now.
  const env = finish && !past ? environments.lanes[finish.app] : undefined;
  const progress = requestProgress(request, env, laneFeature(engine, "finishedApp"));
  const [open, setOpen] = useState<Partial<Record<StageID | "all", boolean>>>({});
  const entering = useAppeared(!!progress);
  const id = useId();
  if (!progress) return null;
  const { stages, summary } = progress;
  const settled = progress.settled || past;
  const ended = progress.settled ? "review" : (["failed", "needs-you", "paused"] as const).find((mark) => stages.some((stage) => stage.mark === mark)) ?? "paused";
  const whole = !settled || !!open.all;
  // Who was left out stays named while the others go on.
  const stuck = [...progress.stuck, ...progress.lanes.filter((lane) => lane.leftOut && !progress.stuck.includes(lane))];
  const now = stages.findLast(({ mark }) => mark !== "waiting") ?? stages[0]!;
  const toggle = (stage: StageID | "all", is: boolean) => setOpen({ ...open, [stage]: !is });
  const busy = !past && (making(finish) || passing(finish) || progress.replying);
  return (
    <li className={`message ${entering ? "animate-vx-enter" : ""}`} data-find-skip="" aria-live="off">
      {/* The one line a screen reader hears when the stage changes, not every row of it. */}
      {!past && <p role="status" className="sr-only">{settled ? summary : [now.label, now.note, now.count].filter(Boolean).join(", ")}</p>}
      <div className={`${OBJECT} @container py-1 text-[13px]`}>
        {settled && (
          <button type="button" className={`${ROW} text-fg-secondary hover:text-fg`} aria-expanded={whole} aria-controls={id} onClick={() => toggle("all", whole)}>
            <StateGlyph kind={past && ended === "needs-you" ? "paused" : ended} />
            <span className="min-w-0 flex-1 truncate">{summary}</span>
            <Chevron open={whole} />
          </button>
        )}
        {whole && (
          <ol id={id} className={settled ? "mt-1 border-t border-hairline pt-1 animate-vx-fade" : undefined}>
            {stages.map((stage) => {
              const inside = insideOf(stage.id, progress, request, past);
              // What went wrong and what is being checked is read without a press; the rest is one away.
              const shown = !!inside && (open[stage.id] ?? (stage.id === "check" && (finish?.phase === "checking" || stage.mark === "needs-you" || stage.mark === "failed") || (stage.id === "join" && progress.replying) || (stage.id === "review" && stage.mark === "needs-you")));
              const here = busy && stage.mark === "running";
              return (
                <li key={stage.id}>
                  <div className="flex items-center">
                    <Line stage={stage} open={shown} toggle={inside ? () => toggle(stage.id, shown) : undefined} controls={`${id}-${stage.id}`} />
                    {here && stage.id === "check" && env?.state === "running" && finish?.phase !== "fixing" && (
                      <Button size="sm" variant="plain" className="shrink-0" title="Open the app" onClick={() => void store.apps.tryIt(request.id)}><ExternalLink size={12} aria-hidden /><span className="@max-md:sr-only">Open the app</span></Button>
                    )}
                    {here && <Button size="sm" variant="plain" className="mr-1.5 shrink-0" title="Stop this. Everyone’s work stays as it is." onClick={(event) => { toMessageBox(event.currentTarget); void (progress.replying ? store.stop(progress.pass!.threadId) : store.apps.stop(request.id)); }}>Stop</Button>}
                    {/* While the agents build, all of them at once: one alone has its own Stop in the panel. */}
                    {!busy && !past && stage.id === "build" && stage.mark !== "waiting" && stoppable(request) && (
                      <Button size="sm" variant="plain" className="mr-1.5 shrink-0" title="Stop every agent. What they made stays." aria-label="Stop every agent" onClick={(event) => { toMessageBox(event.currentTarget); void store.stopAll(request.id); }}>Stop</Button>
                    )}
                  </div>
                  {stage.id === "build" && !shown && stuck.length > 0 && <Inside>{stuck.map((lane) => <Agent key={lane.id} lane={lane} request={request} past={past} />)}</Inside>}
                  {shown && <Inside id={`${id}-${stage.id}`}>{inside}</Inside>}
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </li>
  );
}

function Line({ stage, open, toggle, controls }: { stage: Stage; open: boolean; toggle?: () => void; controls: string }) {
  const quiet = stage.mark === "waiting";
  const inner = <>
    <StateGlyph kind={stage.mark} />
    <span className={`min-w-0 truncate ${quiet ? "text-fg-tertiary" : stage.mark === "failed" ? "text-danger" : "text-fg"}`}>{stage.label}</span>
    <span className="min-w-0 flex-1 truncate text-fg-secondary" title={stage.note || undefined}>{stage.note}</span>
    {stage.count && <span className={`shrink-0 text-xs tabular-nums ${quiet ? "text-fg-tertiary" : "text-fg-secondary"}`}>{stage.count}</span>}
    {toggle && <Chevron open={open} />}
  </>;
  return toggle
    ? <button type="button" className={`${ROW} group/line`} aria-expanded={open} aria-controls={controls} onClick={toggle}>{inner}</button>
    : <div className={ROW}>{inner}</div>;
}

const Chevron = ({ open }: { open: boolean }) => (
  <ChevronRight size={14} aria-hidden className={`shrink-0 text-fg-tertiary transition-transform duration-150 motion-reduce:transition-none ${open ? "rotate-90" : ""}`} />
);

/** Under a stage's line, level with its words. */
const Inside = ({ id, children }: { id?: string; children: ReactNode }) => <div id={id} className="pr-3 pb-1.5 pl-9 text-xs text-fg-secondary animate-vx-fade">{children}</div>;

function insideOf(stage: StageID, progress: Progress, request: Request, past: boolean): ReactNode {
  const { finish } = request;
  const agent = (lane: Lane) => <Agent key={lane.id} lane={lane} request={request} past={past} />;
  switch (stage) {
    case "plan": return <><ol className="flex flex-col">{progress.tasks.map((task) => {
      const after = [...new Set(task.lanes.flatMap((lane) => lane.dependsOn))].filter((name) => !task.lanes.some((lane) => lane.name === name));
      return (
        <li key={task.id} className="flex min-h-7 min-w-0 items-baseline gap-2 py-1">
          <span className="min-w-0 flex-1 text-fg">{task.title}</span>
          <span className="shrink-0 text-fg-tertiary">{[task.lanes.length > 1 ? `${task.lanes.length} agents` : "", after.length ? `after ${names.format(after)}` : ""].filter(Boolean).join(", ")}</span>
        </li>
      );
    })}</ol><Tries request={request} />{!!request.planCosts?.length && !past && <p className="mt-1.5 pb-1 text-fg-tertiary"><PlanCost request={request} /></p>}</>;
    case "build": return <>
      {progress.lanes.map(agent)}
      <Handovers request={request} />
    </>;
    case "review": return progress.findings.length ? <>
      {progress.findings.map((finding) => <Found key={finding.id} finding={finding} request={request} past={past} />)}
      {progress.rechecks.map(agent)}
    </> : null;
    case "join": {
      if (progress.replying) return agent(progress.pass!);
      const pass = progress.pass && (finish?.overlaps?.length || finish?.phase === "settling") ? progress.pass : undefined;
      if (!pass && !finish?.overlaps?.length && !finish?.kept?.length) return null;
      return <>
        {!!finish?.kept?.length && <p className="py-1">Several agents added to the same place in <Paths files={finish.kept} />. Both additions are kept.</p>}
        {!!finish?.overlaps?.length && <p className="py-1">Several agents changed the same lines in <Paths files={finish.overlaps} />.{pass ? " One more agent makes them work together." : ""}</p>}
        {pass && agent(pass)}
      </>;
    }
    case "check": {
      const pass = finish && finish.server !== undefined && finish.phase !== "settling" && (finish.rounds > (finish.overlaps?.length ? 1 : 0) || finish.tried) ? progress.pass : undefined;
      if (!progress.checks.length && !pass) return null;
      return <>
        {progress.checks.map((check) => <Check key={check.id} check={check} />)}
        {pass && agent(pass)}
      </>;
    }
  }
}

/** What the plan says to try once everyone's work is in one app. */
export function Tries({ request }: { request: Request }) {
  const tries = request.proposal?.status === "planned" ? request.proposal.tries : undefined;
  if (!tries?.length) return null;
  return <>
    <p className="mt-1.5">Once it’s all in one app, one agent tries:</p>
    <ul className="mt-0.5 list-disc pl-4">{tries.map((each) => <li key={each}>{each}</li>)}</ul>
  </>;
}

/** An agent of the request: its state in its shape and a word, and one press to its own conversation. */
function Agent({ lane, request, past }: { lane: Lane; request: Request; past: boolean }) {
  const store = useActions(), engine = useStoreValue((state) => state.engine);
  // Its part is done: the change is reviewed as one, once everybody's is.
  const { word, tone } = laneStage(lane, request.lanes) === "review" ? taskStatusWord("complete") : laneStateWord(lane, request.lanes);
  const failure = tone === "failed" ? lane.thread?.task?.failure?.message : undefined;
  const stuck = stuckAgent(request, lane, engine);
  return <>
    <button type="button" className={`${INNER} hover:bg-hover`} title="Open this agent’s work" onClick={() => rightPanel.openAgent(store, request.id, lane.threadId)}>
      <StateGlyph kind={lane.leftOut ? "draft" : missed(request, lane) ? "failed" : MARK[laneStage({ ...lane, gone: undefined }, request.lanes)]} />
      <span className="shrink-0 text-fg">{lane.name}</span>
      <span className={`min-w-0 flex-1 truncate text-right ${tone === "failed" ? "text-danger" : ""}`}>{failure || (lane.replaced ? "Replaced" : word)}</span>
    </button>
    {stuck && !past && !lane.leftOut && (stuck.waits || stuck.without || stuck.again) && (
      <div className="flex min-h-7 flex-wrap items-center justify-end gap-x-2 gap-y-1 pb-1 pl-6">
        {stuck.waits && <p className="min-w-0 flex-1 basis-32">{stuck.waits}</p>}
        <StuckButtons request={request} lane={lane} stuck={stuck} />
      </div>
    )}
  </>;
}

/** What agents passed on to the ones after them, folded: who had whose work, and the words that went with it. */
function Handovers({ request }: { request: Request }) {
  const [open, setOpen] = useState(false);
  const list = request.handoffs.filter(({ to }) => request.lanes.some((lane) => lane.name === to && lane.responsibility !== "integrate"));
  if (!list.length) return null;
  return <>
    <button type="button" className={`${INNER} hover:bg-hover`} aria-expanded={open} onClick={() => setOpen(!open)}>
      <Chevron open={open} /><span>{list.length === 1 ? "1 handover" : `${list.length} handovers`}</span>
    </button>
    {open && <ul className="pl-6">{list.map(({ from, to, summary }) => (
      <li key={`${from}:${to}`}>
        <details>
          <summary className="rounded-row py-1 hover:text-fg">{from} to {to}</summary>
          <Markdown className="selectable pb-2" text={summary || "No summary provided."} />
        </details>
      </li>
    ))}</ul>}
  </>;
}

const FOUND: Record<FindingState, { mark: GlyphKind; word: string }> = {
  reported: { mark: "waiting", word: "Found" }, assigned: { mark: "waiting", word: "Goes to its agent" }, queued: { mark: "waiting", word: "Goes to its agent" }, repairing: { mark: "running", word: "Being fixed" },
  fixed: { mark: "review", word: "Fixed" }, verified: { mark: "review", word: "Fixed and checked" }, rejected: { mark: "review", word: "Not a problem" }, left: { mark: "draft", word: "Left as it is" },
  asks: { mark: "needs-you", word: "For you to decide" }, open: { mark: "failed", word: "Not fixed" },
};

/** One thing a review found, and how it stands; a press shows where it is, what shows it and what came of it. */
function Found({ finding, request, past }: { finding: Finding; request: Request; past: boolean }) {
  const store = useActions(), [open, setOpen] = useState(false), id = useId();
  // Nobody is at it: whether it stays or is put right is the person's to say, here too.
  const yours = !past && !isOver(request) && ["asks", "open"].includes(stateOf(finding)), accept = unconfirmed(finding) ? "Accept it" : "Leave it";
  const { mark, word } = FOUND[stateOf(finding)], words = plainLine(wordsOn(finding)), by = finding.steps.at(-1)?.by, who = request.lanes.find(({ threadId, review }) => threadId === by && !review)?.name;
  return <>
    <button type="button" className={`${INNER} hover:bg-hover`} aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
      <StateGlyph kind={mark} />
      <span className="min-w-0 flex-1 truncate text-fg" title={finding.title}>{finding.title}</span>
      <span className="shrink-0">{word}</span>
      <Chevron open={open} />
    </button>
    {open && <dl id={id} className="selectable mb-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 pl-6 break-words animate-vx-fade">
      {finding.where && <><dt>Where</dt><dd className="font-mono text-[11px] text-fg">{finding.where}</dd></>}
      {finding.why && <><dt>Why</dt><dd className="whitespace-pre-wrap text-fg">{finding.why}</dd></>}
      {words && words !== finding.title && <><dt>{who ?? "Now"}</dt><dd className="whitespace-pre-wrap text-fg">{words}</dd></>}
    </dl>}
    {yours && <div className="flex min-h-7 items-center justify-end gap-2 pb-1 pl-6">
      <Button size="sm" variant="quiet" aria-label={`${accept}: ${finding.title}`} onClick={() => void store.decideFinding(request.id, finding.id, "leave")}>{accept}</Button>
      <Button size="sm" variant="quiet" aria-label={`Fix it: ${finding.title}`} onClick={() => void store.decideFinding(request.id, finding.id, "fix")}>Fix it</Button>
    </div>}
  </>;
}

const CHECK = {
  waiting: { mark: "waiting", word: "" }, running: { mark: "running", word: "Running" }, passed: { mark: "review", word: "Passed" },
  failed: { mark: "failed", word: "Failed" }, notRun: { mark: "waiting", word: "Not run" }, tooWide: { mark: "waiting", word: "Too wide" },
} as const;

/** One thing that was looked at, with its lines when it failed or couldn't be run. */
export function Check({ check }: { check: Verdict }) {
  const { mark } = CHECK[check.state], word = cutOff(check) ? "Took too long" : CHECK[check.state].word;
  const [open, setOpen] = useState<boolean | null>(null);
  const lines = check.state === "failed" || check.state === "notRun" ? check.lines : undefined;
  const shown = !!lines && (open ?? false);
  const row = <>
    <StateGlyph kind={mark} />
    <span className="shrink-0 text-fg">{check.label}</span>
    <span className="min-w-0 flex-1 truncate font-mono text-[11px]">{check.detail}</span>
    <span className={`shrink-0 tabular-nums ${check.state === "failed" ? "text-danger" : ""}`}>{check.id === "page" && check.state === "notRun" ? (check.detail ? "" : "Not looked at") : word}{check.seconds !== undefined && (check.state === "passed" || check.state === "failed") ? (check.seconds < 1 ? " in under a second" : ` in ${Math.round(check.seconds)}s`) : ""}</span>
    {lines && <Chevron open={shown} />}
  </>;
  return <>
    {lines ? <button type="button" className={`${INNER} hover:bg-hover`} aria-expanded={shown} onClick={() => setOpen(!shown)}>{row}</button> : <div className={INNER}>{row}</div>}
    {shown && <pre className="selectable my-1 max-h-56 overflow-auto rounded-control bg-surface-chrome px-3 py-2 font-mono text-[11px] whitespace-pre-wrap">{lines!.join("\n")}</pre>}
  </>;
}

const Paths = ({ files }: { files: readonly string[] }) => <>{files.slice(0, 4).map((file, index) => (
  <span key={file}>{index ? ", " : ""}<code className="font-mono text-[11px] text-fg">{file}</code></span>
))}{files.length > 4 ? ` and ${files.length - 4} more` : ""}</>;
