// More than one window (docs/architecture.md › More than one window). The main window's page draws every window, so
// there is one store, one save, one set of timers and one listener to the engine, whatever is open. An extra window has
// one page of its own (a request, a terminal, a pull request or Tasks) and a view of the store: its own page as
// `state.view`, everything else the store's. A page is in one window at a time, so nothing is drawn twice, a question has
// one place to answer and a draft one field. What an action opens elsewhere opens in the main window.

import type { AppWindow } from "@vixentio/ui/window";

import type { State, Store, View } from "./store.ts";

/** The window's own commands in the core (src-tauri/src/extra_windows.rs). */
export interface WindowsPort {
  /** Whether this computer opens extra windows. */
  support(): Promise<boolean>;
  /** The main window is on a screen (opening another needs it) and there's room for one more. */
  prepare(): Promise<void>;
  show(id: string): Promise<void>;
  close(id: string): Promise<void>;
  focus(id: string): Promise<void>;
  focusMain(): Promise<void>;
}

/** The window itself, as the page makes it (windowPage.tsx); tests stand in for it. */
export interface WindowPage {
  /** Opens it, or null when the core refused. */
  open(id: string, kind: string): AppWindow | null;
  /** Draws into it once its page has loaded; the answer takes the drawing down. `gone` hears the person close it. */
  draw(win: AppWindow, own: OwnWindow, gone: () => void): Promise<() => void>;
  /** The window with the keyboard: an extra window's `window`, or null for the main one. */
  front(): AppWindow | null;
}

/** What asks or says something over a window: each belongs to the window it was opened from. */
const OVER: Record<OverName, (state: State) => unknown> = {
  removing: (state) => state.removing,
  removingProject: (state) => state.removingProject,
  renaming: (state) => state.renaming,
  noting: (state) => state.noting,
  messaging: (state) => state.messaging,
  sharing: (state) => state.shares.sheet,
  goal: (state) => state.goals.sheet,
  archiving: (state) => state.workspaces.archiving,
  forking: (state) => state.forking,
  newBot: (state) => state.localBots.sheet,
  scheduled: (state) => state.scheduled.sheet,
  newProject: (state) => state.newProject,
  restart: (state) => state.restartingEngine,
  banner: (state) => state.banner,
};
export type OverName = "removing" | "removingProject" | "renaming" | "noting" | "messaging" | "sharing" | "goal" | "archiving" | "forking" | "newBot" | "scheduled" | "newProject" | "restart" | "banner";
const OVER_NAMES = Object.keys(OVER) as OverName[];

/** How many extra windows can be open (the core holds the same number). */
export const MOST_WINDOWS = 8;

/** Which page a window shows, or null for one that stays in the main window. A request and its Review are one page. */
export function pageOf(view: View): string | null {
  switch (view.kind) {
    case "thread": return `thread:${view.id}`;
    case "terminal": return view.id ? `terminal:${view.id}` : null;
    case "pull": return `pull:${view.url}`;
    case "tasks": return "tasks";
    default: return null;
  }
}

function here(view: View, state: State): boolean {
  if (!state.account || (!state.account.signedIn && !state.localOnly)) return false;
  if (view.kind === "thread") return !!state.requests[view.id];
  if (view.kind === "terminal") return state.terminalPages.some((page) => page.id === view.id);
  return true;
}

/** Whether a page is one people of a team see together (the watch has something to follow). */
function teamSees(view: View, state: State): boolean {
  if (view.kind === "shared") return true;
  const request = view.kind === "thread" ? state.requests[view.id] : undefined;
  return !!request?.cloud || request?.localTeam?.status === "shared";
}

/** One extra window. */
export interface OwnWindow {
  readonly id: string;
  readonly page: string;
  readonly win: AppWindow;
  /** The store as this window sees it. */
  readonly store: Store;
  view: View;
}

type Entry = OwnWindow & { undraw: (() => void) | null; closed: boolean };

export type Windows = ReturnType<typeof createWindows>;

export function createWindows(base: Store, port: WindowsPort, page: WindowPage, newID: () => string = () => crypto.randomUUID()) {
  let supported = false;
  let list: readonly Entry[] = [];
  let version = 0;
  const opening = new Set<string>();
  /** The windows by when they last had the keyboard, newest first; "" is the main one. */
  let recent: readonly string[] = [""];
  /** Whose page the team watch follows: "" is the main window. */
  let watching = "";
  const owner: Partial<Record<OverName, string>> = {};
  const listeners = new Set<() => void>();
  const changed = () => {
    version += 1;
    for (const listener of listeners) listener();
  };

  const byID = (id: string) => list.find((each) => each.id === id);
  const holder = (view: View): Entry | undefined => {
    if (!list.length) return undefined;
    const key = pageOf(view);
    return key ? list.find((each) => each.page === key) : undefined;
  };
  const front = () => {
    const win = list.length ? page.front() : null;
    return (win && list.find((each) => each.win === win)?.id) || "";
  };
  /** The extra window whose action runs now: what it asks or says belongs over it, whichever window has the keyboard. */
  let acting: string | null = null;
  const quietly = (done: Promise<void>) => void done.catch(() => undefined);

  /** The team's words and faces are the watched page's: another window doesn't show them as its own. */
  const masks = new Map<string, { from: State; view: View; state: State }>();
  function seen(id: string, view: View): State {
    const from = base.get();
    if (view === from.view && (id === watching || !from.team)) return from;
    const kept = masks.get(id);
    if (kept?.from === from && kept.view === view) return kept.state;
    const state = { ...from, view, team: id === watching ? from.team : null };
    masks.set(id, { from, view, state });
    return state;
  }

  function sync() {
    const state = base.get();
    const at = acting ?? front();
    let moved = false;
    for (const name of OVER_NAMES) {
      const now = OVER[name](state);
      if (!now) { if (owner[name] !== undefined) delete owner[name]; }
      // A sheet stays where it opened; a new sentence shows in the window in front.
      else if (owner[name] === undefined || (name === "banner" && now !== said)) {
        if ((owner[name] ?? "") !== at) moved = true;
        owner[name] = at;
      }
    }
    said = state.banner;
    for (const each of [...list]) if (!here(each.view, state)) close(each.id);
    if (follow() || moved) changed();
    // Something an extra window started opened its page in the main window (a fork, a new request): it comes forward.
    if (state.view !== mainView) {
      mainView = state.view;
      if (at && byID(at)) quietly(port.focusMain());
    }
  }
  let said = base.get().banner;
  let mainView = base.get().view;

  /** The team watch follows the window used last among those a team sees. */
  function follow(): boolean {
    const state = base.get();
    const next = recent.find((id) => {
      const view = id ? byID(id)?.view : holder(state.view) ? undefined : state.view;
      return !!view && teamSees(view, state);
    }) ?? "";
    const view = next ? byID(next)!.view : null;
    const other = next !== watching;
    watching = next;
    if (other) masks.clear();
    base.followTeam(view);
    return other;
  }

  /** A page an action in an extra window left for: in the window that has it, else in the main one. */
  function elsewhere(view: View) {
    const held = holder(view);
    if (held) return quietly(port.focus(held.id));
    mainView = view;
    base.show(view);
    mainView = base.get().view;
    quietly(port.focusMain());
  }

  function own(id: string, key: string, view: View, win: AppWindow): Entry {
    /** Each call of the store runs with this window's page as the view, and says where it left it. */
    const run = <T>(act: () => T): T => {
      if (entry.closed) return act();
      let away: View | null = null;
      const before = acting;
      acting = id;
      let result: T;
      try {
        result = base.inWindow(entry.view, act, (next) => {
          if (pageOf(next) === key) entry.view = next;
          else away = next;
        });
      } finally { acting = before; }
      if (away) elsewhere(away);
      return result;
    };
    const entry: Entry = { id, page: key, win, view, undraw: null, closed: false,
      store: facade(base, run, {
        get: () => seen(id, entry.view),
        besideTabs: () => base.besideTabs(),
        // Back and Forward are the main window's.
        canGoBack: () => false,
        canGoForward: () => false,
        goBack: () => undefined,
        goForward: () => undefined,
      }) };
    return entry;
  }

  function used(id: string) {
    if (recent[0] === id) return;
    recent = [id, ...recent.filter((each) => each !== id)];
    if (follow()) changed();
  }

  /** Takes a window away: its page is the main window's again, and what it had open over it too. */
  function forget(id: string) {
    const entry = byID(id);
    if (!entry) return;
    entry.closed = true;
    list = list.filter((each) => each !== entry);
    // Leaving a request marks it read, as in the main window.
    base.inWindow(entry.view, () => base.show({ kind: "new" }), () => undefined);
    recent = recent.filter((each) => each !== id);
    masks.delete(id);
    for (const name of OVER_NAMES) if (owner[name] === id) owner[name] = "";
    entry.undraw?.();
    follow();
    changed();
  }

  function close(id: string) {
    if (!byID(id)) return;
    forget(id);
    quietly(port.close(id));
  }

  async function open(view: View) {
    const key = pageOf(view);
    if (!key || !supported || !here(view, base.get())) return;
    const held = holder(view);
    if (held) return quietly(port.focus(held.id));
    if (opening.has(key)) return;
    if (list.length + opening.size >= MOST_WINDOWS) return base.tell(`${MOST_WINDOWS} windows are open. Close one to open another.`);
    opening.add(key);
    const id = newID();
    try {
      await port.prepare();
      const win = page.open(id, view.kind);
      if (!win) throw new Error("no window");
      const entry = own(id, key, view, win);
      list = [...list, entry];
      // A terminal is a tab: the main window goes to the page beside it. A request or a page keeps its place there.
      if (view.kind === "terminal" && pageOf(base.get().view) === key) base.show(base.besideTabs());
      else if (view.kind === "thread") base.inWindow(view, () => base.show(view), () => undefined);
      used(id);
      changed();
      entry.undraw = await page.draw(win, entry, () => close(id));
      if (entry.closed) return entry.undraw();
      await port.show(id);
    } catch (error) {
      forget(id);
      quietly(port.close(id));
      const refused = (error as { message?: unknown } | null)?.message;
      base.tell(error instanceof Error || typeof refused !== "string" ? "The window couldn’t be opened. The page is still here." : refused);
    } finally {
      opening.delete(key);
    }
  }

  base.subscribe(sync);

  return {
    /** The store as the main window sees it. */
    main: facade(base, null, { get: () => (list.length ? seen("", base.get().view) : base.get()) }),
    async load() {
      supported = await port.support().catch(() => false);
      changed();
    },
    supported: () => supported,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    version: () => version,
    list: (): readonly OwnWindow[] => list,
    /** The extra window that has this page. */
    holder: (view: View): OwnWindow | undefined => holder(view),
    open,
    /** The person closed it: its page is in the main window again. */
    closed: forget,
    /** Closes it and shows its page in the main window. */
    bringBack(id: string) {
      const entry = byID(id);
      if (!entry) return;
      const { view } = entry;
      close(id);
      base.show(view);
      quietly(port.focusMain());
    },
    focus: (id: string) => quietly(port.focus(id)),
    /** A window got the keyboard ("" is the main one). */
    used,
    /** Opens a place from outside the windows (a notification, the menu bar): in the window that has it. */
    show(view: View) {
      const held = holder(view);
      if (held) quietly(port.focus(held.id));
      else base.show(view);
    },
    /** Whether this window ("" is the main one) shows what is asked or said over the page. */
    over: (name: OverName, id: string) => (owner[name] ?? "") === id,
  };
}

/** The store with its calls going through `run` and some answers its own. Its parts (`store.goals.sheet`) too. */
function facade(store: Store, run: (<T>(act: () => T) => T) | null, own: Partial<Store>): Store {
  const kept = new WeakMap<object, unknown>();
  const wrap = (value: unknown, owner: object): unknown => {
    if (typeof value === "function") {
      if (!run) return value;
      if (!kept.has(value)) kept.set(value, (...args: unknown[]) => run(() => value.apply(owner, args)));
      return kept.get(value);
    }
    if (!run || value === null || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) return value;
    if (!kept.has(value)) kept.set(value, new Proxy(value, { get: (target, key) => wrap(Reflect.get(target, key), target) }));
    return kept.get(value);
  };
  return new Proxy(store, {
    get(target, key) {
      if (Object.hasOwn(own, key)) return Reflect.get(own, key);
      // Hearing about changes isn't an action.
      if (key === "subscribe") return target.subscribe;
      return wrap(Reflect.get(target, key), target);
    },
  });
}
