// One place where shortcuts, the native menu and the palette meet: the global keys (⌘K, ⌘N, ⌘, and ⌃⌘S), the menu's
// chosen items, and the menu's enabled items as the state changes. Each path runs the same command (run.ts).

import { frontWindow, useWindow } from "@vixentio/ui/window";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { isTypingTarget, leavesField, SEQUENCE_MS, sequenceStart, SHORTCUTS, shortcutFor, TAB_KEYS, type ShortcutId } from "../shortcuts.ts";
import { terminalActions } from "../../terminal/actions.ts";
import { savedCommands } from "../../terminal/live.ts";
import { useStore } from "../useStore.ts";
import { useWindows, windowReason } from "../useWindows.ts";
import { laneKeyCommand, menuState, type CommandId } from "./items.ts";
import { nativeMenu } from "./nativeMenu.ts";
import { runCommand, type CommandContext } from "./run.ts";

const GLOBAL_KEYS: readonly ShortcutId[] = [
  "palette", "newRequest", "settings", "searchSessions", "toggleSidebar", "openWindow", "zoomIn", "zoomOut", "zoomReset", "openEditor", "rawView", "shortcuts", "stopLane", "resumeLane", "goNeedsYou",
  "goTeamWork", "goBots",
  "findInLane", "goBack", "goForward", "bigTerminal", "terminal", "newTerminal", "newBrowserTab", "nextTab", "previousTab", "closeTerminal",
];
const COMMAND_FOR: Partial<Record<ShortcutId, CommandId>> = {
  openEditor: "open-editor",
  rawView: "raw-view",
  newRequest: "new-request",
  settings: "settings",
  searchSessions: "search-sessions",
  toggleSidebar: "toggle-sidebar",
  openWindow: "open-window",
  zoomIn: "zoom-in",
  zoomOut: "zoom-out",
  zoomReset: "zoom-reset",
  shortcuts: "shortcuts",
  stopLane: "stop-lane",
  resumeLane: "resume-lane",
  goNeedsYou: "go-needs-you",
  goTeamWork: "go-team-work",
  goBots: "go-bots",
  findInLane: "find-in-lane",
  goBack: "go-back",
  goForward: "go-forward",
  bigTerminal: "big-terminal",
  terminal: "terminal",
  newTerminal: "new-terminal",
  newBrowserTab: "new-browser-tab",
  nextTab: "next-tab",
  previousTab: "previous-tab",
  closeTerminal: "close-terminal",
};

function pressApprove(page: Document, thread?: string): boolean {
  const button = page.querySelector<HTMLButtonElement>(`[data-command="approve-plan"]${thread ? `[data-thread="${CSS.escape(thread)}"]` : ""}`);
  if (!button || button.disabled) return false;
  button.click();
  return true;
}

/** What the menu bar was told last, by whichever window. */
let sent = "";
function sendMenu(menu: ReturnType<typeof menuState>) {
  const key = JSON.stringify(menu);
  if (key === sent) return;
  sent = key;
  void nativeMenu.setState(menu.enabled);
}

// Development preview only (`?preview=lanes&palette=1&q=vat`): opens the palette on load.
const previewParams = import.meta.env.DEV ? new URLSearchParams(location.search) : null;

export function useCommands({ sidebarHidden, setSidebarHidden, showSidebar }: {
  sidebarHidden: boolean; setSidebarHidden: (hidden: boolean) => void; showSidebar: () => void;
}) {
  const win = useWindow();
  const [state, store] = useStore();
  const { windows, own } = useWindows();
  const { words: noWindow, held } = windowReason(state.view, windows, own);
  const saved = useSyncExternalStore(savedCommands.subscribe, savedCommands.list);
  const env = useMemo(() => ({ state, sidebarHidden, extra: !!own, window: { words: noWindow, held }, saved }), [state, sidebarHidden, own, noWindow, held, saved]);
  const [palette, setPalette] = useState(() => !own && previewParams?.get("palette") === "1");
  const [shortcuts, setShortcuts] = useState(() => !own && previewParams?.get("keys") === "1");
  const signedIn = state.account !== null && (state.account.signedIn || state.localOnly);

  const context = useMemo<CommandContext>(() => ({
    ...env,
    store,
    ui: {
      toggleSidebar: () => setSidebarHidden(!sidebarHidden),
      revealChecklist() {
        showSidebar();
        // The tree may be scrolled down to the current request, well past the restored row.
        win.requestAnimationFrame(() => win.document.querySelector<HTMLButtonElement>("[data-getting-started]")?.focus());
      },
      openPalette: () => setPalette(true),
      openWindow: () => void windows?.open(state.view),
      apart: (page) => !own && !!windows?.holder({ kind: "terminal", id: page }),
      openShortcuts: () => setShortcuts(true),
      pressApprove: (thread) => pressApprove(win.document, thread),
      terminals: terminalActions(store),
    },
  }), [env, state, store, sidebarHidden, setSidebarHidden, showSidebar, win, windows, own]);

  // Handlers read the latest context without re-subscribing on every state change.
  const latest = useRef(context);
  latest.current = context;
  // A key the webview handled may also reach the menu on some systems: run it once.
  const lastKey = useRef<{ id: CommandId | "palette"; at: number } | null>(null);

  const run = useCallback((id: CommandId) => runCommand(id, latest.current), []);

  // G then I, T or B: the first key waits a moment for the second.
  const sequence = useRef<{ key: string; at: number } | null>(null);
  const sheetOpen = useRef(false);
  sheetOpen.current = shortcuts;

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (!latest.current.state.account) return;
      // Escape leaves a text field, so letters are commands again (a sheet, a menu or Grid takes it first).
      if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing && leavesField(event.target)) {
        (event.target as HTMLElement).blur();
        return;
      }
      // The sheet over everything: nothing behind it acts.
      if (sheetOpen.current) return;
      // Any modal sheet (fork, remove, restart, a new bot): plain keys do nothing behind it, wherever focus is.
      if (!event.metaKey && !event.ctrlKey && win.document.querySelector("[aria-modal='true']")) return;
      // Find belongs to the lane: with a sheet or the palette over it, ⌘F opens nothing behind them.
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f" && win.document.querySelector("[aria-modal='true']")) return;
      const typing = isTypingTarget(event.target);
      const now = performance.now();
      const pending = sequence.current && now - sequence.current.at < SEQUENCE_MS ? sequence.current.key : null;
      sequence.current = null;
      const id = shortcutFor(event, GLOBAL_KEYS, typing, pending);
      if (!id) {
        const start = sequenceStart(event, typing);
        if (start) sequence.current = { key: start, at: now };
        return;
      }
      if (event.repeat && id !== "palette") return;
      // Back, Forward and the tabs' keys never move the work area out from under an open sheet.
      if ((SHORTCUTS[id].notInFields || TAB_KEYS.has(id)) && win.document.querySelector("[aria-modal='true']")) return;
      if (id === "palette") {
        if (!signedInNow()) return;
        event.preventDefault();
        lastKey.current = { id: "palette", at: performance.now() };
        setPalette((open) => !open);
        return;
      }
      const command = id === "stopLane" || id === "resumeLane" ? laneKeyCommand(latest.current, id) : COMMAND_FOR[id];
      if (command && run(command)) {
        event.preventDefault();
        lastKey.current = { id: command, at: performance.now() };
      }
    }
    function signedInNow() {
      const { account, localOnly } = latest.current.state;
      return !!account && (account.signedIn || localOnly);
    }
    win.addEventListener("keydown", onKey);
    return () => win.removeEventListener("keydown", onKey);
  }, [run, win]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let gone = false;
    void nativeMenu.onCommand((id) => {
      // Every window hears the menu bar; the one in front acts.
      if (win !== frontWindow()) return;
      const last = lastKey.current;
      if (last && last.id === id && performance.now() - last.at < 250) return;
      if (id === "palette") setPalette(true);
      else run(id);
    }).then((stop) => {
      if (gone) stop();
      else unlisten = stop;
    }).catch(() => undefined);
    return () => {
      gone = true;
      unlisten?.();
    };
  }, [run, win]);

  // Tell the menu bar what can run now, only when that changes.
  const menu = useMemo(() => menuState(env), [env]);
  const latestMenu = useRef(menu);
  latestMenu.current = menu;
  // The menu bar is one for every window: the one in front says what it can do, again each time it comes forward.
  useEffect(() => {
    const tell = () => sendMenu(latestMenu.current);
    win.addEventListener("focus", tell);
    return () => win.removeEventListener("focus", tell);
  }, [win]);
  useEffect(() => {
    if (win === frontWindow()) sendMenu(menu);
  }, [menu, win]);

  return {
    context,
    palette: palette && signedIn,
    closePalette: useCallback(() => setPalette(false), []),
    initialQuery: previewParams?.get("q") ?? "",
    shortcuts: shortcuts && signedIn,
    closeShortcuts: useCallback(() => setShortcuts(false), []),
  };
}
