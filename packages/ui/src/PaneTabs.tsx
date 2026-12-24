import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ContextMenu, ICON_TRIGGER, Menu, MenuItem } from "./Menu.tsx";
import { segmentStep } from "./segmentedKeys.ts";
import { fittingIcons } from "./stripFit.ts";
import { Tooltip } from "./affect/tooltip-clean.tsx";
import { useWindow } from "./window.ts";
import { StateGlyph } from "./StateGlyph.tsx";

// A pane's tab strip: what this pane can show (a request's conversation, a terminal). The chosen tab is a softly filled
// pill; the others are quiet words. A tab can carry an icon, and the working Cube while something runs behind it. One Tab stop; the arrows move and choose; a tab that can go away has its own close button.
// `icons` draws a side panel's views as a row of icon buttons (the chosen one on a rounded selection);
// the labels stay the tabs' names and tooltips. Icons that don't fit wait in a "More views" menu (») after the row, by
// name (`stripFit.ts`); choosing one puts its icon in the row. `named` also writes the chosen view's name beside its icon
// (a bot's panel). `addMenu` ends the tabs with a "+" and its menu, only where something
// opens as a tab. A tab with `rename` takes a new name on a
// double-click.

export interface PaneTab<T extends string> {
  value: T;
  label: string;
  /** The agent's mark or a view's icon, 14 px. */
  icon?: ReactNode;
  /** How many it holds, after its name. */
  count?: number;
  /** A turning ring before the icon: the agent is working. */
  busy?: boolean;
  title?: string;
  /** Only the icon shows (a narrow pane); the label stays the tab's name for screen readers and its tooltip. */
  iconOnly?: boolean;
  /** Present: the tab can be closed, and this says what closing does ("Stop following Refund API"). */
  close?: { label: string; run: () => void };
  /** Present: a double-click on the tab names it. */
  rename?: { label: string; limit: number; run: (name: string) => void };
  /** Present: a right click on the tab opens these (`MenuItem`s). */
  menu?: ReactNode;
}

/** The Cube at work: a tab, a row or a page that has something running (still under Reduce Motion). */
export function BusyRing({ className = "" }: { className?: string }) {
  return <StateGlyph kind="running" className={className} />;
}

/** Beside tabs people name (terminals), the strip's one long title gives way and the names stay whole; past that the strip
 *  scrolls, and the chosen tab is brought into it. */
const crowded = (tabs: readonly PaneTab<string>[]) => tabs.some((tab) => tab.rename);

export function PaneTabs<T extends string>({ tabs, value, onChange, label, leading, trailing, drag = false, icons = false, named = false, className = "", addMenu }: {
  tabs: PaneTab<T>[];
  value: T;
  onChange: (next: T) => void;
  /** The tab list's name ("Refund API's views"). */
  label: string;
  /** Before the tabs (the window's own controls when this strip is the window's top row). */
  leading?: ReactNode;
  /** After the tabs, at the strip's right edge (a state, a few icon buttons). */
  trailing?: ReactNode;
  /** The strip is the window's top row: its empty space drags the window (Tauri's drag region). */
  drag?: boolean;
  /** A side panel's views: icon buttons, the chosen one on a rounded selection (every tab shows its icon only). */
  icons?: boolean;
  /** With `icons`: the chosen view shows its name beside its icon; the others stay icons. */
  named?: boolean;
  className?: string;
  /** After the tabs: the "+" and its menu of what opens as a tab. */
  addMenu?: ReactNode;
}) {
  const win = useWindow();
  const [naming, setNaming] = useState<{ value: T; name: string } | null>(null);
  const [menu, setMenu] = useState<{ value: T; x: number; y: number } | null>(null);
  const menuOf = menu && tabs.find((tab) => tab.value === menu.value)?.menu;
  const finish = (tab: PaneTab<T>, keep: boolean) => {
    if (keep && naming?.value === tab.value && naming.name.trim()) tab.rename?.run(naming.name);
    setNaming(null);
  };
  const list = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (crowded(tabs)) list.current?.querySelector("[role=tab][aria-selected=true]")?.parentElement?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, tabs.length]);
  const at = Math.max(0, tabs.findIndex((tab) => tab.value === value));
  // What of an icon row fits the room the strip leaves it. Null until it was measured: then all are drawn.
  const [fits, setFits] = useState<number[] | null>(null);
  useLayoutEffect(() => {
    const box = row.current;
    if (!icons || !box) return;
    const measure = () => {
      const chosenWidth = named ? box.querySelector<HTMLElement>("[role=tab][aria-selected=true]")?.offsetWidth : undefined;
      const next = fittingIcons(tabs.length, at, box.clientWidth, chosenWidth || undefined);
      setFits((before) => before?.join() === next.join() ? before : next);
    };
    measure();
    if (typeof win.ResizeObserver === "undefined") return;
    const observer = new win.ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [icons, named, tabs.length, at, win]);
  const shownTabs = icons && fits ? tabs.filter((_, index) => index === at || fits.includes(index)) : tabs;
  const hiddenTabs = tabs.filter((tab) => !shownTabs.includes(tab));
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.metaKey || event.ctrlKey || event.altKey || (event.target as HTMLElement).getAttribute("role") !== "tab") return;
    const next = segmentStep(shownTabs.map(() => false), shownTabs.indexOf(tabs[at]!), event.key === "ArrowUp" || event.key === "ArrowDown" ? "" : event.key);
    if (next === null) return;
    event.preventDefault();
    event.currentTarget.querySelectorAll<HTMLElement>("[role=tab]")[next]?.focus();
    if (shownTabs[next]!.value !== value) onChange(shownTabs[next]!.value);
  }
  const strip = (
    <div ref={list} role="tablist" aria-label={label} onKeyDown={onKeyDown} className={`flex min-w-0 ${crowded(tabs) ? "overflow-x-auto [scrollbar-width:none]" : ""} ${icons ? "items-center gap-0.5" : "items-center gap-1"}`}>
      {shownTabs.map((tab) => {
        const chosen = tab === tabs[at];
        if (icons) {
          const shown = named && chosen;
          return (
            <Tooltip key={tab.value} content={tab.title ?? (shown ? "" : tab.label)}><button type="button" role="tab" aria-selected={chosen} tabIndex={chosen ? 0 : -1}
              onClick={() => onChange(tab.value)}
              className={`flex h-7 shrink-0 items-center justify-center rounded-control outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--vx-focus)] ${shown ? "gap-1.5 pr-2.5 pl-2 text-[13px]" : "w-7"} ${chosen ? "bg-selection text-fg" : "text-fg-secondary hover:bg-hover hover:text-fg"}`}>
              {tab.icon}
              <span className={shown ? "whitespace-nowrap" : "sr-only"}>{tab.label}</span>
            </button></Tooltip>
          );
        }
        return (
          <div key={tab.value} role="presentation" onContextMenu={tab.menu ? (event) => {
            event.preventDefault();
            setMenu({ value: tab.value, x: event.clientX, y: event.clientY });
          } : undefined}
            className={`group/tab relative flex h-7 items-center rounded-control ${tab.iconOnly ? "shrink-0" : !crowded(tabs) ? "min-w-0" : tab.rename ? "max-w-52 shrink-0" : "min-w-28"} ${chosen ? "bg-selection font-medium text-fg" : "text-fg-secondary hover:bg-hover hover:text-fg"}`}>
            {tab.rename && naming?.value === tab.value ? (
              <input autoFocus aria-label={tab.rename.label} value={naming.name} maxLength={tab.rename.limit} spellCheck={false}
                className="mx-2 h-6 w-36 min-w-0 rounded-control border border-hairline bg-surface-content px-1.5 text-[13px] text-fg outline-none focus:border-control"
                onFocus={(event) => event.target.select()} onBlur={() => finish(tab, true)}
                onChange={(event) => setNaming({ value: tab.value, name: event.target.value })}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return;
                  if (event.key === "Enter") { event.preventDefault(); finish(tab, true); }
                  if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); finish(tab, false); }
                }} />
            ) : <button type="button" role="tab" aria-selected={chosen} tabIndex={chosen ? 0 : -1} title={tab.title ?? (tab.iconOnly ? tab.label : undefined)}
              onClick={() => onChange(tab.value)} onDoubleClick={tab.rename ? () => setNaming({ value: tab.value, name: tab.label }) : undefined}
              className={`flex h-full min-w-0 items-center gap-2 overflow-hidden rounded-control pl-2 text-[13px] outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--vx-focus)] ${tab.close ? "pr-1" : "pr-2"}`}>
              {/* A squeezed tab clips inside itself (the label first, then the mark) and never draws over its neighbour. */}
              {tab.busy && <BusyRing />}
              {tab.icon && <span className="flex shrink-0">{tab.icon}</span>}
              <span className={tab.iconOnly ? "sr-only" : "min-w-0 truncate"}>{tab.label}</span>
              {tab.count !== undefined && <span data-count="" className="-ml-0.5 shrink-0 font-normal text-fg-tertiary tabular-nums">{tab.count}</span>}
            </button>}
            {tab.close && (
              <button type="button" aria-label={tab.close.label} title={tab.close.label} onClick={tab.close.run}
                className="mr-1 flex size-5 shrink-0 items-center justify-center rounded-control text-fg-tertiary hover:bg-fill hover:text-fg">
                <svg viewBox="0 0 12 12" aria-hidden="true" className="size-3"><path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
  return (
    <div data-tauri-drag-region={drag ? "deep" : undefined} className={`flex ${drag ? "h-12" : "h-10"} shrink-0 items-stretch border-b border-hairline ${className}`}>
      {leading}
      {icons ? (
        <div ref={row} className="flex min-w-0 flex-1 items-center gap-0.5 px-1.5">
          {strip}
          {/* Narrow enough to open inside the narrowest panel (260 px), which clips what leaves it. */}
          {hiddenTabs.length > 0 && (
            <Menu className="shrink-0" label="More views" panelLabel="More views" triggerClassName={ICON_TRIGGER} place="below-right" width="w-36"
              trigger={<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" className="size-4"><path d="m6 17 5-5-5-5M13 17l5-5-5-5" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" /></svg>}>
              {hiddenTabs.map((tab) => (
                <MenuItem key={tab.value} onClick={() => {
                  onChange(tab.value);
                  // Its row in the menu goes away: the keyboard goes on from its icon in the row.
                  win.requestAnimationFrame(() => list.current?.querySelector<HTMLElement>("[role=tab][aria-selected=true]")?.focus());
                }}>{tab.icon}{tab.label}</MenuItem>
              ))}
            </Menu>
          )}
        </div>
      ) : <div className="flex min-w-0 items-center pl-3.5">{strip}</div>}
      {addMenu}
      {menu && menuOf && <ContextMenu key={`${menu.value} ${menu.x} ${menu.y}`} at={menu} label={`${tabs.find((tab) => tab.value === menu.value)?.label} actions`} onClose={() => setMenu(null)}>{menuOf}</ContextMenu>}
      {trailing && <div data-tauri-drag-region={drag ? "deep" : undefined} className="ml-auto flex shrink-0 items-center gap-1 px-2">{trailing}</div>}
    </div>
  );
}
