import { Button, FIELD, Segmented, StatusDot, SwitchTrack, useWindow } from "@vixentio/ui";
import { Tooltip } from "@vixentio/ui/affect/tooltip-clean";
import { AppWindow, Globe, MousePointerClick, Plus, Square, X } from "lucide-react";
import { useEffect, useId, useState } from "react";

import { addressPlaceholder, agentBanner, BROWSER_WORDS, levelTone, MAX_TABS, namedWidth, PAGE_WIDTHS, pageWait, shownTab, tabName, typedWidth, WIDTH_LIMITS, type PageWidth } from "../model/browser.ts";
import { AddressRow, ICON } from "./AddressRow.tsx";
import { BrowserStart } from "./BrowserStart.tsx";
import { EmptyState } from "./EmptyState.tsx";
import { PageArea, PageWait } from "./PageArea.tsx";
import { useStore } from "./useStore.ts";

const LEVEL_CLASS = { danger: "text-danger", warning: "text-warning", quiet: "text-fg-secondary" } as const;
/** How often an open console reads the tab's newest lines. */
const CONSOLE_EVERY_MS = 1500;

/**
 * A lane's browser (src-tauri/src/browser.rs) in the lane's work area: the agent's banner with Stop, the tabs, the address
 * row, the page, the console, and the lane's sign-ins. A page an agent opened shows here, drawn by the system over its
 * area; it gets a window of its own only from the person's button. The person's own tabs have such windows. A page can call
 * nothing in Vix Code. Titles, addresses and console lines are the page's
 * words, shown only as text.
 */
export default function BrowserPane({ thread, agent, working }: { thread: string; agent: string; working: boolean }) {
  const [state, store] = useStore();
  const { support, lanes, ui } = state.browser;
  const lane = lanes[thread];
  const view = ui[thread] ?? {};
  const tab = shownTab(lane);
  const pick = support?.pick === true;
  const server = state.environments.lanes[thread];
  const running = server?.state === "running";
  const inPane = !!tab && !tab.window;
  const wait = tab?.window ? null : pageWait(tab, server);
  // The system draws the page in the main window only.
  const here = useWindow() === window;
  const agents = state.engine.features?.browser === "available";
  const banner = agentBanner(lane, agent, working);
  const [consoleOpen, setConsoleOpen] = useState(true);

  useEffect(() => { void store.browser.refresh(thread); }, [store, thread]);
  // The console follows the shown tab while it's open.
  useEffect(() => {
    if (!consoleOpen || !tab) return;
    void store.browser.readConsole(thread, tab.id);
    const timer = setInterval(() => void store.browser.readConsole(thread, tab.id), CONSOLE_EVERY_MS);
    return () => clearInterval(timer);
  }, [store, thread, tab?.id, consoleOpen]);

  if (support && !support.available) {
    return <EmptyState size="column" icon={Globe} title="Browser" className="px-6 pt-12 pb-6">{BROWSER_WORDS.unavailable}</EmptyState>;
  }
  const full = (lane?.tabs.length ?? 0) >= MAX_TABS;
  const shownConsole = view.console && tab && view.console.tab === tab.id ? view.console.entries : [];
  return (
    <section aria-label="Browser" className="flex h-full min-h-0 flex-col">
      {banner && (
        <div role="status" className={`flex min-h-9 shrink-0 items-center gap-2 border-b border-hairline px-3 py-1 text-xs ${banner.kind === "using" ? "bg-selection" : ""}`}>
          {banner.kind === "using" ? <StatusDot tone="running" word={banner.line} wordClassName="text-fg" /> : <span className="text-fg-secondary">{banner.line}</span>}
          {banner.kind === "using" && banner.detail && <span className="min-w-0 truncate font-mono text-[11px] text-fg-tertiary">{banner.detail}</span>}
          <span className="ml-auto shrink-0">
            {banner.kind === "using"
              ? <Button size="sm" variant="danger" onClick={() => void store.browser.stopAgent(thread)}><Square size={9} fill="currentColor" aria-hidden />Stop</Button>
              : <Button size="sm" variant="plain" onClick={() => void store.browser.allowAgent(thread)}>{BROWSER_WORDS.allowAgain}</Button>}
          </span>
        </div>
      )}
      <div role="tablist" aria-label="Browser tabs" className="flex h-9 shrink-0 items-center gap-0.5 overflow-x-auto border-b border-hairline px-1.5">
        {lane?.tabs.map((item) => {
          const selected = item.id === tab?.id;
          return (
            <span key={item.id} className={`group flex h-7 max-w-48 min-w-0 shrink-0 items-center rounded-control ${selected ? "bg-selection text-fg" : "text-fg-secondary hover:bg-hover"}`}>
              <button type="button" role="tab" aria-selected={selected} title={item.url} className="flex min-w-0 items-center gap-1.5 pr-1 pl-2 text-xs"
                onClick={() => void store.browser.show(thread, item.id)}>
                {item.loading ? <StatusDot tone="running" /> : <Globe size={12} aria-hidden className="shrink-0 text-fg-tertiary" />}
                <span className="truncate">{tabName(item)}</span>
              </button>
              <button type="button" aria-label={`Close ${tabName(item)}`} title="Close tab" className="mr-1 grid size-5 shrink-0 place-items-center rounded-control text-fg-tertiary hover:bg-hover hover:text-fg"
                onClick={() => void store.browser.close(thread, item.id)}><X size={11} aria-hidden /></button>
            </span>
          );
        })}
        <button type="button" className={ICON} aria-label="New tab at the dev server" title={full ? `At most ${MAX_TABS} tabs` : running ? "New tab at the dev server" : BROWSER_WORDS.noServer}
          disabled={full || !running || view.busy} onClick={() => void store.browser.open(thread, null)}><Plus size={14} aria-hidden /></button>
      </div>
      <AddressRow tab={tab} placeholder={addressPlaceholder(server?.port)}
        go={(address) => void (tab ? store.browser.navigate(thread, tab.id, address) : store.browser.open(thread, address))}
        back={(id) => void store.browser.back(thread, id)} forward={(id) => void store.browser.forward(thread, id)} reload={(id) => void store.browser.reload(thread, id)}>
        <button type="button" className={ICON} aria-label="Pick an element" title={pick ? "Pick an element" : "Picking an element needs a newer macOS."}
          disabled={!tab || !pick || view.picking} onClick={() => tab && void store.browser.pick(thread, tab.id)}><MousePointerClick size={14} aria-hidden /></button>
        {inPane && (
          <Tooltip><button type="button" className={ICON} aria-label={BROWSER_WORDS.popOut}
            onClick={() => void store.browser.popOut(thread, tab.id)}><AppWindow size={14} aria-hidden /></button></Tooltip>
        )}
      </AddressRow>
      {(view.error || view.notice || view.picking) && (
        <p role={view.error ? "alert" : "status"} className={`shrink-0 border-b border-hairline px-3 py-1.5 text-xs ${view.error ? "text-danger" : "text-fg-secondary"}`}>
          {view.error ?? (view.picking ? `Click an element ${inPane ? "on the page" : "in the browser window"}. Esc cancels.` : view.notice)}
        </p>
      )}
      {/* Clear of the panel's own edge: a page lies over everything, and the handle there would count as something over it. */}
      {(inPane || wait) && (
        <div className="flex min-h-0 flex-[3] flex-col border-b border-hairline px-2">
          {wait ? <PageWait wait={wait} reload={() => tab && void store.browser.reload(thread, tab.id)} />
            : here ? <PageArea key={tab!.id} id={thread} tab={tab!.id} name={tabName(tab!)} />
              : (
                <PageWait wait={{ line: BROWSER_WORDS.elsewhere, reload: false }} reload={() => undefined}>
                  <Button size="sm" onClick={() => void store.browser.popOut(thread, tab!.id)}>{BROWSER_WORDS.popOut}</Button>
                </PageWait>
              )}
        </div>
      )}
      {/* The tab line, the empty state and the console share what's left; it scrolls before it overlaps the footer. */}
      <div className={`flex min-h-0 flex-col overflow-y-auto ${inPane ? "flex-[2]" : "flex-1"}`}>
        {inPane ? null : tab ? (
          <div className="flex shrink-0 items-center gap-2 px-3 py-2.5 text-xs text-fg-secondary">
            <AppWindow size={13} aria-hidden className="shrink-0 text-fg-tertiary" />
            <span className="min-w-0 truncate">Showing <span className="text-fg">{tabName(tab)}</span> in the browser window</span>
            <Button size="sm" variant="quiet" className="ml-auto shrink-0" onClick={() => void store.browser.show(thread, tab.id)}>Show window</Button>
          </div>
        ) : (
          <div className="px-4 pt-3 pb-2">
            {running && (
              <Button variant="primary" className="mb-4 w-full" disabled={view.busy} onClick={() => void store.browser.open(thread, null)}>Open this request’s dev server</Button>
            )}
            <BrowserStart busy={view.busy} go={(address) => void store.browser.open(thread, address)} />
          </div>
        )}
        {inPane && <div className="h-2.5 shrink-0" />}
        {tab && tab.width !== null && <WidthRow key={tab.id} width={tab.width} choose={(width) => void store.browser.width(thread, tab.id, width)} />}
        {tab && (
          <section aria-label="Console" className="flex min-h-28 flex-1 flex-col border-t border-hairline">
            <div className="flex h-8 shrink-0 items-center gap-2 px-3 text-xs">
              <button type="button" aria-expanded={consoleOpen} className="font-medium text-fg-secondary hover:text-fg" onClick={() => setConsoleOpen(!consoleOpen)}>Console</button>
              <span className="font-mono text-[11px] text-fg-tertiary tabular-nums">{shownConsole.length}</span>
              {consoleOpen && shownConsole.length > 0 && (
                <Button size="sm" variant="plain" className="ml-auto" onClick={() => store.browser.clearConsole(thread)}>Clear</Button>
              )}
            </div>
            {consoleOpen && (shownConsole.length === 0
              ? <p className="px-3 pb-3 text-xs text-fg-tertiary">{BROWSER_WORDS.noConsole}</p>
              : <ol className="selectable min-h-0 flex-1 overflow-auto pb-2 font-mono text-[11px] leading-[18px]">
                  {shownConsole.map((entry) => (
                    <li key={entry.seq} className={`flex gap-2 border-b border-hairline px-3 py-0.5 ${LEVEL_CLASS[levelTone(entry.level)]}`}>
                      <span className="w-12 shrink-0 text-fg-tertiary">{entry.level}</span>
                      <span className="min-w-0 whitespace-pre-wrap wrap-anywhere">{entry.text}</span>
                    </li>
                  ))}
                </ol>)}
          </section>
        )}
      </div>
      <Footer thread={thread} agents={agents} />
    </section>
  );
}

const WIDTH_CHOICES = [
  { value: "phone", label: "Phone", title: `${PAGE_WIDTHS.phone} px wide` },
  { value: "tablet", label: "Tablet", title: `${PAGE_WIDTHS.tablet} px wide` },
  { value: "full", label: "Full", title: `${PAGE_WIDTHS.full} px wide` },
] as const;

/** How wide the page is, as a phone, a tablet, in full, or by a number. The number is always the width the page has. */
function WidthRow({ width, choose }: { width: number; choose: (width: number) => void }) {
  const [typed, setTyped] = useState<string | null>(null);
  const set = () => {
    const wanted = typed === null ? null : typedWidth(typed);
    setTyped(null);
    if (wanted !== null && wanted !== width) choose(wanted);
  };
  return (
    <form className="flex shrink-0 flex-wrap items-center gap-2 px-3 pb-2.5 text-xs text-fg-secondary" onSubmit={(event) => { event.preventDefault(); set(); }}>
      <span>Page width</span>
      <Segmented<PageWidth | ""> label="Page width" value={namedWidth(width) ?? ""} options={WIDTH_CHOICES} onChange={(name) => name && choose(PAGE_WIDTHS[name])} />
      <label className="flex items-center gap-1">
        <input aria-label={`Page width in pixels, ${WIDTH_LIMITS.least} to ${WIDTH_LIMITS.most}`} title={`${WIDTH_LIMITS.least} to ${WIDTH_LIMITS.most}`} inputMode="numeric" value={typed ?? String(width)}
          className={`${FIELD} w-16 text-right font-mono text-xs tabular-nums`} onChange={(event) => setTyped(event.target.value)} onBlur={set}
          onKeyDown={(event) => { if (event.key === "Escape") setTyped(null); }} />
        px
      </label>
    </form>
  );
}

/** The lane's sign-ins (its own profile, off unless the person turns it on), what's off here, and whether agents can
 *  use the browser. */
function Footer({ thread, agents }: { thread: string; agents: boolean }) {
  const [state, store] = useStore();
  const lane = state.browser.lanes[thread];
  const view = state.browser.ui[thread] ?? {};
  const profiles = state.browser.support?.profiles === true;
  const keep = !!lane?.keep;
  const hint = useId();
  return (
    <footer className="shrink-0 space-y-1.5 border-t border-hairline px-3 py-2 text-xs text-fg-secondary">
      {profiles && (
        <div className="flex items-center gap-2">
          <button type="button" role="switch" aria-checked={keep} aria-describedby={hint} disabled={view.busy}
            title={keep ? BROWSER_WORDS.keepOn : BROWSER_WORDS.keepOff}
            className="flex min-w-0 items-center gap-2 text-fg" onClick={() => void store.browser.setKeep(thread, !keep)}>
            <SwitchTrack on={keep} />{BROWSER_WORDS.keep}
          </button>
          {keep && <Button size="sm" variant="plain" className="ml-auto" disabled={view.busy} onClick={() => void store.browser.forget(thread)}>{BROWSER_WORDS.forget}</Button>}
        </div>
      )}
      {profiles && <p id={hint} className="sr-only">{keep ? BROWSER_WORDS.keepOn : BROWSER_WORDS.keepOff}</p>}
      <p className="text-fg-tertiary">
        {agents ? BROWSER_WORDS.agentsOn : BROWSER_WORDS.agentsOff} {BROWSER_WORDS.limits}
      </p>
    </footer>
  );
}
