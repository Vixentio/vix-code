import { useWindow } from "@vixentio/ui/window";
import { BusyRing, CardState, OBJECT, StatusDot } from "@vixentio/ui";
import {
  AlertCircle,
  Ban,
  CircleHelp,
  Cloud,
  FileCode2,
  FilePenLine,
  Globe,
  Hourglass,
  Info,
  Laptop,
  LayoutGrid,
  Maximize2,
  Monitor,
  Search,
  SquareTerminal,
  Wrench,
} from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { agentName } from "../../model/agents.ts";
import type { Lane } from "../../model/request.ts";
import { WorkerHeader } from "../WorkerHeader.tsx";
import type { Thread } from "../../model/thread.ts";
import { toolParts } from "../../model/toolLine.ts";
import { workerTask } from "../../model/worker.ts";
import { EmptyState } from "../EmptyState.tsx";
import { EnvironmentTile } from "../Environment.tsx";
import { LaneFaces } from "../Team.tsx";
import { ProductMark } from "../AgentMarks.tsx";
import { gridColumnsFor, gridLayout, moveGridFocus } from "./layout.ts";
import {
  formatNameList,
  laneSummary,
  type ActivityLine,
  type AgentKind,
  type HostKind,
  type LaneSummary,
  type LaneSummaryOptions,
} from "./summary.ts";
import "./grid.css";

export interface GridLane {
  lane: Lane;
  /** Optional thread override; defaults to `lane.thread`. */
  thread?: Thread | null;
  host?: LaneSummaryOptions["host"];
  agentKind?: AgentKind | null;
  cost?: string | null;
  branch?: string | null;
}

export type GridLaneInput = Lane | GridLane;

export interface GridViewProps {
  lanes: readonly GridLaneInput[];
  focusedId: string | null;
  onFocus: (laneId: string) => void;
  onOpen: (laneId: string) => void;
  /** Optional clock override for deterministic rendering; ticks live when omitted. */
  now?: number;
  /** The window's own controls (Review, the request's menu): the panes' strips are the window's top row, so these end
   *  the strip of the pane at the top right. */
  trailing?: ReactNode;
  /** A race's lanes each ran the request's own words: no plan heads their panes. */
  race?: boolean;
  className?: string;
}

function normalizeEntry(entry: GridLaneInput): GridLane {
  if ("lane" in entry) return entry;
  return { lane: entry };
}

function HostIcon({ kind }: { kind: HostKind }) {
  if (kind === "cloud") return <Cloud size={13} aria-hidden className="shrink-0" />;
  if (kind === "computer") return <Monitor size={13} aria-hidden className="shrink-0" />;
  return <Laptop size={13} aria-hidden className="shrink-0" />;
}

/** One line of the conversation's tail, as round 1's conversation draws it: a tool as a quiet row (an icon, the verb,
 *  its target in mono; a ring while it runs), the agent's words as plain text, a question in the warning colour. */
function TailRow({ line }: { line: ActivityLine }) {
  const bad = line.outcome === "Denied" || line.outcome === "Failed";
  if (line.kind === "agent") {
    return <li className="line-clamp-2 min-w-0 py-1 text-[13px] leading-5 text-fg" title={line.text}>{line.text}</li>;
  }
  if (line.kind === "question") {
    return (
      <li className="flex min-h-7 min-w-0 items-center gap-2 text-[13px] text-fg-secondary">
        <CircleHelp size={14} aria-hidden className="shrink-0 text-fg-tertiary" />
        <span className="min-w-0 truncate" title={line.text}>{line.text}</span>
      </li>
    );
  }
  if (line.kind === "notice") {
    return (
      <li className={`flex min-h-7 min-w-0 items-center gap-2 text-[13px] ${bad ? "text-danger" : "text-fg-secondary"}`}>
        {bad ? <AlertCircle size={14} aria-hidden className="shrink-0" /> : <Info size={14} aria-hidden className="shrink-0 text-fg-tertiary" />}
        <span className="min-w-0 truncate" title={line.text}>{line.text}</span>
      </li>
    );
  }
  const { action, target, browser } = toolParts(line.text);
  const Icon = action === "Read" ? FileCode2 : action === "Search" ? Search :
    action === "Edit" || action === "Write" ? FilePenLine : action === "Run" ? SquareTerminal : browser ? Globe : Wrench;
  return (
    <li className="flex min-h-7 min-w-0 items-center gap-2 text-[13px] text-fg-secondary">
      {line.live ? <BusyRing /> : line.outcome === "Denied" ? <Ban size={14} aria-hidden className="shrink-0 text-danger" />
        : <Icon size={14} aria-hidden className={`shrink-0 ${bad ? "text-danger" : "text-fg-tertiary"}`} />}
      <span className="flex min-w-0 items-baseline gap-1.5" title={line.detail ? `${line.text}: ${line.detail}` : line.text}>
        <span className="shrink-0">{action || "Tool"}</span>
        {target && <code className="truncate font-mono text-xs text-fg">{target}</code>}
      </span>
      {bad && <span className="ml-auto shrink-0 pl-2 text-xs text-danger">{line.outcome}</span>}
    </li>
  );
}

/** A question the agent waits on, as round 1's question card: its state line first, the question on up to two lines,
 *  its reason under it. It's answered in the pane itself (Return or a click opens it). */
function QuestionCard({ text, detail }: { text: string; detail: string | null }) {
  return (
    <div className={`${OBJECT} mt-1.5 mb-3 shrink-0 px-3 py-2.5`}>
      <CardState className="mb-1" />
      <p className="line-clamp-2 text-[13px] leading-5 text-fg" title={text}>{text}</p>
      {detail && <p className="mt-0.5 truncate text-xs text-fg-secondary" title={detail}>{detail}</p>}
    </div>
  );
}

function LanePane({
  lane,
  lanes,
  race = false,
  summary,
  colSpan,
  focused,
  tabbable,
  onSelect,
  onKeyDown,
  registerRef,
  trailing,
  top = false,
}: {
  lane?: Lane;
  /** Every lane of the request: a worker of a planned request is headed by its task. */
  lanes: Lane[];
  race?: boolean;
  summary: LaneSummary;
  colSpan: number;
  focused: boolean;
  tabbable: boolean;
  onSelect: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  registerRef: (node: HTMLElement | null) => void;
  trailing?: ReactNode;
  /** In the grid's top row: its strip is part of the window's top row and drags the window from any spot that isn't a
   *  control (a press on the strip doesn't choose the pane there; the pane's body does). */
  top?: boolean;
}) {
  // While it works, the time heads its rows as round 1's turn line does ("Working for 16s"); what it cost sits on the
  // muted line at the bottom, so the strip keeps room for the name.
  const working = summary.live && !!summary.elapsed && summary.activity.length > 0;
  const metaRight = [working ? null : summary.elapsed, summary.cost].filter(Boolean).join(" · ");
  const task = workerTask(race ? { lanes, race: { lanes: lanes.length } } : { lanes }, lane);
  // The question a lane waits on is its tail's last row already; a step that isn't in the tail (a plan to approve)
  // closes it as its own row.
  const asking = summary.needsYou && !summary.activity.some((line) => line.kind === "question" && line.detail);
  const where = summary.branch ?? (!summary.waiting ? summary.areas[0] ?? null : null);
  // The question still open is drawn under the tail as a card rather than as one of its rows.
  const question = summary.activity.findLast((line) => line.kind === "question" && !!line.detail) ?? null;
  const rows = question ? summary.activity.filter((line) => line !== question) : summary.activity;
  const win = useWindow();
  const tail = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = tail.current;
    if (!element) return;
    const pin = () => {
      element.scrollTop = element.scrollHeight;
      // A cut tail fades in at its top edge, so the oldest row it shows doesn't read as broken.
      element.toggleAttribute("data-cut", element.scrollTop > 0);
    };
    pin();
    const observer = new win.ResizeObserver(pin);
    observer.observe(element);
    return () => observer.disconnect();
  }, [summary.activity, win]);

  return (
    <article
      ref={registerRef}
      role="gridcell"
      tabIndex={tabbable ? 0 : -1}
      aria-selected={focused}
      aria-label={`${summary.name}, ${summary.status.word}`}
      data-focused={focused ? "true" : undefined}
      data-lane-id={summary.id}
      style={colSpan > 1 ? { gridColumn: `span ${colSpan} / span ${colSpan}` } : undefined}
      // A pane is its own stacking context (@container), so the one carrying the window's menu sits above the pane under
      // it, or the open menu would be drawn beneath that pane.
      className={`vix-grid-pane group @container ${trailing ? "z-10" : ""}`}
      onClick={onSelect}
      onKeyDown={onKeyDown}
    >
      {/* Round 1's strip: the agent's tab (its mark, a ring while it works, its name), chosen when this pane is the one
          you follow; its state and time at the strip's right end. */}
      <header data-tauri-drag-region={top ? "deep" : undefined} className="flex h-10 min-w-0 shrink-0 items-stretch border-b border-hairline bg-surface-chrome">
        <div className={`relative flex min-w-0 items-center gap-2 border-r border-hairline pr-3 pl-3 text-[13px] ${focused ? "bg-surface-content text-fg" : "text-fg-secondary group-hover:text-fg"}`}>
          {summary.live && <BusyRing />}
          <ProductMark kind={summary.agentMark} size={14} />
          <h2 className="min-w-0 truncate font-normal" title={summary.name}>
            {summary.name}
            {summary.agentMark && <span className="sr-only">, {agentName(summary.agentMark)}</span>}
          </h2>
          {focused && <span aria-hidden className="absolute inset-x-0 bottom-0 h-0.5 bg-fg" />}
        </div>
        <div className="ml-auto flex min-w-0 shrink items-center gap-2.5 pr-3 pl-2 text-xs">
          {lane && (lane.cloud || lane.thread?.cloud) && <LaneFaces lane={lane} />}
          <StatusDot tone={summary.status.tone} word={summary.status.word} shape className="min-w-0"
            wordClassName={trailing ? "@max-[480px]:sr-only" : "@max-[300px]:sr-only"} />
          <Maximize2 size={13} aria-hidden className={`text-fg-tertiary ${focused ? "" : "hidden group-hover:block"}`} />
        </div>
        {trailing && (
          // The window's controls are their own: a click or a key there never opens the pane.
          <div className="flex shrink-0 items-center gap-1 border-l border-hairline px-2" onClick={(event) => event.stopPropagation()}>
            {trailing}
          </div>
        )}
      </header>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-4 pt-3 @[420px]:px-5">
        {task && (
          <div className={`${OBJECT} mb-2 shrink-0 px-2.5 py-1`}><WorkerHeader request={{ lanes }} lane={lane} /></div>
        )}
        {lane?.thread && !lane.thread.cloud && <EnvironmentTile thread={lane.threadId} />}

        {summary.waiting ? (
          <div className="mt-2 min-h-0 flex-1 overflow-hidden">
            <div className="flex min-h-7 min-w-0 items-center gap-2 text-[13px] text-fg">
              <Hourglass size={14} aria-hidden className="shrink-0 text-fg-tertiary" />
              <span className="min-w-0 truncate">{summary.currentStep}</span>
            </div>
            <p className="mt-1 pl-6 text-[13px] leading-5 text-fg-secondary">
              {summary.waitingFor.length > 0
                ? summary.blocked
                  ? `Paused because ${formatNameList(summary.waitingFor)} stopped before finishing.`
                  : `Starts once ${formatNameList(summary.waitingFor)} finishes.`
                : "Queued to start next."}
            </p>
            {summary.areas.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-x-3 gap-y-1 pl-6">
                {summary.areas.slice(0, 3).map((area) => (
                  <code key={area} className="max-w-full truncate font-mono text-[11px] text-fg-tertiary">{area}</code>
                ))}
              </div>
            )}
          </div>
        ) : summary.activity.length === 0 && summary.needsYou ? (
          // Asked before its first step (a conflict to settle, a plan to approve): what it asks, whole.
          <QuestionCard text={summary.currentStep} detail={null} />
        ) : summary.activity.length === 0 ? (
          <p className="mt-2 flex min-h-7 items-center gap-2 text-[13px] text-fg-secondary">
            {summary.live ? <BusyRing /> : <Hourglass size={14} aria-hidden className="shrink-0 text-fg-tertiary" />}
            {summary.status.word === "Stopped" ? "Stopped before starting" : "Waiting for the first step"}
          </p>
        ) : (
          <>
          {working && (
            <p className="mb-1 flex h-8 shrink-0 items-center border-b border-hairline text-[13px] text-fg-secondary">
              <span aria-hidden>Working for {summary.elapsed}</span><span className="sr-only">Working</span>
            </p>
          )}
          {/* The conversation's tail, from the top like a pane's conversation; when it doesn't fit, it's kept scrolled
              to its newest row, so the oldest are the ones cut. */}
          <div ref={tail} className="vix-grid-tail min-h-0 flex-1 overflow-hidden">
            <ol aria-label={`${summary.name}’s latest steps`} className="pt-1 pb-1">
              {rows.map((line) => <TailRow key={line.id} line={line} />)}
            </ol>
          </div>
          {/* What it asks stays whole under the tail. */}
          {question ? (
            <QuestionCard text={question.text} detail={question.detail!} />
          ) : asking && (
            <QuestionCard text={summary.currentStep} detail={null} />
          )}
          </>
        )}
      </div>

      {/* The state at the bottom, as the composer's muted line: where it runs, the model, the branch; the files at right. */}
      <footer className="flex h-9 min-w-0 shrink-0 items-center gap-2 border-t border-hairline px-4 text-xs text-fg-tertiary @[420px]:px-5">
        {summary.host && (
          <span className="flex shrink-0 items-center gap-1.5 text-fg-secondary"><HostIcon kind={summary.host.kind} />{summary.host.name}</span>
        )}
        {summary.model && <>
          {summary.host && <span aria-hidden>·</span>}
          <code className="max-w-40 shrink-0 truncate font-mono text-[11px]" title={summary.model}>{summary.model}</code>
        </>}
        {where && <>
          {(summary.host || summary.model) && <span aria-hidden className="@max-[500px]:hidden">·</span>}
          <code className="min-w-0 truncate font-mono text-[11px] @max-[500px]:hidden" title={where}>{where}</code>
        </>}
        {metaRight && (
          <span className="ml-auto shrink-0 pl-2 font-mono text-[11px] tabular-nums @max-[360px]:hidden">{metaRight}</span>
        )}
        {summary.files > 0 && (
          <span className={`${metaRight ? "@max-[360px]:ml-auto" : "ml-auto"} shrink-0 pl-2 tabular-nums`}>
            {summary.files} {summary.files === 1 ? "file" : "files"}
            {(summary.added > 0 || summary.removed > 0) && (
              <span className="ml-2 font-mono text-[11px]"><span className="text-success">+{summary.added}</span> <span className="text-danger">−{summary.removed}</span></span>
            )}
          </span>
        )}
      </footer>
    </article>
  );
}

/**
 * Calm multi-pane grid showing every lane of a request at once.
 * Arrow keys move focus between panes; Enter or click opens the focused lane in Split.
 */
export function GridView({ lanes, focusedId, onFocus, onOpen, now: nowProp, trailing, race = false, className = "" }: GridViewProps) {
  const entries = useMemo(() => lanes.map(normalizeEntry), [lanes]);
  const allLanes = useMemo(() => entries.map((entry) => entry.lane), [entries]);
  const [tick, setTick] = useState(Date.now);
  const now = nowProp ?? tick;

  const hasTickingLane = useMemo(
    () =>
      nowProp === undefined &&
      entries.some((entry) => {
        const thread = entry.thread !== undefined ? entry.thread : entry.lane.thread;
        if (!thread) return false;
        const status = thread.task?.status;
        return !status || !["needsReview", "complete", "failed", "stopped"].includes(status);
      }),
    [entries, nowProp],
  );

  const win = useWindow();
  useEffect(() => {
    if (!hasTickingLane) return;
    const timer = window.setInterval(() => { if (!win.document.hidden) setTick(Date.now()); }, 1000);
    return () => window.clearInterval(timer);
  }, [hasTickingLane, win]);

  const summaries = useMemo(
    () =>
      entries.map((entry) => {
        const thread = entry.thread !== undefined ? entry.thread : entry.lane.thread;
        return laneSummary(thread, entry.lane, {
          now,
          allLanes,
          host: entry.host,
          agentKind: entry.agentKind,
          cost: entry.cost,
          branch: entry.branch,
        });
      }),
    [entries, allLanes, now],
  );

  // A narrow Grid (a small window, a plan of many agents) holds fewer panes a row, rather than drawing panes too thin
  // to read; every pane still shows (shorter), the top row keeps the window's controls, and the arrows follow the rows.
  const [columns, setColumns] = useState(4);
  const gridRef = useRef<HTMLElement | null>(null);
  const empty = summaries.length === 0;
  useEffect(() => {
    const node = gridRef.current;
    if (!node) return;
    const observer = new win.ResizeObserver(([entry]) => setColumns(gridColumnsFor(entry?.contentRect.width ?? 0)));
    observer.observe(node);
    return () => observer.disconnect();
  }, [empty, win]);
  const layout = useMemo(() => gridLayout(summaries.length, columns), [summaries.length, columns]);
  const paneRefs = useRef<Map<string, HTMLElement>>(new Map());

  const focusedIndex = useMemo(() => {
    if (!focusedId) return -1;
    const byId = entries.findIndex((entry) => entry.lane.id === focusedId || entry.lane.threadId === focusedId);
    return byId;
  }, [entries, focusedId]);

  const tabbableIndex = focusedIndex >= 0 ? focusedIndex : 0;

  if (summaries.length === 0) {
    return (
      <section
        aria-label="Agent lanes"
        className={`flex flex-1 items-center justify-center bg-surface-content p-8 ${className}`}
      >
        <EmptyState icon={LayoutGrid} title="No agent lanes yet">Each agent of this request gets a pane here once it starts.</EmptyState>
      </section>
    );
  }

  // The pane at the top right ends the window's top row.
  const topRight = layout.cells.reduce((last, cell, index) => (cell.row === 0 ? index : last), 0);

  const handlePaneKeyDown = (index: number) => (event: KeyboardEvent<HTMLElement>) => {
    const lane = entries[index]?.lane;
    // Keys on a control inside a pane (its task line, the window's controls) are that control's.
    if (!lane || event.target !== event.currentTarget) return;

    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onFocus(lane.id);
      onOpen(lane.id);
      return;
    }

    if (
      event.key === "ArrowLeft" ||
      event.key === "ArrowRight" ||
      event.key === "ArrowUp" ||
      event.key === "ArrowDown" ||
      event.key === "Home" ||
      event.key === "End"
    ) {
      const nextIndex = moveGridFocus(entries.length, index, event.key, columns);
      if (nextIndex >= 0 && nextIndex !== index) {
        const target = entries[nextIndex]?.lane;
        if (target) {
          event.preventDefault();
          onFocus(target.id);
          paneRefs.current.get(target.id)?.focus();
        }
      }
    }
  };

  return (
    <section
      ref={gridRef}
      role="grid"
      aria-label="Agent lanes"
      className={`vix-grid ${className}`}
      style={{
        gridTemplateColumns: `repeat(${layout.trackColumns}, minmax(0, 1fr))`,
        gridTemplateRows: `repeat(${layout.rows}, minmax(0, 1fr))`,
      }}
    >
      {summaries.map((summary, index) => {
        const cell = layout.cells[index];
        const laneId = entries[index]?.lane.id ?? summary.id;
        return (
          <LanePane
            key={laneId}
            lane={entries[index]?.lane}
            lanes={allLanes}
            race={race}
            summary={summary}
            colSpan={cell?.colSpan ?? 1}
            focused={index === focusedIndex}
            tabbable={index === tabbableIndex}
            onSelect={() => {
              if (index !== focusedIndex) onFocus(laneId);
              onOpen(laneId);
            }}
            onKeyDown={handlePaneKeyDown(index)}
            trailing={index === topRight ? trailing : undefined}
            top={layout.cells[index]?.row === 0}
            registerRef={(node) => {
              if (node) paneRefs.current.set(laneId, node);
              else paneRefs.current.delete(laneId);
            }}
          />
        );
      })}
    </section>
  );
}
