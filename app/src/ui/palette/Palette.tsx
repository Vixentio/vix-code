// The command palette (⌘K): one field that finds a request, a lane or a question and runs any command. It only renders;
// the list comes from items.ts and the actions from run.ts.

import { useWindow } from "@vixentio/ui/window";
import { StatusDot } from "@vixentio/ui";
import {
  AppWindow, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Bot, ChartColumn, Download, ExternalLink, Folder, Globe, Plus, Server, ListTree, MousePointerClick, RotateCw, Check, Inbox, Play, Users, CheckCheck, CircleStop, Command, FileDiff, FolderPlus, GitPullRequest, Keyboard,
  GitFork, History, Laptop, LogOut, MessagesSquare, PanelLeft, Pause, RotateCcw, ScrollText, Search, Settings, Square, SquarePen, SquareTerminal, TextSearch, Trash2, Undo2, X,
  ListChecks, Maximize2, Brain, CalendarClock, ZoomIn, ZoomOut, type LucideIcon,
  Megaphone,
  NotebookPen,
  PencilLine, Bookmark,
} from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";

import { shortAge } from "../../model/treeText.ts";
import { AgentMark, ProductMark } from "../AgentMarks.tsx";
import { characterOf } from "../../model/avatars.ts";
import { LocalFace } from "../BotHome.tsx";
import { BotAvatar } from "../BotAvatar.tsx";
import { matchesShortcut, shortcutBinding, type ShortcutId } from "../shortcuts.ts";
import { paletteItems, PLANNER_MARK, rankPalette, type CommandId, type PaletteItem } from "./items.ts";
import { runTarget, type CommandContext } from "./run.ts";
import { searchWords } from "../../model/chatSearch.ts";

const ICONS: Record<CommandId, LucideIcon> = {
  "new-request": SquarePen,
  "next-lane": ArrowDown,
  "previous-lane": ArrowUp,
  "stop-lane": Square,
  "stop-all": CircleStop,
  "message-all": Megaphone,
  "rename-request": PencilLine,
  "request-notes": NotebookPen,
  "remove-request": Trash2,
  "answer-first": Check,
  "answer-second": X,
  "approve-plan": CheckCheck,
  "open-review": FileDiff,
  publish: GitPullRequest,
  settings: Settings,
  "hosting-settings": Laptop,
  "add-project": FolderPlus,
  "sign-out": LogOut,
  "open-window": AppWindow,
  "toggle-sidebar": PanelLeft,
  palette: Command,
  shortcuts: Keyboard,
  "send-feedback": ExternalLink,
  "export-diagnostics": Download,
  "raw-view": ScrollText,
  terminal: SquareTerminal,
  "new-terminal": SquareTerminal,
  "new-browser-tab": Globe,
  "machine-terminal": Server,
  "close-terminal": SquareTerminal,
  "next-tab": SquareTerminal,
  "previous-tab": SquareTerminal,
  "big-terminal": Maximize2,
  "open-editor": ExternalLink,
  "open-terminal": SquareTerminal,
  "reveal-copy": Folder,
  "rewind-last-turn": History,
  "undo-rewind": Undo2,
  "turn-diff": FileDiff,
  "pause-lane": Pause,
  "continue-lane": Play,
  "side-chat": MessagesSquare,
  "continue-with-agent": GitFork,
  "restart-engine": RotateCcw,
  "resume-lane": Play,
  "go-needs-you": Inbox,
  "go-team-work": Users,
  "go-bots": Bot,
  "fork-last-turn": GitFork,
  "open-preview": AppWindow,
  "reload-preview": RotateCw,
  "pick-element": MousePointerClick,
  "close-preview": X,
  "show-diff": FileDiff,
  "show-activity": ListTree,
  "dev-server": Server,
  "open-dev-preview": ExternalLink,
  "find-in-lane": TextSearch,
  "search-sessions": TextSearch,
  "go-back": ArrowLeft,
  "go-forward": ArrowRight,
  "zoom-in": ZoomIn,
  "zoom-out": ZoomOut,
  "zoom-reset": RotateCcw,
};

/** Rows PageUp and PageDown move by. */
const PAGE = 8;
/** ⌘1 to ⌘9 open the list's first nine rows while the palette is open. */
const QUICK = 9;

/** Text with `code` spans, as the thread shows a question. */
function Words({ text }: { text: string }) {
  return <>{text.split(/(`[^`]+`)/g).map((part, i) => i % 2 ? <code key={i} className="font-mono text-xs">{part.slice(1, -1)}</code> : part)}</>;
}

export function Palette({ context, onClose, initialQuery = "" }: { context: CommandContext; onClose: () => void; initialQuery?: string }) {
  const [query, setQuery] = useState(initialQuery);
  const [active, setActive] = useState(0);
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);
  const win = useWindow();
  const opener = useRef<Element | null>(null);
  if (opener.current === null) opener.current = win.document?.activeElement ?? null;

  // The palette may be the first place a person looks for an account template this session.
  const { state, store } = context;
  const ask = state.engine?.features?.bots === "available" && state.engine.features.connectors === "available"
    && state.account?.signedIn && !state.localOnly && !state.localBots?.accounts.list;
  useEffect(() => { if (ask) void store.localBots.accounts(); }, [ask, store]);

  const items = useMemo(() => paletteItems(context), [context]);
  // Any words of two or more characters can also be looked for in every session (SessionSearch.tsx).
  const sections = useMemo(() => {
    const ranked = rankPalette(items, query);
    const words = searchWords(query);
    if (!words) return ranked;
    const shown = words.length > 48 ? `${words.slice(0, 47)}…` : words;
    const search: PaletteItem = { id: "search-sessions-typed", group: "commands", label: `Search sessions for “${shown}”`, target: { kind: "searchSessions", query: words } };
    return [...ranked, { group: "commands" as const, label: "Messages", items: [search] }];
  }, [items, query]);
  const flat = useMemo(() => sections.flatMap((section) => section.items), [sections]);
  const index = Math.min(active, Math.max(flat.length - 1, 0));
  const current = flat[index];
  const optionId = (item: PaletteItem) => `${listId}-${item.id}`;
  const now = Date.now();

  useLayoutEffect(() => {
    if (!current) return;
    list.current?.querySelector(`[id="${CSS.escape(optionId(current))}"]`)?.scrollIntoView({ block: "nearest" });
  });

  function close() {
    onClose();
    const back = opener.current;
    if (back instanceof win.HTMLElement && back.isConnected) back.focus();
  }

  function choose(item: PaletteItem | undefined) {
    if (!item || item.disabled) return;
    close();
    runTarget(item.target, context);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    const step = event.key === "ArrowDown" || (event.ctrlKey && event.key === "n") ? 1
      : event.key === "ArrowUp" || (event.ctrlKey && event.key === "p") ? -1 : 0;
    // Home and End go to the list's ends while nothing is typed (with words in the field they move the caret, as
    // they do in any field on Windows and Linux); PageUp and PageDown move a page at a time.
    const typed = event.currentTarget instanceof win.HTMLInputElement ? event.currentTarget.value !== ""
      : event.target instanceof win.HTMLInputElement && event.target.value !== "";
    const jump = event.key === "Home" ? (typed ? null : 0) : event.key === "End" ? (typed ? null : flat.length - 1)
      : event.key === "PageDown" ? Math.min(index + PAGE, flat.length - 1) : event.key === "PageUp" ? Math.max(index - PAGE, 0) : null;
    // ⌘1 to ⌘9 (Ctrl elsewhere): the list's first nine rows, as their keys at the right say.
    const quick = (event.metaKey || event.ctrlKey) && !event.altKey && /^[1-9]$/.test(event.key) ? Number(event.key) - 1 : null;
    if (quick !== null) {
      event.preventDefault();
      if (quick < flat.length) choose(flat[quick]);
    } else if (step) {
      event.preventDefault();
      if (flat.length) setActive((index + step + flat.length) % flat.length);
    } else if (jump !== null && !event.shiftKey) {
      event.preventDefault();
      if (flat.length) setActive(jump);
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(current);
    } else if (event.key === "Escape" || matchesShortcut(event, "palette")) {
      event.preventDefault();
      close();
    } else if (event.key === "Tab") {
      event.preventDefault();
    } else {
      return;
    }
    // Keep these keys from the app's own shortcuts (Escape closes the agent on the right, for one).
    event.stopPropagation();
  }

  return (
    // A lighter dim than a sheet's scrim: the palette sits over the work for a moment.
    <div className="fixed inset-0 z-50 bg-scrim/50" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
      <div role="dialog" aria-modal="true" aria-label="Command palette"
        className="absolute top-[10vh] left-1/2 flex max-h-[min(640px,78vh)] w-[min(720px,calc(100vw-48px))] -translate-x-1/2 flex-col overflow-hidden rounded-card border border-edge bg-surface-raised shadow-float [&_kbd]:h-5! [&_kbd]:min-w-5! [&_kbd]:border-edge! [&_kbd]:text-fg-secondary!">
        <div className="flex h-14 shrink-0 items-center gap-3 border-b border-hairline px-5">
          <Search size={17} className="shrink-0 text-fg-tertiary" aria-hidden />
          <input
            autoFocus
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={current ? optionId(current) : undefined}
            aria-label="Go to anything or run a command"
            placeholder="Find a request, an agent, a bot, a setting or a command…"
            spellCheck={false}
            autoComplete="off"
            maxLength={200}
            value={query}
            onChange={(event) => { setQuery(event.target.value); setActive(0); }}
            onKeyDown={onKeyDown}
            onBlur={(event) => {
              // Clicking a row keeps focus here; anything else outside closes the palette (switching apps doesn't).
              if (win.document.hasFocus() && !event.currentTarget.closest("[role=dialog]")?.contains(event.relatedTarget)) close();
            }}
            className="min-w-0 flex-1 bg-transparent text-[15px] text-fg outline-none placeholder:text-fg-tertiary"
          />
          <kbd className="shrink-0">Esc</kbd>
        </div>
        <div ref={list} id={listId} role="listbox" aria-label="Results" className="min-h-0 flex-1 overflow-auto px-2 pt-1 pb-2">
          {sections.map((section) => (
            <div key={section.label} role="group" aria-labelledby={`${listId}-${section.group}`} className="not-first:mt-1.5">
              <div id={`${listId}-${section.group}`} role="presentation" className="px-3 pt-2.5 pb-1.5 text-xs font-medium text-fg-tertiary">
                {section.label}
              </div>
              {section.items.map((item) => {
                const selected = item === current;
                const position = flat.indexOf(item);
                const Icon = item.target.kind === "command" ? ICONS[item.target.command]
                  : item.target.kind === "showChecklist" ? ListChecks
                  : item.kind === "project" ? Folder : item.kind === "settings" ? Settings
                  : item.target.kind === "newBot" || item.target.kind === "newScheduled" || item.target.kind === "newBotFrom" || item.target.kind === "newRoutine" ? Plus
                  : item.target.kind === "bots" ? Bot : item.target.kind === "usage" ? ChartColumn : item.target.kind === "searchSessions" ? TextSearch
                  // The places the sidebar opens, with their own icons there.
                  : item.target.kind === "savedCommands" ? Bookmark : item.target.kind === "savedCommand" ? Play : item.target.kind === "tasks" ? ListChecks : item.target.kind === "automations" ? CalendarClock
                  : item.target.kind === "memory" ? Brain : item.target.kind === "settings" ? Settings : null;
                const local = item.face && "bot" in item.face ? context.state.localBots?.list.find((bot) => bot.id === (item.face as { bot: string }).bot) : null;
                return (
                  <div
                    key={item.id}
                    id={optionId(item)}
                    role="option"
                    aria-selected={selected}
                    aria-disabled={item.disabled ? true : undefined}
                    title={item.disabled}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseMove={() => { if (!selected) setActive(flat.indexOf(item)); }}
                    onClick={() => choose(item)}
                    className={[
                      "flex h-10 items-center gap-3 rounded-row px-3",
                      selected ? "bg-selection" : "",
                      item.disabled ? "text-fg-tertiary" : "cursor-pointer text-fg",
                    ].join(" ")}
                  >
                    {/* Its mark or face (an agent's, a bot's, the planner's), else its icon or its state. */}
                    <span className={`flex w-4 shrink-0 justify-center ${item.disabled ? "opacity-50" : ""}`} aria-hidden>
                      {Icon ? <Icon size={15} className={item.disabled ? "" : selected ? "text-fg" : "text-fg-secondary"} /> :
                        local ? <LocalFace bot={local} size={18} plain /> :
                        item.face && "seed" in item.face ? <BotAvatar character={characterOf(item.face.seed)} size={18} /> :
                        item.mark === PLANNER_MARK ? <AgentMark size={14} /> : item.mark ? <ProductMark kind={item.mark} size={14} /> :
                        item.tone ? <StatusDot tone={item.tone} /> : null}
                    </span>
                    <span className="min-w-0 shrink truncate"><Words text={item.label} /></span>
                    {/* Its age in mono after the name; a row with a place says what it is on the same line. */}
                    {item.at !== undefined && (
                      <span className="shrink-0 font-mono text-[11px] text-fg-tertiary tabular-nums" title={new Date(item.at).toLocaleString()}>{shortAge(now - item.at)}</span>
                    )}
                    {item.place !== undefined || item.kind === "bot" ? <>
                      {item.detail && <span className="min-w-0 flex-1 truncate text-xs text-fg-tertiary"><span aria-hidden>· </span><Words text={item.detail} /></span>}
                      {item.place !== undefined && <span className={`${item.detail ? "" : "ml-auto "}max-w-[30%] shrink-0 truncate rounded-control border border-edge px-1.5 text-[11px] leading-[18px] text-fg-secondary`}
                        title={item.place}>{item.place}</span>}
                    </> : (
                      <span className="ml-auto min-w-0 max-w-[46%] shrink truncate pl-4 text-right text-xs text-fg-tertiary">
                        {item.disabled ?? (item.detail && <Words text={item.detail} />)}
                      </span>
                    )}
                    {item.shortcut && <Keys id={item.shortcut} dim={!!item.disabled} />}
                    {/* ⌘1 to ⌘9 for the first nine rows, in a column of their own (kept on later rows so the pills line up). */}
                    <span className="flex w-9 shrink-0 justify-end gap-0.5 text-xs">{position < QUICK && <><kbd>⌘</kbd><kbd>{position + 1}</kbd></>}</span>
                  </div>
                );
              })}
            </div>
          ))}
          {!flat.length && <p className="px-3 py-10 text-center text-fg-tertiary">Nothing matches “{query.trim()}”.</p>}
        </div>
        {/* The keys, at the bottom right. */}
        <div className="flex h-9 shrink-0 items-center justify-end gap-4 border-t border-hairline px-4 text-xs text-fg-tertiary" aria-hidden>
          <span className="flex items-center gap-1.5"><kbd>↩</kbd>Open</span>
          <span className="flex items-center gap-1.5"><kbd>Esc</kbd>Close</span>
          <span className="flex items-center gap-1.5"><kbd>↑</kbd><kbd>↓</kbd>Move</span>
          <span className="flex items-center gap-1.5"><kbd>⌘</kbd><kbd>1–9</kbd>Jump</span>
        </div>
      </div>
    </div>
  );
}

/** A command's shortcut as key caps, one per key ("⌘", "K"), or a sequence ("G then I"). */
function Keys({ id, dim }: { id: ShortcutId; dim: boolean }) {
  const { keys, after } = shortcutBinding(id);
  return (
    <span className={`flex shrink-0 items-center gap-1 text-xs ${dim ? "opacity-60" : ""}`}>
      {after ? <><kbd>{keys[0]}</kbd><span className="text-fg-tertiary">then</span><kbd>{keys[1]}</kbd></> : keys.map((key, index) => <kbd key={index}>{key}</kbd>)}
    </span>
  );
}
