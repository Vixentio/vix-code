// A person's terminal on a running cloud run, as the window knows it: Rust asks the server for it, holds the connection
// (src-tauri/src/cloud_terminal.rs) and answers state words, names and the terminal's own output. The machine's address
// and the tickets never come here. One per run; one person has the keyboard and the others watch. Pure: the IPC is a port.

import { pasteParts, trimScrollback } from "../terminal/sessions.ts";

export interface CloudTerminalPort {
  read(run: string): Promise<unknown>;
  open(run: string, cols: number, rows: number): Promise<unknown>;
  write(id: string, data: string): Promise<void>;
  resize(id: string, cols: number, rows: number): Promise<void>;
  ack(id: string, count: number): Promise<void>;
  take(id: string): Promise<void>;
  close(id: string): Promise<void>;
  onEvent(handler: (event: unknown) => void): Promise<unknown>;
}

export interface CloudTerminalEntry {
  /** The server offers one on this run to this person now. */
  offered: boolean;
  /** Why it can't be opened this minute, as a word; null while it can. */
  state: string | null;
  phase: "closed" | "opening" | "open" | "ended";
  id: string | null;
  yours: boolean;
  /** Who has the keyboard, by name; null while nobody does. */
  keyboard: string | null;
  people: readonly { name: string; you: boolean }[];
  /** The size its keyboard holder's window gave it: everyone else draws it so. */
  size: { cols: number; rows: number } | null;
  /** A take-over was asked for and isn't answered yet. */
  taking: boolean;
  /** A sentence for the person: why it didn't open, how it ended, what didn't work. */
  words: string | null;
}
export const NO_TERMINAL_HERE: CloudTerminalEntry = {
  offered: false, state: null, phase: "closed", id: null, yours: false, keyboard: null, people: [], size: null, taking: false, words: null,
};

/** Why there's none this minute, or how it ended. */
const WORDS: Record<string, string> = {
  asleep: "The run is asleep. Its terminal can open once it’s awake.",
  sleeping: "The run is going to sleep. Its terminal can open once it’s awake again.",
  waking: "The run is waking. Try again in a few seconds.",
  starting: "The run is still getting its files ready. Try again in a few seconds.",
  publishing: "This run is being published, so its terminal is closed for good.",
  host: "This run’s machine has no terminal.",
  server: "Terminals aren’t on this server yet.",
  unavailable: "This run’s machine can’t open a terminal.",
  exit: "The shell ended.",
  idle: "Closed after 15 minutes without typing.",
  left: "Closed because nobody was in it.",
  expired: "The connection wasn’t renewed in time.",
  slow: "This window fell too far behind, so it was disconnected.",
  lost: "The connection to the run’s machine was lost.",
  access: "You can’t steer this run any more, so its terminal closed.",
  ended: "The terminal ended.",
};
const wordsOf = (word: string, otherwise: string): string => (Object.hasOwn(WORDS, word) ? WORDS[word]! : WORDS[otherwise]!);
const RUN_ENDED = "The run ended, so its terminal closed.";
/** What Rust says itself, in sentences of its own. */
const TERMINAL_REASONS = new Set([
  "terminalUnreachable", "terminalRefused", "terminalFull", "terminalNone", "terminalLimit", "terminalNotFound", "terminalBusy",
]);

export function terminalFailure(error: unknown): string {
  const { reason, message } = (error ?? {}) as { reason?: unknown; message?: unknown };
  switch (reason) {
    case "team_role_not_allowed": case "work_not_found": return "You can’t steer this run any more.";
    case "cloud_terminal_unavailable": return "Terminals on cloud runs aren’t on right now.";
    case "rateLimited": return "Too many tries. Wait a minute, then try again.";
    case "offline": return "You’re offline. Try again once you’re back.";
    case "sessionEnded": return "Sign in again to use the terminal.";
    default: return typeof reason === "string" && TERMINAL_REASONS.has(reason) && typeof message === "string" ? message : "That didn’t work. Try again.";
  }
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createCloudTerminals(port: CloudTerminalPort) {
  let runs: Record<string, CloudTerminalEntry> = {};
  /** What each run's terminal printed, bounded: a view that comes back draws it again. */
  const printed = new Map<string, string>();
  const views = new Map<string, Set<(data: string) => void>>();
  const queues = new Map<string, Promise<unknown>>();
  /** Events that came before `open` answered with their id. */
  const early = new Map<string, Record<string, unknown>[]>();
  const listeners = new Set<() => void>();
  let started: Promise<unknown> | null = null;
  /** Moves when everything is dropped, so a late answer changes nothing. */
  let account = 0;

  const get = (run: string): CloudTerminalEntry => runs[run] ?? NO_TERMINAL_HERE;
  const put = (run: string, change: Partial<CloudTerminalEntry>) => {
    runs = { ...runs, [run]: { ...get(run), ...change } };
    for (const listener of listeners) listener();
  };
  const runOf = (id: string) => Object.keys(runs).find((run) => runs[run]!.id === id);

  function receive(event: unknown) {
    if (typeof event !== "object" || event === null) return;
    const said = event as Record<string, unknown>;
    if (typeof said.id !== "string" || !ID.test(said.id)) return;
    // Acknowledged once it's kept, so Rust sends the next.
    if (said.kind === "output") void port.ack(said.id, 1).catch(() => undefined);
    const run = runOf(said.id);
    if (run) return apply(run, said);
    if (!Object.values(runs).some((entry) => entry.phase === "opening")) return;
    early.set(said.id, [...(early.get(said.id) ?? []), said].slice(-64));
  }

  function apply(run: string, said: Record<string, unknown>) {
    switch (said.kind) {
      case "output": {
        if (typeof said.data !== "string") return;
        printed.set(run, trimScrollback((printed.get(run) ?? "") + said.data, 256 * 1024));
        for (const write of views.get(run) ?? []) write(said.data);
        return;
      }
      case "state": {
        const yours = said.yours === true;
        const people = Array.isArray(said.people) ? said.people.slice(0, 16).flatMap((person: unknown) => {
          const { name, you } = (person ?? {}) as Record<string, unknown>;
          return typeof name === "string" ? [{ name, you: you === true }] : [];
        }) : [];
        const size = typeof said.cols === "number" && typeof said.rows === "number" ? { cols: said.cols, rows: said.rows } : null;
        put(run, { yours, keyboard: typeof said.keyboard === "string" ? said.keyboard : null, people, size, words: null });
        return;
      }
      case "busy":
        put(run, { words: "The program isn’t reading what’s typed. Try again in a moment." });
        return;
      case "ended": {
        const reason = typeof said.reason === "string" ? said.reason : "ended";
        const code = typeof said.code === "number" && said.code !== 0 ? ` It answered ${said.code}.` : "";
        put(run, { phase: "ended", id: null, yours: false, keyboard: null, people: [], taking: false,
          ...(reason === "publishing" || reason === "asleep" ? { state: reason } : {}),
          words: reason === "exit" ? `The shell ended.${code}` : wordsOf(reason, "ended") });
        queues.delete(run);
      }
    }
  }

  const terminals = {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    get,
    printed: (run: string) => printed.get(run) ?? "",
    /** Live output for a mounted view. */
    onOutput(run: string, write: (data: string) => void) {
      const set = views.get(run) ?? new Set();
      views.set(run, set.add(write));
      return () => { set.delete(write); };
    },
    /** Whether the server offers one here. A server without terminals, or one that can't be asked, offers none. */
    async read(run: string) {
      const mine = account;
      const answer = await port.read(run).catch(() => null) as { offered?: unknown; state?: unknown } | null;
      if (mine !== account || !answer) return;
      const state = typeof answer.state === "string" && answer.state !== "awake" ? answer.state : null;
      const now = get(run);
      if (now.offered !== (answer.offered === true) || now.state !== state) put(run, { offered: answer.offered === true, state });
    },
    async open(run: string, cols: number, rows: number) {
      const before = get(run);
      if (before.phase === "opening" || before.phase === "open") return;
      const mine = account;
      put(run, { phase: "opening", words: null });
      try {
        await (started ??= port.onEvent(receive).catch((error: unknown) => { started = null; throw error; }));
        const answer = await port.open(run, cols, rows) as { state?: unknown; id?: unknown } | null;
        if (mine !== account) return;
        if (answer?.state === "open" && typeof answer.id === "string" && ID.test(answer.id)) {
          // It begins with what the terminal shows now, so what an earlier one printed goes.
          printed.set(run, "");
          put(run, { phase: "open", id: answer.id, state: null, words: null });
          for (const said of early.get(answer.id) ?? []) apply(run, said);
        } else {
          const state = typeof answer?.state === "string" ? answer.state : "host";
          put(run, { phase: before.phase, state: Object.hasOwn(WORDS, state) ? state : "host", words: state === "ended" ? RUN_ENDED : wordsOf(state, "host") });
        }
      } catch (error) {
        if (mine === account) put(run, { phase: before.phase, words: terminalFailure(error) });
      } finally {
        early.clear();
      }
    },
    /** The person's keys, in order; nothing while someone else has the keyboard. */
    write(run: string, data: string) {
      const { id, yours } = get(run);
      if (!id || !yours || !data) return;
      const next = (queues.get(run) ?? Promise.resolve()).then(async () => {
        for (const part of pasteParts(data)) {
          for (let tries = 0; ; tries += 1) {
            if (get(run).id !== id || !get(run).yours) return;
            try { await port.write(id, part); break; } catch (error) {
              if (tries >= 250 || (error as { reason?: unknown } | null)?.reason !== "terminalBusy") throw error;
              await new Promise((resolve) => setTimeout(resolve, 40));
            }
          }
        }
      }).catch((error: unknown) => { if (get(run).id === id) put(run, { words: terminalFailure(error) }); });
      queues.set(run, next);
    },
    resize(run: string, cols: number, rows: number) {
      const { id, yours } = get(run);
      if (id && yours) void port.resize(id, cols, rows).catch(() => undefined);
    },
    /** Takes the keyboard from whoever has it; everyone in the terminal is told. */
    async take(run: string) {
      const { id, yours, taking } = get(run);
      if (!id || yours || taking) return;
      put(run, { taking: true, words: null });
      const words = await port.take(id).then(() => null, terminalFailure);
      if (get(run).id === id) put(run, { taking: false, ...(words ? { words } : {}) });
    },
    /** Leaves it: the shell goes on for whoever is still in it, else ends within a minute. */
    async close(run: string) {
      const { id } = get(run);
      printed.delete(run);
      queues.delete(run);
      put(run, { ...NO_TERMINAL_HERE, offered: get(run).offered, state: get(run).state });
      if (id) await port.close(id).catch(() => undefined);
    },
    /** Another account, or none: nothing of the one before stays. */
    reset() {
      account += 1;
      runs = {};
      printed.clear();
      queues.clear();
      early.clear();
      for (const listener of listeners) listener();
    },
  };
  return terminals;
}

/** What to say where one could be opened: what just happened, or why it can't be now. */
export const closedWords = (entry: CloudTerminalEntry): string | null => entry.words ?? (entry.state ? wordsOf(entry.state, "host") : null);

/** Who is typing, in one line. */
export function keyboardWords(entry: CloudTerminalEntry): string {
  const others = entry.people.filter((person) => !person.you).map((person) => person.name);
  const watching = others.length === 1 ? `${others[0]} is watching.` : `${others.length} teammates are watching.`;
  if (entry.yours) return others.length ? `You have the keyboard. ${watching}` : "You have the keyboard.";
  if (entry.keyboard) return `${entry.keyboard} has the keyboard. You’re watching.`;
  return entry.people.length ? "Nobody has the keyboard." : "Connecting…";
}
