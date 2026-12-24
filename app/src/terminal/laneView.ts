// Which output a lane shows below its divider (Diff, Activity, Raw or Terminal), shared by the pane, ⌘\, the palette
// and the native menu. Pure and module-level: no React, so commands and tests use it directly.

export type OutputTab = "Diff" | "Activity" | "Raw" | "Terminal" | "Browser" | "Files" | "Git";

/** What a lane shows first: its diff on this computer, its activity in the cloud. */
export const defaultTab = (cloud: boolean): OutputTab => (cloud ? "Activity" : "Diff");

interface LaneView {
  tab?: OutputTab;
  /** The tab ⌘\ returns to. */
  before?: OutputTab;
  /** Set by Terminal; the terminal pane opens once and clears it. */
  wheel?: boolean;
  /** The raw transcript's scroll offset, or null while it follows the end. */
  rawScroll?: number | null;
  /** The changed file open in Changes (its diff), or null for the list. */
  file?: string | null;
  /** A file asked for in Files, to open in its editor. */
  edit?: { path: string; project: boolean } | null;
  /** Another of its views was asked for, so its conversation steps aside in the panel; false once it's asked for again. */
  away?: boolean;
  /** What was there before Terminal was asked for, for the same key to go back to: the tab, whether its conversation
   *  showed instead, and whether the right panel was closed. */
  back?: { tab: OutputTab; away: boolean; hidden: boolean };
}

const views = new Map<string, LaneView>();
/** The lane whose terminal fills the work area (big terminal), or null. */
let big: string | null = null;
const listeners = new Set<() => void>();
/** Told when someone asks to see one of a lane's views (a tab, ⌘\, the palette, Terminal). */
const askers = new Set<(lane: string) => void>();
let version = 0;

function change(lane: string, update: Partial<LaneView>) {
  views.set(lane, { ...views.get(lane), ...update });
  version += 1;
  for (const listener of listeners) listener();
}

/** A view asked for: drawn if it changed, and the askers told either way (the panel shows even for the tab it had). */
function asked(lane: string, update: Partial<LaneView>, changed = true) {
  change(lane, { ...(changed ? update : {}), away: true });
  for (const asker of askers) asker(lane);
}

export const laneView = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  version: () => version,
  /** The right panel listens here, so asking for a view while it is closed opens it. */
  onAsk(asker: (lane: string) => void) {
    askers.add(asker);
    return () => { askers.delete(asker); };
  },
  tab: (lane: string, fallback: OutputTab): OutputTab => views.get(lane)?.tab ?? fallback,
  /** Whether a panel that can show the agent's conversation shows it (until one of the other views is asked for). */
  talking: (lane: string): boolean => !views.get(lane)?.away,
  talk(lane: string) {
    change(lane, { away: false });
  },
  setTab(lane: string, tab: OutputTab) {
    asked(lane, { tab }, views.get(lane)?.tab !== tab);
  },
  /** ⌘\: Raw, or back to the tab shown before it. */
  toggleRaw(lane: string, fallback: OutputTab) {
    const current = laneView.tab(lane, fallback);
    if (current === "Raw") asked(lane, { tab: views.get(lane)?.before ?? fallback });
    else asked(lane, { tab: "Raw", before: current });
  },
  /** Terminal: show it and ask it to open. `from` is what to go back to, when the terminal wasn't on screen. */
  takeTheWheel(lane: string, from?: { fallback: OutputTab; hidden: boolean }) {
    const back = from && { tab: laneView.tab(lane, from.fallback), away: !laneView.talking(lane), hidden: from.hidden };
    asked(lane, { tab: "Terminal", wheel: true, ...(back ? { back } : {}) });
  },
  /** Terminal again: back to what was there before it. True when that is a panel put away. */
  leaveTerminal(lane: string, fallback: OutputTab): boolean {
    if (big === lane) big = null;
    const back = views.get(lane)?.back;
    change(lane, { tab: back?.tab ?? fallback, away: back?.away ?? !laneView.talking(lane), back: undefined });
    return back?.hidden ?? false;
  },
  /** True once after Terminal was asked for. */
  consumeWheel(lane: string): boolean {
    if (!views.get(lane)?.wheel) return false;
    views.set(lane, { ...views.get(lane), wheel: false });
    return true;
  },
  /** The lane whose terminal fills the work area, or null. */
  bigLane: (): string | null => big,
  /** Big terminal: the lane's terminal fills the work area (and opens, as Terminal does); again to leave. */
  toggleBig(lane: string) {
    if (big === lane) {
      big = null;
      change(lane, {});
      return;
    }
    big = lane;
    asked(lane, { tab: "Terminal", wheel: true });
  },
  leaveBig() {
    if (big === null) return;
    const lane = big;
    big = null;
    change(lane, {});
  },
  /** Open a file in Files, ready to type in: the lane's copy of it, or the project folder's own. */
  editFile(lane: string, path: string, project = false) { asked(lane, { tab: "Files", edit: { path, project } }); },
  edit: (lane: string) => views.get(lane)?.edit,
  clearEdit(lane: string) { if (views.get(lane)?.edit) change(lane, { edit: null }); },
  file: (lane: string): string | null => views.get(lane)?.file ?? null,
  /** Open a changed file's diff in Changes, or go back to the list (null). */
  openFile(lane: string, path: string | null) {
    if ((views.get(lane)?.file ?? null) !== path) change(lane, { file: path });
  },
  rawScroll: (lane: string): number | null => views.get(lane)?.rawScroll ?? null,
  /** Not a visible change: kept without notifying. */
  setRawScroll(lane: string, offset: number | null) {
    views.set(lane, { ...views.get(lane), rawScroll: offset });
  },
  reset() {
    views.clear();
    big = null;
    version += 1;
    for (const listener of listeners) listener();
  },
};
