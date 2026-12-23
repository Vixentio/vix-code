import { StateGlyph } from "@vixentio/ui";
import { CheckCheck } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";

import { shortAge } from "../model/localBots.ts";
import { plainLine } from "../model/markdown.ts";
import { activityClearable, activitySections, type ActivityRow } from "./activity.ts";
import { LocalFace } from "./BotHome.tsx";
import { EmptyState } from "./EmptyState.tsx";
import { InlineMarkdown } from "./Markdown.tsx";
import { openInboxTarget } from "./NeedsYou.tsx";
import { inboxGlyph, inboxItems } from "./selectors.ts";
import { remoteStore } from "../remote/live.ts";
import type { State } from "../store.ts";
import { useRemoteWaiting } from "./remoteWaiting.ts";
import { useStore } from "./useStore.ts";

/** Whether a row is about what the work area shows: its request (and lane), or its bot. */
function isOnScreen(row: ActivityRow, view: State["view"], requests: State["requests"]): boolean {
  if (row.kind === "bot") return view.kind === "bot" && view.id === row.bot.id;
  const { target } = row.item;
  if (target.kind === "hosted" || target.kind === "guidance") return view.kind === "hosted" && view.id === target.task;
  if (target.kind === "remote") return view.kind === "remote" && remoteStore.request(view)?.notice === target.notice;
  if (target.kind === "pull") return view.kind === "pull" && view.url === target.url;
  if (target.kind !== "request" || view.kind !== "thread" || view.id !== target.request) return false;
  return !target.thread || requests[target.request]?.followed === target.thread;
}

/**
 * Activity, in the sidebar (the rail's bell): what waits on the person, bots that wrote since they were last opened, and
 * finished work to review, newest first in each group. A row opens its thing in the work area and the list stays.
 * One Tab stop: ↑ ↓ Home End move between rows, Return opens. The Needs you page (More, the palette, G I) keeps its own
 * keys for answering from the keyboard.
 */
export function ActivityList() {
  const [state, store] = useStore();
  const remote = useRemoteWaiting();
  const { order, requests, projects, environments, host, moves, inboxDone, work, account, assigned, teamInbox, hostGuidance, ships, follows } = state;
  const items = useMemo(() => inboxItems({ order, requests, projects, environments, host, moves, inboxDone, work, account, assigned, teamInbox, hostGuidance, ships, follows, remote }),
    [order, requests, projects, environments, host, moves, inboxDone, work, account, assigned, teamInbox, hostGuidance, ships, follows, remote]);
  const sections = useMemo(() => activitySections(items, state.localBots.list), [items, state.localBots.list]);
  const rows = sections.flatMap((section) => section.rows);
  const clearable = activityClearable(sections);
  const canClear = clearable.done.length + clearable.bots.length > 0;
  // The row that takes the Tab stop: the one last focused while it's listed, else the one on screen, else the first.
  const [focused, setFocused] = useState<string | null>(null);
  const onScreen = rows.find((row) => isOnScreen(row, state.view, requests))?.id ?? null;
  const tabStop = rows.some((row) => row.id === focused) ? focused : onScreen ?? rows[0]?.id ?? null;
  const list = useRef<HTMLDivElement>(null);
  // A focused row that leaves (its bot read, its question answered) hands focus to the row that took its place, so the
  // keyboard keeps its place in the list; focus elsewhere is never taken.
  const shown = useRef<string[]>([]);
  const rowKey = rows.map((row) => row.id).join("\n");
  useEffect(() => {
    const before = shown.current;
    shown.current = rows.map((row) => row.id);
    if (!focused || rows.some((row) => row.id === focused) || !rows.length) return;
    const lost = !document.activeElement || document.activeElement === document.body;
    const at = before.indexOf(focused);
    if (!lost || at < 0) return;
    const next = rows[Math.min(at, rows.length - 1)]!;
    setFocused(next.id);
    list.current?.querySelector<HTMLElement>(`[data-activity-row="${CSS.escape(next.id)}"]`)?.focus();
  }, [rowKey]);

  function open(row: ActivityRow) {
    if (row.kind === "bot") store.show({ kind: "bot", id: row.bot.id });
    // A teammate's ask of this Mac and a move open their card on Needs you, where it has room.
    else if (!openInboxTarget(store, row.item.target)) store.show({ kind: "asks" });
  }

  function markSeen() {
    for (const id of clearable.done) store.markDone(id);
    for (const bot of clearable.bots) void store.localBots.read(bot);
  }

  function onKeyDown(event: KeyboardEvent) {
    const at = rows.findIndex((row) => row.id === tabStop);
    const next = event.key === "ArrowDown" ? at + 1 : event.key === "ArrowUp" ? at - 1 : event.key === "Home" ? 0
      : event.key === "End" ? rows.length - 1 : null;
    if (next === null || !rows.length) return;
    event.preventDefault();
    const row = rows[Math.max(0, Math.min(rows.length - 1, next))]!;
    setFocused(row.id);
    list.current?.querySelector<HTMLElement>(`[data-activity-row="${CSS.escape(row.id)}"]`)?.focus();
  }

  const now = Date.now();
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* The list's heading, as the tree's Search row sits: its name, and Mark as seen at the right. */}
      <div className="flex h-10 shrink-0 items-center gap-2 pr-2 pl-5">
        <h2 className="min-w-0 flex-1 truncate text-[13px] font-medium text-fg-secondary">Activity</h2>
        <button type="button" aria-disabled={!canClear} aria-label="Mark as seen"
          title={canClear ? "Mark as seen: finished work, stops and bots’ news leave the list. Questions and plans stay until you answer them."
            : "Nothing to mark as seen. Questions and plans stay until you answer them."}
          className="flex size-7 items-center justify-center rounded-control text-fg-tertiary hover:bg-hover hover:text-fg aria-disabled:opacity-40 aria-disabled:hover:bg-transparent aria-disabled:hover:text-fg-tertiary"
          onClick={() => { if (canClear) markSeen(); }}>
          <CheckCheck size={15} aria-hidden />
        </button>
      </div>
      {!rows.length ? (
        // All caught up: what shows here and where running agents are, in the column's own width.
        <EmptyState size="column" icon={CheckCheck} title="Nothing waits on you" className="mt-10 px-6">
          Agents’ questions and plans, bots’ news and finished work appear here. Running agents stay under Projects.
        </EmptyState>
      ) : (
        <div ref={list} role="list" aria-label="Activity" onKeyDown={onKeyDown} className="min-h-0 flex-1 overflow-auto px-3 pb-3">
          {sections.map((section) => (
            <div key={section.group} role="group" aria-labelledby={`activity-${section.group}`} className="not-first:mt-3">
              <h3 id={`activity-${section.group}`} className="flex h-7 items-center gap-1.5 px-2 text-xs font-medium text-fg-tertiary">
                {section.label}<span className="font-mono text-[11px] font-normal tabular-nums">{section.rows.length}</span>
              </h3>
              {section.rows.map((row) => {
                const current = isOnScreen(row, state.view, requests);
                const age = row.at === undefined ? null : shortAge(row.at, now);
                const title = row.kind === "bot" ? row.bot.name : row.item.title;
                const second = row.kind === "bot" ? plainLine(row.bot.lastLine ?? "") : row.item.asked;
                const place = row.kind === "ask" ? row.item.project : row.bot.project?.name ?? "";
                return (
                  <div key={row.id} role="listitem">
                    <button type="button" data-activity-row={row.id} tabIndex={row.id === tabStop ? 0 : -1}
                      aria-current={current ? "page" : undefined}
                      aria-label={[title, row.kind === "bot" ? `${row.bot.unread} unread` : null, second, place].filter(Boolean).join(", ")}
                      title={[title, place].filter(Boolean).join(" · ")}
                      className="tree-row items-start! gap-2.5! py-1.5!"
                      onFocus={() => setFocused(row.id)} onClick={() => open(row)}>
                      <span className="flex h-5 w-4 shrink-0 items-center justify-center">
                        {row.kind === "bot" ? <LocalFace bot={row.bot} size={18} plain /> : <StateGlyph kind={inboxGlyph(row.item)} />}
                      </span>
                      <span aria-hidden className="flex min-w-0 flex-1 flex-col">
                        <span className="flex h-5 min-w-0 items-center gap-2">
                          <span className="min-w-0 truncate text-[13px] text-fg">{title}</span>
                          {row.kind === "bot" && <span className="shrink-0 font-mono text-[11px] text-fg-secondary tabular-nums">{row.bot.unread}</span>}
                          {age && <span className="ml-auto shrink-0 font-mono text-[11px] text-fg-tertiary tabular-nums">{age}</span>}
                        </span>
                        {second && <span className="truncate text-xs leading-[18px] text-fg-secondary">
                          {row.kind === "ask" ? <InlineMarkdown compact text={second} /> : second}
                        </span>}
                      </span>
                    </button>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
