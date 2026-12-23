// A person's terminal inside a cloud run's machine, in the agent's copy of the project (model/cloudTerminal.ts,
// src-tauri/src/cloud_terminal.rs). One person has the keyboard and it says who; the others watch at that person's size,
// and taking it over is a button everyone sees the result of. What it prints comes from another machine: it is drawn as a
// terminal's text and nothing in it opens. Loaded lazily, with xterm.js.

import "./terminal.css";

import { Button, windowOf } from "@vixentio/ui";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { Cloud, Eye, Keyboard, SquareTerminal, X } from "lucide-react";
import { useEffect, useRef, useSyncExternalStore } from "react";

import { comfortStore } from "../comfortStore.ts";
import { closedWords, keyboardWords } from "../model/cloudTerminal.ts";
import type { CloudState } from "../model/cloudWatch.ts";
import { mirrorStyles } from "../terminal/cspStyles.ts";
import { openingGeometry } from "../terminal/geometry.ts";
import { currentTerminalFontSize, LINE_HEIGHT, TERMINAL_OF } from "../terminal/screen.ts";
import { EmptyState } from "./EmptyState.tsx";
import { appKeys, font, fontLoaded, theme } from "./TerminalViews.tsx";
import { cloudTerminals } from "./useCloudTerminal.ts";

export default function CloudTerminalPane({ lane, cloud }: { lane: string; cloud: CloudState }) {
  const { run, ended } = cloud;
  const entry = useSyncExternalStore(cloudTerminals.subscribe, () => cloudTerminals.get(run));
  const area = useRef<HTMLElement>(null);
  /** The terminal drawn: the open one, or the last one, whose text stays to be read. */
  const drawn = useRef<string | null>(null);
  if (entry.id) drawn.current = entry.id;
  if (entry.phase === "closed") drawn.current = null;
  const opening = entry.phase === "opening";
  const open = () => {
    const box = area.current;
    const { cols, rows } = openingGeometry({ width: box?.clientWidth ?? 0, height: box?.clientHeight ?? 0 }, currentTerminalFontSize(), LINE_HEIGHT);
    void cloudTerminals.open(run, cols, rows);
  };
  const canOpen = !ended && entry.offered && entry.state !== "publishing";
  if (!drawn.current) {
    return (
      <section ref={area} aria-label="Terminal" className="flex h-full min-h-0 flex-col items-center overflow-y-auto">
        <EmptyState size="column" icon={SquareTerminal} title="A terminal on this run’s machine" className="px-6 pt-12 pb-6"
          action={<Button size="sm" disabled={opening || !canOpen} onClick={open}>{opening ? "Opening…" : "Open terminal"}</Button>}>
          It opens in the agent’s copy of the project, with the agent’s own limits. A file you change there isn’t added to the
          agent’s change by itself. Teammates who can steer this run can watch, and the team’s activity says who opened it
          and when, never what’s typed.
        </EmptyState>
        {!opening && closedWords(entry) && <p role="status" className="max-w-[44ch] px-6 pb-6 text-center text-xs text-fg-secondary">{closedWords(entry)}</p>}
      </section>
    );
  }
  const live = entry.phase === "open";
  const Icon = !live ? Cloud : entry.yours ? Keyboard : Eye;
  return (
    <section ref={area} aria-label="Terminal" {...{ [TERMINAL_OF]: lane }} className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-2 border-b border-hairline py-1 pr-2 pl-6 text-xs">
        <Icon size={14} aria-hidden className="shrink-0 text-fg-tertiary" />
        <span role="status" className="min-w-0 flex-1 basis-32 text-fg-secondary">
          {live ? keyboardWords(entry) : opening ? "Opening…" : entry.words}
        </span>
        <span className="flex shrink-0 items-center gap-1">
          {live && !entry.yours && entry.people.length > 0 && (
            <Button size="sm" disabled={entry.taking} onClick={() => void cloudTerminals.take(run)}
              title={entry.keyboard ? `${entry.keyboard} will be watching, and sees that you took it` : undefined}>
              {entry.taking ? "Taking it…" : "Take the keyboard"}
            </Button>
          )}
          {!live && canOpen && <Button size="sm" disabled={opening} onClick={open}>Open again</Button>}
          <Button size="sm" variant="plain" onClick={() => void cloudTerminals.close(run)}><X size={12} aria-hidden />Close</Button>
        </span>
      </div>
      {live && entry.words && <p role="alert" className="shrink-0 border-b border-hairline py-1 pr-4 pl-6 text-xs text-warning">{entry.words}</p>}
      <CloudView key={drawn.current} run={run} />
    </section>
  );
}

function CloudView({ run }: { run: string }) {
  const box = useRef<HTMLDivElement>(null);
  const follow = useRef<() => void>(() => undefined);
  const { yours, size, phase } = useSyncExternalStore(cloudTerminals.subscribe, () => cloudTerminals.get(run));

  useEffect(() => {
    const node = box.current;
    if (!node) return;
    let disposed = false;
    let teardown = () => {};
    void fontLoaded().then(() => { if (!disposed) teardown = mount(node); });
    return () => { disposed = true; teardown(); };

    function mount(node: HTMLDivElement) {
      const terminal = new Terminal({
        documentOverride: node.ownerDocument,
        fontFamily: font(), fontSize: currentTerminalFontSize(), lineHeight: LINE_HEIGHT, theme: theme(), cursorBlink: false,
        scrollback: 5000, allowTransparency: false, macOptionIsMeta: false, drawBoldTextInBrightColors: false, disableStdin: true,
        // A hyperlink from another machine is its words here: without this, xterm would offer to open it.
        linkHandler: { activate: () => undefined },
      });
      const fit = new FitAddon();
      terminal.loadAddon(fit);
      appKeys(terminal);
      terminal.open(node);
      const unmirror = mirrorStyles(node);
      const offerCopy = (event: Event) => { if (terminal.hasSelection()) event.preventDefault(); };
      node.addEventListener("beforecopy", offerCopy);
      let held = false;
      // Whoever has the keyboard sizes the terminal to their pane; everyone else draws it at that size and scrolls.
      follow.current = () => {
        const now = cloudTerminals.get(run);
        const mine = now.phase === "open" && now.yours;
        terminal.options.disableStdin = !mine;
        try {
          if (mine) {
            if (fit.proposeDimensions()) fit.fit();
            if (terminal.cols !== now.size?.cols || terminal.rows !== now.size?.rows) cloudTerminals.resize(run, terminal.cols, terminal.rows);
          } else if (now.phase === "open" && now.size) terminal.resize(now.size.cols, now.size.rows);
        } catch {
          // Not laid out yet.
        }
        if (now.phase === "ended") terminal.write("\x1b[?25l");
        if (mine && !held) terminal.focus();
        held = mine;
      };
      follow.current();
      // What it printed before this view, or before the person joined (that comes ahead of the news of who is there), is
      // drawn again, and xterm answers questions in it: those answers aren't the person's keys.
      let old = 0;
      const draw = (data: string, again: boolean) => {
        if (again) old += 1;
        terminal.write(data, () => { if (again) old -= 1; });
      };
      const before = cloudTerminals.printed(run);
      if (before) draw(before, true);
      const stopOutput = cloudTerminals.onOutput(run, (data) => draw(data, cloudTerminals.get(run).people.length === 0));
      const input = terminal.onData((data) => { if (!old) cloudTerminals.write(run, data); });
      const observer = new (windowOf(node).ResizeObserver)(() => follow.current());
      observer.observe(node);
      const stopComfort = comfortStore.subscribe(() => queueMicrotask(() => {
        terminal.options.theme = theme();
        terminal.options.fontSize = currentTerminalFontSize();
        terminal.options.fontFamily = font();
        follow.current();
      }));
      return () => {
        follow.current = () => undefined;
        stopComfort();
        observer.disconnect();
        node.removeEventListener("beforecopy", offerCopy);
        input.dispose();
        stopOutput();
        terminal.dispose();
        unmirror();
      };
    }
  }, [run]);

  // The keyboard changed hands, its holder's window changed size, or it ended.
  useEffect(() => { follow.current(); }, [yours, size?.cols, size?.rows, phase]);
  return <div ref={box} className={`vix-terminal min-h-0 flex-1 ${yours ? "" : "overflow-auto"}`} />;
}
