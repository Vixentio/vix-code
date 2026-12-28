// The person's terminals as the webview sees them: per lane (or per project terminal, which is a "lane" of its own here),
// its tabs (each a state, the Rust core's id and a bounded
// scrollback), which one is shown, and the one shown beside it in a split. Pure: the IPC is a port, so it's tested
// without Tauri. The core decides everything that matters (which folder, whether one may open, what a tab runs,
// whether a write is accepted, what comes back after a quit); this only keeps what to draw.

import type { TerminalPage } from "../model/terminalTabs.ts";
import { createPictureFilter, createPictures } from "./pictures.ts";

export type Launch = { kind: "shell" } | { kind: "agent"; agent: string } | { kind: "command"; argv: string[] }
  /** An agent's own sign-in in one of the engine's profile folders (`agentProfilesV1`). */
  | { kind: "signIn"; agent: string; profile: string }
  /** The agent's own sign-out there, where it keeps the sign-in outside the folder (Claude Code). */
  | { kind: "signOut"; agent: string; profile: string }
  /** A copy of the lane's Claude Code conversation in Claude Code's own interface: the core asks the engine which. */
  | { kind: "conversation" };

/** A tab as the core lists it (`terminal_tabs`): running, ended, or waiting for a fresh shell (it came back from the
 *  last run). */
export interface CoreTab {
  id: string;
  title: string;
  state: "open" | "ended" | "waiting";
  scrollback: string;
}

export interface TerminalPort {
  tabs(lane: string): Promise<CoreTab[]>;
  /** Terminal: the lane's first running terminal, or a new shell. */
  open(lane: string, cols: number, rows: number): Promise<{ id: string; title: string }>;
  /** A new tab running `launch`; with `resume`, a fresh shell for that tab, under a new id. */
  create(lane: string, cols: number, rows: number, launch: Launch, resume: string | null): Promise<{ id: string; title: string }>;
  rename(id: string, title: string): Promise<string>;
  write(id: string, data: string): Promise<void>;
  resize(id: string, cols: number, rows: number): Promise<void>;
  ack(id: string, count: number): Promise<void>;
  close(id: string): Promise<void>;
  /** What closing the tab would end besides its shell, by name; null when nothing. */
  running(id: string): Promise<string | null>;
  /** The project terminals, those kept from the last run included, in the strip's order. */
  pages(): Promise<TerminalPage[]>;
  /** A new terminal in a registered project's own folder: its page, and its first tab. */
  openPage(project: string, cols: number, rows: number): Promise<{ page: string; id: string; title: string }>;
  /** A new terminal on a machine reached over SSH, its shell or an agent there: its page, and its first tab. */
  openMachine(machine: string, agent: string | null, cols: number, rows: number): Promise<{ page: string; id: string; title: string }>;
  /** A copy of a session from outside Vix Code goes on in its own agent: a page of its project, as openPage's. */
  continueSession(agent: string, session: string, cols: number, rows: number): Promise<{ page: string; id: string; title: string; project: string }>;
  /** An agent's own sign-in in one the person added, with no lane or project (Settings › AI accounts). */
  signIn(agent: string, profile: string, cols: number, rows: number): Promise<{ page: string; id: string; title: string }>;
  /** Opens a web address the tab printed, in the browser. */
  openLink(id: string, url: string): Promise<void>;
  onOutput(handler: (event: { id: string; data: string }) => void): Promise<() => void>;
  onExit(handler: (event: { id: string; code: number | null }) => void): Promise<() => void>;
}

/** "starting": a fresh shell was asked for and the core hasn't answered yet. */
export type TabState = "open" | "ended" | "waiting" | "starting";

export interface TerminalTab {
  id: string;
  lane: string;
  title: string;
  state: TabState;
  /** What it was started as here; a tab that came back from the last run is a shell again. */
  kind: Launch["kind"];
  /** The agent it runs, for its mark; null for a shell or a command. */
  agent: string | null;
  /** A sentence for the person about this tab: how it ended, or why it couldn't start again. */
  message: string | null;
  scrollback: string;
}

export interface LaneTerminals {
  lane: string;
  tabs: TerminalTab[];
  /** The tab shown (on the left, when split). */
  active: string | null;
  /** The tab shown beside it, or null. */
  split: string | null;
  /** A new tab was asked for and the core hasn't answered yet. */
  opening: boolean;
  /** A sentence about the lane's terminals: why a new one didn't open, or why none can. */
  message: string | null;
  /** Whether the core's list of tabs (those kept from the last run included) has been read. */
  loaded: boolean;
  /** Tabs the person asked to close while something runs in them, and what runs: closing waits for their answer. */
  closing: { ids: readonly string[]; programs: readonly string[] } | null;
}

/** Characters kept per tab, oldest dropped first (at a line break, so escapes are rarely cut). */
export const SCROLLBACK = 512 * 1024;
/** Output that arrives before an open answers, per id. */
const EARLY = 64 * 1024;
/** A tab's name, in characters (the core keeps the same bound). */
export const TITLE_LIMIT = 40;
/** One write to the core, in characters: under its 64 KB whatever the letters. A longer paste goes in pieces. */
export const PASTE_PIECE = 16 * 1024;
/** How often, and how many times, the rest of a long paste is offered to a program that is still reading. */
const PASTE_RETRY_MS = 40;
const PASTE_RETRIES = 250;
/** The line over a tab's fresh shell when it came back from the last run (terminal.rs adds the same to its copy). */
export const RESTARTED = "\r\n\x1b[2m\u2500\u2500 Restarted after Vix Code quit \u2500\u2500\x1b[0m\r\n";

/** The same line for a tab on another machine, over the shell Reconnect opened there. */
export const RECONNECTED = "\r\n\x1b[2m\u2500\u2500 Connecting again \u2500\u2500\x1b[0m\r\n";

export function trimScrollback(text: string, limit = SCROLLBACK): string {
  if (text.length <= limit) return text;
  const cut = text.length - limit;
  const lineBreak = text.indexOf("\n", cut);
  return text.slice(lineBreak >= 0 && lineBreak - cut < 4096 ? lineBreak + 1 : cut);
}

/** A tab's name as it's kept: one line, no control characters, bounded; empty when nothing is left. */
export function cleanTitle(title: string): string {
  return [...title.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").replace(/\s+/g, " ").trim()].slice(0, TITLE_LIMIT).join("").trim();
}

function failureOf(error: unknown, fallback = "The terminal couldn't start."): { reason: string; message: string } {
  if (error && typeof error === "object" && typeof (error as { reason?: unknown }).reason === "string") {
    const { reason, message } = error as { reason: string; message?: unknown };
    return { reason, message: typeof message === "string" ? message : fallback };
  }
  return { reason: "internal", message: fallback };
}

const emptyLane = (lane: string): LaneTerminals => ({ lane, tabs: [], active: null, split: null, opening: false, message: null, loaded: false, closing: null });

/** Text in pieces the core takes one at a time, never through a pair of surrogates. */
export function pasteParts(data: string, size = PASTE_PIECE): string[] {
  const parts: string[] = [];
  for (let at = 0; at < data.length;) {
    let end = Math.min(data.length, at + size);
    if (end < data.length && /[\ud800-\udbff]/.test(data[end - 1]!)) end -= 1;
    parts.push(data.slice(at, end));
    at = end;
  }
  return parts;
}

/** "npm", "npm and vim", "npm, vim and node". */
export function programList(programs: readonly string[]): string {
  const names = [...new Set(programs)].map((name) => `“${name}”`);
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** How a tab says it ended. */
export function endedMessage(tab: Pick<TerminalTab, "kind" | "title">): string {
  return tab.kind === "shell" ? "The shell ended." : `${tab.title} ended.`;
}

/** How a tab on another machine says it ended. ssh ends with 255 when the connection itself failed, before or after it
 *  was made, and otherwise with what the program there ended with (127: there is no such program). */
export function remoteEndedMessage(tab: Pick<TerminalTab, "kind" | "title">, code: number | null): string {
  if (code === 255) return "The connection was lost or couldn’t be made. ssh says why above.";
  if (code === null) return "The connection ended.";
  if (code === 127 && tab.kind === "agent") return "That agent wasn’t found on the machine. Install it there, then open it again.";
  return endedMessage(tab);
}

export function createTerminalSessions(port: TerminalPort) {
  const lanes = new Map<string, LaneTerminals>();
  const laneOf = new Map<string, string>();
  const early = new Map<string, string>();
  const loading = new Map<string, Promise<void>>();
  const listeners = new Set<() => void>();
  const writers = new Map<string, Set<(data: string) => void>>();
  /** Pictures programs printed, and per terminal the filter that takes them out of its output. */
  const pictures = createPictures();
  const filters = new Map<string, (data: string) => string>();
  /** Terminals the person has typed in. */
  const typed = new Set<string>();
  const queues = new Map<string, Promise<unknown>>();
  /** Per tab: a size on its way to the core, and the one to send after it. */
  const sizes = new Map<string, { next: { cols: number; rows: number } | null }>();
  let pages: readonly TerminalPage[] = [];
  let pagesLoaded: Promise<void> | null = null;
  let version = 0;
  let started: Promise<void> | null = null;

  const lane = (id: string) => lanes.get(id) ?? emptyLane(id);
  const tab = (id: string): TerminalTab | undefined => {
    const owner = laneOf.get(id);
    return owner ? lane(owner).tabs.find((item) => item.id === id) : undefined;
  };
  /** Whether a page's terminals are on another machine. */
  const remote = (owner: string) => !!pages.find((item) => item.id === owner)?.machine;
  /** A project terminal is named by its first tab, and gone with its last. */
  function syncPage(owner: string) {
    const page = pages.find((item) => item.id === owner);
    if (!page) return;
    const { tabs, loaded } = lane(owner);
    if (!tabs.length) {
      if (loaded) pages = pages.filter((item) => item.id !== owner);
    } else if (tabs[0]!.title !== page.title) {
      pages = pages.map((item) => (item.id === owner ? { ...item, title: tabs[0]!.title } : item));
    }
  }
  function notify() {
    version += 1;
    for (const listener of listeners) listener();
  }
  function setLane(id: string, change: Partial<LaneTerminals>, quiet = false) {
    lanes.set(id, { ...lane(id), ...change });
    if (change.tabs) syncPage(id);
    if (!quiet) notify();
  }
  function setTab(id: string, change: Partial<TerminalTab>, quiet = false) {
    const owner = laneOf.get(id);
    if (!owner) return;
    setLane(owner, { tabs: lane(owner).tabs.map((item) => (item.id === id ? { ...item, ...change } : item)) }, quiet);
  }
  function addTab(item: TerminalTab, show: "active" | "split" | "none") {
    laneOf.set(item.id, item.lane);
    const current = lane(item.lane);
    const tabs = [...current.tabs.filter((other) => other.id !== item.id), item];
    const active = show === "active" || !current.active ? item.id : current.active;
    setLane(item.lane, { tabs, active, split: show === "split" && active !== item.id ? item.id : current.split === active ? null : current.split });
    flushEarly(item.id);
  }
  function drop(gone: (page: TerminalPage) => boolean) {
    for (const page of pages.filter(gone)) for (const item of lane(page.id).tabs) forget(item.id);
    pages = pages.filter((page) => !gone(page));
    notify();
  }
  /** Takes a tab out of the window (the one beside it or a neighbour is shown); false when there was none. */
  function forget(id: string): boolean {
    const owner = laneOf.get(id);
    if (!owner) return false;
    const current = lane(owner);
    const index = current.tabs.findIndex((item) => item.id === id);
    const tabs = current.tabs.filter((item) => item.id !== id);
    laneOf.delete(id);
    writers.delete(id);
    queues.delete(id);
    typed.delete(id);
    sizes.delete(id);
    filters.delete(id);
    const neighbour = tabs[Math.min(index, tabs.length - 1)]?.id ?? null;
    const active = current.active === id ? (current.split ?? neighbour) : current.active;
    const split = current.split === id || current.split === active ? null : current.split;
    const closing = current.closing && !current.closing.ids.includes(id) ? current.closing : null;
    setLane(owner, { tabs, active, split, closing });
    return true;
  }
  function flushEarly(id: string) {
    const waiting = early.get(id);
    early.delete(id);
    if (waiting) append(id, waiting);
  }

  function output({ id, data }: { id: string; data: string }) {
    // Every event is acknowledged once it's kept, so the core sends the next.
    void port.ack(id, 1).catch(() => undefined);
    let filter = filters.get(id);
    if (!filter) filters.set(id, filter = createPictureFilter(pictures));
    data = filter(data);
    if (!data) return;
    if (!laneOf.has(id)) {
      early.set(id, ((early.get(id) ?? "") + data).slice(-EARLY));
      return;
    }
    append(id, data);
  }

  function append(id: string, data: string) {
    const item = tab(id);
    if (!item) return;
    // Output isn't a change of the list: a mounted view writes it straight to xterm.
    setTab(id, { scrollback: trimScrollback(item.scrollback + data) }, true);
    for (const write of writers.get(id) ?? []) write(data);
  }

  function exit({ id, code }: { id: string; code: number | null }) {
    early.delete(id);
    const item = tab(id);
    if (!item || item.state !== "open") return;
    setTab(id, { state: "ended", message: remote(item.lane) ? remoteEndedMessage(item, code) : endedMessage(item) });
    // What the question was about ended on its own: nothing left to ask.
    const { closing } = lane(item.lane);
    if (closing?.ids.includes(id)) setLane(item.lane, { closing: null });
  }

  async function load(id: string): Promise<void> {
    if (lane(id).loaded) return;
    const pending = loading.get(id);
    if (pending) return pending;
    const run = (async () => {
      try {
        await sessions.start();
        const listed = await port.tabs(id);
        for (const core of listed) {
          if (laneOf.has(core.id)) continue;
          addTab({
            id: core.id, lane: id, title: cleanTitle(core.title) || "Shell", state: core.state, kind: "shell", agent: null,
            message: core.state === "ended" ? "It had ended before Vix Code quit." : null, scrollback: trimScrollback(core.scrollback),
          }, "none");
        }
        setLane(id, { loaded: true });
      } catch (error) {
        // A lane the core doesn't know yet is read again next time; a copy that has gone says so.
        const { reason, message } = failureOf(error);
        if (reason === "copyUnavailable") setLane(id, { message });
      } finally {
        loading.delete(id);
      }
    })();
    loading.set(id, run);
    return run;
  }

  /** The person's keys or paste, in pieces the core takes. A program that is still reading a long paste gets the rest as
   *  it catches up; one that reads nothing is refused, as a single key is. */
  async function send(id: string, data: string) {
    const parts = pasteParts(data);
    for (const [index, part] of parts.entries()) {
      for (let tries = 0; ; tries += 1) {
        try {
          await port.write(id, part);
          break;
        } catch (error) {
          if (index === 0 || tries >= PASTE_RETRIES || failureOf(error).reason !== "terminalBusy" || tab(id)?.state !== "open") throw error;
          await new Promise((resolve) => setTimeout(resolve, PASTE_RETRY_MS));
        }
      }
    }
  }

  /** The tab each lane's commands from its messages run in. */
  const ranIn = new Map<string, string>();

  const sessions = {
    /** Listens for the core's events; once. */
    start(): Promise<void> {
      started ??= Promise.all([port.onOutput(output), port.onExit(exit)]).then(() => undefined);
      return started;
    },
    lane,
    tab,
    version: () => version,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    pictures,
    /** Live output for a mounted view of one tab. */
    onOutput(id: string, write: (data: string) => void) {
      const set = writers.get(id) ?? new Set();
      set.add(write);
      writers.set(id, set);
      return () => { set.delete(write); };
    },
    load,
    /** Terminal: the lane's tabs if it has any, otherwise its shell. */
    async wheel(laneId: string, cols: number, rows: number) {
      await load(laneId);
      const current = lane(laneId);
      if (current.tabs.length || current.opening) return;
      setLane(laneId, { opening: true, message: null });
      try {
        const { id, title } = await port.open(laneId, cols, rows);
        if (!laneOf.has(id)) addTab({ id, lane: laneId, title, state: "open", kind: "shell", agent: null, message: null, scrollback: "" }, "active");
        else setLane(laneId, { active: id });
        setLane(laneId, { opening: false });
      } catch (error) {
        setLane(laneId, { opening: false, message: failureOf(error).message });
      }
    },
    /** A new tab running `launch`, shown as the lane's tab or beside it. */
    async create(laneId: string, cols: number, rows: number, launch: Launch, show: "active" | "split" = "active") {
      await load(laneId);
      if (lane(laneId).opening) return;
      setLane(laneId, { opening: true, message: null });
      try {
        const { id, title } = await port.create(laneId, cols, rows, launch, null);
        addTab({
          id, lane: laneId, title, state: "open", kind: launch.kind, agent: launch.kind === "agent" ? launch.agent : launch.kind === "conversation" ? "claudeCode" : null, message: null, scrollback: "",
        }, show);
        setLane(laneId, { opening: false });
        if (remote(laneId)) void sessions.refreshAddresses();
      } catch (error) {
        setLane(laneId, { opening: false, message: failureOf(error).message });
      }
    },
    /** A tab the core opened for a run action or setup (src-tauri/src/workspaces.rs), shown as the lane's tab. The core
     *  closes an exclusive run's earlier tab first (Setup run again keeps one Setup tab), so the lane's tabs follow its
     *  list: a tab it no longer has leaves the window too. A tab starting again under a new id is left alone, and nothing
     *  is dropped when the list can't be read. */
    async adopt(laneId: string, opened: { id: string; title: string }) {
      await load(laneId);
      try {
        const listed = new Set((await port.tabs(laneId)).map((core) => core.id));
        for (const item of lane(laneId).tabs) {
          if (item.id !== opened.id && item.state !== "starting" && !listed.has(item.id)) forget(item.id);
        }
      } catch {
        // Keep what's shown; the next read of the list settles it.
      }
      if (laneOf.has(opened.id)) { setLane(laneId, { active: opened.id }); return; }
      addTab({ id: opened.id, lane: laneId, title: opened.title, state: "open", kind: "command", agent: null, message: null, scrollback: "" }, "active");
    },
    /** A fresh shell for a tab that ended or came back from the last run. It keeps its place, name and scrollback
     *  under the core's new id. */
    async resume(id: string, cols: number, rows: number) {
      const item = tab(id);
      if (!item || (item.state !== "waiting" && item.state !== "ended")) return;
      const before = item.state;
      setTab(id, { state: "starting", message: null });
      try {
        const next = await port.create(item.lane, cols, rows, { kind: "shell" }, id);
        const current = lane(item.lane);
        if (!current.tabs.some((other) => other.id === id)) return;
        const scrollback = trimScrollback(item.scrollback + (remote(item.lane) ? RECONNECTED : before === "waiting" ? RESTARTED : "\r\n"));
        laneOf.delete(id);
        laneOf.set(next.id, item.lane);
        setLane(item.lane, {
          tabs: current.tabs.map((other) => (other.id === id
            ? { ...other, id: next.id, title: next.title, state: "open", kind: "shell", agent: null, message: null, scrollback } : other)),
          active: current.active === id ? next.id : current.active,
          split: current.split === id ? next.id : current.split,
        });
        flushEarly(next.id);
        if (remote(item.lane)) void sessions.refreshAddresses();
      } catch (error) {
        setTab(id, { state: before, message: failureOf(error).message });
      }
    },
    activate(laneId: string, id: string) {
      const current = lane(laneId);
      if (!current.tabs.some((item) => item.id === id) || current.active === id) return;
      // Choosing the tab shown beside it swaps the two.
      setLane(laneId, { active: id, split: current.split === id ? current.active : current.split });
    },
    /** Shows `id` beside the active tab, or ends the split (null). */
    split(laneId: string, id: string | null) {
      const current = lane(laneId);
      if (id !== null && (id === current.active || !current.tabs.some((item) => item.id === id))) return;
      if (current.split !== id) setLane(laneId, { split: id });
    },
    async rename(id: string, title: string) {
      const item = tab(id);
      const clean = cleanTitle(title);
      if (!item || !clean || clean === item.title) return;
      setTab(id, { title: clean });
      try {
        const named = await port.rename(id, clean);
        if (tab(id)) setTab(id, { title: named });
      } catch (error) {
        if (tab(id)) setTab(id, { title: item.title, message: failureOf(error, "That name wasn't kept.").message });
      }
    },
    /** Puts words at a new terminal's prompt: once the shell has said its first lines and gone quiet, so they don't land
     *  above them. Nothing when the person was already typing. `run`: with Return, for a command they chose to run. */
    async typeAtPrompt(id: string, words: string, run = false, quiet = 300, most = 4_000) {
      let seen = "";
      for (let waited = 0; waited < most; waited += quiet) {
        await new Promise((resolve) => setTimeout(resolve, quiet));
        const now = tab(id)?.scrollback ?? "";
        if (now && now === seen) break;
        seen = now;
      }
      if (!typed.has(id)) sessions.write(id, run ? `${words}\r` : words);
    },
    /** The person's keystrokes, in order. */
    write(id: string, data: string) {
      if (tab(id)?.state !== "open" || !data) return;
      // xterm answers a shell's questions about the terminal through here too: those start with an escape.
      if (!data.startsWith("\x1b")) typed.add(id);
      const next = (queues.get(id) ?? Promise.resolve()).then(() => send(id, data)).catch((error: unknown) => {
        if (tab(id)?.state !== "open") return;
        // A program that isn't reading its input refuses more (the core never waits on it); the tab stays open.
        const { reason, message } = failureOf(error);
        setTab(id, { message: reason === "terminalBusy" ? message : "The terminal stopped taking input." });
      });
      queues.set(id, next);
    },
    resize(id: string, cols: number, rows: number) {
      if (tab(id)?.state !== "open") return;
      // One at a time and always the latest: sizes sent side by side could reach the program out of order, and it would
      // keep drawing for one the pane no longer has.
      const waiting = sizes.get(id);
      if (waiting) {
        waiting.next = { cols, rows };
        return;
      }
      const state: { next: { cols: number; rows: number } | null } = { next: null };
      sizes.set(id, state);
      void (async () => {
        for (let size: { cols: number; rows: number } | null = { cols, rows }; size; ) {
          await port.resize(id, size.cols, size.rows).catch(() => undefined);
          size = state.next;
          state.next = null;
        }
        if (sizes.get(id) === state) sizes.delete(id);
      })();
    },
    /** A web address the person clicked in a tab: the browser opens it, or the tab says why not. */
    async openLink(id: string, url: string) {
      try {
        await port.openLink(id, url);
      } catch (error) {
        if (tab(id)) setTab(id, { message: failureOf(error, "That address couldn't be opened.").message });
      }
    },
    /** Runs a command from a message in the lane's own copy: in the tab the last one ran in while nothing runs there, so a
     *  `cd` or an export still counts, else in a new one. */
    async runCommand(laneId: string, cols: number, rows: number, command: string) {
      await load(laneId);
      const last = ranIn.get(laneId);
      let id = last && tab(last)?.state === "open" && !(await port.running(last).catch(() => "unknown")) ? last : null;
      const typed = command.split("\n").join("\r") + "\r";
      if (id) {
        sessions.activate(laneId, id);
        return sessions.write(id, typed);
      }
      const before = new Set(lane(laneId).tabs.map((item) => item.id));
      await sessions.create(laneId, cols, rows, { kind: "shell" });
      id = lane(laneId).tabs.find((item) => !before.has(item.id))?.id ?? null;
      if (!id) return;
      ranIn.set(laneId, id);
      await sessions.typeAtPrompt(id, typed);
    },
    /** Closes a tab: its program ends and its scrollback goes. */
    async close(id: string) {
      const owner = laneOf.get(id);
      if (!owner || !forget(id)) return;
      await port.close(id).catch(() => undefined);
      if (remote(owner)) await sessions.refreshAddresses();
    },
    /** The person closes tabs of one lane (or a whole project terminal). While something runs in one it asks first, over
     *  that tab; otherwise they close at once. */
    async askClose(ids: readonly string[]) {
      const here = ids.filter((id) => laneOf.has(id));
      if (!here.length) return;
      const programs = await Promise.all(here.map((id) => (tab(id)?.state === "open" ? port.running(id).catch(() => null) : null)));
      const busy = here.filter((id, index) => programs[index] && tab(id)?.state === "open");
      const owner = laneOf.get(here[0]!);
      if (!busy.length || !owner) {
        await Promise.all(here.map((id) => sessions.close(id)));
        return;
      }
      sessions.activate(owner, busy[0]!);
      setLane(owner, { closing: { ids: here, programs: programs.filter((name): name is string => !!name) } });
    },
    /** The answer: close them and end what runs, or keep them. */
    async answerClose(laneId: string, close: boolean) {
      const ids = lane(laneId).closing?.ids ?? [];
      setLane(laneId, { closing: null });
      if (close) await Promise.all(ids.map((id) => sessions.close(id)));
    },
    /** The project terminals, in the strip's order. */
    pages: () => pages,
    /** Reads the project terminals kept from the last run; once (again after a failure). */
    loadPages(): Promise<void> {
      pagesLoaded ??= (async () => {
        await sessions.start();
        const listed = await port.pages();
        const opened = pages.filter((page) => !listed.some((other) => other.id === page.id));
        pages = [...listed.map((page) => ({ ...page, title: cleanTitle(page.title) || "Terminal" })), ...opened];
        notify();
      })().catch(() => { pagesLoaded = null; });
      return pagesLoaded;
    },
    /** Reads again which terminals are still on an address their machine no longer has: after it changed, and as its
     *  terminals reconnect, open and close. */
    async refreshAddresses() {
      try {
        const listed = await port.pages();
        pages = pages.map((page) => ({ ...page, address: listed.find((other) => other.id === page.id)?.address }));
        notify();
      } catch {
        // Kept as it was; the next read settles it.
      }
    },
    /** A new terminal in a project's own folder: its page, or why it didn't open. */
    async newPage(project: string, cols: number, rows: number): Promise<{ page: string } | { error: string }> {
      try {
        await sessions.start();
        const { page, id, title } = await port.openPage(project, cols, rows);
        pages = [...pages.filter((item) => item.id !== page), { id: page, project, title }];
        lanes.set(page, { ...emptyLane(page), loaded: true });
        addTab({ id, lane: page, title, state: "open", kind: "shell", agent: null, message: null, scrollback: "" }, "active");
        return { page };
      } catch (error) {
        return { error: failureOf(error).message };
      }
    },
    /** A new terminal on a machine, its shell or an agent there: its page, or why it didn't open. */
    async newMachinePage(machine: string, agent: string | null, cols: number, rows: number): Promise<{ page: string } | { error: string }> {
      try {
        await sessions.start();
        const { page, id, title } = await port.openMachine(machine, agent, cols, rows);
        pages = [...pages.filter((item) => item.id !== page), { id: page, machine, title }];
        lanes.set(page, { ...emptyLane(page), loaded: true });
        addTab({ id, lane: page, title, state: "open", kind: agent ? "agent" : "shell", agent, message: null, scrollback: "" }, "active");
        return { page };
      } catch (error) {
        return { error: failureOf(error).message };
      }
    },
    /** A copy of a session from outside Vix Code, going on in its own agent: its page, or why it can't. */
    async newSessionPage(agent: string, session: string, cols: number, rows: number): Promise<{ page: string } | { reason: string; error: string }> {
      try {
        await sessions.start();
        const { page, id, title, project } = await port.continueSession(agent, session, cols, rows);
        pages = [...pages.filter((item) => item.id !== page), { id: page, project, title }];
        lanes.set(page, { ...emptyLane(page), loaded: true });
        addTab({ id, lane: page, title, state: "open", kind: "agent", agent, message: null, scrollback: "" }, "active");
        return { page };
      } catch (error) {
        const { reason, message } = failureOf(error);
        return { reason, error: message };
      }
    },
    /** The agent's own sign-in, for Settings › AI accounts: its page, which is in no strip, or why it didn't open. */
    async newSignIn(agent: string, profile: string, cols: number, rows: number): Promise<{ page: string } | { error: string }> {
      try {
        await sessions.start();
        const { page, id, title } = await port.signIn(agent, profile, cols, rows);
        lanes.set(page, { ...emptyLane(page), loaded: true });
        addTab({ id, lane: page, title, state: "open", kind: "signIn", agent, message: null, scrollback: "" }, "active");
        return { page };
      } catch (error) {
        return { error: failureOf(error).message };
      }
    },
    /** Its terminal goes, and what still runs in it. */
    async endSignIn(page: string) {
      await Promise.all(sessions.lane(page).tabs.map((item) => sessions.close(item.id)));
      lanes.delete(page);
    },
    /** A machine was taken off the list: the core closed its terminals, so they leave the window too. */
    dropMachine(machine: string) { drop((page) => page.machine === machine); },
    /** A project was taken out of Vix Code, and its programs ended: its terminals leave the window, those under its
     *  conversations (`lanes`) too. What the core kept of them is read again once the project is back (`readPages`). */
    dropProject(project: string, under: readonly string[] = []) {
      const places = [...pages.filter((page) => page.project === project).map(({ id }) => id), ...under];
      for (const place of places) for (const item of lane(place).tabs) forget(item.id);
      drop((page) => page.project === project);
      for (const place of places) lanes.delete(place);
      notify();
    },
    /** The project terminals as the core lists them now: a project that's back has its own again. */
    readPages(): Promise<void> {
      pagesLoaded = null;
      return sessions.loadPages();
    },
    /** The person closes a project terminal: every shell in it, asking first while something runs. */
    async closePage(page: string) {
      await load(page);
      const { tabs } = lane(page);
      if (tabs.length) return sessions.askClose(tabs.map((item) => item.id));
      // Nothing in it could be read: only its place in the strip goes.
      pages = pages.filter((item) => item.id !== page);
      notify();
    },
    /** Names a project terminal: its first tab, which its place in the strip shows. */
    async renamePage(page: string, title: string) {
      await load(page);
      const first = lane(page).tabs[0];
      if (first) await sessions.rename(first.id, title);
    },
  };
  return sessions;
}

export type TerminalSessions = ReturnType<typeof createTerminalSessions>;
