// A lane's Terminal (design § 6.2, "take the wheel"): the person's own shells in this agent's copy of the project, as
// tabs, one of them beside another in a split (gap 8.2); tabs that run an agent's own program or the person's command
// (2.4); the terminal filling the work area (8.4); selected output quoted into the composer (8.5); and tabs that come
// back after a quit (8.3). A terminal in the person's own project folder is a tab of the window's strip instead
// (TerminalPage.tsx); a line under the tabs says which folder this one is in. Loaded lazily, so xterm.js stays out of
// the first paint.

import { Button, FIELD, ICON_TRIGGER_SM, Menu, MenuItem, StatusDot, closeMenu } from "@vixentio/ui";
import { Columns2, GitBranch, Maximize2, MessageSquarePlus, Minimize2, Plus, Search, SquareChevronRight, SquareTerminal, X } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent } from "react";

import type { AgentInfo } from "../model/agents.ts";
import type { AgentProfiles } from "../model/laneOptions.ts";
import { copyTabTitle, shortCopyName } from "../model/terminalTabs.ts";
import { THIS_HOST } from "../model/words.ts";
import { openingGeometry } from "../terminal/geometry.ts";
import { laneView } from "../terminal/laneView.ts";
import { terminalSessions } from "../terminal/live.ts";
import { signInPresets, signOutPresets, splitCommand, terminalPresets } from "../terminal/presets.ts";
import { currentTerminalFontSize, LINE_HEIGHT } from "../terminal/screen.ts";
import type { Launch, TerminalTab } from "../terminal/sessions.ts";
import { ProductMark } from "./AgentMarks.tsx";
import { shortcutText } from "./shortcuts.ts";
import { Said, TerminalPanes } from "./TerminalViews.tsx";

/** Adds selected output to a message the person is writing; a sentence when it couldn't. */
export type QuoteInto = (title: string, selection: string) => { error: string } | { done: string };

/** The line under the tabs, 26 px: which folder. */
const PLACE_HEIGHT = 26;

export default function TerminalPane({ lane, name, agentWorking, agents = null, profiles = null, conversation = false, big = false, quote }: {
  /** The person's sign-ins per agent: one not signed in yet can be signed in from a new tab (`agentProfilesV1`). */
  profiles?: readonly AgentProfiles[] | null;
  lane: string;
  /** The lane's name: what its copy is called here. */
  name?: string;
  agentWorking: boolean;
  /** The engine's agents: those installed with a terminal program are offered as new tabs. */
  agents?: readonly AgentInfo[] | null;
  /** The lane's Claude Code conversation can be opened here, in Claude Code's own interface (`ownTerminalV1`). */
  conversation?: boolean;
  /** The terminal fills the work area. */
  big?: boolean;
  quote?: QuoteInto;
}) {
  useSyncExternalStore(terminalSessions.subscribe, terminalSessions.version);
  useSyncExternalStore(laneView.subscribe, laneView.version);
  const terminals = terminalSessions.lane(lane);
  const area = useRef<HTMLElement>(null);
  const [selection, setSelection] = useState<{ id: string; text: string } | null>(null);
  const [said, setSaid] = useState<{ tone: "status" | "alert"; text: string } | null>(null);
  const [command, setCommand] = useState<{ text: string; error: string | null } | null>(null);
  const [finding, setFinding] = useState(false);
  const copy = shortCopyName(name);

  /** The size a new shell opens with, before xterm measures its own: the pane, or half of it beside another. */
  const geometry = (half = false) => {
    const width = area.current?.clientWidth ?? 0;
    return openingGeometry({ width: half ? width / 2 : width, height: (area.current?.clientHeight ?? 0) - PLACE_HEIGHT }, currentTerminalFontSize(), LINE_HEIGHT);
  };
  const create = (launch: Launch, show: "active" | "split" = "active") => {
    const { cols, rows } = geometry(show === "split");
    setSaid(null);
    void terminalSessions.create(lane, cols, rows, launch, show);
  };
  const wheel = () => {
    const { cols, rows } = geometry();
    void terminalSessions.wheel(lane, cols, rows);
  };

  // The lane's tabs from the core, those kept from the last run included; then Terminal (the header, the palette, the
  // menu, Big terminal) opens a shell if the lane has none. Nothing asks: it opens only in the lane's own copy, which the
  // agent already edits.
  useEffect(() => { void terminalSessions.load(lane); }, [lane]);
  useEffect(() => {
    if (laneView.consumeWheel(lane)) wheel();
  });

  const active = terminals.tabs.find((tab) => tab.id === terminals.active) ?? null;
  const beside = terminals.tabs.find((tab) => tab.id === terminals.split) ?? null;
  const presets = terminalPresets(agents);
  const signIns = [...signInPresets(profiles, agents), ...signOutPresets(profiles, agents)];
  const shownSelection = selection && (selection.id === active?.id || selection.id === beside?.id) ? selection : null;
  const select = (id: string, text: string) => {
    setSelection(text ? { id, text } : null);
    if (text) setSaid(null);
  };

  const toggleSplit = () => {
    if (beside) return terminalSessions.split(lane, null);
    const other = terminals.tabs.find((tab) => tab.id !== terminals.active);
    if (other) terminalSessions.split(lane, other.id);
    else create({ kind: "shell" }, "split");
  };
  const addToMessage = () => {
    if (!shownSelection || !quote) return;
    const tab = terminalSessions.tab(shownSelection.id);
    const result = quote(tab ? copyTabTitle(tab.title, copy) : "Terminal", shownSelection.text);
    setSaid("error" in result ? { tone: "alert", text: result.error } : { tone: "status", text: result.done });
  };
  const runCommand = (event: FormEvent) => {
    event.preventDefault();
    if (!command) return;
    const words = splitCommand(command.text);
    if ("error" in words) return setCommand({ ...command, error: words.error });
    setCommand(null);
    create({ kind: "command", argv: words.argv });
  };

  return (
    <section ref={area} aria-label="Terminal" className="flex h-full min-h-0 flex-col">
      {/* One line over the work area's black: the tabs, a new one, then the split, Add to message and Big terminal.
          The terminals below have no frame of their own; their cursor shows where the keys go. */}
      <div className="relative flex h-8 shrink-0 items-center gap-1 pr-2 pl-4 text-xs text-fg-secondary">
        <div role="tablist" aria-label="Terminal tabs" className="flex min-w-0 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]">
          {terminals.tabs.map((tab) => (
            <TabChip key={tab.id} tab={tab} label={copyTabTitle(tab.title, copy)} selected={tab.id === terminals.active} beside={tab.id === terminals.split}
              onSelect={() => terminalSessions.activate(lane, tab.id)} />
          ))}
        </div>
        <Menu label="New terminal tab" triggerClassName={`${ICON_TRIGGER_SM} shrink-0`} trigger={<Plus size={14} aria-hidden />}
          // The list drops from the line's left edge, not the +: in a narrow pane at the window's right, a list
          // opening from the + was cut off on one side or the other.
          place="below-left" width="w-60" className="shrink-0 static!">
          {presets.map((preset) => (
            <MenuItem key={preset.id} disabled={terminals.opening}
              onClick={(event) => { closeMenu(event.currentTarget); create(preset.launch); }}>
              {preset.agent ? <ProductMark kind={preset.agent} size={14} /> : <SquareTerminal size={14} aria-hidden />}
              {preset.agent ? `${preset.label}` : "New shell"}
            </MenuItem>
          ))}
          {conversation && (
            <MenuItem disabled={terminals.opening || agentWorking}
              onClick={(event) => { closeMenu(event.currentTarget); create({ kind: "conversation" }); }}>
              <ProductMark kind="claudeCode" size={14} />
              <span className="min-w-0">
                Continue this chat here
                <span className="block text-xs leading-4 whitespace-normal text-fg-tertiary">
                  {agentWorking ? "Once the agent’s turn ends." : "A copy, in Claude Code itself. It asks you there: Vix Code’s rules and limits don’t apply."}
                </span>
              </span>
            </MenuItem>
          )}
          {signIns.map((preset) => (
            <MenuItem key={preset.id} disabled={terminals.opening}
              onClick={(event) => { closeMenu(event.currentTarget); create(preset.launch); }}>
              {preset.agent && <ProductMark kind={preset.agent} size={14} />}
              <span className="min-w-0 truncate">{preset.label}</span>
            </MenuItem>
          ))}
          <MenuItem disabled={terminals.opening}
            onClick={(event) => { closeMenu(event.currentTarget); setCommand({ text: "", error: null }); }}>
            <SquareChevronRight size={14} aria-hidden />Custom command…
          </MenuItem>
        </Menu>
        {terminals.opening && <StatusDot tone="running" word="Opening" className="shrink-0 whitespace-nowrap" />}
        <span className="ml-auto" />
        {quote && shownSelection && (
          <Button size="sm" variant="plain" className="shrink-0" onClick={addToMessage}
            title="Quote the selected output into your message to the agent">
            <MessageSquarePlus size={13} aria-hidden /><span className="@max-[600px]:sr-only">Add to message</span>
          </Button>
        )}
        {terminals.tabs.length > 0 && <>
          <button type="button" className={`${ICON_TRIGGER_SM} shrink-0`} aria-label="Find in the terminal" title={`Find in the terminal (${shortcutText("findInTerminal")})`}
            onClick={() => setFinding(true)}>
            <Search size={13} aria-hidden />
          </button>
          <button type="button" className={`${ICON_TRIGGER_SM} shrink-0 aria-pressed:bg-selection aria-pressed:text-fg`} aria-pressed={!!beside}
            aria-label={beside ? "Show one terminal" : "Split the terminal"} title={beside ? "Show one terminal" : "Split the terminal"}
            onClick={toggleSplit} disabled={!beside && terminals.opening}>
            <Columns2 size={14} aria-hidden />
          </button>
        </>}
        <button type="button" className={`${ICON_TRIGGER_SM} shrink-0 aria-pressed:bg-selection aria-pressed:text-fg`} aria-pressed={big}
          aria-label={big ? "Leave big terminal" : "Big terminal"} title={`${big ? "Leave big terminal" : "Big terminal"} (${shortcutText("bigTerminal")})`}
          onClick={() => laneView.toggleBig(lane)}>
          {big ? <Minimize2 size={13} aria-hidden /> : <Maximize2 size={13} aria-hidden />}
        </button>
      </div>
      {/* Which folder, always in view: the agent's copy, in the agent's colour. The person's own folder is another place
          and looks like one (TerminalPage.tsx). */}
      <p className="flex h-[26px] shrink-0 items-center gap-1.5 pr-3 pl-6 text-xs text-fg-tertiary"
        title="These commands run in this agent’s own copy of the project, never in your project folder.">
        <GitBranch size={12} aria-hidden className="shrink-0 text-agent" />
        <span className="shrink-0 font-medium text-agent">Agent’s copy</span>
        {name && <span className="min-w-0 truncate text-fg-secondary">{name}</span>}
        {agentWorking && <span role="status" className="ml-auto shrink-0 pl-2 @max-[340px]:hidden">Agent working here too</span>}
      </p>
      {command && (
        <form className="flex shrink-0 items-start gap-2 border-t border-hairline px-4 py-2" onSubmit={runCommand}>
          <div className="min-w-0 flex-1">
            <input autoFocus aria-label="Command to run" spellCheck={false} autoComplete="off" maxLength={4096}
              className={`${FIELD} w-full font-mono text-xs`} placeholder="npm run dev" value={command.text}
              onChange={(event) => setCommand({ text: event.target.value, error: null })}
              onKeyDown={(event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); setCommand(null); } }} />
            <p className={`mt-1 text-xs ${command.error ? "text-danger" : "text-fg-tertiary"}`} role={command.error ? "alert" : undefined}>
              {command.error ?? "Runs in its own tab in this lane’s copy, as you. Words aren’t expanded and nothing is piped."}
            </p>
          </div>
          <Button size="sm" variant="primary" type="submit" disabled={!command.text.trim()}>Run</Button>
          <Button size="sm" variant="plain" type="button" onClick={() => setCommand(null)}>Cancel</Button>
        </form>
      )}
      {active ? (
        <TerminalPanes owner={lane} terminals={terminals} folder="copy" finding={finding} onFinding={setFinding} onSelection={select} note={said} />
      ) : <>
        <Said owner={lane} terminals={terminals} note={said} />
        <div className="border-t border-hairline px-6 py-4 text-[13px]">
          <p className="max-w-[56ch] text-fg-secondary">
            Open your own shell in this lane’s copy of the project. Commands you type run as you on {THIS_HOST.inSentence}.
            Vix Code never types here for you.
          </p>
          <Button className="mt-3.5" disabled={terminals.opening} onClick={wheel}>
            <SquareTerminal size={14} />Open terminal
          </Button>
        </div>
      </>}
    </section>
  );
}

/** A tab: its mark, its name (double-click to rename), its state when it isn't running, and Close. */
function TabChip({ tab, label, selected, beside, onSelect }: { tab: TerminalTab; label: string; selected: boolean; beside: boolean; onSelect: () => void }) {
  const [naming, setNaming] = useState<string | null>(null);
  const agent = tab.agent;
  const finish = (keep: boolean) => {
    // Left as it was shown, a shell nobody named keeps following its lane's name.
    if (keep && naming !== null && naming !== label) void terminalSessions.rename(tab.id, naming);
    setNaming(null);
  };
  return (
    <div className={`group flex h-6 max-w-[min(12rem,100%)] shrink-0 items-center gap-1 rounded-control pr-0.5 pl-1.5 ${selected ? "bg-selection text-fg" : beside ? "text-fg" : "hover:bg-hover"}`}>
      {naming !== null ? (
        <input autoFocus aria-label="Tab name" className={`${FIELD} h-5 w-32 px-1 text-xs`} value={naming} maxLength={40}
          onChange={(event) => setNaming(event.target.value)} onBlur={() => finish(true)}
          onKeyDown={(event) => {
            if (event.key === "Enter") { event.preventDefault(); finish(true); }
            if (event.key === "Escape") { event.preventDefault(); finish(false); }
          }} />
      ) : (
        <button type="button" role="tab" aria-selected={selected} className="flex min-w-0 items-center gap-1.5"
          title={`${label}. Double-click to rename.`} onClick={onSelect} onDoubleClick={() => setNaming(label)}>
          {agent ? <ProductMark kind={agent} size={12} /> : <SquareTerminal size={12} aria-hidden className="shrink-0 text-fg-tertiary" />}
          <span className="truncate">{label}</span>
          {tab.state !== "open" && (
            <StatusDot tone={tab.state === "ended" ? "waiting" : "running"} word={tab.state === "ended" ? "Ended" : "Starting"}
              wordClassName="sr-only" className="shrink-0" />
          )}
        </button>
      )}
      <button type="button" aria-label={`Close ${label}`}
        className={`flex size-4 shrink-0 items-center justify-center rounded-control text-fg-tertiary hover:bg-hover hover:text-fg ${selected ? "" : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"}`} title="Close the tab"
        onClick={() => void terminalSessions.askClose([tab.id])}>
        <X size={11} aria-hidden />
      </button>
    </div>
  );
}
