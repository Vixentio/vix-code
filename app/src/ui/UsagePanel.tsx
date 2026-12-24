// The panel over the meters: each agent's own subscription limits (engine `agentLimitsV1`), one row per
// agent with its window nearest the limit, and beside it a second panel with every window the agent reported, a group per
// sign-in. Every word and share comes from model/limits.ts, as in Settings › AI accounts and the menu bar.
//
// The pointer, a click or the arrows on a row open the second panel. The keyboard: Up and Down move, Right goes in, Left
// comes back, Escape closes. Both are drawn in the browser's top layer, so no pane cuts them off (usagePlaces.ts).

import { Tooltip } from "@vixentio/ui/affect/tooltip-clean";
import { FLOAT, ICON_TRIGGER_SM, Segmented } from "@vixentio/ui";
import { ChevronRight, RefreshCw, UserPlus } from "lucide-react";
import { useWindow } from "@vixentio/ui/window";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";

import { comfortStore, useComfort } from "../comfortStore.ts";
import type { Limits } from "../limitsStore.ts";
import { agentName } from "../model/agents.ts";
import {
  agoWords, creditWords, currentWindows, meterWords, panelRows, pressing, shareOf, signInLimits, standWords, stateWords, untilWords, windowName,
  windowTone, type AgentLimitRead, type LimitTone, type LimitView, type LimitWindow, type SignInLimits,
} from "../model/limits.ts";
import { ProductMark } from "./AgentMarks.tsx";
import { limits } from "./limitsRead.ts";
import { usagePlaces } from "./usagePlaces.ts";
import { useStore } from "./useStore.ts";

export const TONE_INK: Record<LimitTone, string> = { ok: "", warning: "text-warning", reached: "text-danger" };

/** The bar of one window, as much of it filled as the words beside it say. */
export function LimitBar({ window, view, size = "", label }: { window: LimitWindow; view: LimitView; size?: string; label?: string }) {
  if (window.usedPercent === null) return null;
  return <meter className={`vix-meter ${size}`} data-tone={windowTone(window)} min={0} max={100} value={shareOf(window.usedPercent, view)}
    {...(label ? { "aria-label": label } : { "aria-hidden": true })} />;
}

const STEP = "[data-step]";
const ROW = "flex min-h-10 w-full items-center gap-2.5 rounded-row px-2 text-left outline-offset-[-2px]";

export function UsagePanel({ id, read, trigger, close }: {
  id: string; read: Limits & { now: number }; trigger: RefObject<HTMLElement | null>; close: (refocus: boolean) => void;
}) {
  const [state, store] = useStore();
  const view = useComfort().settings.limitView;
  const win = useWindow();
  const main = useRef<HTMLDivElement>(null);
  const side = useRef<HTMLDivElement>(null);
  const sideId = useId();
  const [open, setOpen] = useState<string | null>(null);
  /** The row that just took the focus back from the second panel: it doesn't open it again. */
  const quiet = useRef(false);
  const hover = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const rows = panelRows(read.reads, state.agents);
  const shown = rows.find((row) => row.agent === open);
  const ready = state.engine.state === "ready";

  useEffect(() => { if (ready) void store.refreshProfiles(); }, [ready, store]);
  useEffect(() => () => clearTimeout(hover.current), []);

  // Both panels in their places, now and when the window changes its size.
  useLayoutEffect(() => {
    const place = () => {
      const at = trigger.current?.getBoundingClientRect();
      if (!at) return;
      const places = usagePlaces(at, { width: win.innerWidth, height: win.innerHeight });
      for (const [panel, spot] of [[main.current, places.main], [side.current, places.side]] as const) {
        if (!panel) continue;
        panel.style.left = `${spot.left}px`;
        panel.style.width = `${spot.width}px`;
        panel.style.bottom = places.bottom === null ? "auto" : `${places.bottom}px`;
        panel.style.top = places.top === null ? "auto" : `${places.top}px`;
        panel.style.maxHeight = `${places.maxHeight}px`;
        if (panel.showPopover && !panel.matches(":popover-open")) panel.showPopover();
      }
    };
    place();
    win.addEventListener("resize", place);
    return () => win.removeEventListener("resize", place);
  }, [trigger, win, !!shown]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const inSide = !!side.current?.contains(event.target as Node);
    const handled = () => { event.preventDefault(); event.stopPropagation(); };
    if (event.key === "Escape" && !inSide) { handled(); close(true); return; }
    // Used or Left keeps its own arrows.
    if (event.defaultPrevented) return;
    if (inSide && (event.key === "Escape" || event.key === "ArrowLeft")) {
      handled();
      quiet.current = true;
      main.current?.querySelector<HTMLElement>(`[data-agent="${open}"]`)?.focus();
      quiet.current = false;
      setOpen(null);
      return;
    }
    if (!inSide && event.key === "ArrowLeft") { handled(); setOpen(null); return; }
    if (!inSide && event.key === "ArrowRight") {
      const agent = (event.target as HTMLElement).closest<HTMLElement>("[data-agent]")?.dataset.agent;
      if (agent) { handled(); enter(agent); }
      return;
    }
    const steps = [...(inSide ? side : main).current?.querySelectorAll<HTMLElement>(STEP) ?? []];
    const at = steps.indexOf(win.document.activeElement as HTMLElement);
    const next = event.key === "ArrowDown" ? at + 1 : event.key === "ArrowUp" ? (at < 0 ? steps.length : at + steps.length) - 1
      : event.key === "Home" ? 0 : event.key === "End" ? steps.length - 1 : null;
    if (next === null || !steps.length) return;
    handled();
    steps[next % steps.length]?.focus();
  }

  /** Into the second panel with the keyboard: its first control once it's there. */
  function enter(agent: string) {
    setOpen(agent);
    win.requestAnimationFrame(() => side.current?.querySelector<HTMLElement>(STEP)?.focus());
  }

  const go = (view: Parameters<typeof store.show>[0]) => { close(false); store.show(view); };
  const refresh = () => { limits.setEngineWord(state.engine.features?.agentLimits); void limits.load(); };
  const updated = read.engine === "unavailable" ? "Couldn’t update" : read.loadedAt === null ? "" : `Updated ${agoWords(read.loadedAt, read.now)}`;

  return (
    // Nothing here is a modal: the page around it stays in reach, and leaving closes it (AgentLimits.tsx).
    <div onKeyDown={onKeyDown}>
      <div ref={main} id={id} popover="manual" role="dialog" aria-label="Usage" tabIndex={-1}
        className={`fixed inset-auto m-0 overflow-y-auto p-1 text-[13px] text-fg focus:outline-none ${FLOAT}`}>
        <div className="flex h-9 items-center gap-2 pr-1 pl-2">
          <h2 className="font-medium">Usage</h2>
          <span role="status" className="ml-auto text-xs text-fg-tertiary">{updated}</span>
          <Refresh loading={read.loading} refresh={refresh} label="Read the limits again" />
        </div>
        <ul aria-label="Agents" className="border-y border-hairline py-1">
          {rows.map((row) => (
            <li key={row.agent}>
              <AgentRow row={row} name={agentName(row.agent, state.agents)} view={view} now={read.now} open={open === row.agent} controls={sideId}
                onFocus={() => { if (!quiet.current) setOpen(row.agent); }}
                onPointerEnter={() => {
                  // On the way to the second panel the pointer crosses other rows: only one it rests on opens.
                  clearTimeout(hover.current);
                  hover.current = setTimeout(() => setOpen(row.agent), open === null ? 0 : 120);
                }}
                onPointerLeave={() => clearTimeout(hover.current)}
                onClick={(keyboard) => keyboard ? enter(row.agent) : setOpen(row.agent)} />
            </li>
          ))}
          {!rows.length && <li className="px-2 py-2 text-fg-tertiary">{read.engine === "unavailable" ? "The engine didn’t answer." : "No agent found on this computer yet."}</li>}
        </ul>
        <div className="pt-1">
          <LinkRow onClick={() => go({ kind: "usage" })}>Usage details &amp; history</LinkRow>
          <LinkRow onClick={() => go({ kind: "settings", section: "accounts" })}>Manage accounts…</LinkRow>
        </div>
      </div>
      {shown && (
        <div ref={side} id={sideId} popover="manual" role="group" aria-label={`${agentName(shown.agent, state.agents)} limits`}
          onPointerEnter={() => clearTimeout(hover.current)}
          className={`fixed inset-auto m-0 overflow-y-auto p-1 text-[13px] text-fg ${FLOAT}`}>
          <AgentDetail read={shown} kept={read.kept} view={view} now={read.now} updated={updated} loading={read.loading} refresh={refresh}
            add={() => go({ kind: "settings", section: "accounts" })} />
        </div>
      )}
    </div>
  );
}

function Refresh({ loading, refresh, label }: { loading: boolean; refresh: () => void; label: string }) {
  return (
    <Tooltip><button type="button" data-step aria-label={label} aria-busy={loading} onClick={refresh} className={ICON_TRIGGER_SM}>
      <RefreshCw aria-hidden size={13} className={loading ? "animate-spin" : ""} />
    </button></Tooltip>
  );
}

function LinkRow({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" data-step onClick={onClick} className={`${ROW} min-h-8! hover:bg-hover focus-visible:bg-hover`}>
      <span className="min-w-0 flex-1 truncate">{children}</span>
      <ChevronRight aria-hidden size={14} className="shrink-0 text-fg-tertiary" />
    </button>
  );
}

/** One agent: its mark, name and plan, then its window nearest the limit: the time until its reset, a bar, the share. */
function AgentRow({ row, name, view, now, open, controls, onFocus, onPointerEnter, onPointerLeave, onClick }: {
  row: AgentLimitRead; name: string; view: LimitView; now: number; open: boolean; controls: string;
  onFocus: () => void; onPointerEnter: () => void; onPointerLeave: () => void; onClick: (keyboard: boolean) => void;
}) {
  const window = pressing(currentWindows(row, now));
  const until = window?.resetsAt ? untilWords(window.resetsAt, now) : null;
  const words = window ? `${windowName(window)}, ${standWords(window, view)}${until ? `, resets in ${until}` : ""}` : stateWords(row.state);
  return (
    <button type="button" data-step data-agent={row.agent} aria-expanded={open} aria-controls={open ? controls : undefined}
      aria-label={`${name}${row.plan ? ` ${row.plan}` : ""}: ${words}`}
      title={window ? `${windowName(window)} · ${standWords(window, view)}` : undefined}
      onFocus={onFocus} onPointerEnter={onPointerEnter} onPointerLeave={onPointerLeave} onClick={(event) => onClick(event.detail === 0)}
      className={`${ROW} ${open ? "bg-selection" : "hover:bg-hover"}`}>
      <span className="flex w-4 shrink-0 justify-center"><ProductMark kind={row.agent} size={16} /></span>
      <span className="min-w-0 flex-1 truncate font-medium">{name}{row.plan && <span className="font-normal text-fg-tertiary"> · {row.plan}</span>}</span>
      {!window ? <span className="shrink-0 text-xs text-fg-tertiary">{stateWords(row.state)}</span> : <>
        {until && <span className="shrink-0 text-xs text-fg-tertiary tabular-nums">{until}</span>}
        {window.usedPercent === null
          ? <span className={`shrink-0 text-xs ${TONE_INK[windowTone(window)] || "text-fg-secondary"}`}>{standWords(window, view)}</span>
          : <>
            <LimitBar window={window} view={view} size="shrink-0 vix-meter--short" />
            <span className={`min-w-12 shrink-0 text-right tabular-nums ${TONE_INK[windowTone(window)]}`}>{meterWords(window.usedPercent, view)}</span>
          </>}
      </>}
      <ChevronRight aria-hidden size={14} className="shrink-0 text-fg-tertiary" />
    </button>
  );
}

/** Every window one agent reported, a group per sign-in. */
function AgentDetail({ read, kept, view, now, updated, loading, refresh, add }: {
  read: AgentLimitRead; kept: readonly AgentLimitRead[]; view: LimitView; now: number; updated: string; loading: boolean; refresh: () => void; add: () => void;
}) {
  const [state] = useStore();
  const name = agentName(read.agent, state.agents);
  // Absent: an agent that takes no second sign-in (or an engine before them).
  const list = state.profiles?.find((each) => each.agent === read.agent)?.profiles;
  const groups = signInLimits(read, kept, list ?? [], now);
  return <>
    <div className="flex h-9 items-center gap-2 pr-1 pl-2">
      <ProductMark kind={read.agent} size={16} />
      <h2 className="min-w-0 truncate font-medium">{name}</h2>
      <span className="ml-auto shrink-0 text-xs text-fg-tertiary">{updated}</span>
      <Refresh loading={loading} refresh={refresh} label={`Read ${name}’s limits again`} />
    </div>
    <div className="border-y border-hairline">
      {groups.map((group) => <SignInGroup key={group.id} group={group} quiet={stateWords(read.state)} view={view} now={now} />)}
    </div>
    <div className="flex min-h-9 flex-wrap items-center gap-2 pt-1 pr-1">
      {list && (
        <button type="button" data-step onClick={add} className="flex min-h-7 items-center gap-2 rounded-row px-2 text-left hover:bg-hover">
          <UserPlus aria-hidden size={14} className="text-fg-secondary" />Add another account…
        </button>
      )}
      <Segmented className="ml-auto" label="Show limits as" value={view} onChange={(next) => comfortStore.setLimitView(next)}
        options={[{ value: "used", label: "Used" }, { value: "left", label: "Left" }]} />
    </div>
    <p className="px-2 pt-1 pb-1.5 text-xs text-fg-tertiary">As {name} reported it on this computer. Vix Code doesn’t measure it.</p>
  </>;
}

/** One sign-in's windows. Settings › AI accounts draws its limits with it too. */
export function SignInGroup({ group, quiet, view, now }: { group: SignInLimits; quiet: string; view: LimitView; now: number }) {
  return (
    <section aria-label={group.name} className="border-t border-hairline px-2 py-2.5 first:border-t-0">
      <div className="flex items-baseline gap-2 text-xs text-fg-secondary">
        <h3 className="min-w-0 truncate">{group.name}{group.plan && ` · ${group.plan}`}</h3>
        {group.saidAt !== null && <span className="ml-auto shrink-0 text-fg-tertiary">Reported {agoWords(group.saidAt, now)}</span>}
      </div>
      {!group.windows.length && <p className="mt-1 text-fg-tertiary">{quiet}</p>}
      <ul className="flex flex-col">
        {group.windows.map((window) => {
          const tone = windowTone(window);
          return (
            <li key={window.id} className="mt-2">
              <p className="flex items-baseline gap-2">
                <span className="font-medium">{windowName(window)}</span>
                <span className="text-xs text-fg-tertiary">{window.resetsAt === null ? "no reset reported" : `resets in ${untilWords(window.resetsAt, now)}`}</span>
                <span className={`ml-auto shrink-0 tabular-nums ${TONE_INK[tone]}`}>{standWords(window, view)}</span>
              </p>
              <LimitBar window={window} view={view} size="vix-meter--wide mt-1.5 block" label={`${windowName(window)} limit ${view}`} />
            </li>
          );
        })}
      </ul>
      {group.credits && <p className="mt-2 flex items-baseline gap-2"><span className="font-medium">Credits</span><span className="ml-auto tabular-nums">{creditWords(group.credits)}</span></p>}
    </section>
  );
}
