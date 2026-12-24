// What the strip's +, the shortcuts, the palette, the menu and the sidebar do with terminals, in one place: the sessions
// open and close them (sessions.ts), the store shows them, and the page says which one has the keys (screen.ts).

import { frontWindow, windowOf } from "@vixentio/ui/window";

import { defaultTab, laneView } from "./laneView.ts";
import { machineStore, savedCommands, terminalSessions } from "./live.ts";
import { commandProblem, type SavedCommand } from "./savedCommands.ts";
import { terminalScreen } from "./screen.ts";
import { NO_TERMINAL } from "../model/terminalTabs.ts";
import { THIS_HOST } from "../model/words.ts";
import type { Store } from "../store.ts";
import { rightPanel } from "../ui/rightPanel.ts";

/** What had the keys before the lane's terminal was shown, to give them back. */
let before: Element | null = null;

function giveBack() {
  const back = before;
  before = null;
  const win = windowOf(back);
  win.requestAnimationFrame(() => { if (back instanceof win.HTMLElement && back.isConnected) back.focus(); });
}

/** A lane's terminal: shown (and opened) when it isn't on screen; away again when it is. `move`: a terminal on screen
 *  without the keys gets them first, as the shortcut does, so the shortcut never hides what the person was going to. */
export function toggleLaneTerminal(lane: string, move = true) {
  const now = terminalScreen.state(lane);
  if (now === "shown" && move) return terminalScreen.focus(lane);
  if (now === null) {
    before = frontWindow().document.activeElement;
    return laneView.takeTheWheel(lane, { fallback: defaultTab(false), hidden: !rightPanel.isOpen([{ threadId: lane }]) });
  }
  if (laneView.leaveTerminal(lane, defaultTab(false))) rightPanel.close([{ threadId: lane }]);
  giveBack();
}

/** One new terminal at a time: a second press while the first opens is the same wish. */
let opening = false;

/** A new terminal in a project's own folder, as a tab of the strip. `typed`: a command put at its prompt for the person
 *  to read and run with Return, or not (an agent's update line), or run at once (`run`: one they saved and chose); never
 *  one with a line break or anything unseen. */
export async function newProjectTerminal(store: Store, project: string | null, typed?: string, run = false) {
  if (!project) return store.show({ kind: "terminal", id: NO_TERMINAL });
  if (opening) return;
  opening = true;
  try {
    const { cols, rows } = terminalScreen.opening();
    const opened = await terminalSessions.newPage(project, cols, rows);
    if ("error" in opened) return store.tell(opened.error);
    store.setTerminalPages(terminalSessions.pages());
    store.show({ kind: "terminal", id: opened.page });
    if (typed && !commandProblem("typed", typed)) void terminalSessions.typeAtPrompt(terminalSessions.lane(opened.page).tabs[0]!.id, typed, run);
    return opened.page;
  } finally {
    opening = false;
  }
}

/** Runs a command the person saved, in a new terminal of the project's folder with the command's name on its tab. */
export async function runSavedCommand(store: Store, project: string | null, one: SavedCommand) {
  if (!project || !store.get().projects.some((each) => each.id === project)) return store.tell("That command’s project isn’t open in Vix Code.");
  const page = await newProjectTerminal(store, project, one.command, true);
  if (page) await terminalSessions.renamePage(page, one.name);
}

/** Whether this computer can open terminals on others: the core runs ssh on macOS and Linux. */
export const CAN_REACH_MACHINES = THIS_HOST.name !== "This PC";

/** A new terminal on another machine, its shell or an agent there, as a tab of the strip; the sentence when it didn't open. */
export async function newMachineTerminal(store: Store, machine: string, agent: string | null): Promise<string | null> {
  if (opening) return null;
  opening = true;
  try {
    const { cols, rows } = terminalScreen.opening();
    const opened = await terminalSessions.newMachinePage(machine, agent, cols, rows);
    if ("error" in opened) return opened.error;
    store.setTerminalPages(terminalSessions.pages());
    store.show({ kind: "terminal", id: opened.page });
    return null;
  } finally {
    opening = false;
  }
}

/** "Continue here" on a session from outside Vix Code: a copy of it goes on in its own agent, as a tab of the strip.
 *  Why it can't when it didn't open, for the page to offer what works. */
export async function continueSession(store: Store, agent: string, session: string): Promise<{ reason: string; error: string } | null> {
  if (opening) return null;
  opening = true;
  try {
    const { cols, rows } = terminalScreen.opening();
    const opened = await terminalSessions.newSessionPage(agent, session, cols, rows);
    if ("error" in opened) return opened;
    store.setTerminalPages(terminalSessions.pages());
    store.show({ kind: "terminal", id: opened.page });
    return null;
  } finally {
    opening = false;
  }
}

/** Closes a terminal tab. While something runs in it the question shows over it, so it comes to the front. */
export async function closeProjectTerminal(store: Store, page: string) {
  await terminalSessions.closePage(page);
  if (terminalSessions.lane(page).closing) store.show({ kind: "terminal", id: page });
}

export const terminalActions = (store: Store) => ({
  toggleLane: (lane: string) => toggleLaneTerminal(lane),
  open: (project: string | null) => void newProjectTerminal(store, project),
  machines: CAN_REACH_MACHINES ? () => machineStore.show(true) : undefined,
  commands: {
    list: () => savedCommands.list(),
    show: () => savedCommands.show(true),
    run: (id: string, project: string | null) => {
      const one = savedCommands.list().find((each) => each.id === id);
      if (one) void runSavedCommand(store, one.project ?? project, one);
    },
  },
  close: (page: string) => void closeProjectTerminal(store, page),
});
