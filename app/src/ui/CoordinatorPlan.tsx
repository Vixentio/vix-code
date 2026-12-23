import { useWindow } from "@vixentio/ui/window";
import { Button, StatusDot } from "@vixentio/ui";
import { Ban, Eye, Gauge, Hourglass, MessageSquare, Square, type LucideIcon } from "lucide-react";
import { useEffect, useState } from "react";

import {
  budgetLine, coordinatorState, endWords, entryWords, type Coordinator, type CoordinatorEntry,
} from "../model/coordinator.ts";
import type { Request } from "../model/request.ts";
import { requestLayout } from "../store.ts";
import { AgentMark, ProductMark } from "./AgentMarks.tsx";
import { MessageTime } from "./Events.tsx";
import { canUseGrid, ViewSwitch } from "./grid/index.ts";
import { Markdown } from "./Markdown.tsx";
import { useAppeared } from "./motion.ts";
import { LiveLane, PlanHeading, PlanRows } from "./RequestPlan.tsx";
import { planColumns } from "./selectors.ts";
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

/** A row of what it did: a quiet line with its mark (the agent's for a lane it started), red when it didn't happen. */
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
      {entry.kind === "lane" ? <ProductMark kind={entry.agent} size={14} />
        : Icon && <Icon size={14} aria-hidden className={`shrink-0 ${failed ? "text-danger" : refused ? "text-warning" : "text-fg-tertiary"}`} />}
      <span className={`min-w-0 truncate ${failed ? "text-danger" : ""}`} title={words}>{words}</span>
      <span className="sr-only"><MessageTime at={entry.at} /></span>
    </>
  );
  const row = "flex min-h-7 min-w-0 items-center gap-2 rounded-row px-1 -mx-1 text-[13px] text-fg-secondary";
  // A row about one of its lanes opens that lane beside these words.
  return lane ? (
    <button type="button" className={`${row} w-[calc(100%+0.5rem)] text-left hover:bg-hover hover:text-fg`} onClick={() => store.follow(request.id, lane.threadId)}>{line}</button>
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
        {summary && <Markdown className="selectable md-talk mb-2 text-[13px] text-fg" text={summary} />}
        <p role="status" className="flex items-baseline gap-2">
          {/* The sentence says what the word would: the dot keeps the state's colour, the word is for screen readers. */}
          <StatusDot {...state} className="shrink-0" wordClassName="sr-only" />
          <span className={`min-w-0 ${state.tone === "failed" ? "text-danger" : ""}`}>{ending}</span>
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
        <Button size="sm" variant="quiet" disabled={busy} title="Stop the coordinator; its lanes keep working"
          onClick={() => void store.stopCoordinator(request.id, "keep")}>
          {coordinator.stopping === "keep" ? "Stopping…" : "Stop"}
        </Button>
        <Button size="sm" variant="plain" disabled={busy} title="Stop the coordinator and every lane it started; their changes are kept"
          onClick={() => void store.stopCoordinator(request.id, "stop")}>
          {coordinator.stopping === "stop" ? "Stopping…" : "Stop with lanes"}
        </Button>
      </span>
    </div>
  );
}

/** A coordinated request's left side (design § 20.5): the coordinator's words, its plan first, what it did with its tools,
 *  the lanes it runs as rows that open them beside it, its budget and Stop, and how it ended. */
export function CoordinatorPlan({ request }: { request: Request }) {
  const [state, store] = useStore();
  const coordinator = request.coordinator;
  const lanesArrived = useAppeared(request.lanes.length > 0);
  if (!coordinator) return null;
  const canGrid = canUseGrid(request.lanes.length);
  const columns = planColumns(request);
  const count = request.lanes.length;
  return (
    <li className="message">
      {/* Its voice after the person's: a quiet line in ink with the Claude mark. */}
      <p className="mb-1.5 flex items-center gap-1.5 text-xs text-fg-secondary"><AgentMark />Claude · coordinates
        <span className="sr-only"><MessageTime at={coordinator.startedAt} /></span></p>
      {coordinator.state === "starting" && !coordinator.entries.length && (
        <p role="status" className="text-fg-secondary">Starting Claude Code…</p>
      )}
      {coordinator.state === "running" && !coordinator.entries.length && (
        <p role="status" className="text-fg-secondary">Reading the request…</p>
      )}
      {coordinator.entries.length > 0 && (
        <ol className="flex flex-col">
          {coordinator.entries.map((entry) => (
            <li key={entry.id} className={entry.kind === "message" ? "my-1.5" : ""}>
              {entry.kind === "message" ? <Markdown className="selectable md-talk" text={entry.text} /> : <Row entry={entry} request={request} />}
            </li>
          ))}
        </ol>
      )}
      {count > 0 && <>
        <PlanHeading title="Lanes" count={`${count} ${count === 1 ? "lane" : "lanes"}`}>
          {canGrid && <ViewSwitch className="ml-auto" view={requestLayout(state, request.id)} available={canGrid} onChange={(next) => store.setLayout(request.id, next)} />}
        </PlanHeading>
        <PlanRows columns={columns} entering={lanesArrived} cards>
          {request.lanes.map((lane) => <LiveLane key={lane.id} request={request} lane={lane} columns={columns} />)}
        </PlanRows>
      </>}
      <Footer request={request} coordinator={coordinator} />
    </li>
  );
}
