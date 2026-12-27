import { useWindow } from "@vixentio/ui/window";
import { Button, StatusDot } from "@vixentio/ui";
import { Ban, ChevronRight, Eye, Gauge, Hourglass, MessageSquare, Square, type LucideIcon } from "lucide-react";
import { useEffect, useState } from "react";

import {
  budgetLine, coordinatorState, endWords, entryWords, type Coordinator, type CoordinatorEntry,
} from "../model/coordinator.ts";
import type { Request } from "../model/request.ts";
import { COPYABLE, CopyMessage } from "./CopyMessage.tsx";
import { MessageTime } from "./Events.tsx";
import { LiveReply } from "./LiveReply.tsx";
import { Markdown } from "./Markdown.tsx";
import { RequestTalk } from "./RequestTalk.tsx";
import { rightPanel } from "./rightPanel.ts";
import { Voice } from "./Voice.tsx";
import { useStore } from "./useStore.ts";

/** The minutes it has used move on while it runs; a minute is the budget's unit, so a few seconds' lag is fine. */
function useNow(running: boolean) {
  const win = useWindow();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => { if (!win.document.hidden) setNow(Date.now()); }, 5000);
    return () => window.clearInterval(timer);
  }, [running, win]);
  return now;
}

const ICONS: Partial<Record<string, LucideIcon>> = {
  read_lane: Eye, wait: Hourglass, stop_lane: Square, message_lane: MessageSquare, start_lane: Ban,
};

/** A row of what it did: a quiet line with its mark, red when it didn't happen. */
function Row({ entry, request }: { entry: Exclude<CoordinatorEntry, { kind: "message" }>; request: Request }) {
  const [, store] = useStore();
  const words = entryWords(entry, request.lanes);
  // A lane that couldn't start is a failure; a call it wasn't allowed (a limit, a lane that had stopped) only didn't happen.
  const failed = entry.kind === "laneFailed";
  const refused = (entry.kind === "tool" && !entry.ok) || (entry.kind === "sent" && !!entry.queued);
  const Icon = entry.kind === "limit" ? Gauge : entry.kind === "sent" ? MessageSquare : entry.kind === "laneFailed" ? Ban
    : entry.kind === "tool" ? (entry.ok ? ICONS[entry.tool] ?? Eye : Ban) : null;
  const lane = "lane" in entry && entry.lane ? request.lanes.find((each) => each.threadId === entry.lane) : undefined;
  const line = (
    <>
      {Icon && <Icon size={14} aria-hidden className={`shrink-0 ${failed ? "text-danger" : refused ? "text-warning" : "text-fg-tertiary"}`} />}
      <span className={`min-w-0 truncate ${failed ? "text-danger" : ""}`} title={words}>{words}</span>
      <span className="sr-only"><MessageTime at={entry.at} /></span>
    </>
  );
  const row = "flex min-h-7 min-w-0 items-center gap-2 rounded-row px-1 -mx-1 text-[13px] text-fg-secondary";
  // A row about one of its lanes opens that agent on the right.
  return lane ? (
    <button type="button" className={`${row} w-[calc(100%+0.5rem)] text-left hover:bg-hover hover:text-fg`} onClick={() => rightPanel.openAgent(store, request.id, lane.threadId)}>{line}</button>
  ) : <div className={row}>{line}</div>;
}

/** How it ended, or its budget and Stop while it runs. */
function Footer({ request, coordinator }: { request: Request; coordinator: Coordinator }) {
  const [, store] = useStore();
  const now = useNow(coordinator.state !== "ended");
  const state = coordinatorState(coordinator);
  const ending = endWords(coordinator);
  const lastWords = coordinator.entries.findLast((entry) => entry.kind === "message");
  const summary = coordinator.end?.summary && (lastWords?.kind !== "message" || lastWords.text.trim() !== coordinator.end.summary.trim())
    ? coordinator.end.summary : null;
  const cost = coordinator.end?.usage?.costUSD;
  if (coordinator.state === "ended") {
    return (
      <div className={`text-xs text-fg-secondary ${coordinator.entries.length || request.lanes.length ? "mt-3 border-t border-hairline pt-3" : "mt-1"}`}>
        {summary && <div className={`mb-2 ${COPYABLE}`}><Markdown className="selectable md-talk text-[13px] text-fg" text={summary} /><CopyMessage text={summary} /></div>}
        <p role="status" className="flex items-baseline gap-2">
          {/* The sentence says what the word would: the dot keeps the state's colour, the word is for screen readers. */}
          <StatusDot {...state} className="shrink-0" wordClassName="sr-only" />
          <span className={`selectable min-w-0 ${state.tone === "failed" ? "text-danger" : ""}`}>{ending}</span>
        </p>
        <p className="mt-1 flex flex-wrap items-center gap-x-2 text-fg-tertiary">
          {coordinator.end?.reason !== "notStarted" && <span className="tabular-nums">{budgetLine(coordinator, now)}</span>}
          {coordinator.model && <><span aria-hidden>·</span><code className="font-mono text-[11px]">{coordinator.model}</code></>}
          {cost !== undefined && <><span aria-hidden>·</span><span><span className="font-mono text-[11px] tabular-nums">${cost.toFixed(2)}</span> as Claude Code reported it</span></>}
        </p>
      </div>
    );
  }
  const busy = !!coordinator.stopping;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-hairline pt-3 text-xs text-fg-secondary">
      <StatusDot {...state} className="shrink-0" />
      <span className="min-w-0 tabular-nums" aria-label={`Budget: ${budgetLine(coordinator, now)}`}>{budgetLine(coordinator, now)}</span>
      <span className="ml-auto flex shrink-0 items-center gap-1.5">
        <Button size="sm" variant="quiet" disabled={busy} title="Stop the coordinator; its agents keep working"
          onClick={() => void store.stopCoordinator(request.id, "keep")}>
          {coordinator.stopping === "keep" ? "Stopping…" : "Stop"}
        </Button>
        <Button size="sm" variant="plain" disabled={busy} title="Stop the coordinator and every agent it started; their changes are kept"
          onClick={() => void store.stopCoordinator(request.id, "stop")}>
          {coordinator.stopping === "stop" ? "Stopping…" : "Stop with its agents"}
        </Button>
      </span>
    </div>
  );
}

/** What it did between two of its messages, folded into one quiet line; what didn't happen always shows. */
function Steps({ entries, request }: { entries: Exclude<CoordinatorEntry, { kind: "message" }>[]; request: Request }) {
  const loud = entries.filter((entry) => entry.kind === "laneFailed" || entry.kind === "limit" || (entry.kind === "tool" && !entry.ok));
  // That an agent started is in the request's progress, with the others (RunProgress).
  const quiet = entries.filter((entry) => !loud.includes(entry) && entry.kind !== "lane");
  return <>
    {quiet.length > 0 && (
      <details className="group/steps">
        <summary className="flex h-7 w-fit items-center gap-1 text-fg-secondary hover:text-fg">
          {quiet.length} {quiet.length === 1 ? "step" : "steps"}<ChevronRight size={13} aria-hidden className="text-fg-tertiary transition-transform duration-150 group-open/steps:rotate-90" />
        </summary>
        <ol>{quiet.map((entry) => <li key={entry.id}><Row entry={entry} request={request} /></li>)}</ol>
      </details>
    )}
    {loud.length > 0 && <ol>{loud.map((entry) => <li key={entry.id}><Row entry={entry} request={request} /></li>)}</ol>}
  </>;
}

/** Its messages, each with the steps after it. */
function parts(entries: readonly CoordinatorEntry[]) {
  const all: { key: string; at: number; text: string | null; steps: Exclude<CoordinatorEntry, { kind: "message" }>[] }[] = [];
  for (const entry of entries) {
    if (entry.kind === "message") all.push({ key: entry.id, at: entry.at, text: entry.text, steps: [] });
    else if (all.length) all.at(-1)!.steps.push(entry);
    else all.push({ key: entry.id, at: entry.at, text: null, steps: [entry] });
  }
  return all;
}

/** A coordinated request's conversation (design § 20.5): the coordinator's words as Vix Code's, what it did folded under
 *  them, the person's messages and the agents' news among them, then its budget and Stop, and how it ended. */
export function CoordinatorPlan({ request }: { request: Request }) {
  const coordinator = request.coordinator;
  if (!coordinator) return null;
  const waits = coordinator.entries.length ? null : coordinator.state === "starting" ? "Starting Claude Code…" : coordinator.state === "running" ? "Reading the request…" : null;
  const said = parts(coordinator.entries).filter(({ text, steps }) => text !== null || steps.some((step) => step.kind !== "lane")).map(({ key, at, text, steps }) => ({ id: key, at, node: <>
    {text !== null && <div className={COPYABLE}><Markdown className="selectable md-talk" text={text} /><CopyMessage text={text} /></div>}
    {steps.length > 0 && <Steps entries={steps} request={request} />}
  </> }));
  return <>
    {(waits || !said.length) && <li className="message"><Voice at={coordinator.startedAt} />{waits && <p role="status" className="text-fg-secondary">{waits}</p>}</li>}
    <RequestTalk request={request} said={said} continued={!!waits || !said.length} />
    <li className="message empty:hidden"><LiveReply of={coordinator.id} /></li>
    <li className="message"><Footer request={request} coordinator={coordinator} /></li>
  </>;
}
