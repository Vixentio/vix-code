import { Button, StateGlyph } from "@vixentio/ui";
import { Inbox } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";

import { shortAge } from "../model/localBots.ts";
import { cloudReviewLanes, reviewable } from "../model/publication.ts";
import { EmptyState } from "./EmptyState.tsx";
import { HostedActions, HostRequestCard } from "./HostRequestCard.tsx";
import { InlineMarkdown } from "./Markdown.tsx";
import { MoveRequests } from "./Move.tsx";
import { NightCard } from "./NightShift.tsx";
import { INBOX_GROUPS, inboxArrivalFocus, inboxCurrentId, inboxGlyph, inboxItems, inboxRefocus, targetWork, type InboxItem, type InboxTarget } from "./selectors.ts";
import { remotePage } from "../remote/live.ts";
import type { Store } from "../store.ts";
import { isTypingTarget, shortcutFor, type ShortcutId } from "./shortcuts.ts";
import { originLabel, originOf } from "../model/slack.ts";
import { OpenThread, SlackIcon } from "./SlackOrigin.tsx";
import { useRemoteWaiting } from "./remoteWaiting.ts";
import { useStore } from "./useStore.ts";

const INBOX_KEYS: readonly ShortcutId[] = ["inboxNext", "inboxPrevious", "inboxAct", "inboxDeny", "inboxReply", "inboxOpen", "inboxDone"];
/** E takes only what waits on nobody's agent off the list: a finished change to review, a stop. Questions, plans and
 * teammates' asks stay until they're answered. */
const DONE_GROUPS = new Set(["reviews", "stopped"]);

/** A summary's Markdown (its `code` spans, mostly), as the question card shows it, on one line. */
function Asked({ text }: { text: string }) {
  return <InlineMarkdown compact text={text} />;
}

/**
 * Opens what an ask is about in the work area: its lane (its review for a finished change) or the hosted run. A
 * teammate's ask of this Mac and a move open their card in place on this page instead: false for those. Activity's
 * list (ActivityList.tsx) opens its rows the same way.
 */
export function openInboxTarget(store: Store, target: InboxTarget): boolean {
  if (target.kind === "incoming" || target.kind === "move") return false;
  if (target.kind === "night") {
    // The report opens in place, where the row is; a queue that waits for Continue opens its page.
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
  if (target.thread) store.follow(target.request, target.thread);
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

/**
 * Everything that waits on the person, as one list: the sidebar's count is this list's length. Keyboard first
 * (design § 6.3): J K (or ↑ ↓) move, A takes the row's action (allows a question), D denies, R replies, O (or Return)
 * opens, E marks a review or a stop done for this session.
 */
export function NeedsYou() {
  const [state, store] = useStore();
  const remote = useRemoteWaiting();
  const { order, requests, projects, environments, host, moves, inboxDone, work, account, assigned, teamInbox, hostGuidance, ships, follows, night } = state;
  const items = useMemo(() => inboxItems({ order, requests, projects, environments, host, moves, inboxDone, work, account, assigned, teamInbox, hostGuidance, ships, follows, night, remote }),
    [order, requests, projects, environments, host, moves, inboxDone, work, account, assigned, teamInbox, hostGuidance, ships, follows, night, remote]);
  const groups = INBOX_GROUPS.map((group) => ({ ...group, items: items.filter((item) => item.group === group.id) }))
    .filter((group) => group.items.length);
  // The page's order (grouped), which ↑ ↓ follow.
  const ordered = groups.flatMap((group) => group.items);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // The page's order at the last render, so a row that leaves hands over to the one that took its place.
  const previousIds = useRef<string[]>([]);
  const currentRowId = inboxCurrentId(ordered, currentId, previousIds.current);
  const index = ordered.findIndex((item) => item.id === currentRowId);
  const current = ordered[index];
  const list = useRef<HTMLDivElement>(null);
  const page = useRef<HTMLElement>(null);
  const hostBusy = !!host.pending || host.live.answering;

  const focusRow = (id: string) => {
    setCurrentId(id);
    list.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(id)}"]`)?.focus();
  };

  // What a team asks beside its requests is read again whenever the page opens.
  useEffect(() => { void store.teamInbox.refresh(); }, [store]);

  // Whether focus was last in the list: a focused row that's removed leaves focus on the page's body.
  const listHadFocus = useRef(false);

  // When the current row leaves (answered, accepted), the row that took its place becomes current, and takes focus
  // when the list had it; a refresh never takes focus from a text field or another control.
  const orderKey = ordered.map((item) => item.id).join("\n");
  useEffect(() => {
    previousIds.current = ordered.map((item) => item.id);
    const currentLeft = currentId !== null && currentId !== currentRowId;
    if (!currentLeft) return;
    setCurrentId(currentRowId);
    const active = document.activeElement;
    const focus = list.current?.contains(active) ? "list" : !active || active === document.body ? "body" : "elsewhere";
    if (currentRowId && inboxRefocus({ currentLeft, focus, listHadFocus: listHadFocus.current })) focusRow(currentRowId);
  }, [orderKey]);

  // The current row (the first) takes focus when the page first has rows, so the keys work at once. Only then:
  // later changes keep the person's place.
  const focusDecided = useRef(false);
  const hasRows = ordered.length > 0;
  useEffect(() => {
    const step = inboxArrivalFocus({ decided: focusDecided.current, hasRows, typing: isTypingTarget(document.activeElement) });
    if (step === "wait") return;
    focusDecided.current = true;
    if (step === "focus" && currentRowId) focusRow(currentRowId);
  }, [hasRows]);

  function open(item: InboxItem) {
    if (!openInboxTarget(store, item.target)) setExpanded(expanded === item.id ? null : item.id);
  }

  function act(item: InboxItem, answer: "allowOnce" | "deny" = "allowOnce") {
    const answering = answerInbox(store, item, answer);
    if (!answering) return open(item);
    if (!item.question) return;
    setBusy(item.id);
    void answering.finally(() => setBusy(null));
  }

  function move(step: 1 | -1) {
    const next = ordered[Math.min(ordered.length - 1, Math.max(0, index + step))];
    if (next) focusRow(next.id);
  }

  /** R: the item's lane, with its composer ready for words. */
  function reply(item: InboxItem) {
    open(item);
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('main textarea[aria-label="Message to the agent"]:not(:disabled)')?.focus());
  }

  // The page's letters (design § 6.3). Caught before the app's own keys, so J and K move here rather than follow lanes.
  useEffect(() => {
    function onKey(event: globalThis.KeyboardEvent) {
      const id = shortcutFor(event, INBOX_KEYS, isTypingTarget(event.target));
      if (!id || !current || event.repeat) return;
      const active = document.activeElement;
      if (active && active !== document.body && !page.current?.contains(active)) return;
      event.preventDefault();
      if (id === "inboxNext" || id === "inboxPrevious") return move(id === "inboxNext" ? 1 : -1);
      if (id === "inboxOpen") return open(current);
      if (id === "inboxReply") return current.target.kind === "request" ? reply(current) : undefined;
      if (id === "inboxDone" && current.target.kind === "night") return store.night.markRead();
      if (id === "inboxDone") return DONE_GROUPS.has(current.group) ? store.markDone(current.id) : undefined;
      if (busy === current.id || current.blocked) return;
      if (id === "inboxAct") return act(current);
      if (current.question || current.deny) act(current, "deny");
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  function onListKey(event: KeyboardEvent) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    if (isTypingTarget(event.target) || !ordered.length) return;
    event.preventDefault();
    move(event.key === "ArrowDown" ? 1 : -1);
  }

  const now = Date.now();
  return (
    // The bot home's grouped rows at page width: a small muted heading per kind of ask, then rows of a state glyph, the
    // request in ink over what it asks (12 px), and at the right its project and age in mono. A row's actions stay out
    // of sight until it's chosen (or hovered), transparent rather than hidden so a screen reader still finds them; the
    // accent only on the current row's one action.
    <section ref={page} aria-label="Needs you" className="h-full overflow-auto px-6">
      <div className="mx-auto w-full max-w-[760px] pt-6 pb-24">
        <header className="flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1">
          <h1 className="title-pane">Needs you</h1>
          {items.length > 0 && <span className="text-xs text-fg-secondary">{items.length} waiting</span>}
          {items.length > 0 && (
            <p className="ml-auto flex items-center gap-1.5 text-xs text-fg-tertiary">
              <kbd>J</kbd><kbd>K</kbd><span className="mr-2">Move</span><kbd>O</kbd><span className="mr-2">Open</span>
              <kbd>A</kbd><span className="mr-2">{current?.action ?? "Act"}</span><kbd>D</kbd><span className="mr-2">{current?.deny ?? "Deny"}</span>
              <kbd>R</kbd><span className="mr-2">Reply</span><kbd>E</kbd>Done
            </p>
          )}
        </header>
        {!items.length && (
          <EmptyState icon={Inbox} title="Nothing is waiting for you" className="mt-24">
            Questions, plans and changes to review show here.
          </EmptyState>
        )}
        <div ref={list} onKeyDown={onListKey} onFocus={() => { listHadFocus.current = true; }}
          onBlur={(event) => {
            // Focus that moved to another control leaves the list; focus lost with nowhere to go (a removed row) doesn't.
            const next = event.relatedTarget;
            if (next instanceof Node && !list.current?.contains(next)) listHadFocus.current = false;
          }}>
          {groups.map((group) => (
            <section key={group.id} aria-labelledby={`inbox-${group.id}`} className="mt-6">
              <h2 id={`inbox-${group.id}`} className="flex h-7 items-center gap-1.5 px-2.5 text-xs font-medium text-fg-secondary">
                {group.label}<span className="font-mono text-[11px] font-normal text-fg-tertiary tabular-nums">{group.items.length}</span>
              </h2>
              <ul className="mt-0.5">
                {group.items.map((item) => {
                  const isCurrent = item.id === current?.id;
                  const card = expanded === item.id && item.target;
                  const origin = originOf(state.slack.origins, targetWork(item.target, host.live));
                  const teamItem = item.target.kind === "handover" || item.target.kind === "message" ? item.target.id : null;
                  const guidance = item.target.kind === "guidance" ? item.target.instruction : null;
                  const finished = item.target.kind === "guidance" && item.action === "Open" ? item.target : null;
                  const disabled = busy === item.id || item.blocked || (item.target.kind === "incoming" && hostBusy)
                    || (!!teamItem && teamInbox.busy.includes(teamItem)) || (!!guidance && hostGuidance.busy.includes(guidance));
                  const failed = teamItem ? teamInbox.errors[teamItem] : guidance ? hostGuidance.errors[guidance] : undefined;
                  return (
                    <li key={item.id}>
                      {/* The row's button stretches over the whole row (its ::after); the actions sit above it, outside the
                          button (a button can't hold one). */}
                      <div className={`group relative flex min-h-12 min-w-0 items-center gap-3 rounded-row px-2.5 focus-ring-within ${isCurrent ? "bg-selection" : "hover:bg-hover"}`}>
                        <span className="flex size-4 shrink-0 items-center justify-center"><StateGlyph kind={inboxGlyph(item)} /></span>
                        <button type="button" data-row={item.id} tabIndex={isCurrent ? 0 : -1}
                          aria-expanded={item.target.kind === "incoming" || item.target.kind === "move" || (item.target.kind === "night" && !item.target.paused) ? expanded === item.id : undefined}
                          className="flex min-w-0 flex-1 flex-col justify-center py-[7px] text-left outline-none after:absolute after:inset-0 after:rounded-row"
                          onFocus={() => setCurrentId(item.id)} onClick={() => { setCurrentId(item.id); open(item); }}>
                          <span className="max-w-full truncate text-[13px] text-fg">{item.title}</span>
                          <span className="max-w-full truncate text-xs text-fg-secondary"><Asked text={item.asked} /></span>
                          {origin && <span className="flex max-w-full items-center gap-1 text-xs text-fg-tertiary"><SlackIcon origin={origin} /><span className="truncate">{originLabel(origin)}</span></span>}
                          {finished && <span className="text-xs text-fg-secondary">
                            {state.host.continueWithGuidanceSupported ? "Accept saves guidance for the next run." : "Accept saves guidance for the next run. It starts nothing now."}
                          </span>}
                          {item.project && <span className="sr-only">{item.project}</span>}
                        </button>
                        <span className={`relative flex shrink-0 items-center gap-1.5 ${isCurrent ? "" : "opacity-0 group-hover:opacity-100 focus-within:opacity-100"}`}>
                          {isCurrent && origin && <OpenThread origin={origin} />}
                          {isCurrent && (item.question || item.deny) && (
                            <Button variant="plain" tabIndex={-1} disabled={disabled} title={`${item.deny ?? "Deny"} (D)`}
                              onClick={() => { setCurrentId(item.id); act(item, "deny"); }}>{item.deny ?? "Deny"}</Button>
                          )}
                          {finished && <Button disabled={disabled} tabIndex={isCurrent ? 0 : -1}
                            onClick={() => void store.hostGuidance.decide(finished.work, finished.instruction, true)}>Accept</Button>}
                          <Button variant={isCurrent ? "primary" : "quiet"} tabIndex={-1} disabled={disabled}
                            title={item.blocked ? "Waiting for the request’s details" : isCurrent ? `${item.action} (A)` : undefined}
                            onClick={() => { setCurrentId(item.id); act(item); }}>
                            {item.action}
                          </Button>
                        </span>
                        {item.project && <span aria-hidden className="w-24 shrink-0 truncate text-right font-mono text-[11px] text-fg-tertiary">{item.project}</span>}
                        <span aria-hidden className="w-9 shrink-0 text-right font-mono text-[11px] text-fg-tertiary tabular-nums"
                          title={item.at === undefined ? undefined : new Date(item.at).toLocaleString()}>
                          {item.at === undefined ? "" : shortAge(item.at, now)}
                        </span>
                      </div>
                      {item.target.kind === "hosted" && (
                        <div className="mb-2 ml-9 empty:hidden" onFocus={() => setCurrentId(item.id)}><HostedActions task={item.target.task} /></div>
                      )}
                      {card && card.kind === "incoming" && (() => {
                        const ask = host.live.incoming.find((candidate) => candidate.id === card.id);
                        return ask ? <div className="mt-1 mb-3 pl-9 pr-2.5"><HostRequestCard item={ask} first={false} /></div> : null;
                      })()}
                      {card && card.kind === "night" && !card.paused && <NightCard />}
                      {card && card.kind === "move" && <div className="mt-1 mb-3 pl-9 pr-2.5"><MoveRequests only={card.task} /></div>}
                      {failed && <p role="alert" className="mb-2 pl-9 pr-2.5 text-xs text-danger">{failed}</p>}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </section>
  );
}
