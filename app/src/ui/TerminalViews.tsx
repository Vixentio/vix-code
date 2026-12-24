// The terminals themselves, as a lane's Terminal (TerminalPane.tsx) and a project's terminal tab (TerminalPage.tsx) both
// show them: one shell, or two beside each other, with what's said over them (why one didn't open, the question before
// closing a tab with a program running), find in their text and links that open on a click. What may open and where is
// decided by the Rust core; this draws it. xterm.js is loaded only with these.

import { Tooltip } from "@vixentio/ui/affect/tooltip-clean";
import "./terminal.css";

import { Button, ICON_TRIGGER_SM, windowOf } from "@vixentio/ui";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal, type IBufferLine, type ITheme } from "@xterm/xterm";
import { CaseSensitive, ChevronDown, ChevronUp, RefreshCw, Regex, Search, SquareTerminal, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { comfortStore } from "../comfortStore.ts";
import { codeFontFamily } from "../model/comfort.ts";
import { pictureWriter } from "../terminal/pictureView.ts";
import { mirrorStyles } from "../terminal/cspStyles.ts";
import { addressesAt, findInRows, patternOf, type FindOptions, type Row } from "../terminal/find.ts";
import { searchPattern } from "../terminal/findPattern.ts";
import { machineStore, terminalSessions } from "../terminal/live.ts";
import { currentTerminalFontSize, LINE_HEIGHT, TERMINAL_OF } from "../terminal/screen.ts";
import { programList, type LaneTerminals, type TerminalTab } from "../terminal/sessions.ts";
import { matchesShortcut, type ShortcutId } from "./shortcuts.ts";

const TERMINAL_APP_KEYS: readonly ShortcutId[] = [
  "terminal", "newTerminal", "newBrowserTab", "nextTab", "previousTab", "closeTerminal", "findInTerminal", "palette", "zoomIn", "zoomOut", "zoomReset",
];

/** Whether the page is drawn light now: the tokens read `data-theme`, which main.tsx keeps in step with the system. */
function lightScheme(): boolean {
  return document.documentElement.dataset.theme !== "dark";
}

/** The terminal's colours, from the design tokens: black and neutral greys, the semantic hues for ANSI colours. The
 * tokens are always set (app.css); a missing one leaves xterm's own default rather than a second palette here. */
export function theme(finding = false): ITheme {
  const css = getComputedStyle(document.documentElement);
  const token = (name: string) => css.getPropertyValue(name).trim() || undefined;
  const background = token("--vx-surface-content");
  const foreground = token("--vx-text-primary");
  const secondary = token("--vx-text-secondary");
  const tertiary = token("--vx-text-tertiary");
  const danger = token("--vx-danger");
  const success = token("--vx-success");
  const warning = token("--vx-warning");
  const accent = token("--vx-accent-text");
  const agent = token("--vx-agent");
  return {
    background, foreground, cursor: foreground, cursorAccent: background,
    selectionBackground: token("--vx-selection"), selectionForeground: foreground,
    // While find has the keys its match is the selection, marked as a found word is in a lane (find.css).
    selectionInactiveBackground: token(finding ? "--vx-find-current" : "--vx-selection"),
    // ANSI black is text as often as it is a fill: on the light theme the raised surface is white, so black text
    // would vanish. There it is the primary text colour; on dark it stays the raised grey terminals use.
    black: lightScheme() ? foreground : token("--vx-surface-raised"), brightBlack: tertiary,
    red: danger, brightRed: danger, green: success, brightGreen: success, yellow: warning, brightYellow: warning,
    blue: accent, brightBlue: accent, magenta: agent, brightMagenta: agent, cyan: secondary, brightCyan: foreground,
    white: secondary, brightWhite: foreground,
  };
}

export const font = () => codeFontFamily(comfortStore.get().settings.codeFont);

/** ⌘ combinations belong to the app and the menu (copy, paste, ⌘\, ⌘K, ⇧⌘↩), and the terminal's own (possibly customized)
 *  keys to the window, as in other editors; everything else is the running program's. */
export function appKeys(terminal: Terminal) {
  terminal.attachCustomKeyEventHandler((event) => {
    if (event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && event.key === "a") {
      if (event.type === "keydown") { event.preventDefault(); terminal.selectAll(); }
      return false;
    }
    return !event.metaKey && !TERMINAL_APP_KEYS.some((keyId) => matchesShortcut(event, keyId));
  });
}

/** Resolves once Geist Mono is loaded (or after a short wait), so xterm measures its cells with the font it draws
 * in: it measures once when opened and never again when a font arrives later, and cells measured from a fallback
 * font make the columns it reports differ from the columns it draws. */
export function fontLoaded(): Promise<void> {
  const fonts = typeof document !== "undefined" ? document.fonts : undefined;
  if (!fonts) return Promise.resolve();
  const loaded = fonts.load(`${currentTerminalFontSize()}px "Geist Mono Variable"`).then(() => fonts.ready).then(() => undefined, () => undefined);
  return Promise.race([loaded, new Promise<void>((resolve) => setTimeout(resolve, 1500))]);
}

/** A buffer row as find and links read it (terminal/find.ts): its text, and each letter's column where they differ. */
function rowOf(line: IBufferLine, cols: number): Row {
  const text = line.translateToString(false);
  if (text.length === cols) return { text, wrapped: line.isWrapped };
  const columns: number[] = [];
  for (let x = 0; x < line.length; x += 1) {
    const cell = line.getCell(x);
    if (!cell || cell.getWidth() === 0) continue;
    for (let n = Math.max(1, cell.getChars().length); n > 0; n -= 1) columns.push(x);
  }
  return { text, wrapped: line.isWrapped, columns };
}

function allRows(terminal: Terminal): Row[] {
  const buffer = terminal.buffer.active;
  return Array.from({ length: buffer.length }, (_, y) => rowOf(buffer.getLine(y)!, terminal.cols));
}

/** Rows one line may wrap over and still be read for links. */
const LINK_ROWS = 40;

/** The rows of the line row `y` is on, and which of the buffer's rows the first is. */
function lineRows(terminal: Terminal, y: number): { first: number; rows: Row[] } {
  const buffer = terminal.buffer.active;
  let first = y;
  while (first > 0 && y - first < LINK_ROWS && buffer.getLine(first)?.isWrapped) first -= 1;
  const rows: Row[] = [];
  for (let at = first; at < buffer.length && rows.length < LINK_ROWS * 2; at += 1) {
    const line = buffer.getLine(at);
    if (!line || (at > first && !line.isWrapped)) break;
    rows.push(rowOf(line, terminal.cols));
  }
  return { first, rows };
}

/** Which folder a terminal is in, for the few words that name it. */
export type Folder = "copy" | "project" | "machine" | "signIn";
const IN_FOLDER: Record<Folder, string> = { copy: "in this agent’s copy", project: "in your project folder", machine: "on that machine", signIn: "for this sign-in" };

/**
 * A lane's or a project's terminals: the shown tab, and the one beside it (under it, where the pane is narrow). `head`
 * draws a line over each when two are shown, where their tabs aren't in a row above.
 */
export function TerminalPanes({ owner, terminals, folder, finding, onFinding, onSelection, head, note }: {
  /** The lane, or the project terminal's page. */
  owner: string;
  terminals: LaneTerminals;
  folder: Folder;
  /** Find in the terminal's text is open. */
  finding: boolean;
  onFinding: (open: boolean) => void;
  onSelection: (tab: string, text: string) => void;
  head?: (tab: TerminalTab) => ReactNode;
  /** What the person just did, in a sentence. */
  note?: { tone: "status" | "alert"; text: string } | null;
}) {
  const active = terminals.tabs.find((tab) => tab.id === terminals.active) ?? null;
  const beside = terminals.tabs.find((tab) => tab.id === terminals.split) ?? null;
  const views = useRef(new Map<string, Terminal>());
  /** The terminal the person was in last: find searches it. */
  const last = useRef<string | null>(null);
  const register = useCallback((id: string, terminal: Terminal | null) => {
    if (terminal) views.current.set(id, terminal);
    else views.current.delete(id);
  }, []);
  const target = () => (last.current && [active?.id, beside?.id].includes(last.current) ? views.current.get(last.current) : undefined)
    ?? (active ? views.current.get(active.id) : undefined);

  if (!active) return null;
  const pane = (tab: TerminalTab, focused: boolean) => (
    <div key={tab.id} className="flex min-h-0 min-w-0 flex-1 flex-col" onFocus={() => { last.current = tab.id; }}>
      {beside && head?.(tab)}
      <TabView tab={tab} folder={folder} focused={focused} register={register} onSelection={(text) => onSelection(tab.id, text)} />
    </div>
  );
  return (
    <div {...{ [TERMINAL_OF]: owner }} className="@container relative flex min-h-0 flex-1 flex-col"
      onKeyDownCapture={(event: KeyboardEvent) => {
        // ⌘F in a terminal finds in it, not in the lane's conversation.
        if (!matchesShortcut(event, "findInTerminal")) return;
        event.preventDefault();
        event.stopPropagation();
        onFinding(true);
      }}>
      <Said owner={owner} terminals={terminals} note={note} />
      <div className="flex min-h-0 flex-1 flex-col border-t border-hairline @min-[560px]:flex-row">
        {pane(active, true)}
        {beside && <>
          <div aria-hidden className="h-px w-full shrink-0 bg-hairline @min-[560px]:h-auto @min-[560px]:w-px" />
          {pane(beside, false)}
        </>}
      </div>
      {finding && <FindInTerminal target={target} onClose={() => { onFinding(false); target()?.focus(); }} />}
    </div>
  );
}

/** What's said over the terminals: why one didn't open, what the person just did, and the question before closing a tab
 *  while a program runs in it. */
export function Said({ owner, terminals, note }: { owner: string; terminals: LaneTerminals; note?: { tone: "status" | "alert"; text: string } | null }) {
  const keep = useRef<HTMLButtonElement>(null);
  const { closing, message } = terminals;
  const asks = closing ? closing.ids.join() : null;
  useEffect(() => { if (asks) keep.current?.focus(); }, [asks]);
  const alert = message ?? (note?.tone === "alert" ? note.text : null);
  const answer = (close: boolean) => void terminalSessions.answerClose(owner, close);
  return <>
    {closing && (
      <div role="alertdialog" aria-label="A program is still running" className="flex shrink-0 flex-wrap items-center gap-2 border-t border-hairline bg-surface-chrome py-2 pr-4 pl-6 text-xs"
        onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); answer(false); } }}>
        <span className="min-w-0 flex-1 basis-48 text-fg">
          {programList(closing.programs)} {new Set(closing.programs).size > 1 ? "are" : "is"} still running. Closing ends {new Set(closing.programs).size > 1 ? "them" : "it"}.
        </span>
        <Button size="sm" variant="danger" onClick={() => answer(true)}>Close and end {new Set(closing.programs).size > 1 ? "them" : "it"}</Button>
        <Button ref={keep} size="sm" onClick={() => answer(false)}>Keep it open</Button>
      </div>
    )}
    {(alert || note) && (
      <p role={alert ? "alert" : "status"} className={`shrink-0 pt-0.5 pr-4 pb-1.5 pl-6 text-xs ${alert ? "text-danger" : "text-fg-secondary"}`}>{alert ?? note?.text}</p>
    )}
  </>;
}

/** One tab's terminal: its scrollback, its live output and input while it runs, and what to do once it ended. A tab
 * that came back from the last run starts a fresh shell when it's first shown, except on another machine: nothing there
 * is reached until the person asks (`Reconnect`). */
function TabView({ tab, folder, focused, register, onSelection }: {
  tab: TerminalTab; folder: Folder; focused: boolean; register: (id: string, terminal: Terminal | null) => void; onSelection: (text: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const view = useRef<Terminal | null>(null);
  const select = useRef(onSelection);
  select.current = onSelection;
  const id = tab.id;
  const live = tab.state === "open";
  const remote = folder === "machine";

  useEffect(() => {
    const node = box.current;
    if (!node) return;
    let disposed = false;
    let teardown = () => {};
    void fontLoaded().then(() => {
      if (!disposed) teardown = mount(node);
    });
    return () => {
      disposed = true;
      teardown();
    };

    function mount(node: HTMLDivElement) {
      // An address opens only from the person's click on it, and Rust opens it only if this terminal printed it. The
      // whole address shows while the pointer is on it: a hyperlink's words may say something else.
      const link = {
        open: (event: MouseEvent, url: string) => { 
          if (event.button !== 0) return;
          // A machine's own address opens its port here (machine_ports.rs), so the list over the terminal may have grown.
          void terminalSessions.openLink(id, url).then(() => { if (remote) void machineStore.refreshPorts(tab.lane); });
        },
        hover: (url: string) => { node.title = `Open ${url}`; },
        leave: () => { node.removeAttribute("title"); },
      };
      const terminal = new Terminal({
        documentOverride: node.ownerDocument,
        fontFamily: font(), fontSize: currentTerminalFontSize(), lineHeight: LINE_HEIGHT, theme: theme(), cursorBlink: false,
        scrollback: 5000, allowTransparency: false, macOptionIsMeta: false, drawBoldTextInBrightColors: false,
        disableStdin: terminalSessions.tab(id)?.state !== "open",
        // Decorations, which hold the pictures a program prints (pictureView.ts), are behind this.
        allowProposedApi: true,
        linkHandler: { activate: link.open, hover: (_event, url) => link.hover(url), leave: link.leave },
      });
      view.current = terminal;
      register(id, terminal);
      const fit = new FitAddon();
      terminal.loadAddon(fit);
      appKeys(terminal);
      terminal.open(node);
      const unmirror = mirrorStyles(node);
      // WebKit offers Copy (⌘C, Edit > Copy) only where something selected would be copied, and xterm's selection isn't the
      // page's: saying so here enables it, and xterm's own `copy` handler gives the text.
      const offerCopy = (event: Event) => { if (terminal.hasSelection()) event.preventDefault(); };
      node.addEventListener("beforecopy", offerCopy);
      // The program is told exactly the size xterm draws: every change of xterm's columns or rows, and once at the
      // start (it opened with an estimate), never a size xterm hasn't measured.
      let told = "";
      const tell = () => {
        const size = `${terminal.cols}x${terminal.rows}`;
        if (size === told) return;
        told = size;
        terminalSessions.resize(id, terminal.cols, terminal.rows);
      };
      const resized = terminal.onResize(tell);
      const resize = () => {
        try {
          if (!fit.proposeDimensions()) return; // Not laid out or measured yet.
          fit.fit();
          tell();
        } catch {
          // Not laid out yet.
        }
      };
      resize();
      const drawn = pictureWriter(terminal, node, terminalSessions.pictures);
      const replay = terminalSessions.tab(id)?.scrollback;
      // What it printed before is drawn again, and xterm answers the questions a program asked in it (its version, where
      // the cursor is). Those answers aren't the person's keys: they would land on the shell's prompt as typed words.
      let replaying = !!replay;
      if (replay) drawn.write(replay, () => { replaying = false; });
      if (["ended", "waiting"].includes(terminalSessions.tab(id)?.state ?? "")) drawn.write("\x1b[?25l");
      const stopOutput = terminalSessions.onOutput(id, (data) => drawn.write(data));
      const input = terminal.onData((data) => { if (!replaying) terminalSessions.write(id, data); });
      const selected = terminal.onSelectionChange(() => select.current(terminal.getSelection()));
      const links = terminal.registerLinkProvider({
        provideLinks(y, found) {
          const { first, rows } = lineRows(terminal, y - 1);
          found(addressesAt(rows, y - 1 - first, terminal.cols).map((address) => {
            const from = address.column;
            const to = from + address.length - 1;
            return {
              text: address.url,
              range: {
                start: { x: from + 1, y: first + address.row + 1 },
                end: { x: (to % terminal.cols) + 1, y: first + address.row + Math.floor(to / terminal.cols) + 1 },
              },
              activate: link.open, hover: () => link.hover(address.url), leave: link.leave,
            };
          }));
        },
      });
      const observer = new (windowOf(node).ResizeObserver)(resize);
      observer.observe(node);
      // An open terminal follows theme, Increase Contrast, zoom and code font size changes live.
      const recolour = () => queueMicrotask(() => {
        terminal.options.theme = theme();
        const nextSize = currentTerminalFontSize();
        const nextFont = font();
        if (terminal.options.fontSize !== nextSize || terminal.options.fontFamily !== nextFont) {
          terminal.options.fontSize = nextSize;
          terminal.options.fontFamily = nextFont;
          resize();
        }
      });
      const stopComfort = comfortStore.subscribe(recolour);
      // A tab kept from the last run gets a fresh shell in its folder the first time it's shown.
      if (!remote && terminalSessions.tab(id)?.state === "waiting") void terminalSessions.resume(id, terminal.cols, terminal.rows);
      if (focused) terminal.focus();
      return () => {
        stopComfort();
        node.removeEventListener("beforecopy", offerCopy);
        observer.disconnect();
        resized.dispose();
        input.dispose();
        selected.dispose();
        links.dispose();
        stopOutput();
        drawn.dispose();
        register(id, null);
        terminal.dispose();
        unmirror();
        view.current = null;
      };
    }
    // Mounted once per tab id: a fresh shell comes back under a new id, and remounts with its scrollback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  useEffect(() => {
    const terminal = view.current;
    if (!terminal) return;
    terminal.options.disableStdin = !live;
    // Once its program ended there's nothing to type into: no cursor (drawn here only, nothing reaches a program).
    if (!live) terminal.write("\x1b[?25l");
  }, [live]);

  const restart = () => {
    const terminal = view.current;
    void terminalSessions.resume(id, terminal?.cols ?? 80, terminal?.rows ?? 24);
  };
  return (
    <>
      <div ref={box} className="vix-terminal min-h-0 flex-1" />
      {/* A sign-in's end is said where it was opened (AiAccounts.tsx): no shell starts in its folder. */}
      {folder !== "signIn" && (tab.state !== "open" || tab.message) && (
        <div className="flex min-h-9 shrink-0 items-center gap-2 border-t border-hairline py-1 pr-4 pl-6 text-xs">
          <span role={tab.state === "ended" ? "status" : undefined} className="min-w-0 flex-1 truncate text-fg-secondary" title={tab.message ?? undefined}>
            {remote && tab.state === "waiting" && !tab.message ? "Not connected since Vix Code quit."
              : tab.state === "starting" || (tab.state === "waiting" && !tab.message) ? `Starting a fresh shell ${IN_FOLDER[folder]}…` : tab.message}
          </span>
          {/* A fresh shell that couldn't start (its disk isn't connected, say): why, and another try. */}
          {!remote && tab.state === "waiting" && tab.message && <Button size="sm" onClick={restart}><SquareTerminal size={12} aria-hidden />Try again</Button>}
          {(tab.state === "ended" || (remote && tab.state === "waiting")) && <>
            <Button size="sm" onClick={restart} title={remote ? "Opens a new shell there" : undefined}>
              {remote ? <><RefreshCw size={12} aria-hidden />Reconnect</> : <><SquareTerminal size={12} aria-hidden />New shell here</>}
            </Button>
            <Button size="sm" variant="plain" onClick={() => void terminalSessions.close(id)}>Close</Button>
          </>}
        </div>
      )}
    </>
  );
}

/** Find in the terminal: the newest match first, as what a person looks for is usually near the end. A match is the
 *  terminal's own selection, so it can be copied or added to a message as it stands. */
function FindInTerminal({ target, onClose }: { target: () => Terminal | undefined; onClose: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [options, setOptions] = useState<FindOptions>({ matchCase: false, pattern: false });
  /** Where it is in the matches, or why there are none to count. */
  const [at, setAt] = useState<{ shown: number; of: number; problem?: string } | null>(null);
  /** The search under way: a pattern's comes back later, and only the newest counts. */
  const asked = useRef(0);
  useEffect(() => {
    input.current?.focus();
    const terminal = target();
    if (!terminal) return;
    terminal.options.theme = theme(true);
    return () => { terminal.options.theme = theme(); };
    // The terminal find opened over; it stays open over the same one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const go = async (query: string, by: number, how = options) => {
    const mine = (asked.current += 1);
    const terminal = target();
    if (!terminal) return;
    if (!query) { terminal.clearSelection(); setAt(null); return; }
    if (how.pattern && !patternOf(query, how.matchCase)) { terminal.clearSelection(); setAt({ shown: 0, of: 0, problem: "Not a pattern" }); return; }
    const matches = how.pattern ? await searchPattern(allRows(terminal), query, terminal.cols, how) : findInRows(allRows(terminal), query, terminal.cols, how);
    if (mine !== asked.current) return;
    if (!matches) { terminal.clearSelection(); setAt({ shown: 0, of: 0, problem: "Took too long" }); return; }
    const shown = !matches.length ? 0
      : by === 0 || !at ? matches.length - 1 : (Math.min(at.shown, matches.length - 1) + by + matches.length) % matches.length;
    const match = matches[shown];
    setAt({ shown, of: matches.length });
    if (!match) { terminal.clearSelection(); return; }
    terminal.select(match.column, match.row, match.length);
    terminal.scrollToLine(Math.max(0, match.row - Math.floor(terminal.rows / 2)));
  };
  return (
    <search aria-label="Find in this terminal"
      className="absolute top-2 right-4 z-10 flex max-w-[calc(100%-2rem)] items-center gap-0.5 rounded-panel border border-edge bg-surface-raised py-1 pr-1 pl-2.5 shadow-raised"
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); } }}>
      <Search size={14} aria-hidden className="shrink-0 text-fg-tertiary" />
      <input ref={input} role="searchbox" value={text} aria-label="Find in this terminal" placeholder="Find" spellCheck={false} autoComplete="off"
        className="h-6 w-40 min-w-0 bg-transparent px-2 text-[13px] text-fg outline-none placeholder:text-fg-tertiary"
        onChange={(event) => { setText(event.target.value); void go(event.target.value, 0); }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || (event.key !== "Enter" && event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
          event.preventDefault();
          void go(text, event.key === "ArrowDown" || (event.key === "Enter" && event.shiftKey) ? 1 : -1);
        }} />
      <span role="status" aria-live="polite" className="min-w-14 pr-1.5 text-right font-mono text-[11px] text-fg-tertiary tabular-nums">
        {!text ? "" : at?.of ? `${at.shown + 1} of ${at.of}` : at?.problem ?? "None"}
      </span>
      {([["matchCase", "Match case", CaseSensitive], ["pattern", "Regular expression", Regex]] as const).map(([key, label, Icon]) => (
        <Tooltip key={key}><button type="button" aria-pressed={options[key]} aria-label={label}
          className={`${ICON_TRIGGER_SM} aria-pressed:bg-selection aria-pressed:text-fg`}
          onClick={() => { const next = { ...options, [key]: !options[key] }; setOptions(next); void go(text, 0, next); input.current?.focus(); }}>
          <Icon size={14} aria-hidden />
        </button></Tooltip>
      ))}
      <Tooltip shortcut="↩"><button type="button" className={ICON_TRIGGER_SM} aria-label="Match above" disabled={!at?.of} onClick={() => void go(text, -1)}><ChevronUp size={14} aria-hidden /></button></Tooltip>
      <Tooltip shortcut="⇧↩"><button type="button" className={ICON_TRIGGER_SM} aria-label="Match below" disabled={!at?.of} onClick={() => void go(text, 1)}><ChevronDown size={14} aria-hidden /></button></Tooltip>
      <Tooltip content="Close" shortcut="Esc"><button type="button" className={ICON_TRIGGER_SM} aria-label="Close find" onClick={onClose}><X size={13} aria-hidden /></button></Tooltip>
    </search>
  );
}
