import { Button, StateGlyph } from "@vixentio/ui";
import { Inbox } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";

import { oneAgent } from "../model/coordinator.ts";
import { shortAge, type LocalBot } from "../model/localBots.ts";
import { plainLine } from "../model/markdown.ts";
import { newestSaid } from "../model/exchange.ts";
import { oneChange } from "../model/oneChange.ts";
import { cloudReviewLanes, reviewable } from "../model/publication.ts";
import { laneStage, needsYouItems } from "../model/request.ts";
import { originLabel, originOf } from "../model/slack.ts";
import { remotePage } from "../remote/live.ts";
import type { State, Store } from "../store.ts";
import { activityClearable, activitySections, type ActivityRow } from "./activity.ts";
import { AskRow, Question } from "./Asks.tsx";
import { LocalFace } from "./BotHome.tsx";
import { EmptyState } from "./EmptyState.tsx";
import { FinishedWork } from "./FinishedWork.tsx";
import { HostedActions, HostRequestCard } from "./HostRequestCard.tsx";
import { InlineMarkdown } from "./Markdown.tsx";
import { MoveRequests } from "./Move.tsx";
import { NightCard } from "./NightShift.tsx";
import { rightPanel } from "./rightPanel.ts";
import { inboxArrivalFocus, inboxCurrentId, inboxGlyph, inboxRefocus, targetWork, type InboxItem, type InboxTarget } from "./selectors.ts";
import { isTypingTarget, shortcutFor, type ShortcutId } from "./shortcuts.ts";
import { OpenThread, SlackIcon } from "./SlackOrigin.tsx";
import { useInbox } from "./useInbox.ts";
import { useStore } from "./useStore.ts";

const INBOX_KEYS: readonly ShortcutId[] = ["inboxNext", "inboxPrevious", "inboxAct", "inboxDeny", "inboxReply", "inboxOpen", "inboxDone"];
/** E takes only what waits on nobody's agent off the list: a finished change to review, a stop. Questions, plans and
 * teammates' asks stay until they're answered. */
const DONE_GROUPS = new Set(["reviews", "stopped"]);

/**
 * Opens what an ask is about in the work area: its request (its review for a finished change) or the hosted run. A
 * teammate's ask of this Mac and a move have their card on the Needs you page instead: false for those.
 */
export function openInboxTarget(store: Store, target: InboxTarget): boolean {
  if (target.kind === "incoming" || target.kind === "move") return false;
  if (target.kind === "night") {
    // The report is on the page itself; a queue that waits for Continue opens its page.
    if (target.paused) store.show({ kind: "tasks", tab: "night" });
    return target.paused;
  }
  if (target.kind === "handover" || target.kind === "message") {
    // The request it's about, when the team's list holds it; else the team's work.
    const item = target.work ? store.get().work.items.find((row) => row.id === target.work) : undefined;
    if (item) store.openWork(item);
    else store.show({ kind: "work" });
    return true;
  }
  if (target.kind === "shared") {
    // Its notification is read once opened; a request the list doesn't hold yet opens the team's work instead.
    void store.seenAssigned(target.work);
    const item = store.get().work.items.find((row) => row.id === target.work);
    if (item) store.openWork(item);
    else store.show({ kind: "work" });
    return true;
  }
  if (target.kind === "remote") {
    const page = remotePage(target.notice);
    if (page) store.show(page);
    return true;
  }
  if (target.kind === "pull") {
    store.show(target);
    return true;
  }
  if (target.kind === "hosted" || target.kind === "guidance") {
    store.show({ kind: "hosted", id: target.task });
    return true;
  }
  const lane = store.get().requests[target.request]?.lanes.find((each) => each.threadId === target.thread);
  // A stopped agent says why in its own work; what it asks is over the request's message box.
  if (target.thread && lane && laneStage(lane, []) === "failed") rightPanel.goTo(store, target.request, target.thread);
  else if (target.thread) store.follow(target.request, target.thread);
  else store.show({ kind: "thread", id: target.request });
  if (!target.review) return true;
  const request = store.get().requests[target.request];
  if (request && (reviewable(request) || cloudReviewLanes(request).length)) void store.review(request.id);
  else store.show({ kind: "thread", id: target.request, review: true });
  return true;
}

/**
 * The answer an ask takes from its row, where it can: a question, a handover, a held message, a teammate's ask or
 * guidance. Null when its action is to open something. A goal's page (GoalPage.tsx) answers its asks the same way.
 */
export function answerInbox(store: Store, item: InboxItem, answer: "allowOnce" | "deny" = "allowOnce"): Promise<unknown> | null {
  const { target } = item;
  const yes = answer !== "deny";
  if (target.kind === "message") return Promise.resolve(store.teamInbox.decide(target.id, yes));
  if (target.kind === "handover") return Promise.resolve(target.side === "sent" ? store.teamInbox.cancel(target.id) : store.teamInbox.answer(target.id, yes));
  if (item.question) return store.answer(item.question, answer);
  if (target.kind === "incoming" && item.action === "Accept") return Promise.resolve(store.hosting.decide(target.id, "accept"));
  if (target.kind === "move") return Promise.resolve(store.moving.open(target.task));
  // A finished run's guidance opens its card first, where it says the guidance waits for the next run.
  if (target.kind === "guidance" && (item.action === "Accept" || !yes)) return Promise.resolve(store.hostGuidance.decide(target.work, target.instruction, yes));
  return null;
}

/** The request whose finished change an ask is about, when there's a change to show; null for everything else. */
function finishedRequest(state: State, item: InboxItem) {
  const request = item.group === "reviews" && item.target.kind === "request" ? state.requests[item.target.request] : undefined;
  return request && oneChange(request) ? request : null;
}

/** The permission question an ask is about, as its request asks it; null for everything else. */
function askedQuestion(state: State, item: InboxItem) {
  if (item.group !== "questions" || item.target.kind !== "request" || !item.target.thread) return null;
  const { request: id, thread } = item.target;
  const request = state.requests[id];
  if (!request) return null;
  const open = needsYouItems(request).filter((each) => each.kind === "permission" && each.threadId === thread);
  const question = open.find((each) => each.kind === "permission" && each.questionId === item.question) ?? open[0];
  const lane = request.lanes.find((each) => each.threadId === thread);
  if (question?.kind !== "permission" || !lane?.thread) return null;
  return {
    question, stopping: lane.thread.stopping, name: oneAgent(request) ? "Vix Code" : lane.name,
    cloud: lane.thread.cloud?.questions.find((each) => each.id === question.questionId) ?? null,
  };
}

/**
 * Needs you: the list at the left (what waits, bots that wrote, finished work) and the chosen one at a reading size
 * beside it, answered there. Keyboard first (design § 6.3): J K (or ↑ ↓) move, A takes its action (allows a question), D
 * denies, R replies, O (or Return) opens what it's about, E marks finished work, a stop or a bot's news as seen. An
 * answered one hands over to the next.
 */
export function NeedsYou() {
  const [state, store] = useStore();
  const items = useInbox();
  const sections = useMemo(() => activitySections(items, state.localBots.list), [items, state.localBots.list]);
  // The list's order, which ↑ ↓ follow.
  const rows = sections.flatMap((section) => section.rows);
  const clearable = activityClearable(sections);
  const canClear = clearable.done.length + clearable.bots.length > 0;
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // The list's order at the last render, so a row that leaves hands over to the one that took its place.
  const previousIds = useRef<string[]>([]);
  const currentRowId = inboxCurrentId(rows, currentId, previousIds.current);
  const index = rows.findIndex((row) => row.id === currentRowId);
  const current = rows[index];
  const list = useRef<HTMLDivElement>(null);
  const page = useRef<HTMLElement>(null);
  const asked = current?.kind === "ask" ? askedQuestion(state, current.item) : null;

  const focusRow = (id: string) => {
    setCurrentId(id);
    list.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(id)}"]`)?.focus();
  };

  // What a team asks beside its requests is read again whenever the page opens.
  useEffect(() => { void store.teamInbox.refresh(); }, [store]);

  // Whether focus was last on the page: a focused control that's removed leaves focus on the document's body.
  const hadFocus = useRef(false);

  // When the current row leaves (answered, accepted), the row that took its place becomes current, and takes focus
  // when the page had it; a refresh never takes focus from a text field or another control.
  const orderKey = rows.map((row) => row.id).join("\n");
  useEffect(() => {
    previousIds.current = rows.map((row) => row.id);
    const currentLeft = currentId !== null && currentId !== currentRowId;
    if (!currentLeft) return;
    setCurrentId(currentRowId);
    const active = document.activeElement;
    const focus = list.current?.contains(active) ? "list" : !active || active === document.body ? "body" : "elsewhere";
    if (currentRowId && inboxRefocus({ currentLeft, focus, listHadFocus: hadFocus.current })) focusRow(currentRowId);
  }, [orderKey]);

  // The current row (the first) takes focus when the page first has rows, so the keys work at once. Only then:
  // later changes keep the person's place.
  const focusDecided = useRef(false);
  const hasRows = rows.length > 0;
  useEffect(() => {
    const step = inboxArrivalFocus({ decided: focusDecided.current, hasRows, typing: isTypingTarget(document.activeElement) });
    if (step === "wait") return;
    focusDecided.current = true;
    if (step === "focus" && currentRowId) focusRow(currentRowId);
  }, [hasRows]);

  function open(row: ActivityRow) {
    if (row.kind === "bot") store.show({ kind: "bot", id: row.bot.id });
    else openInboxTarget(store, row.item.target);
  }

  function act(row: ActivityRow, answer: "allowOnce" | "deny" = "allowOnce") {
    const answering = row.kind === "ask" ? answerInbox(store, row.item, answer) : null;
    if (!answering) return open(row);
    setBusy(row.id);
    void answering.finally(() => setBusy(null));
  }

  function seen(row: ActivityRow) {
    if (row.kind === "bot") void store.localBots.read(row.bot.id);
    else if (row.item.target.kind === "night") store.night.markRead();
    else if (DONE_GROUPS.has(row.item.group)) store.markDone(row.id);
  }

  function seeAll() {
    for (const id of clearable.done) store.markDone(id);
    for (const bot of clearable.bots) void store.localBots.read(bot);
  }

  function move(step: 1 | -1) {
    const next = rows[Math.min(rows.length - 1, Math.max(0, index + step))];
    if (next) focusRow(next.id);
  }

  /** R: the request, with its message box ready for words. */
  function reply(row: ActivityRow) {
    open(row);
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('main textarea[aria-label^="Message to"]:not(:disabled)')?.focus());
  }

  // The page's letters (design § 6.3). Caught before the app's own keys, so J and K move here rather than between
  // requests. A and D of a permission question are its own buttons' (useActionKeys).
  useEffect(() => {
    function onKey(event: globalThis.KeyboardEvent) {
      const id = shortcutFor(event, INBOX_KEYS, isTypingTarget(event.target));
      if (!id || !current || event.repeat || (asked && (id === "inboxAct" || id === "inboxDeny"))) return;
      const active = document.activeElement;
      if (active && active !== document.body && !page.current?.contains(active)) return;
      // Return on one of the page's buttons presses it.
      if (event.key === "Enter" && active instanceof HTMLButtonElement && !active.dataset.row) return;
      event.preventDefault();
      if (id === "inboxNext" || id === "inboxPrevious") return move(id === "inboxNext" ? 1 : -1);
      if (id === "inboxOpen") return open(current);
      if (id === "inboxReply") return current.kind === "ask" && current.item.target.kind === "request" ? reply(current) : undefined;
      if (id === "inboxDone") return seen(current);
      if (busy === current.id || (current.kind === "ask" && current.item.blocked)) return;
      if (id === "inboxAct") return act(current);
      if (current.kind === "ask" && (current.item.question || current.item.deny)) act(current, "deny");
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  function onListKey(event: KeyboardEvent) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    if (!rows.length) return;
    event.preventDefault();
    move(event.key === "ArrowDown" ? 1 : -1);
  }

  if (!rows.length || !current) return (
    <section aria-label="Needs you" className="h-full overflow-auto">
      <h1 className="sr-only">Needs you</h1>
      <EmptyState icon={Inbox} title="Nothing is waiting for you" className="mt-24">
        Questions, plans, bots’ news and finished work show here.
      </EmptyState>
    </section>
  );
  const now = Date.now();
  const finished = current.kind === "ask" && !!finishedRequest(state, current.item);
  return (
    <section ref={page} aria-label="Needs you" className="flex h-full min-h-0" onFocus={() => { hadFocus.current = true; }}
      onBlur={(event) => {
        // Focus that moved to another control leaves the page; focus lost with nowhere to go (a removed row) doesn't.
        const next = event.relatedTarget;
        if (next instanceof Node && !page.current?.contains(next)) hadFocus.current = false;
      }}>
      <h1 className="sr-only">Needs you</h1>
      <div className="flex w-[clamp(220px,30%,320px)] shrink-0 flex-col border-r border-hairline">
        <div ref={list} role="list" aria-label="What waits" onKeyDown={onListKey} className="min-h-0 flex-1 overflow-auto px-2.5 pb-3">
          {sections.map((section, place) => (
            <div key={section.group} role="group" aria-labelledby={`inbox-${section.group}`}>
              <div className="flex h-10 items-end gap-1.5 px-2 pb-1.5 text-xs text-fg-tertiary">
                <h2 id={`inbox-${section.group}`}>{section.label}</h2><span className="tabular-nums">{section.rows.length}</span>
                {place === sections.length - 1 && canClear && (
                  <button type="button" onClick={seeAll} title="Finished work, stops and bots’ news leave the list. Questions and plans stay until you answer them."
                    className="-my-1 ml-auto rounded-control px-1.5 py-1 hover:bg-hover hover:text-fg">Mark all as seen</button>
                )}
              </div>
              {section.rows.map((row) => <ListRow key={row.id} row={row} current={row.id === current.id} now={now} onChoose={() => setCurrentId(row.id)} onOpen={() => open(row)} />)}
            </div>
          ))}
        </div>
      </div>
      <div className="min-w-0 flex-1 overflow-auto">
        <article key={current.id} aria-label={current.kind === "bot" ? current.bot.name : current.item.title} className={`mx-auto flex min-h-full w-full flex-col px-8 pt-10 pb-5 ${finished ? "max-w-[820px]" : "max-w-[640px]"}`}>
          <Context row={current} titled={!finished} at={index + 1} of={rows.length} now={now} onOpen={() => open(current)} />
          {asked ? <Question key={asked.question.questionId} page shortcuts question={asked.question} name={asked.name} cloudQuestion={asked.cloud} stopping={asked.stopping} />
            : current.kind === "bot" ? <BotNews bot={current.bot} onOpen={() => open(current)} onSeen={() => seen(current)} />
            : <Ask item={current.item} busy={busy === current.id} act={(answer) => act(current, answer)} />}
          <p className="mt-auto flex flex-wrap items-center gap-1.5 pt-10 text-xs text-fg-tertiary">
            <kbd>J</kbd><kbd>K</kbd><span className="mr-2">Move</span><kbd>O</kbd><span className="mr-2">Open</span>
            {current.kind === "ask" && current.item.target.kind === "request" && <><kbd>R</kbd><span className="mr-2">Reply</span></>}
            {(current.kind === "bot" || DONE_GROUPS.has(current.item.group)) && <><kbd>E</kbd>Mark as seen</>}
          </p>
        </article>
      </div>
    </section>
  );
}

/** One line of the list: its Cube (a bot's face), what it's about over what it asks, and its age. */
function ListRow({ row, current, now, onChoose, onOpen }: { row: ActivityRow; current: boolean; now: number; onChoose: () => void; onOpen: () => void }) {
  const [state] = useStore();
  const title = row.kind === "bot" ? row.bot.name : row.item.title;
  // Finished work says what came of the newest message.
  const done = row.kind === "ask" ? finishedRequest(state, row.item) : null;
  const said = row.kind === "bot" ? row.bot.lastLine : done && newestSaid(done);
  const second = said ? plainLine(said) : row.kind === "ask" ? row.item.asked : "";
  const place = row.kind === "bot" ? row.bot.project?.name : row.item.project;
  const age = row.at === undefined ? null : shortAge(row.at, now);
  return (
    <div role="listitem">
      <button type="button" data-row={row.id} tabIndex={current ? 0 : -1} aria-current={current || undefined}
        title={[title, place].filter(Boolean).join(" · ")} aria-label={[title, row.kind === "bot" ? `${row.bot.unread} unread` : null, second, place].filter(Boolean).join(", ")}
        className="tree-row items-start! py-1.5! aria-[current=true]:bg-selection!" onFocus={onChoose} onClick={onChoose} onDoubleClick={onOpen}>
        <span className="flex h-5 w-4 shrink-0 items-center justify-center">
          {row.kind === "bot" ? <LocalFace bot={row.bot} size={16} plain /> : <StateGlyph kind={inboxGlyph(row.item)} />}
        </span>
        <span aria-hidden className="flex min-w-0 flex-1 flex-col">
          <span className="flex h-5 min-w-0 items-center gap-2">
            <span className="min-w-0 truncate">{title}</span>
            {age && <span className="ml-auto shrink-0 text-xs text-fg-tertiary tabular-nums">{age}</span>}
          </span>
          {second && <span className="truncate text-xs leading-[18px] text-fg-secondary">{said ? second : <InlineMarkdown compact text={second} />}</span>}
        </span>
      </button>
    </div>
  );
}

/** Over the chosen one: what it's about (opens it), its project, and its place among the others. */
function Context({ row, titled, at, of, now, onOpen }: { row: ActivityRow; /** Its name, unless the page says it below. */ titled: boolean; at: number; of: number; now: number; onOpen: () => void }) {
  const [state] = useStore();
  const origin = row.kind === "ask" ? originOf(state.slack.origins, targetWork(row.item.target, state.host.live)) : null;
  const project = row.kind === "bot" ? row.bot.project?.name : row.item.project;
  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-fg-secondary">
      {row.kind === "bot" ? <LocalFace bot={row.bot} size={24} plain /> : <StateGlyph kind={inboxGlyph(row.item)} />}
      <button type="button" className="min-w-0 truncate rounded-sm hover:text-fg hover:underline" title="Open it (O)" onClick={onOpen}>{!titled ? "Finished" : row.kind === "bot" ? row.bot.name : row.item.title}</button>
      {project && <span className="text-fg-tertiary">{project}</span>}
      {row.at !== undefined && <time className="text-fg-tertiary tabular-nums" dateTime={new Date(row.at).toISOString()} title={new Date(row.at).toLocaleString()}>{shortAge(row.at, now)}</time>}
      {of > 1 && <span className="ml-auto text-xs text-fg-tertiary tabular-nums">{at} of {of}</span>}
      {origin && <span className="flex basis-full items-center gap-1.5 text-xs text-fg-tertiary"><SlackIcon origin={origin} /><span className="truncate">{originLabel(origin)}</span><OpenThread origin={origin} /></span>}
    </div>
  );
}

/** Everything but a permission question: what is asked, its own card where it has one, and its action. */
function Ask({ item, busy, act }: { item: InboxItem; busy: boolean; act: (answer?: "allowOnce" | "deny") => void }) {
  const [state, store] = useStore();
  const { host, teamInbox, hostGuidance } = state;
  const { target } = item;
  const teamItem = target.kind === "handover" || target.kind === "message" ? target.id : null;
  const guidance = target.kind === "guidance" ? target.instruction : null;
  const finished = target.kind === "guidance" && item.action === "Open" ? target : null;
  const incoming = target.kind === "incoming" ? host.live.incoming.find((ask) => ask.id === target.id) : undefined;
  const disabled = busy || item.blocked || (!!teamItem && teamInbox.busy.includes(teamItem)) || (!!guidance && hostGuidance.busy.includes(guidance));
  const failed = teamItem ? teamInbox.errors[teamItem] : guidance ? hostGuidance.errors[guidance] : undefined;
  // A teammate's ask, a move and a night's report have a card with everything in it, their answers too.
  if (incoming) return <HostRequestCard item={incoming} first />;
  if (target.kind === "move") return <MoveRequests only={target.task} />;
  if (target.kind === "night" && !target.paused) return <NightCard />;
  const request = finishedRequest(state, item);
  if (request) return <FinishedWork request={request} title={item.title} onReview={() => act()} />;
  return <>
    <AskRow page title={<InlineMarkdown text={item.asked} />}
      reason={finished && (host.continueWithGuidanceSupported ? "Accept saves guidance for the next run." : "Accept saves guidance for the next run. It starts nothing now.")}
      below={failed && <p role="alert" className="mt-3 text-xs text-danger">{failed}</p>}>
      {finished && <Button disabled={disabled} onClick={() => void store.hostGuidance.decide(finished.work, finished.instruction, true)}>Accept</Button>}
      {(item.question || item.deny) && <Button disabled={disabled} onClick={() => act("deny")}>{item.deny ?? "Deny"} <kbd>D</kbd></Button>}
      <Button variant="primary" disabled={disabled} title={item.blocked ? "Waiting for the request’s details" : undefined} onClick={() => act()}>{item.action} <kbd>A</kbd></Button>
    </AskRow>
    {target.kind === "hosted" && <HostedActions task={target.task} />}
  </>;
}

/** A bot that wrote: its last words, and its page. */
function BotNews({ bot, onOpen, onSeen }: { bot: LocalBot; onOpen: () => void; onSeen: () => void }) {
  return (
    <AskRow page title={plainLine(bot.lastLine ?? "") || `${bot.name} wrote to you`} reason={bot.unread > 1 ? `${bot.unread} new messages` : undefined}>
      <Button onClick={onSeen}>Mark as seen <kbd>E</kbd></Button>
      <Button variant="primary" onClick={onOpen}>Open <kbd>A</kbd></Button>
    </AskRow>
  );
}
