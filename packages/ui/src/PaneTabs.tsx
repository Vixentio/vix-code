import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ContextMenu, ICON_TRIGGER, Menu, MenuItem } from "./Menu.tsx";
import { segmentStep } from "./segmentedKeys.ts";
import { fittingIcons } from "./stripFit.ts";
import { useWindow } from "./window.ts";

// A pane's tab strip: what this pane can show (an agent's conversation, its diff, its terminal). The chosen tab is
// ink with a 2 px line under it; the others are quiet. A conversation's tab carries the agent's mark and turns a small
// ring while the agent works. One Tab stop; the arrows move and choose; a tab that can go away has its own close button.
// `icons` draws a side panel's views as a row of icon buttons (the chosen one on a rounded selection);
// the labels stay the tabs' names and tooltips. Icons that don't fit wait in a "More views" menu (») after the row, by
// name (`stripFit.ts`); choosing one puts its icon in the row. `named` also writes the chosen view's name beside its icon
// (a bot's panel). `onAdd` ends the tabs with a "+", drawn only where something opens
// from it; `addMenu` is what stands right after it (what else it can open). A tab with `rename` takes a new name on a
// double-click.

export interface PaneTab<T extends string> {
  value: T;
  label: string;
  /** The agent's mark or a view's icon, 14 px. */
  icon?: ReactNode;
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

/** The ring a working agent's tab shows (still under Reduce Motion). */
export function BusyRing({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className={`size-3.5 shrink-0 animate-spin text-accent motion-reduce:animate-none ${className}`}>
      <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeDasharray="26 12" />
    </svg>
  );
}

/** Beside tabs people name (terminals), the strip's one long title gives way and the names stay whole; past that the strip
 *  scrolls, and the chosen tab is brought into it. */
const crowded = (tabs: readonly PaneTab<string>[]) => tabs.some((tab) => tab.rename);

/** The "+" after a strip's tabs: what it opens is its name; the title can add its key ("New request ⌘N"). */
export function AddTab({ label, title, onClick }: { label: string; title?: string; onClick: () => void }) {
  return (
    <div className="flex shrink-0 items-center px-1">
      <button type="button" aria-label={label} title={title ?? label} onClick={onClick} className={ICON_TRIGGER}>
        <svg viewBox="0 0 16 16" aria-hidden="true" className="size-3.5"><path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
      </button>
    </div>
  );
}

export function PaneTabs<T extends string>({ tabs, value, onChange, label, leading, trailing, drag = false, icons = false, named = false, className = "", onAdd, addLabel, addTitle, addMenu }: {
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
  /** Right after the "+": a small menu of what else opens as a tab. */
  addMenu?: ReactNode;
} & ({ onAdd?: undefined; addLabel?: undefined; addTitle?: undefined } | {
  /** A "+" after the tabs opens something new (a new request); `addLabel` is its name, `addTitle` its tooltip. */
  onAdd: () => void;
  addLabel: string;
  addTitle?: string;
})) {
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
    <div ref={list} role="tablist" aria-label={label} onKeyDown={onKeyDown} className={`flex min-w-0 ${crowded(tabs) ? "overflow-x-auto [scrollbar-width:none]" : ""} ${icons ? "items-center gap-0.5" : "items-stretch"}`}>
      {shownTabs.map((tab) => {
        const chosen = tab === tabs[at];
        if (icons) {
          const shown = named && chosen;
          return (
            <button key={tab.value} type="button" role="tab" aria-selected={chosen} tabIndex={chosen ? 0 : -1} title={tab.title ?? (shown ? undefined : tab.label)}
              onClick={() => onChange(tab.value)}
              className={`flex h-7 shrink-0 items-center justify-center rounded-control outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--vx-focus)] ${shown ? "gap-1.5 pr-2.5 pl-2 text-[13px]" : "w-7"} ${chosen ? "bg-selection text-fg" : "text-fg-secondary hover:bg-hover hover:text-fg"}`}>
              {tab.icon}
              <span className={shown ? "whitespace-nowrap" : "sr-only"}>{tab.label}</span>
            </button>
          );
        }
        return (
          <div key={tab.value} role="presentation" onContextMenu={tab.menu ? (event) => {
            event.preventDefault();
            setMenu({ value: tab.value, x: event.clientX, y: event.clientY });
          } : undefined}
            className={`group/tab relative flex items-center border-r border-hairline ${tab.iconOnly ? "shrink-0" : !crowded(tabs) ? "min-w-0" : tab.rename ? "max-w-52 shrink-0" : "min-w-28"} ${chosen ? "bg-surface-content text-fg" : "text-fg-secondary hover:text-fg"}`}>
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
              className={`flex h-full min-w-0 items-center gap-2 overflow-hidden pl-3 text-[13px] outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--vx-focus)] ${tab.close ? "pr-1.5" : "pr-3"}`}>
              {/* A squeezed tab clips inside itself (the label first, then the mark) and never draws over its neighbour. */}
              {tab.busy && <BusyRing />}
              {tab.icon && <span className="flex shrink-0">{tab.icon}</span>}
              <span className={tab.iconOnly ? "sr-only" : "min-w-0 truncate"}>{tab.label}</span>
            </button>}
            {tab.close && (
              <button type="button" aria-label={tab.close.label} title={tab.close.label} onClick={tab.close.run}
                className="mr-1.5 flex size-5 shrink-0 items-center justify-center rounded-control text-fg-tertiary hover:bg-fill hover:text-fg">
                <svg viewBox="0 0 12 12" aria-hidden="true" className="size-3"><path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
              </button>
            )}
            {chosen && <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-0.5 bg-fg" />}
          </div>
        );
      })}
    </div>
  );
  return (
    <div data-tauri-drag-region={drag ? "deep" : undefined} className={`flex h-10 shrink-0 items-stretch border-b border-hairline bg-surface-chrome ${className}`}>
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
      ) : strip}
      {onAdd && <AddTab label={addLabel} title={addTitle} onClick={onAdd} />}
      {addMenu}
      {menu && menuOf && <ContextMenu key={`${menu.value} ${menu.x} ${menu.y}`} at={menu} label={`${tabs.find((tab) => tab.value === menu.value)?.label} actions`} onClose={() => setMenu(null)}>{menuOf}</ContextMenu>}
      {trailing && <div data-tauri-drag-region={drag ? "deep" : undefined} className="ml-auto flex shrink-0 items-center gap-1 px-2">{trailing}</div>}
    </div>
  );
}
