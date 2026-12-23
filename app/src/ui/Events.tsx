import { useWindow } from "@vixentio/ui/window";
import { BusyRing, OBJECT } from "@vixentio/ui";
import { KeepInNotes } from "./GoalLinks.tsx";
import { SentAttachments } from "./Attachments.tsx";
import { Ban, ChevronRight, CircleCheck, FileCode2, FilePenLine, Globe, Search, SquareTerminal, Wrench } from "lucide-react";
import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { rewindSpot, type RewindColumn } from "../checkpointStore.ts";
import { agentVoice, DEFAULT_AGENT, type AgentKind } from "../model/agents.ts";
import { writtenBy } from "../model/botAgents.ts";
import { laneRows } from "../model/findInLane.ts";
import { agentLabel } from "../model/laneMessages.ts";
import type { ChatItem } from "../model/thread.ts";
import { toolParts } from "../model/toolLine.ts";
import { Markdown, OwnWords } from "./Markdown.tsx";
import { AgentMark } from "./AgentMarks.tsx";
import { groupFolding, turnModel, workGroups, workLine, type WorkGroup } from "../model/turnWork.ts";
import { clockTime, elapsed, toolDuration, toolOutcome, type Tool } from "./selectors.ts";
import { useArrivals } from "./motion.ts";
import { RewindPanel, TurnTag } from "./Turns.tsx";
import { EventWindow, FIND_RELEASE, FIND_REVEAL, StreamArea } from "./EventWindow.tsx";
import { followsAfterScroll } from "./windowing.ts";
import { usage } from "./usageRead.ts";
import { useStore } from "./useStore.ts";

/** Keep following new messages only while the reader is at the end. */
export function Stream({ children, follow = true }: { children: ReactNode; follow?: boolean }) {
  const area = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  // While find shows a match, the reader stays at it: new events don't pull them to the end (FindBar.tsx).
  const held = useRef(false);
  const followProp = useRef(follow);
  followProp.current = follow;
  const win = useWindow();
  const content = useRef<HTMLDivElement>(null);
  // Where the stream was at its last scroll: a move up from there leaves the end (`followsAfterScroll`).
  const lastTop = useRef(0);
  // Keep the end in view, only while following (never while find holds the stream or the reader scrolled back).
  const scroll = useMemo(() => ({ area, following, pin: () => {
    const node = area.current;
    if (node && followProp.current && following.current && !held.current) node.scrollTop = node.scrollHeight;
  }, settled: () => {
    // The list moved the scroll itself (a reader's row put back): that isn't the reader moving.
    if (area.current) lastTop.current = area.current.scrollTop;
  } }), []);
  useLayoutEffect(() => scroll.pin());
  // Rows that grow after they're drawn (code highlighted late, a tool card opened, a window measured) don't render
  // the stream: its content's size changing re-pins it. WebKit has no scroll anchoring to do it.
  useEffect(() => {
    const node = content.current;
    if (!node || typeof win.ResizeObserver === "undefined") return;
    const watch = new win.ResizeObserver(() => scroll.pin());
    watch.observe(node);
    return () => watch.disconnect();
  }, [scroll, win]);
  // The find bar's room (find.css) changes the area's top padding when the bar opens or closes. In the same frame, a
  // stream read back from its end moves by that much, so the row the reader is on stays put; a following one keeps
  // its end in view.
  useEffect(() => {
    const node = area.current;
    if (!node || typeof win.ResizeObserver === "undefined") return;
    const padding = () => parseFloat(win.getComputedStyle(node).paddingTop) || 0;
    let last = padding();
    const watch = new win.ResizeObserver(() => {
      const now = padding();
      const moved = now - last;
      last = now;
      // The area itself changed size (the composer grew, the window shrank): a following stream keeps its end in view.
      if (!moved) { scroll.pin(); return; }
      if (following.current && followProp.current && !held.current) scroll.pin();
      else {
        node.scrollTop += moved;
        lastTop.current = node.scrollTop;
      }
    });
    watch.observe(node);
    return () => watch.disconnect();
  }, [scroll, win]);
  useEffect(() => {
    const node = area.current;
    if (!node) return;
    const hold = () => { held.current = true; following.current = false; };
    const release = () => { held.current = false; };
    node.addEventListener(FIND_REVEAL, hold);
    node.addEventListener(FIND_RELEASE, release);
    return () => { node.removeEventListener(FIND_REVEAL, hold); node.removeEventListener(FIND_RELEASE, release); };
  }, []);
  return (
    <div className="relative min-h-0 flex-1 overflow-auto px-6 [mask-image:linear-gradient(to_bottom,transparent,black_20px)]" ref={area} data-stream-area="" onScroll={({ currentTarget: area }) => {
      const top = area.scrollTop;
      following.current = followsAfterScroll({ fromEnd: area.scrollHeight - area.clientHeight - top, top, lastTop: lastTop.current, held: held.current, following: following.current });
      lastTop.current = top;
    }}>
      <div ref={content}><StreamArea value={scroll}>{children}</StreamArea></div>
    </div>
  );
}

export function MessageTime({ at }: { at?: number }) {
  if (at === undefined) return null;
  return <time className="text-xs font-normal text-fg-secondary" dateTime={new Date(at).toISOString()}>{clockTime(at, Date.now())}</time>;
}

/** A tool call as the reference draws work: a quiet row, an icon (a ring while it runs), the verb and its target in
 *  mono, and at the right only what is worth reading (a duration, Denied, Failed). A reason opens under it. */
export function ToolRow({ tool, active }: { tool: Tool; active: boolean }) {
  const outcome = toolOutcome(tool, active);
  const { action, target, browser } = toolParts(tool.summary);
  const Icon = action === "Read" ? FileCode2 : action === "Search" ? Search :
    action === "Edit" || action === "Write" ? FilePenLine : action === "Run" ? SquareTerminal : browser ? Globe : Wrench;
  const bad = outcome === "Denied" || outcome === "Failed";
  const line = (
    <>
      {outcome === "Running" ? <BusyRing /> : outcome === "Denied" ? <Ban size={14} className="shrink-0 text-danger" />
        : <Icon size={14} className={`shrink-0 ${bad ? "text-danger" : "text-fg-tertiary"}`} />}
      <span className="flex min-w-0 items-baseline gap-1.5">
        <span className="shrink-0">{action || "Tool"}</span>
        {target && <code className="truncate font-mono text-xs text-fg" title={target}>{target}</code>}
      </span>
      <span className="ml-auto flex shrink-0 items-center gap-2 pl-3">
        {bad && <span className="text-xs text-danger">{outcome}</span>}
        {outcome === "No result" && <span className="text-xs">{outcome}</span>}
        {tool.durationMs !== undefined && <span className="font-mono text-[11px] text-fg-tertiary tabular-nums">{toolDuration(tool.durationMs)}</span>}
      </span>
    </>
  );
  const row = "flex min-h-7 min-w-0 items-center gap-2 rounded-row px-1 -mx-1 text-[13px] text-fg-secondary";
  if (!tool.reason) return <div className={row}>{line}</div>;
  return (
    <details className="group/tool">
      <summary className={`${row} cursor-default list-none hover:bg-hover [&::-webkit-details-marker]:hidden`}>{line}</summary>
      <p className="selectable py-1 pr-1 pl-6 text-xs text-fg-secondary">{tool.reason}</p>
    </details>
  );
}

/** The line a turn's work sits under: "Working for 16s" while it runs; "Worked for 6m 12s ›" once it ends, the button
 *  that opens its folded rows. Its right end is the turn's place: what its checkpoint recorded, and its menu. */
function WorkLine({ group, agent, open, toggle, thread, column, rowKey: key }: {
  group: WorkGroup; agent: AgentKind; open: boolean; toggle: () => void; thread: string | null; column: RewindColumn; rowKey: string;
}) {
  const win = useWindow();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!group.running || group.started === null) return;
    const timer = window.setInterval(() => { if (!win.document.hidden) setNow(Date.now()); }, 1000);
    return () => window.clearInterval(timer);
  }, [group.running, group.started, win]);
  const words = workLine(group, now, elapsed);
  // Read with the lane's tokens (TokenMeter.tsx), when it opens and when a turn ends.
  const model = useSyncExternalStore(usage.subscribe, () => (thread ? turnModel(group, usage.get().meters[thread]?.invocations) : null));
  const foldable = !group.running && group.folds.length > 0;
  // Only the turn's place (its checkpoint, no work of its own): the tag and its menu, quietly at the right.
  if (!words) return (
    <li data-key={key} data-find-skip="" data-no-anchor="" className="my-1 flex min-h-7 items-center justify-end text-[13px] text-fg-secondary">
      {thread && group.turn !== null && <TurnTag thread={thread} number={group.turn} column={column} />}
    </li>
  );
  return (
    <li data-key={key} data-find-skip="" data-no-anchor="" className="mt-4 mb-2 flex min-h-8 items-center gap-2 border-b border-hairline pb-1.5 text-[13px] text-fg-secondary first:mt-0">
      {foldable ? (
        <button type="button" aria-expanded={open} onClick={toggle}
          className="-ml-1 flex h-7 items-center gap-1 rounded-row px-1 hover:bg-hover hover:text-fg">
          {words}<ChevronRight size={14} aria-hidden className={`text-fg-tertiary transition-transform duration-150 ${open ? "rotate-90" : ""}`} />
        </button>
      ) : (
        <span className="flex h-7 items-center gap-2">
          {group.running && <BusyRing />}<span aria-hidden={group.running || undefined}>{words}</span>
          {group.running && <span className="sr-only">Working</span>}
        </span>
      )}
      {model && <span className="min-w-0 truncate text-xs text-fg-tertiary" title={model}>{writtenBy({ agent, model }, null)}</span>}
      {thread && group.turn !== null && <TurnTag thread={thread} number={group.turn} column={column} />}
    </li>
  );
}

type Row = ChatItem | { kind: "reads"; id: string; tools: Tool[] } | { kind: "rewind"; id: string; thread: string }
  | { kind: "work"; id: string; group: WorkGroup; thread: string | null };
type RowProps = { row: Row; active: boolean; lane: boolean; agent: AgentKind; enter: string; day: string; folded: boolean;
  open: boolean; toggle: (key: string) => void };

/** A row changes only with its own item (a group of reads: with its reads), so a new event redraws one row, not all. */
function sameRow(a: RowProps, b: RowProps): boolean {
  if (a.lane !== b.lane || a.agent !== b.agent || a.enter !== b.enter || a.day !== b.day || a.folded !== b.folded || a.open !== b.open) return false;
  if (a.row.kind === "work" && b.row.kind === "work") {
    const [x, y] = [a.row.group, b.row.group];
    return a.toggle === b.toggle && x.running === y.running && x.started === y.started && x.ended === y.ended && x.answered === y.answered && x.steps === y.steps &&
      x.turn === y.turn && x.folds.length === y.folds.length && a.row.thread === b.row.thread;
  }
  if (a.row.kind === "reads" && b.row.kind === "reads") {
    if (a.active !== b.active || a.row.tools.length !== b.row.tools.length) return false;
    return a.row.tools.every((tool, index) => tool === (b.row as typeof a.row).tools[index]);
  }
  return a.row === b.row && (a.row.kind !== "tool" || a.active === b.active);
}

/** Who spoke and when, for screen readers and find's skip list; the bubble's title says it to the pointer. */
function Said({ who, at }: { who: string; at?: number }) {
  return <span className="sr-only" data-find-skip="">{who}{at !== undefined && <>, <MessageTime at={at} /></>}: </span>;
}

const EventRow = memo(function EventRow({ row: item, active, lane, agent, enter, folded, open, toggle }: RowProps) {
  const key = item.kind + item.id;
  // A folded turn's tool rows draw nothing: the list counts such a row as 0 px, and find opens the turn to show one.
  if (folded) return null;
  switch (item.kind) {
    case "you": {
      // Words a coordinator or another agent of the request sent this lane: its voice above them, and its words as Markdown (they're a model's).
      const label = agentLabel(item.from);
      if (label) return (
        <li data-key={key} className={"message flex justify-end" + enter}>
          <div className="flex max-w-[80%] flex-col items-end">
            <p className="mb-1.5 flex items-center gap-1.5 text-xs text-fg-secondary" data-find-skip=""><AgentMark size={12} />{label}</p>
            <div className={`${OBJECT} selectable px-3.5 py-2`} title={item.at === undefined ? label : `${label} · ${clockTime(item.at, Date.now())}`}>
              <Said who={label} at={item.at} /><Markdown className="md-talk" text={item.text} />
            </div>
          </div>
        </li>
      );
      const who = item.from === "app" ? "From Vix Code" : "You";
      return (
        <li data-key={key} className={"message flex justify-end" + enter}>
          <div className="flex max-w-[80%] flex-col items-end">
            {item.from === "app" && <p className="mb-1.5 text-xs text-fg-secondary" data-find-skip="">{who}</p>}
            {/* What went with the words, over them: pictures as thumbnails, other files by name. The item's id begins
                with its thread's (model/thread.ts `itemID`), where Rust keeps the sent copies. */}
            {item.attachments && <SentAttachments items={item.attachments} thread={item.id.slice(0, 36)} />}
            <div className={`${OBJECT} selectable px-3.5 py-2 text-[14px] leading-[22px] whitespace-pre-wrap`}
              title={item.at === undefined ? who : `${who} · ${clockTime(item.at, Date.now())}`}>
              <Said who={who} at={item.at} /><OwnWords text={item.text} />
            </div>
          </div>
        </li>
      );
    }
    case "agent":
      return (
        // `data-quote`: its thread (the item's id begins with it, model/thread.ts `itemID`), for Quote in message.
        <li data-key={key} data-quote={item.id.slice(0, 36)} className={"message group/said relative" + enter} title={item.at === undefined ? undefined : clockTime(item.at, Date.now())}>
          <Said who={agentVoice(agent)} at={item.at} />
          <Markdown className="selectable md-talk" text={item.text} />
          <KeepInNotes thread={item.id.slice(0, 36)} item={item.id} text={item.text} />
        </li>
      );
    case "tool":
      return <li data-key={key} className={enter || undefined}><ToolRow active={active} tool={item} /></li>;
    case "reads":
      return <li data-key={key} className={enter || undefined}>{item.tools.map((tool) => <ToolRow key={tool.id} active={active} tool={tool} />)}</li>;
    case "question":
      return (
        <li data-key={key} className={"flex min-h-7 items-center gap-2 text-[13px] text-fg-secondary" + enter}>
          <CircleCheck size={14} aria-hidden className="shrink-0 text-fg-tertiary" />
          <span className="shrink-0">{item.unanswered ? "Stopped before you answered" : "Answered"}</span><span className="min-w-0 truncate text-fg">{item.summary}</span>
        </li>
      );
    case "notice":
      return <li data-key={key} className={`selectable message text-[13px] ${item.tone === "failed" ? "text-danger" : "text-fg-secondary"}${enter}`}
        role={item.tone === "failed" ? "alert" : undefined}>{item.text}</li>;
    case "turn":
      // Its end is said on its turn's work line (WorkLine); the row stays, drawing nothing, so the list keeps its place.
      return null;
    case "work":
      return <WorkLine group={item.group} agent={agent} open={open} toggle={() => toggle(key)} thread={item.thread} column={lane ? "lane" : "thread"} rowKey={key} />;
    case "rewind":
      return <RewindPanel thread={item.thread} rowKey={key} />;
  }
}, sameRow);

export function Events({ items, active, lane = false, agent = DEFAULT_AGENT }: { items: ChatItem[]; active: boolean; lane?: boolean; agent?: AgentKind }) {
  // Rewind to here's confirmation or result, once: in the column it was asked from, under the turn's own divider.
  const [state] = useStore();
  const checkpointed = items.find((item) => item.kind === "turn");
  const dividers = items.flatMap((item) => item.kind === "turn" ? [item.number] : []);
  const spot = checkpointed?.kind === "turn" ? rewindSpot(state.checkpoints[checkpointed.thread], lane ? "lane" : "thread", dividers) : null;
  const panel: Row | null = checkpointed?.kind === "turn" ? { kind: "rewind", id: "", thread: checkpointed.thread } : null;
  const thread = checkpointed?.kind === "turn" ? checkpointed.thread : null;
  // The work lines the person opened (a turn that ended folds its tool rows; its line opens them again).
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = useCallback((key: string) => setOpened((now) => {
    const next = new Set(now);
    if (!next.delete(key)) next.add(key);
    return next;
  }), []);
  const arrived = useArrivals();
  const day = new Date().toDateString(); // a message's time gains its date when the day changes
  // Shown elsewhere: a tool outside a lane, a question still waiting for its answer (laneRows, which find reads too).
  const shown = laneRows(items, lane);
  const groups = workGroups(shown, active);
  const folding = new Map<string, string>();
  for (const group of groups) {
    if (group.running || opened.has(group.key)) continue;
    for (const fold of group.folds) folding.set(fold, group.key);
  }
  // Find goes to a match inside a folded turn: open that turn, so the row it asked the list to draw draws something.
  const stream = useContext(StreamArea);
  const latest = useRef({ groups, opened });
  latest.current = { groups, opened };
  useEffect(() => {
    const area = stream?.area.current;
    if (!area) return;
    const reveal = (event: Event) => {
      const key = (event as CustomEvent<string>).detail;
      const group = typeof key === "string" ? groupFolding(latest.current.groups, key) : undefined;
      if (group && !group.running && !latest.current.opened.has(group.key)) toggle(group.key);
    };
    area.addEventListener(FIND_REVEAL, reveal);
    return () => area.removeEventListener(FIND_REVEAL, reveal);
  }, [stream, toggle]);
  const rows: RowProps[] = [];
  const base = { active, lane, agent, day, folded: false, open: false, toggle };
  let next = 0;
  // A row that arrives while the thread is open moves in once; what was there when it opened stays still, and so do
  // earlier rows read back from disk above it (EarlierItems.tsx): only rows after the last one shown at open move.
  const fresh = shown.map((item) => arrived(item.kind + item.id));
  const lastShownAtOpen = fresh.lastIndexOf(false);
  shown.forEach((item, index) => {
    const enter = fresh[index] && index > lastShownAtOpen ? " animate-vx-enter" : "";
    while (next < groups.length && groups[next]!.at === index) {
      const group = groups[next++]!;
      // Its key is the group's own ("work" and its first row's key), so it keeps its place as the turn grows.
      rows.push({ ...base, row: { kind: "work", id: group.key.slice("work".length), group, thread }, enter: "", open: opened.has(group.key) });
    }
    rows.push({ ...base, row: item, enter, folded: folding.has(item.kind + item.id) });
    if (item.kind === "turn" && spot === item.number && panel) rows.push({ ...base, row: panel, enter: "" });
  });
  if (spot === "end" && panel) rows.push({ ...base, row: panel, enter: "" });
  const draw = (index: number) => {
    const props = rows[index]!;
    return <EventRow key={props.row.kind + props.row.id} {...props} />;
  };
  // Always through the window, which draws a short list whole: the tree keeps its shape at any length.
  const keep = rows.flatMap((props, index) => props.row.kind === "rewind" ? [index] : []);
  return <EventWindow keys={rows.map((props) => props.row.kind + props.row.id)} draw={draw} keep={keep} />;
}
