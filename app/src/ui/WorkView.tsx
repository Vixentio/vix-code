import { BusyRing, ContextMenu, MenuItem, StateGlyph } from "@vixentio/ui";
import { ChevronDown, ListTodo, Lock } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { shortAge } from "../model/localBots.ts";
import { byTeam, type WorkItem } from "../model/work.ts";
import { liveLine } from "../model/teamLive.ts";
import { ago, workStateWord } from "../model/words.ts";
import { EmptyState } from "./EmptyState.tsx";
import { FollowItems, FollowMark } from "./Follow.tsx";
import { MonthMeterLine } from "./Glance.tsx";
import { treeKey } from "./treeKeys.ts";
import { originLabel, originOf } from "../model/slack.ts";
import { SlackIcon } from "./SlackOrigin.tsx";
import { useStore } from "./useStore.ts";

const AGE = "shrink-0 font-mono text-[11px] text-fg-tertiary tabular-nums";

/** Up, Down, Home and End between the list's rows across its teams, as in the tree (treeKeys.ts); Enter opens a row. */
function onListKey(event: React.KeyboardEvent<HTMLElement>) {
  const target = event.target as HTMLElement;
  if (!target.matches("[data-work-row]")) return;
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-work-row]:not(:disabled)")];
  const move = treeKey(event.key, { index: rows.indexOf(target), count: rows.length, group: false, open: false });
  if (!move || !("focus" in move)) return;
  event.preventDefault();
  rows[move.focus]?.focus();
}

/** The team's work, as the web lists it (`workList` across the person's teams): per team, what needs someone first,
 *  then what runs, then the rest. Each row as the bot home draws one: the state's glyph, the title over its project and
 *  who asked, then the state's word and how long ago it last moved. */
export function WorkView() {
  const [state, store] = useStore();
  const { loading, items, failure } = state.work;
  const [menu, setMenu] = useState<{ x: number; y: number; item: WorkItem } | null>(null);
  const me = state.account?.userId ?? null;
  const groups = byTeam(items);
  const now = Date.now();
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto" onKeyDown={onListKey}>
        <div className="mx-auto max-w-[820px] px-6 pt-6 pb-8">
          {/* The page's title, as Needs you, Usage and Settings open with theirs. */}
          <header className="flex min-h-7 items-center gap-2 px-1">
            <h1 className="title-pane">Team work</h1>
            {items.length > 0 && <span className="text-xs text-fg-secondary">{items.length} {items.length === 1 ? "request" : "requests"}</span>}
          </header>
          {loading && !items.length && <p role="status" className="mt-3 px-2 text-fg-secondary">Loading team work…</p>}
          {failure && <p className="mt-3 mb-3 px-2 text-danger" role="alert">{failure.message}</p>}
          {!loading && !failure && items.length === 0 && (
            <EmptyState icon={ListTodo} title="No team requests yet" className="mt-24">
              Requests your teams make on the web or here show up in this list.
            </EmptyState>
          )}
          {groups.map((group) => {
            // The team's month of Vix beside its name, when the server gave one (glanceStore.ts reads each listed team).
            // Groups go by the team's title: two teams of one name share a heading, and then no one month is theirs.
            const shares = new Set(group.items.map((item) => item.share ?? ""));
            const meter = shares.size === 1 ? state.glance[[...shares][0]!]?.meter : undefined;
            return (
              <TeamGroup key={group.team} team={group.team} count={group.items.length}
                end={meter && <MonthMeterLine meter={meter} className="ml-auto pl-3 text-xs text-fg-secondary" />}>
                {group.items.map((item) => {
                  // A teammate's run, live (teamLiveStore.ts): its agent's word and where it runs, while it runs.
                  const live = liveLine(state.teamLive.cards[item.id]);
                  const word = live?.status ?? workStateWord(item.state);
                  const who = item.createdByName ? (me && item.createdBy === me ? "You" : item.createdByName) : "";
                  const origin = originOf(state.slack.origins, item.id);
                  const at = item.updatedAt ? Date.parse(item.updatedAt) : NaN;
                  return (
                    <li key={item.id} className="col-span-full grid grid-cols-subgrid">
                      <button data-work-row className="group col-span-full grid min-h-12 grid-cols-subgrid items-center rounded-row px-2 py-[5px] text-left enabled:hover:bg-hover disabled:text-fg-tertiary"
                        disabled={!item.share} onClick={() => store.openWork(item)}
                        onContextMenu={(event) => { event.preventDefault(); setMenu({ x: event.clientX, y: event.clientY, item }); }}
                        title={[item.title, item.projectName, origin ? originLabel(origin) : who && `Asked by ${who}`, word.word, live?.where, item.updatedAt && ago(item.updatedAt)].filter(Boolean).join(" · ")}>
                        <span className="flex size-4 items-center justify-center self-start pt-[11px]">
                          {word.tone === "running" ? <BusyRing className="size-3" /> : <StateGlyph kind={word.tone} />}
                        </span>
                        <span className="min-w-0">
                          <span className="block truncate text-[13px] text-fg group-disabled:text-fg-tertiary">{item.title}</span>
                          <span className="flex min-w-0 items-center gap-1.5 text-xs text-fg-secondary">
                            {item.restricted && <Lock size={11} className="shrink-0 text-fg-tertiary" aria-label="Restricted" />}
                            <FollowMark work={item.id} />
                            {item.projectName && <span className="shrink-0 font-mono text-[11px] text-fg-tertiary">{item.projectName}</span>}
                            {item.projectName && who && <span aria-hidden className="text-fg-tertiary">·</span>}
                            {who && <span className="truncate">{who}</span>}
                            {origin && <><span aria-hidden className="text-fg-tertiary">·</span><SlackIcon origin={origin} /><span className="shrink-0">From Slack</span></>}
                            {live?.where && <><span aria-hidden className="text-fg-tertiary">·</span><span className="shrink-0 truncate" title="Where it runs">{live.where}</span></>}
                          </span>
                        </span>
                        <span className="pl-4 text-xs whitespace-nowrap text-fg-secondary">{word.word}</span>
                        <span className={`${AGE} min-w-9 pl-3 text-right`}>{Number.isFinite(at) ? shortAge(at, now) : ""}</span>
                      </button>
                    </li>
                  );
                })}
              </TeamGroup>
            );
          })}
        </div>
      </div>
      {menu && (
        <ContextMenu key={`${menu.x} ${menu.y}`} at={menu} label={`${menu.item.title} actions`} onClose={() => setMenu(null)}>
          <MenuItem onClick={() => store.openWork(menu.item)}>Open</MenuItem>
          <FollowItems work={menu.item.id} />
        </ContextMenu>
      )}
    </div>
  );
}

/** A team's group: a small muted heading that folds it (its name, its count, and the team's month at the right), then
 *  its rows, as the bot home groups its runs. */
function TeamGroup({ team, count, end, children }: { team: string; count: number; end?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(true);
  const list = useId();
  return (
    <section aria-label={team} className="mt-5">
      <div className="flex h-7 min-w-0 items-center pr-2">
        <h2 className="min-w-0">
          <button type="button" aria-expanded={open} aria-controls={list} onClick={() => setOpen(!open)}
            className="flex h-7 min-w-0 items-center gap-1.5 rounded-control pr-1.5 pl-1 text-xs font-medium text-fg-secondary hover:text-fg">
            <ChevronDown size={12} aria-hidden className={`shrink-0 transition-transform duration-150 ${open ? "" : "-rotate-90"}`} />
            <span className="min-w-0 truncate">{team}</span>
            <span className="shrink-0 font-mono text-[11px] font-normal text-fg-tertiary tabular-nums">{count}</span>
          </button>
        </h2>
        {end}
      </div>
      {open && <ul id={list} className="mt-0.5 grid grid-cols-[auto_minmax(0,1fr)_auto_auto] gap-x-2.5">{children}</ul>}
    </section>
  );
}
