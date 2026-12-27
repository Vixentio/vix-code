import { useWindow } from "@vixentio/ui/window";
import { BusyRing, Button } from "@vixentio/ui";
import { COPYABLE, CopyMessage } from "./CopyMessage.tsx";
import { KeepInNotes } from "./GoalLinks.tsx";
import { SentAttachments } from "./Attachments.tsx";
import { ChevronRight, CircleCheck } from "lucide-react";
import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { rewindSpot, type RewindColumn } from "../checkpointStore.ts";
import { DEFAULT_AGENT, type AgentKind } from "../model/agents.ts";
import { writtenBy } from "../model/botAgents.ts";
import { laneRows, rowKey } from "../model/findInLane.ts";
import { agentLabel } from "../model/laneMessages.ts";
import { placeAsides, type Aside } from "../model/asides.ts";
import { replies } from "../model/replies.ts";
import type { ChatItem } from "../model/thread.ts";
import { plainLine } from "../model/markdown.ts";
import { stepsTools, type Steps } from "../model/steps.ts";
import { askedAbout, rowChanges, troubles, turnFilesWords, type Outcome, type RowChange } from "../model/toolRows.ts";
import { findTurn, type TurnFile } from "../model/turns.ts";
import { LiveReply, useReply, useSpeaks } from "./LiveReply.tsx";
import { LongMessage } from "./LongMessage.tsx";
import { Markdown, OwnWords } from "./Markdown.tsx";
import { runAction } from "./RunInTerminal.tsx";
import { AsideAnswer, AsideQuestion } from "./Asides.tsx";
import { Voice } from "./Voice.tsx";
import { answerAt, foldedRows, stepUnderWay, turnModel, workGroups, workLine, type WorkGroup } from "../model/turnWork.ts";
import { clockTime, elapsed, type Tool } from "./selectors.ts";
import { useArrivals } from "./motion.ts";
import { LineCounts } from "./FilePath.tsx";
import { StepsRow, TurnFiles } from "./ToolRows.tsx";
import { RewindPanel, TurnTag } from "./Turns.tsx";
import { EventWindow, FIND_RELEASE, FIND_REVEAL, STREAM_TURNED, StreamArea } from "./EventWindow.tsx";
import { followsAfterScroll } from "./windowing.ts";
import { usage } from "./usageRead.ts";
import { toMessageBox } from "./messageBox.ts";
import { useStoreValue } from "./useStore.ts";

/** Keep following new messages only while the reader is at the end. `end`: when it changes, the person wrote what begins
 *  something new, and the end comes into view wherever they were reading. */
export function Stream({ children, follow = true, end }: { children: ReactNode; follow?: boolean; end?: number }) {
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
  // How tall its area was then.
  const room = useRef(0);
  // Keep the end in view, only while following (never while find holds the stream or the reader scrolled back).
  const scroll = useMemo(() => ({ area, following, pin: () => {
    const node = area.current;
    if (!node || !followProp.current || !following.current || held.current) return;
    node.scrollTop = node.scrollHeight;
    // Its scroll event comes a frame later, when the content may have grown again (the window is being resized): it isn't
    // the reader moving either.
    lastTop.current = node.scrollTop;
    room.current = node.clientHeight;
  }, settled: () => {
    // The list moved the scroll itself (a reader's row put back): that isn't the reader moving.
    if (area.current) lastTop.current = area.current.scrollTop;
  } }), []);
  const begun = useRef(end);
  useLayoutEffect(() => {
    if (begun.current !== end) following.current = true;
    begun.current = end;
    scroll.pin();
  });
  // Rows that grow after they're drawn (code highlighted late, a tool card opened, a window measured) don't render
  // the stream: its content's size changing re-pins it. A newer WebKit's own scroll anchoring is off here: a reader's row is
  // kept by the list itself (EventWindow.tsx), and both at once throw them elsewhere.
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
    <div className="relative min-h-0 flex-1 overflow-auto [overflow-anchor:none] px-6 @4xl:px-10 [mask-image:linear-gradient(to_bottom,transparent,black_20px)]" ref={area} data-stream-area="" onScroll={({ currentTarget: area }) => {
      const top = area.scrollTop;
      following.current = followsAfterScroll({ fromEnd: area.scrollHeight - area.clientHeight - top, top, lastTop: lastTop.current, held: held.current, following: following.current, follow: followProp.current, grew: area.clientHeight - room.current });
      lastTop.current = top;
      room.current = area.clientHeight;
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
 *  files its checkpoint recorded under it. Its right end is the turn's place and its menu. `fold`: in the conversation the
 *  line stands for what the agent did, and opens to it in place; while it runs it says the step under way (`doing`). A
 *  step that was refused is said on it too: closed, nothing else would. */
function WorkLine({ group, agent, thread, column, rowKey: key, fold, doing, numbered, stop }: {
  group: WorkGroup; agent: AgentKind; thread: string | null; column: RewindColumn; rowKey: string; fold?: Fold; doing?: string; numbered?: boolean; stop?: () => void;
}) {
  const checkpoints = useStoreValue((state) => state.checkpoints);
  const turn = thread && group.turn !== null ? findTurn(checkpoints[thread]?.turns, group.turn) : undefined;
  const win = useWindow();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!group.running || group.started === null) return;
    const timer = window.setInterval(() => { if (!win.document.hidden) setNow(Date.now()); }, 1000);
    return () => window.clearInterval(timer);
  }, [group.running, group.started, win]);
  // A turn the agent never took up has only its place, and one with something under it always has a line to open.
  const words = fold && !group.answered && !group.running ? "" : workLine(group, now, elapsed) || (fold?.toggle ? "Worked" : "");
  // Read with the lane's tokens (TokenMeter.tsx), when it opens and when a turn ends.
  const reported = () => (thread ? turnModel(group, usage.get().meters[thread]?.invocations) : null);
  const model = useSyncExternalStore(usage.subscribe, reported, reported);
  // Only the turn's place (its checkpoint, no work of its own): the tag and its menu, quietly at the right.
  if (!words) return (
    <li data-key={key} data-find-skip="" data-no-anchor="" className="my-1 flex min-h-7 items-center justify-end text-[13px] text-fg-secondary">
      {thread && group.turn !== null && <TurnTag thread={thread} number={group.turn} column={column} numbered={numbered} filesSaid={!numbered && !turn?.filesChanged} />}
    </li>
  );
  const files = turnFilesWords(turn);
  const said = files && turn ? (
    <span className="flex items-center gap-1.5 whitespace-nowrap">{words}, {files}{(turn.added > 0 || turn.removed > 0) && ","}<LineCounts added={turn.added} removed={turn.removed} /></span>
  ) : words;
  const time = <>
    {group.running && <BusyRing />}<span aria-hidden={group.running || undefined} className="shrink-0">{said}</span>
    {group.running && <span className="sr-only">Working</span>}
  </>;
  const beside = <>
    {model && <span className="hidden min-w-0 truncate text-xs text-fg-tertiary @[34rem]:inline" title={model}>{writtenBy({ agent, model }, null)}</span>}
    {thread && group.turn !== null && <TurnTag thread={thread} number={group.turn} column={column} numbered={numbered} filesSaid />}
    {group.running && stop && <Button size="sm" variant="plain" className="-mr-1.5 ml-auto shrink-0" title="Stop this. Everyone’s work stays as it is." onClick={(event) => { toMessageBox(event.currentTarget); stop(); }}>Stop</Button>}
  </>;
  const changed = thread && turn && turn.files.length > 0 && <TurnFiles thread={thread} turn={turn.number} files={turn.files} more={turn.filesChanged - turn.files.length} />;
  if (fold) {
    const refused = !fold.open && group.denied > 0 && <span className="shrink-0 text-xs text-fg-tertiary">{troubles(Array<Outcome>(group.denied).fill("Denied"))}</span>;
    const step = doing && !fold.open && <><span aria-hidden className="text-fg-tertiary">·</span><span key={doing} className="min-w-0 animate-vx-fade truncate">{doing}</span></>;
    return (
      <li data-key={key} data-find-skip="" data-no-anchor="" aria-live="off" className="mt-1 mb-2 text-[13px] text-fg-secondary first:mt-0">
        <div className="flex min-h-7 items-center gap-2">
          {fold.toggle ? (
            <button type="button" aria-expanded={fold.open} onClick={fold.toggle} className="-ml-1.5 flex min-h-7 min-w-0 items-center gap-1.5 rounded-row pr-2 pl-1.5 text-left hover:bg-hover hover:text-fg">
              {time}{refused}{step}<ChevronRight size={14} aria-hidden className={`shrink-0 text-fg-tertiary transition-transform duration-150 motion-reduce:transition-none ${fold.open ? "rotate-90" : ""}`} />
            </button>
          ) : <span className="flex min-w-0 items-center gap-1.5">{time}{step}</span>}
          {beside}
        </div>
        {fold.open && changed}
      </li>
    );
  }
  return (
    <li data-key={key} data-find-skip="" data-no-anchor="" aria-live="off" className="mt-4 mb-2 text-[13px] text-fg-secondary first:mt-0">
      <div className="mb-1 flex min-h-8 items-center gap-2 border-b border-hairline pb-1.5">
        <span className="flex h-7 items-center gap-2">{time}</span>
        {beside}
      </div>
      {changed}
    </li>
  );
}

/** `toggle`: absent when nothing is under the line. */
interface Fold { open: boolean; toggle?: () => void }
type Row = Exclude<ChatItem, Tool> | Steps | { kind: "rewind"; id: string; thread: string }
  | { kind: "work"; id: string; group: WorkGroup; thread: string | null } | { kind: "voice"; id: string; name: string | undefined }
  | { kind: "aside" | "asideAnswer"; id: string; aside: Aside };
/** What a row of steps shows beside its calls: what its turn recorded for its edits, the rows in it the reader turned and
 *  the calls that wait for an answer. */
interface StepsShown { changes: ReadonlyMap<string, RowChange>; opened: ReadonlySet<string>; asked: ReadonlySet<string> }
type RowProps = { row: Row; active: boolean; lane: boolean; agent: AgentKind; enter: string; day: string;
  open: boolean; toggle: (key: string) => void; thread: string | null; shown?: StepsShown; numbered?: boolean; stop?: () => void;
  /** A turn's line in the conversation: whether something is under it, and what the turn is at. */
  folds?: "empty" | "full"; doing?: string;
  /** The answer its turn ended with, and nothing came after it. */
  answer?: boolean };

const sameTools = (a: readonly Tool[], b: readonly Tool[]) => a.length === b.length && a.every((tool, index) => tool === b[index]);
const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every((each) => b.has(each));
const sameChange = (a: RowChange, b?: RowChange) => a === b || (!!b && a.turn === b.turn && a.file.path === b.file.path &&
  a.file.added === b.file.added && a.file.removed === b.file.removed);
const sameShown = (a?: StepsShown, b?: StepsShown) => a === b || (!!a && !!b && sameSet(a.opened, b.opened) && sameSet(a.asked, b.asked) &&
  a.changes.size === b.changes.size && [...a.changes].every(([key, change]) => sameChange(change, b.changes.get(key))));

/** A row changes only with its own item (steps: with their calls), so a new event redraws one row, not all. */
function sameRow(a: RowProps, b: RowProps): boolean {
  if (a.lane !== b.lane || a.agent !== b.agent || a.enter !== b.enter || a.day !== b.day || a.open !== b.open || a.folds !== b.folds ||
    a.doing !== b.doing || a.answer !== b.answer || a.numbered !== b.numbered || !a.stop !== !b.stop) return false;
  if (a.row.kind === "work" && b.row.kind === "work") {
    const [x, y] = [a.row.group, b.row.group];
    return x.running === y.running && x.started === y.started && x.ended === y.ended && x.answered === y.answered && x.steps === y.steps && x.denied === y.denied &&
      x.turn === y.turn && a.row.thread === b.row.thread;
  }
  if (a.row.kind === "steps" && b.row.kind === "steps") {
    return a.active === b.active && a.thread === b.thread && a.toggle === b.toggle && sameShown(a.shown, b.shown) && sameTools(stepsTools(a.row), stepsTools(b.row));
  }
  if (a.row.kind === "voice" && b.row.kind === "voice") return a.row.name === b.row.name;
  if ((a.row.kind === "aside" || a.row.kind === "asideAnswer") && a.row.kind === b.row.kind) return a.row.aside === (b.row as typeof a.row).aside;
  return a.row === b.row;
}

const EventRow = memo(function EventRow({ row: item, active, lane, agent, enter, open, toggle, thread, shown, folds, doing, answer, numbered, stop }: RowProps) {
  const key = item.kind + item.id;
  switch (item.kind) {
    case "you": {
      // Words a coordinator or another agent of the request sent this lane: its name over them, and its words as Markdown (they're a model's).
      const label = agentLabel(item.from);
      if (label) return (
        <li data-key={key} className={`message ${COPYABLE}${enter}`}>
          <Voice name={label} at={item.at} />
          <Markdown className="selectable md-talk" text={item.text} />
          <CopyMessage text={item.text} />
        </li>
      );
      return (
        <li data-key={key} className={`message ${COPYABLE}${enter}`} title={item.at === undefined ? undefined : clockTime(item.at, Date.now())}>
          <Voice you={item.from !== "app"} at={item.at} />
          {/* What went with the words, over them: pictures as thumbnails, other files by name. The item's id begins
              with its thread's (model/thread.ts `itemID`), where Rust keeps the sent copies. */}
          {item.attachments && <SentAttachments items={item.attachments} thread={item.id.slice(0, 36)} />}
          <LongMessage id={item.id}><div className="selectable talk-words whitespace-pre-wrap"><OwnWords text={item.text} /></div></LongMessage>
          <CopyMessage text={item.text} />
        </li>
      );
    }
    case "voice":
      return <li data-key={key} data-find-skip="" data-no-anchor="" className="message said-by"><Voice name={item.name} /></li>;
    // A question that was answered beside the work, and what was said to it (model/asides.ts).
    case "aside":
      return <li data-key={key} data-find-skip="" className={`message ${COPYABLE}${enter}`}><AsideQuestion aside={item.aside} /></li>;
    case "asideAnswer":
      return <li data-key={key} data-find-skip="" className="message"><Voice /><AsideAnswer aside={item.aside} /></li>;
    case "agent":
      return (
        // `data-quote`: its thread (the item's id begins with it, model/thread.ts `itemID`), for Quote in message.
        <li data-key={key} data-quote={item.id.slice(0, 36)} className={`message ${COPYABLE}${enter}`} title={item.at === undefined ? undefined : clockTime(item.at, Date.now())}>
          {item.at !== undefined && <span className="sr-only" data-find-skip=""><MessageTime at={item.at} />: </span>}
          <Markdown className="selectable md-talk" text={item.text} action={runAction(item.id.slice(0, 36))} />
          <KeepInNotes thread={item.id.slice(0, 36)} item={item.id} text={item.text} />
          <CopyMessage text={item.text} always={answer} />
        </li>
      );
    case "steps":
      return <li data-key={key} aria-live="off" className={enter || undefined}><StepsRow steps={item} active={active} thread={thread} open={open} toggle={toggle} {...shown!} /></li>;
    case "question":
      return (
        <li data-key={key} className={"selectable flex min-h-7 items-center gap-2 text-[13px] text-fg-secondary" + enter}>
          <CircleCheck size={14} aria-hidden className="shrink-0 text-fg-tertiary" />
          <span className="shrink-0">{item.unanswered ? "Stopped before you answered" : "Answered"}</span><span className="min-w-0 truncate text-fg">{plainLine(item.summary)}</span>
        </li>
      );
    case "notice":
      return <li data-key={key} className={`selectable message text-[13px] ${item.tone === "failed" ? "text-danger" : "text-fg-secondary"}${enter}`}
        role={item.tone === "failed" ? "alert" : undefined}>{item.text}</li>;
    case "turn":
      // Its end is said on its turn's work line (WorkLine); the row stays, drawing nothing, so the list keeps its place.
      return null;
    case "work":
      return <WorkLine group={item.group} agent={agent} thread={item.thread} column={lane ? "lane" : "thread"} rowKey={key} fold={folds ? { open, toggle: folds === "full" ? () => toggle(item.group.key) : undefined } : undefined} doing={doing} numbered={numbered} stop={stop} />;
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
export function Events({ items, active, lane = false, agent = DEFAULT_AGENT, voice, continued = false, writing, folds = false, earlier = false, numbered = true, asides, stop }: {
  items: ChatItem[]; active: boolean; lane?: boolean; agent?: AgentKind; voice?: string; continued?: boolean; writing?: string;
  /** The conversation with Vix Code: each turn is its line and the agent's newest words, until the person opens it. */
  folds?: boolean;
  /** What came of an earlier message. */
  earlier?: boolean;
  /** Whether a turn says its number: not in a conversation with Vix Code, where an agent's turns aren't the person's messages. */
  numbered?: boolean;
  /** Questions answered beside this work: each stands where it was asked, and the turn it was asked in stays one turn. */
  asides?: readonly Aside[];
  /** Stops the turn that is running, where nothing else beside the conversation does. */
  stop?: () => void;
}) {
  // Rewind to here's confirmation or result, once: in the column it was asked from, under the turn's own divider.
  const checkpoints = useStoreValue((state) => state.checkpoints);
  const checkpointed = items.find((item) => item.kind === "turn");
  const dividers = items.flatMap((item) => item.kind === "turn" ? [item.number] : []);
  const spot = checkpointed?.kind === "turn" ? rewindSpot(checkpoints[checkpointed.thread], lane ? "lane" : "thread", dividers) : null;
  const panel: Row | null = checkpointed?.kind === "turn" ? { kind: "rewind", id: "", thread: checkpointed.thread } : null;
  const thread = checkpointed?.kind === "turn" ? checkpointed.thread : null;
  // The rows the person turned: a line of steps, a step in it.
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const stream = useContext(StreamArea);
  const turned = useRef(false);
  const toggle = useCallback((key: string) => {
    // What opens grows under the row that was pressed: the stream stays there instead of keeping its end in view, and no
    // list puts a row under it back where it was.
    if (stream) stream.following.current = false;
    stream?.area.current?.dispatchEvent(new CustomEvent(STREAM_TURNED));
    turned.current = true;
    setOpened((now) => {
      const next = new Set(now);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }, [stream]);
  // With nothing below what the reader sees, the end is where they are.
  useLayoutEffect(() => {
    const area = stream?.area.current;
    if (!turned.current || !stream || !area) return;
    turned.current = false;
    stream.following.current = area.scrollHeight - area.clientHeight - area.scrollTop < 1;
    stream.settled?.();
  }, [opened, stream]);
  const arrived = useArrivals();
  // What stood under a closed line didn't just arrive when the line opens: it is there at once, so nothing under it moves.
  const stood = useRef(new Set<string>());
  const day = new Date().toDateString(); // a message's time gains its date when the day changes
  // Shown elsewhere: a tool outside a lane, a question still waiting for its answer (laneRows, which find reads too).
  const shown = laneRows(items, lane);
  const groups = workGroups(shown, active);
  const ended = (group: WorkGroup) => (thread && group.turn !== null ? findTurn(checkpoints[thread]?.turns, group.turn) : undefined);
  // While its next words are written, the ones before them go with the rest.
  const speaks = useSpeaks(writing);
  const under = folds ? foldedRows(shown, groups, { earlier, writing: speaks }) : null;
  // What each ended turn recorded for the files its steps edited.
  const changes = new Map<string, RowChange>();
  groups.forEach((group, index) => {
    const turn = ended(group);
    if (!turn) return;
    const edits = shown.slice(group.at, groups[index + 1]?.at).flatMap((row) => row.kind === "steps" ? row.rows : [])
      .flatMap((step) => step.kind === "tool" ? [{ key: rowKey(step), summary: step.summary }] : []);
    for (const [key, change] of rowChanges(edits, turn)) changes.set(key, change);
  });
  // Find goes to a match inside folded steps: open the line and the reads in it, so there's something to go to.
  const latest = useRef({ shown, under });
  latest.current = { shown, under };
  useEffect(() => {
    const area = stream?.area.current;
    if (!area) return;
    const reveal = (event: Event) => {
      const key = (event as CustomEvent<string>).detail;
      const { shown, under } = latest.current;
      const at = shown.findIndex((row) => rowKey(row) === key), steps = shown[at];
      const [turn] = [...under ?? []].find(([, rows]) => rows.includes(at)) ?? [];
      if (steps?.kind === "steps") setOpened((now) => new Set([...now, key, ...steps.rows.flatMap((row) => row.kind === "reads" ? [rowKey(row)] : [])]));
      if (turn) setOpened((now) => new Set([...now, turn]));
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
  const folded = new Set([...under ?? []].flatMap(([key, rows]) => (opened.has(key) ? [] : rows)));
  // The answer of a conversation at rest, when nobody wrote since.
  const answer = active || earlier || shown.at(-1)?.kind === "you" ? -1 : answerAt(shown);
  const places = placeAsides(asides ?? [], asides?.length ? shown.map((row) => (row.kind === "steps" ? stepsTools(row)[0]?.at : row.at)) : []);
  const place = (index: number) => {
    for (const aside of places.get(index) ?? []) {
      rows.push({ ...base, row: { kind: "aside", id: aside.id, aside }, enter: arrived(aside.id) ? " animate-vx-enter" : "" }, { ...base, row: { kind: "asideAnswer", id: aside.id, aside }, enter: "" });
      speaking = false;
    }
  };
  shown.forEach((item, index) => {
    place(index);
    if (item.kind === "you") speaking = false;
    // A row folded under a turn's line that stands above has nothing to put a name over.
    else if (!speaking && item.kind !== "turn" && (!folded.has(index) || groups[next]?.at === index)) {
      speaking = true;
      rows.push({ ...base, row: { kind: "voice", id: item.kind + item.id, name: voice }, enter: "" });
    }
    if (folded.has(index)) stood.current.add(rowKey(item));
    const enter = fresh[index] && index > lastShownAtOpen && !stood.current.has(rowKey(item)) && !(item.kind === "agent" && replies.wasRead(item.id)) ? " animate-vx-enter" : "";
    while (next < groups.length && groups[next]!.at === index) {
      const group = groups[next++]!;
      // Its key is the group's own ("work" and its first row's key), so it keeps its place as the turn grows.
      const turn = ended(group), doing = asked.size ? "Waiting for you" : speaks ? null : stepUnderWay(shown.at(-1));
      if (!folds || group.answered || group.running || turn) rows.push({
        ...base, row: { kind: "work", id: group.key.slice("work".length), group, thread }, enter: "", numbered, ...(group.running && stop ? { stop } : {}),
        ...(under ? { folds: under.get(group.key)!.length || turn?.files.length ? "full" : "empty", open: opened.has(group.key), ...(group.running && doing ? { doing } : {}) } : {}),
      });
    }
    if (folded.has(index)) return;
    const key = rowKey(item);
    if (item.kind === "steps") {
      const keys = item.rows.map(rowKey);
      rows.push({ ...base, row: item, enter, open: opened.has(key), shown: {
        changes: new Map(keys.flatMap((each) => changes.has(each) ? [[each, changes.get(each)!] as const] : [])),
        opened: new Set(keys.filter((each) => opened.has(each))),
        asked: new Set(stepsTools(item).map((tool) => tool.summary).filter((summary) => asked.has(summary))),
      } });
    } else rows.push({ ...base, row: item, enter, ...(index === answer ? { answer: true } : {}) });
    if (item.kind === "turn" && spot === item.number && panel) rows.push({ ...base, row: panel, enter: "" });
  });
  if (asides?.length) place(shown.length);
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
