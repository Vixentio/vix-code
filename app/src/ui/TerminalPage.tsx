// A project's terminal: a full tab of the window's strip, beside the requests, with no request and no agent (the owner,
// 2026-12-21: "creatable like a browser page"). The person's own shell in their own project folder, or two beside each
// other. The line over it names the folder with its path, and opens another terminal in a different project. Or a
// terminal on another machine, over SSH: the line names the machine, and its ports open from there. What it
// prints goes to an agent only when the person selects some of it and adds it to a message. Loaded lazily with xterm.js.

import { Tooltip } from "@vixentio/ui/affect/tooltip-clean";
import { Button, ICON_TRIGGER_SM, Menu, MenuItem, PICKER_SM, StatusDot } from "@vixentio/ui";
import { ChevronDown, Columns2, Folder, FolderPlus, MessageSquarePlus, Search, Server, SquareTerminal, X } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { shownFolder } from "../model/terminalTabs.ts";
import { newProjectTerminal } from "../terminal/actions.ts";
import { openingGeometry } from "../terminal/geometry.ts";
import { machineStore, terminalSessions } from "../terminal/live.ts";
import { machineAddress, movedWords } from "../terminal/machines.ts";
import { currentTerminalFontSize, LINE_HEIGHT } from "../terminal/screen.ts";
import { EmptyState } from "./EmptyState.tsx";
import { MachineNotice, OpenPort } from "./MachineBar.tsx";
import { projectOfTerminal } from "./palette/items.ts";
import { shortcutText } from "./shortcuts.ts";
import type { QuoteInto } from "./TerminalPane.tsx";
import { TerminalPanes, Said } from "./TerminalViews.tsx";
import { useStore } from "./useStore.ts";

export default function TerminalPage({ id, quote }: {
  id: string;
  /** Adds a selection to the message in the tab beside this one, and that message's name. */
  quote: { into: string; add: QuoteInto };
}) {
  const [state, store] = useStore();
  useSyncExternalStore(terminalSessions.subscribe, terminalSessions.version);
  useSyncExternalStore(machineStore.subscribe, machineStore.version);
  const area = useRef<HTMLElement>(null);
  const [selection, setSelection] = useState<{ id: string; text: string } | null>(null);
  const [said, setSaid] = useState<{ tone: "status" | "alert"; text: string } | null>(null);
  const [finding, setFinding] = useState(false);
  const page = state.terminalPages.find((item) => item.id === id);
  useEffect(() => { if (page) void terminalSessions.load(page.id); }, [page?.id]);

  if (!page) return <NoProject />;
  const project = state.projects.find((item) => item.id === page.project);
  const saved = machineStore.machine(page.machine)?.address;
  // The address its terminal started with, also after the machine was changed.
  const machine = page.machine ? page.address ?? saved ?? { host: "another machine" } : null;
  const ports = !!state.browser.support?.available;
  const say = (text: string | null) => setSaid(text ? { tone: "alert", text } : null);
  const terminals = terminalSessions.lane(page.id);
  const active = terminals.tabs.find((tab) => tab.id === terminals.active) ?? null;
  const beside = terminals.tabs.find((tab) => tab.id === terminals.split) ?? null;
  const shownSelection = selection && (selection.id === active?.id || selection.id === beside?.id) ? selection : null;
  const split = () => {
    if (beside) return void terminalSessions.askClose([beside.id]);
    const width = (area.current?.clientWidth ?? 0) / 2;
    const { cols, rows } = openingGeometry({ width, height: area.current?.clientHeight ?? 0 }, currentTerminalFontSize(), LINE_HEIGHT);
    setSaid(null);
    void terminalSessions.create(page.id, cols, rows, { kind: "shell" }, "split");
  };
  const addToMessage = () => {
    if (!shownSelection) return;
    const result = quote.add(terminalSessions.tab(shownSelection.id)?.title ?? page.title, shownSelection.text);
    setSaid("error" in result ? { tone: "alert", text: result.error } : { tone: "status", text: result.done });
  };
  const name = project?.name ?? "Project";
  const others = state.projects;

  return (
    <section ref={area} aria-label={machine ? `Terminal on ${machine.host}` : `Terminal in ${name}`} className="@container flex h-full min-h-0 flex-col">
      {/* The person's own folder: its icon, "Your project folder", its name and where it is. An agent's copy says so in the
          agent's colour (TerminalPane.tsx), so the two are never taken for each other. */}
      <div className="relative flex h-9 shrink-0 items-center gap-1.5 pr-2 pl-6 text-xs">
        {machine ? <>
          <Server size={13} aria-hidden className="shrink-0 text-fg-secondary" />
          <span className="shrink-0 font-medium text-fg">Another machine</span>
          <span className="min-w-0 truncate px-1.5 text-fg">{machineAddress(machine)}</span>
          {machine.folder && <span className="min-w-0 truncate font-mono text-[11px] text-fg-tertiary" title={machine.folder}>{machine.folder}</span>}
        </> : <>
          <Folder size={13} aria-hidden className="shrink-0 text-fg-secondary" />
          <span className="shrink-0 font-medium text-fg">Your project folder</span>
        </>}
        {!machine && (others.length > 1 ? (
          <Menu label={`${name}. Open a terminal in another project`} className="min-w-0 shrink-0" triggerClassName={`${PICKER_SM} text-fg`} width="w-72"
            trigger={<><span className="max-w-48 truncate">{name}</span><ChevronDown size={11} aria-hidden className="text-fg-tertiary" /></>}>
            <p role="presentation" className="px-2 pt-1 pb-1.5 text-xs text-fg-tertiary">New terminal in</p>
            {others.map((item) => (
              <MenuItem key={item.id} title={item.root} onClick={() => void newProjectTerminal(store, item.id)}>
                <SquareTerminal size={14} aria-hidden /><span className="shrink-0">{item.name}</span>
                <span className="min-w-0 truncate font-mono text-[11px] text-fg-tertiary">{shownFolder(item.root)}</span>
              </MenuItem>
            ))}
          </Menu>
        ) : <span className="max-w-48 shrink-0 truncate px-1.5 text-fg">{name}</span>)}
        {project && <span className="min-w-0 truncate font-mono text-[11px] text-fg-tertiary" title={project.root}>{shownFolder(project.root)}</span>}
        {terminals.opening && <StatusDot tone="running" word="Opening" className="shrink-0 whitespace-nowrap" />}
        <span className="ml-auto" />
        {shownSelection && (
          <Button size="sm" variant="plain" className="shrink-0" onClick={addToMessage} title={`Quote the selected output into ${quote.into}`}>
            <MessageSquarePlus size={13} aria-hidden /><span className="@max-[600px]:sr-only">Add to message</span>
          </Button>
        )}
        {machine && ports && <OpenPort page={page.id} host={machine.host} say={say} />}
        <Tooltip shortcut={shortcutText("findInTerminal")}><button type="button" className={`${ICON_TRIGGER_SM} shrink-0`} aria-label="Find in the terminal"
          onClick={() => setFinding(true)}>
          <Search size={13} aria-hidden />
        </button></Tooltip>
        <Tooltip><button type="button" className={`${ICON_TRIGGER_SM} shrink-0 aria-pressed:bg-selection aria-pressed:text-fg`} aria-pressed={!!beside}
          aria-label={beside ? "Close the second terminal" : "Split the terminal"}
          onClick={split} disabled={!beside && terminals.opening}>
          <Columns2 size={14} aria-hidden />
        </button></Tooltip>
      </div>
      {machine && <MachineNotice page={page.id} tabs={terminals.tabs.map((tab) => tab.id).join()} moved={movedWords(page.address, saved)} say={say} />}
      {active ? (
        <TerminalPanes owner={page.id} terminals={terminals} folder={machine ? "machine" : "project"} finding={finding} onFinding={setFinding} note={said}
          onSelection={(tab, text) => { setSelection(text ? { id: tab, text } : null); if (text) setSaid(null); }}
          head={(tab) => (
            <div className="flex h-6 shrink-0 items-center gap-1.5 pr-2 pl-6 text-xs text-fg-secondary">
              <span className="min-w-0 truncate">{tab.title}</span>
              <button type="button" aria-label={`Close ${tab.title}`} title="Close this terminal" onClick={() => void terminalSessions.askClose([tab.id])}
                className="ml-auto flex size-4 shrink-0 items-center justify-center rounded-control text-fg-tertiary hover:bg-hover hover:text-fg">
                <X size={11} aria-hidden />
              </button>
            </div>
          )} />
      ) : <Said owner={page.id} terminals={terminals} note={said} />}
    </section>
  );
}

/** A terminal asked for with no project on this computer: what it needs, and the way to it. */
function NoProject() {
  const [state, store] = useStore();
  const project = projectOfTerminal(state);
  return (
    <section aria-label="Terminal" className="flex h-full min-h-0 items-center justify-center overflow-auto px-8 py-10">
      {project ? (
        <EmptyState as="h1" icon={SquareTerminal} title="No terminal is open here"
          action={<Button variant="primary" className="h-8!" onClick={() => void newProjectTerminal(store, project)}><SquareTerminal aria-hidden size={14} />New terminal</Button>}>
          A terminal opens in your project folder. Commands you type run as you, and no agent can use it.
        </EmptyState>
      ) : (
        <EmptyState as="h1" icon={SquareTerminal} title="A terminal opens in a project folder"
          action={<Button variant="primary" className="h-8!" onClick={() => store.newProject.open({ then: (project) => void newProjectTerminal(store, project.id) })}><FolderPlus aria-hidden size={14} />New project…</Button>}>
          There is no project in Vix Code yet. Make or open one, and your own shell opens in its folder. No agent can use it.
        </EmptyState>
      )}
    </section>
  );
}
