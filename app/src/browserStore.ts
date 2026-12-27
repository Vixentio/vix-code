// Each lane's browser (src-tauri/src/browser.rs), folded into the one store (store.ts): Rust's view of its tabs, the
// person's errors and notices, and the console lines read so far. The pages themselves are Rust's web views. And the browser
// tabs of the window's strip (browser_tabs.rs), each with a lane of its own under the tab's id. Never saved.

import type { Failure } from "./ipc.ts";
import { MAX_PICKS } from "./model/pickedElement.ts";
import { devServerTab, mergeConsole, parseConsole, parseLane, parseOpened, parseSupport, shownTab, type BrowserLane, type BrowserSupport, type ConsoleEntry, type PageArea } from "./model/browser.ts";
import { forgetVisits, NO_PLACES, parseServers, PLACES_KEY, toggleBookmark, visited, type BrowserPlaces, type LocalServer } from "./model/browserPlaces.ts";
import type { Ports, State } from "./store.ts";

export interface LaneBrowserUi {
  busy?: boolean;
  picking?: boolean;
  error?: string | null;
  notice?: string | null;
  /** The console shown so far, for the tab it was read from. */
  console?: { tab: number; entries: ConsoleEntry[]; next: number };
}

export interface Browsers {
  /** null until Rust answered (or on a build without the commands). */
  support: BrowserSupport | null;
  lanes: Record<string, BrowserLane>;
  ui: Record<string, LaneBrowserUi>;
  /** The strip's browser tabs, in order: the lane id of each one's page (one with nothing open yet has no lane). */
  pages: readonly string[];
  /** Bookmarks and the pages visited lately, kept in this window's storage (model/browserPlaces.ts). */
  places: BrowserPlaces;
  /** The web servers running on this computer; null until they were read. */
  servers: readonly LocalServer[] | null;
  reading: boolean;
}

export const emptyBrowsers: Browsers = { support: null, lanes: {}, ui: {}, pages: [], places: NO_PLACES, servers: null, reading: false };

export function createBrowsers(
  ports: Ports,
  read: () => State,
  set: (change: Partial<Browsers>) => void,
  failureOf: (error: unknown) => Failure,
  picks: { adopt: (thread: string, answer: unknown) => string | null; held: (thread: string) => number },
  show: (page: string) => void,
) {
  const api = ports.browser;
  const get = () => read().browser;
  const ui = (thread: string, change: Partial<LaneBrowserUi>) => {
    const all = get().ui;
    set({ ui: { ...all, [thread]: { ...all[thread], ...change } } });
  };
  const keepPlaces = (places: BrowserPlaces) => {
    if (places === get().places) return;
    set({ places });
    try { ports.preferences?.setItem(PLACES_KEY, JSON.stringify(places)); } catch { /* Kept for this session. */ }
  };
  /** The page last put among the recent ones, by lane: the same page told again isn't another visit. */
  const seen = new Map<string, string>();
  /** A page the person opened joins the recent ones once it has loaded; what an agent opens doesn't. */
  const visit = (lane: BrowserLane) => {
    const tab = shownTab(lane);
    if (!tab || tab.loading || lane.agent.using) return;
    const page = `${tab.url}\n${tab.title}`;
    if (seen.get(lane.thread) === page) return;
    seen.set(lane.thread, page);
    keepPlaces(visited(get().places, tab.url, tab.title, ports.now()));
  };
  const take = (answer: unknown) => {
    const lane = parseLane(answer);
    if (!lane) return null;
    set({ lanes: { ...get().lanes, [lane.thread]: lane } });
    visit(lane);
    return lane;
  };
  /** Runs one of Rust's browser commands for the lane, keeping its answer and saying a failure in the view. */
  const run = async (thread: string, work: () => Promise<unknown>, busy = false) => {
    if (!api) return;
    ui(thread, { error: null, notice: null, ...(busy ? { busy: true } : {}) });
    try {
      take(await work());
      if (busy) ui(thread, { busy: false });
    } catch (error) {
      ui(thread, { error: failureOf(error).message, ...(busy ? { busy: false } : {}) });
    }
  };

  let moves: Promise<void> = Promise.resolve();
  /** Takes the tab out of the strip, with what was known of its page. */
  const dropPage = (page: string) => {
    const without = <V,>(all: Record<string, V>) => Object.fromEntries(Object.entries(all).filter(([id]) => id !== page));
    const { pages, lanes, ui } = get();
    set({ pages: pages.filter((id) => id !== page), lanes: without(lanes), ui: without(ui) });
  };
  const closePage = async (page: string) => {
    dropPage(page);
    // Nothing to say where the tab was: a page Rust can't close goes with the app.
    await api?.pageClose(page).catch(() => undefined);
  };

  /** Goes to an address in the tab: its first opens the page. */
  const goPage = async (page: string, address: string) => {
    const tab = shownTab(get().lanes[page]);
    await run(page, () => (tab ? api!.navigate(page, tab.id, address) : api!.pageOpen(page, address)), true);
    // Closed while its page was opening: the page goes too.
    if (!get().pages.includes(page)) await closePage(page);
  };

  /** Whose app each of the strip's tabs shows: a request's, or one agent's own. */
  const appOwners = new Map<string, string>();
  /** The strip's tab of one agent's app, by the agent, and what its page was last loaded from. */
  const agentApps = new Map<string, { app: string; loaded: string }>();
  /** The start of its server and its changes: a page loaded from others shows older work. */
  const workOf = (agent: string) => {
    const { environments, threads } = read(), { wroteAt, task } = threads[agent] ?? {};
    return [environments.lanes[agent]?.run, wroteAt, task?.files, task?.added, task?.removed].join(":");
  };
  /** Try it: the finished app's page as a tab of the strip, in front. The one it has is used again, also when the person
   *  gave it a window of its own. `app`: the tab's id, which is the app's (never an agent's: its own browser goes by that).
   *  `fresh`: the server just started, so a page that is open shows an older one. Without `front`, only that page is
   *  brought up to date, where it is. `owner`: the request or the agent it goes with (`closeApps`). */
  async function openApp(app: string, port: number, fresh: boolean, front = true, owner?: string) {
    if (!api) return;
    if (owner) appOwners.set(app, owner);
    const inside = () => get().pages.includes(app);
    if (!inside()) {
      try {
        take(await api.state(app));
      } catch {
        // Nothing open yet.
      }
    }
    const lane = get().lanes[app];
    const tab = shownTab(lane);
    const address = `http://127.0.0.1:${port}/`;
    if (!front && !tab) return;
    if (tab && !inside()) {
      if (front) await run(app, () => api.show(app, tab.id));
    } else if (front) {
      if (!inside()) set({ pages: [...get().pages, app] });
      show(app);
    }
    if (!tab) {
      if (!get().ui[app]?.busy) await goPage(app, address);
    } else if (devServerTab(lane, port) !== tab.id) await run(app, () => api.navigate(app, tab.id, address));
    else if (fresh || tab.failed) await run(app, () => api.reload(app, tab.id));
  }

  return {
    /** A new browser tab of the strip, empty and in front. */
    newPage() {
      if (!get().support?.available) return;
      const page = ports.newID();
      set({ pages: [...get().pages, page] });
      show(page);
    },
    closePage,
    goPage,
    /** `browser://tab`: a page's own link opened a tab after its own, in front if that page still is. */
    pageOpened(answer: unknown) {
      const opened = parseOpened(answer);
      const { pages } = get();
      if (!opened || pages.includes(opened.thread)) return;
      const at = pages.indexOf(opened.from) + 1 || pages.length;
      set({ pages: [...pages.slice(0, at), opened.thread, ...pages.slice(at)] });
      const { view } = read();
      if (view.kind === "browser" && view.id === opened.from) show(opened.thread);
    },
    /** The tab's page in a window of its own; the tab goes. */
    async popOutPage(page: string) {
      if (!api) return;
      try {
        await api.pagePopOut(page);
        dropPage(page);
      } catch (error) {
        ui(page, { error: failureOf(error).message });
      }
    },

    openApp,
    /** Try it for one agent's work: a tab of the strip as well, under an id of its own. An open page is loaded again only
     *  when it shows older work, so what was typed into it stays. */
    openAgentApp(thread: string, port: number) {
      const before = agentApps.get(thread), loaded = workOf(thread), app = before?.app ?? ports.newID();
      agentApps.set(thread, { app, loaded });
      return openApp(app, port, before?.loaded !== loaded, true, thread);
    },
    /** These requests or agents went: the tabs of their apps go too. One the person gave a window of its own is theirs. */
    closeApps(owners: readonly string[]) {
      for (const [app, owner] of appOwners) {
        if (!owners.includes(owner)) continue;
        appOwners.delete(app);
        agentApps.delete(owner);
        if (get().pages.includes(app)) void closePage(app);
      }
    },

    /** Moves the pages in the order asked, each once the one before is done. `tab`: a page of the lane `page`. */
    placePage(page: string, area: PageArea | null, tab?: number): Promise<void> {
      moves = moves.catch(() => undefined).then(() => api?.pagePlace(page, area, tab));
      return moves;
    },
    pagePicture: async (page: string, tab?: number) => (await api?.pagePicture(page, tab)) ?? null,
    /** The lane's page in a window of its own. */
    popOut: (thread: string, tab: number) => run(thread, () => api!.pagePopOut(thread, tab)),

    /** Reads what serves pages on this computer now; what was read before stays while it does, and when it can't. */
    async readServers() {
      if (!api || get().reading) return;
      set({ reading: true });
      try {
        set({ servers: parseServers(await api.servers()) });
      } catch {
        set({ servers: get().servers ?? [] });
      } finally {
        set({ reading: false });
      }
    },
    /** Bookmarks the page, or takes its bookmark away. */
    bookmark: (address: string, title: string) => keepPlaces(toggleBookmark(get().places, address, title, ports.now())),
    /** One recent page goes, or all of them. */
    forgetVisits: (url?: string) => keepPlaces(forgetVisits(get().places, url)),

    async load() {
      if (!api) return;
      try {
        set({ support: parseSupport(await api.support()) });
      } catch {
        set({ support: { available: false, pick: false, profiles: false } });
      }
    },

    /** Rust's view of the lane, when the Browser view first shows it. */
    async refresh(thread: string) {
      if (!api) return;
      try {
        take(await api.state(thread));
      } catch {
        // Nothing open yet is the same as nothing known.
      }
    },

    /** `browser://state`: Rust's view changed (a tab opened, loaded or closed, the agent acted, Stop). */
    changed(answer: unknown) {
      take(answer);
    },

    open: (thread: string, address: string | null) => run(thread, () => api!.open(thread, address), true),
    /** Open in browser on the lane's Dev server row: its tab at the dev server comes forward, else one opens there. */
    async openDevServer(thread: string, port: number) {
      if (!api) return;
      try {
        take(await api.state(thread));
      } catch {
        // Nothing open yet.
      }
      const found = devServerTab(get().lanes[thread], port);
      if (found !== null) return run(thread, () => api!.show(thread, found));
      // Pressed twice while it started: one page.
      if (!get().ui[thread]?.busy) await run(thread, () => api!.open(thread, null), true);
    },
    navigate: (thread: string, tab: number, address: string) => run(thread, () => api!.navigate(thread, tab, address)),
    back: (thread: string, tab: number) => run(thread, () => api!.back(thread, tab)),
    forward: (thread: string, tab: number) => run(thread, () => api!.forward(thread, tab)),
    reload: (thread: string, tab: number) => run(thread, () => api!.reload(thread, tab)),
    show: (thread: string, tab: number) => run(thread, () => api!.show(thread, tab)),
    width: (thread: string, tab: number, width: number) => run(thread, () => api!.width(thread, tab, width)),
    close: (thread: string, tab: number) => run(thread, () => api!.close(thread, tab)),
    setKeep: (thread: string, keep: boolean) => run(thread, () => api!.setProfile(thread, keep), true),
    forget: (thread: string) => run(thread, () => api!.forgetProfile(thread), true),
    stopAgent: (thread: string) => run(thread, () => api!.stopAgent(thread)),
    allowAgent: (thread: string) => run(thread, () => api!.allowAgent(thread)),

    /** Picks an element in the tab; it joins the elements waiting for the lane's next message. */
    async pick(thread: string, tab: number) {
      if (!api || get().ui[thread]?.picking) return;
      if (picks.held(thread) >= MAX_PICKS) {
        ui(thread, { notice: `Up to ${MAX_PICKS} elements go with one message. Remove one to pick another.` });
        return;
      }
      ui(thread, { picking: true, error: null, notice: null });
      try {
        const said = picks.adopt(thread, await api.pick(thread, tab));
        ui(thread, { picking: false, notice: said });
      } catch (error) {
        ui(thread, { picking: false, error: failureOf(error).message });
      }
    },

    /** Reads the tab's newest console lines after those shown (a new tab starts its own list). */
    async readConsole(thread: string, tab: number) {
      if (!api) return;
      const shown = get().ui[thread]?.console;
      const same = shown?.tab === tab ? shown : { tab, entries: [], next: 0 };
      try {
        const read = parseConsole(await api.console(thread, tab, same.next));
        ui(thread, { console: { tab, entries: mergeConsole(same.entries, read.entries), next: Math.max(same.next, read.next) } });
      } catch {
        // A tab that closed or a page that went answers nothing; the next read tries again.
      }
    },

    clearConsole(thread: string) {
      const shown = get().ui[thread]?.console;
      if (shown) ui(thread, { console: { ...shown, entries: [] } });
    },
  };
}
