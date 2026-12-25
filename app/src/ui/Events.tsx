import { useWindow } from "@vixentio/ui/window";
import { BusyRing } from "@vixentio/ui";
import { KeepInNotes } from "./GoalLinks.tsx";
import { SentAttachments } from "./Attachments.tsx";
import { ChevronRight, CircleCheck } from "lucide-react";
import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { rewindSpot, type RewindColumn } from "../checkpointStore.ts";
import { DEFAULT_AGENT, type AgentKind } from "../model/agents.ts";
import { writtenBy } from "../model/botAgents.ts";
import { laneRows, rowKey } from "../model/findInLane.ts";
import { agentLabel } from "../model/laneMessages.ts";
import { replies } from "../model/replies.ts";
import type { ChatItem } from "../model/thread.ts";
import { stepsTools, type Steps } from "../model/steps.ts";
import { askedAbout, rowChanges, turnFilesWords, type RowChange } from "../model/toolRows.ts";
import { findTurn, type TurnFile } from "../model/turns.ts";
import { LiveReply, useReply } from "./LiveReply.tsx";
import { Markdown, OwnWords } from "./Markdown.tsx";
import { runAction } from "./RunInTerminal.tsx";
import { Voice } from "./Voice.tsx";
import { turnModel, workGroups, workLine, type WorkGroup } from "../model/turnWork.ts";
import { clockTime, elapsed, type Tool } from "./selectors.ts";
import { useArrivals } from "./motion.ts";
import { LineCounts } from "./FilePath.tsx";
import { StepsRow, TurnFiles } from "./ToolRows.tsx";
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
    <div className="relative min-h-0 flex-1 overflow-auto px-6 @4xl:px-10 [mask-image:linear-gradient(to_bottom,transparent,black_20px)]" ref={area} data-stream-area="" onScroll={({ currentTarget: area }) => {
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

export { ToolRow } from "./ToolRows.tsx";

/** The line a turn starts with: "Working for 16s" while it runs; "Worked for 6m 12s, 3 files, +21 −3" once it ends, with the
 *  files its checkpoint recorded under it. Its right end is the turn's place and its menu. */
function WorkLine({ group, agent, thread, column, rowKey: key }: {
  group: WorkGroup; agent: AgentKind; thread: string | null; column: RewindColumn; rowKey: string;
}) {
  const [state] = useStore();
  const turn = thread && group.turn !== null ? findTurn(state.checkpoints[thread]?.turns, group.turn) : undefined;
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
  // Only the turn's place (its checkpoint, no work of its own): the tag and its menu, quietly at the right.
  if (!words) return (
    <li data-key={key} data-find-skip="" data-no-anchor="" className="my-1 flex min-h-7 items-center justify-end text-[13px] text-fg-secondary">
      {thread && group.turn !== null && <TurnTag thread={thread} number={group.turn} column={column} />}
    </li>
  );
  const files = turnFilesWords(turn);
  const said = files && turn ? (
    <span className="flex items-center gap-1.5 whitespace-nowrap">{words}, {files}{(turn.added > 0 || turn.removed > 0) && ","}<LineCounts added={turn.added} removed={turn.removed} /></span>
  ) : words;
  return (
    <li data-key={key} data-find-skip="" data-no-anchor="" className="mt-4 mb-2 text-[13px] text-fg-secondary first:mt-0">
      <div className="mb-1 flex min-h-8 items-center gap-2 border-b border-hairline pb-1.5">
        <span className="flex h-7 items-center gap-2">
          {group.running && <BusyRing />}<span aria-hidden={group.running || undefined}>{said}</span>
          {group.running && <span className="sr-only">Working</span>}
        </span>
        {model && <span className="hidden min-w-0 truncate text-xs text-fg-tertiary @[34rem]:inline" title={model}>{writtenBy({ agent, model }, null)}</span>}
        {thread && group.turn !== null && <TurnTag thread={thread} number={group.turn} column={column} filesSaid />}
      </div>
      {thread && turn && turn.files.length > 0 && <TurnFiles thread={thread} turn={turn.number} files={turn.files} more={turn.filesChanged - turn.files.length} />}
    </li>
  );
}

type Row = Exclude<ChatItem, Tool> | Steps | { kind: "rewind"; id: string; thread: string }
  | { kind: "work"; id: string; group: WorkGroup; thread: string | null } | { kind: "voice"; id: string; name: string | undefined };
/** What a row of steps shows beside its calls: what its turn recorded for its edits, the rows in it the reader turned and
 *  the calls that wait for an answer. */
interface StepsShown { changes: ReadonlyMap<string, RowChange>; opened: ReadonlySet<string>; asked: ReadonlySet<string> }
type RowProps = { row: Row; active: boolean; lane: boolean; agent: AgentKind; enter: string; day: string;
  open: boolean; toggle: (key: string) => void; thread: string | null; shown?: StepsShown };

const sameTools = (a: readonly Tool[], b: readonly Tool[]) => a.length === b.length && a.every((tool, index) => tool === b[index]);
const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every((each) => b.has(each));
const sameChange = (a: RowChange, b?: RowChange) => a === b || (!!b && a.turn === b.turn && a.file.path === b.file.path &&
  a.file.added === b.file.added && a.file.removed === b.file.removed);
const sameShown = (a?: StepsShown, b?: StepsShown) => a === b || (!!a && !!b && sameSet(a.opened, b.opened) && sameSet(a.asked, b.asked) &&
  a.changes.size === b.changes.size && [...a.changes].every(([key, change]) => sameChange(change, b.changes.get(key))));

/** A row changes only with its own item (steps: with their calls), so a new event redraws one row, not all. */
function sameRow(a: RowProps, b: RowProps): boolean {
  if (a.lane !== b.lane || a.agent !== b.agent || a.enter !== b.enter || a.day !== b.day || a.open !== b.open) return false;
  if (a.row.kind === "work" && b.row.kind === "work") {
    const [x, y] = [a.row.group, b.row.group];
    return x.running === y.running && x.started === y.started && x.ended === y.ended && x.answered === y.answered && x.steps === y.steps &&
      x.turn === y.turn && a.row.thread === b.row.thread;
  }
  if (a.row.kind === "steps" && b.row.kind === "steps") {
    return a.active === b.active && a.thread === b.thread && a.toggle === b.toggle && sameShown(a.shown, b.shown) && sameTools(stepsTools(a.row), stepsTools(b.row));
  }
  if (a.row.kind === "voice" && b.row.kind === "voice") return a.row.name === b.row.name;
  return a.row === b.row;
}

const EventRow = memo(function EventRow({ row: item, active, lane, agent, enter, open, toggle, thread, shown }: RowProps) {
  const key = item.kind + item.id;
  switch (item.kind) {
    case "you": {
      // Words a coordinator or another agent of the request sent this lane: its name over them, and its words as Markdown (they're a model's).
      const label = agentLabel(item.from);
      if (label) return (
        <li data-key={key} className={"message" + enter}>
          <Voice name={label} at={item.at} />
          <Markdown className="selectable md-talk" text={item.text} />
        </li>
      );
      return (
        <li data-key={key} className={"message" + enter} title={item.at === undefined ? undefined : clockTime(item.at, Date.now())}>
          <Voice you={item.from !== "app"} at={item.at} />
          {/* What went with the words, over them: pictures as thumbnails, other files by name. The item's id begins
              with its thread's (model/thread.ts `itemID`), where Rust keeps the sent copies. */}
          {item.attachments && <SentAttachments items={item.attachments} thread={item.id.slice(0, 36)} />}
          <div className="selectable talk-words whitespace-pre-wrap"><OwnWords text={item.text} /></div>
        </li>
      );
    }
    case "voice":
      return <li data-key={key} data-find-skip="" data-no-anchor="" className="message said-by"><Voice name={item.name} /></li>;
    case "agent":
      return (
        // `data-quote`: its thread (the item's id begins with it, model/thread.ts `itemID`), for Quote in message.
        <li data-key={key} data-quote={item.id.slice(0, 36)} className={"message group/said relative" + enter} title={item.at === undefined ? undefined : clockTime(item.at, Date.now())}>
          {item.at !== undefined && <span className="sr-only" data-find-skip=""><MessageTime at={item.at} />: </span>}
          <Markdown className="selectable md-talk" text={item.text} action={runAction(item.id.slice(0, 36))} />
          <KeepInNotes thread={item.id.slice(0, 36)} item={item.id} text={item.text} />
        </li>
      );
    case "steps":
      return <li data-key={key} className={enter || undefined}><StepsRow steps={item} active={active} thread={thread} open={open} toggle={toggle} {...shown!} /></li>;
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
      return <WorkLine group={item.group} agent={agent} thread={item.thread} column={lane ? "lane" : "thread"} rowKey={key} />;
    case "rewind":
      return <RewindPanel thread={item.thread} rowKey={key} />;
  }
}, sameRow);

/** `name`: whose words they are when nothing above says it ("" is Vix Code). */
function Writing({ of, name }: { of: string; name: string | null }) {
  if (!useReply(of)) return null;
  return <>
    {name !== null && <li aria-hidden="true" data-find-skip="" className="message said-by"><Voice name={name || undefined} /></li>}
    <li className="message"><LiveReply of={of} /></li>
  </>;
}

/** `voice`: the name the agent's words stand under (an agent of several, by its work); absent, Vix Code. `continued`: words
 *  of the same voice stand right above, so its first line needs no name. `writing`: the lane whose message, while its agent
 *  writes it, stands after the last row. */
export function Events({ items, active, lane = false, agent = DEFAULT_AGENT, voice, continued = false, writing }: {
  items: ChatItem[]; active: boolean; lane?: boolean; agent?: AgentKind; voice?: string; continued?: boolean; writing?: string;
}) {
  // Rewind to here's confirmation or result, once: in the column it was asked from, under the turn's own divider.
  const [state] = useStore();
  const checkpointed = items.find((item) => item.kind === "turn");
  const dividers = items.flatMap((item) => item.kind === "turn" ? [item.number] : []);
  const spot = checkpointed?.kind === "turn" ? rewindSpot(state.checkpoints[checkpointed.thread], lane ? "lane" : "thread", dividers) : null;
  const panel: Row | null = checkpointed?.kind === "turn" ? { kind: "rewind", id: "", thread: checkpointed.thread } : null;
  const thread = checkpointed?.kind === "turn" ? checkpointed.thread : null;
  // The rows the person turned: a line of steps, a step in it.
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const stream = useContext(StreamArea);
  const toggle = useCallback((key: string) => {
    // What opens grows under the row that was pressed: the stream stays there instead of keeping its end in view.
    if (stream) stream.following.current = false;
    setOpened((now) => {
      const next = new Set(now);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }, [stream]);
  const arrived = useArrivals();
  const day = new Date().toDateString(); // a message's time gains its date when the day changes
  // Shown elsewhere: a tool outside a lane, a question still waiting for its answer (laneRows, which find reads too).
  const shown = laneRows(items, lane);
  const groups = workGroups(shown, active);
  // What each ended turn recorded for the files its steps edited.
  const changes = new Map<string, RowChange>();
  groups.forEach((group, index) => {
    const turn = thread && group.turn !== null ? findTurn(state.checkpoints[thread]?.turns, group.turn) : undefined;
    if (!turn) return;
    const edits = shown.slice(group.at, groups[index + 1]?.at).flatMap((row) => row.kind === "steps" ? row.rows : [])
      .flatMap((step) => step.kind === "tool" ? [{ key: rowKey(step), summary: step.summary }] : []);
    for (const [key, change] of rowChanges(edits, turn)) changes.set(key, change);
  });
  // Find goes to a match inside folded steps: open the line and the reads in it, so there's something to go to.
  const latest = useRef(shown);
  latest.current = shown;
  useEffect(() => {
    const area = stream?.area.current;
    if (!area) return;
    const reveal = (event: Event) => {
      const key = (event as CustomEvent<string>).detail;
      const steps = latest.current.find((row) => row.kind === "steps" && rowKey(row) === key);
      if (steps?.kind === "steps") setOpened((now) => new Set([...now, key, ...steps.rows.flatMap((row) => row.kind === "reads" ? [rowKey(row)] : [])]));
    };
    area.addEventListener(FIND_REVEAL, reveal);
    return () => area.removeEventListener(FIND_REVEAL, reveal);
  }, [stream]);
  const rows: RowProps[] = [];
  const asked = askedAbout(items);
  const base = { active, lane, agent, day, open: false, toggle, thread };
  let next = 0;
  // A row that arrives while the thread is open moves in once; what was there when it opened stays still, and so do
  // earlier rows read back from disk above it (EarlierItems.tsx): only rows after the last one shown at open move.
  const fresh = shown.map((item) => arrived(item.kind + item.id));
  const lastShownAtOpen = fresh.lastIndexOf(false);
  // The agent's name, once over everything it says and does between two messages of someone else.
  let speaking = continued;
  shown.forEach((item, index) => {
    if (item.kind === "you") speaking = false;
    else if (!speaking && item.kind !== "turn") {
      speaking = true;
      rows.push({ ...base, row: { kind: "voice", id: item.kind + item.id, name: voice }, enter: "" });
    }
    const enter = fresh[index] && index > lastShownAtOpen && !(item.kind === "agent" && replies.wasRead(item.id)) ? " animate-vx-enter" : "";
    while (next < groups.length && groups[next]!.at === index) {
      const group = groups[next++]!;
      // Its key is the group's own ("work" and its first row's key), so it keeps its place as the turn grows.
      rows.push({ ...base, row: { kind: "work", id: group.key.slice("work".length), group, thread }, enter: "" });
    }
    const key = rowKey(item);
    if (item.kind === "steps") {
      const keys = item.rows.map(rowKey);
      rows.push({ ...base, row: item, enter, open: opened.has(key), shown: {
        changes: new Map(keys.flatMap((each) => changes.has(each) ? [[each, changes.get(each)!] as const] : [])),
        opened: new Set(keys.filter((each) => opened.has(each))),
        asked: new Set(stepsTools(item).map((tool) => tool.summary).filter((summary) => asked.has(summary))),
      } });
    } else rows.push({ ...base, row: item, enter });
    if (item.kind === "turn" && spot === item.number && panel) rows.push({ ...base, row: panel, enter: "" });
  });
  if (spot === "end" && panel) rows.push({ ...base, row: panel, enter: "" });
  const draw = (index: number) => {
    const props = rows[index]!;
    return <EventRow key={props.row.kind + props.row.id} {...props} />;
  };
  // Always through the window, which draws a short list whole: the tree keeps its shape at any length.
  const keep = rows.flatMap((props, index) => props.row.kind === "rewind" ? [index] : []);
  return <>
    <EventWindow keys={rows.map((props) => props.row.kind + props.row.id)} draw={draw} keep={keep} />
    {writing && <Writing of={writing} name={speaking ? null : voice ?? ""} />}
  </>;
}
