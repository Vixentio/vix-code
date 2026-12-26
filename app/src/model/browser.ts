// A lane's browser as the window sees it (src-tauri/src/browser.rs): its tabs, whether the lane keeps its own
// sign-ins, and whether its agent is using it. Rust owns the pages; this reads Rust's answers defensively (every field
// checked, wrong ones dropped) and says what the Browser view shows. Page titles, addresses and console lines are the
// page's words: shown only as text.

export interface BrowserTab {
  id: number;
  url: string;
  title: string;
  loading: boolean;
  canBack: boolean;
  canForward: boolean;
  /** The page's width now, in points; null from a build that doesn't say. */
  width: number | null;
  /** The page it loads is there already, though it may go on loading. */
  started: boolean;
  /** The last page it was to show didn't open. */
  failed: boolean;
  /** It has a window of its own. Otherwise the Browser view shows its page (every tab an agent opened, until the person
   *  asks for a window). */
  window: boolean;
}

export interface BrowserLane {
  thread: string;
  tabs: BrowserTab[];
  active: number | null;
  /** The lane's own profile is on: sign-ins are kept for this lane. */
  keep: boolean;
  agent: { using: boolean; action: string | null; at: number | null };
  /** The person pressed Stop: the agent can't use the browser until they let it again. */
  stopped: boolean;
}

export interface BrowserSupport {
  available: boolean;
  pick: boolean;
  profiles: boolean;
}

/** The widths a page is shown at with one press, as the agents' own page sizes are (browser_policy.rs › page_size). */
export const PAGE_WIDTHS = { phone: 390, tablet: 820, full: 1280 } as const;
export type PageWidth = keyof typeof PAGE_WIDTHS;
export const WIDTH_LIMITS = { least: 360, most: 2560 } as const;

/** The named width a page is at, if any. */
export const namedWidth = (width: number | null): PageWidth | null =>
  (Object.keys(PAGE_WIDTHS) as PageWidth[]).find((name) => PAGE_WIDTHS[name] === width) ?? null;

/** A typed width, moved into the limits; null when it isn't a number. */
export function typedWidth(typed: string): number | null {
  const found = /^\s*(\d{1,6})(?:\.\d+)?\s*(?:px|pt)?\s*$/u.exec(typed);
  return found ? Math.min(WIDTH_LIMITS.most, Math.max(WIDTH_LIMITS.least, Number(found[1]))) : null;
}

export type ConsoleLevel = "log" | "info" | "warn" | "error" | "debug" | "dialog";
export interface ConsoleEntry {
  seq: number;
  level: ConsoleLevel;
  text: string;
  at: number;
}

export const MAX_TABS = 8;
/** Console lines the view keeps per lane. */
export const CONSOLE_KEEP = 200;
const LEVELS: readonly ConsoleLevel[] = ["log", "info", "warn", "error", "debug", "dialog"];

export const BROWSER_WORDS = {
  unavailable: "The browser is on macOS. Open the page in your own browser.",
  empty: "Open this agent's dev server, or type an address.",
  noServer: "Start the dev server to open it here, or type an address.",
  stopped: "You stopped the agent's control of this browser.",
  allowAgain: "Let the agent use it again",
  keep: "Keep sign-ins for this agent",
  keepOn: "Sign-ins stay for this agent, apart from your other browsers.",
  keepOff: "Each tab forgets its sign-ins when it closes.",
  forget: "Forget sign-ins",
  limits: "Downloads and file addresses are off here.",
  agentsOff: "Agents can use this browser once the engine is updated.",
  agentsOn: "Agents can use this browser too, and you see what they do.",
  noConsole: "Nothing logged yet.",
  servers: "Type an address, or open a dev server.",
  noServers: "Type an address. Dev servers running here are listed too.",
  popOut: "Open in its own window",
  elsewhere: "This window can't show the page itself.",
} as const;

/** The address field's hint: the lane's own dev server address when it has one (the agent's and the preview's), else a
 *  neutral word, never a port this lane doesn't use. */
export function addressPlaceholder(port: number | null | undefined): string {
  return port ? `127.0.0.1:${port} or another address` : "Type an address";
}

/** Where a page goes that the window shows, in shares of the window's page from its top left (browser_tabs.rs keeps it inside). */
export interface PageArea { x: number; y: number; width: number; height: number }

/** The dev servers running now with the request each belongs to, by port, for a new browser tab. */
export function devServers<R extends { lanes: readonly { threadId: string }[] }>(
  lanes: Readonly<Record<string, { state: string; port: number } | undefined>>, requests: readonly R[],
): { thread: string; request: R; port: number }[] {
  return requests.flatMap((request) => request.lanes.flatMap(({ threadId: thread }) => {
    const server = lanes[thread];
    return server?.state === "running" ? [{ thread, request, port: server.port }] : [];
  })).sort((one, other) => one.port - other.port);
}

/** `browser://tab`: the tab a page's own link opened, and the page's. Null for anything else. */
export function parseOpened(value: unknown): { thread: string; from: string } | null {
  if (!isRecord(value) || typeof value.thread !== "string" || typeof value.from !== "string") return null;
  return value.thread && value.from ? { thread: value.thread, from: value.from } : null;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === "string" ? [...value].slice(0, max).join("") : "");
const count = (value: unknown) => (typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null);

export function parseSupport(value: unknown): BrowserSupport {
  const answer = isRecord(value) ? value : {};
  return { available: answer.available === true, pick: answer.pick === true, profiles: answer.profiles === true };
}

function parseTab(value: unknown): BrowserTab | null {
  if (!isRecord(value)) return null;
  const id = count(value.id);
  if (id === null) return null;
  return {
    id,
    url: text(value.url, 2048),
    title: text(value.title, 200),
    loading: value.loading === true,
    canBack: value.canBack === true,
    canForward: value.canForward === true,
    width: count(value.width),
    started: value.started === true,
    failed: value.failed === true,
    window: value.window === true,
  };
}

/** Rust's view of a lane's browser, or null when it isn't one. */
export function parseLane(value: unknown): BrowserLane | null {
  if (!isRecord(value) || typeof value.thread !== "string") return null;
  const tabs = (Array.isArray(value.tabs) ? value.tabs : []).map(parseTab).filter((tab): tab is BrowserTab => tab !== null).slice(0, MAX_TABS);
  const active = count(value.active);
  const agent = isRecord(value.agent) ? value.agent : {};
  return {
    thread: value.thread,
    tabs,
    active: active !== null && tabs.some((tab) => tab.id === active) ? active : (tabs.at(-1)?.id ?? null),
    keep: value.keep === true,
    agent: {
      using: agent.using === true,
      action: typeof agent.action === "string" ? text(agent.action, 80) : null,
      at: count(agent.at),
    },
    stopped: value.stopped === true,
  };
}

/** Rust's console read: only entries with a number, a listed level and words. */
export function parseConsole(value: unknown): { entries: ConsoleEntry[]; next: number } {
  const answer = isRecord(value) ? value : {};
  const entries = (Array.isArray(answer.entries) ? answer.entries : []).flatMap((entry): ConsoleEntry[] => {
    if (!isRecord(entry)) return [];
    const seq = count(entry.seq);
    const level = LEVELS.find((item) => item === entry.level);
    const words = text(entry.text, 500);
    return seq === null || !level || !words ? [] : [{ seq, level, text: words, at: count(entry.at) ?? 0 }];
  });
  return { entries, next: count(answer.next) ?? entries.at(-1)?.seq ?? 0 };
}

/** Adds newly read lines after those already shown (none twice), keeping the newest `CONSOLE_KEEP`. */
export function mergeConsole(shown: readonly ConsoleEntry[], read: readonly ConsoleEntry[]): ConsoleEntry[] {
  const last = shown.at(-1)?.seq ?? -1;
  return [...shown, ...read.filter((entry) => entry.seq > last)].slice(-CONSOLE_KEEP);
}

/** A tab's name in the strip: the page's title, else its address without the scheme. */
export function tabName(tab: BrowserTab): string {
  if (tab.title) return tab.title;
  const bare = tab.url.replace(/^https?:\/\//, "").replace(/\/$/, "");
  return bare || "New tab";
}

/** The lane's tab already at its dev server (the one shown first), else null: Open in browser brings it forward rather
 *  than opening another. */
export function devServerTab(lane: BrowserLane | undefined, port: number): number | null {
  const shown = shownTab(lane);
  if (shown && atPort(shown.url, port)) return shown.id;
  return lane?.tabs.find((tab) => atPort(tab.url, port))?.id ?? null;
}

const atPort = (url: string, port: number) =>
  [`http://127.0.0.1:${port}`, `http://localhost:${port}`].some((origin) => url === origin || url.startsWith(`${origin}/`));

/** What stands in the page's place while there is none to show; null once there is. `server`: the lane's dev server. */
export function pageWait(tab: BrowserTab | null, server?: { state: string; port: number }): { line: string; reload: boolean } | null {
  const app = !!tab && !!server && atPort(tab.url, server.port);
  const coming = !!tab?.loading && !tab.started;
  if (server?.state === "starting" && (!tab || (app && (tab.failed || coming)))) return { line: "Starting the app", reload: false };
  if (tab?.failed) return { line: "The page didn't open", reload: true };
  if (coming && !tab?.title) return { line: app ? "Waiting for the app to answer" : "Loading the page", reload: false };
  return null;
}

/** The tab the view shows: the active one, else the last. */
export function shownTab(lane: BrowserLane | undefined): BrowserTab | null {
  if (!lane?.tabs.length) return null;
  return lane.tabs.find((tab) => tab.id === lane.active) ?? lane.tabs.at(-1) ?? null;
}

/** The banner over the browser: the agent at work (with Stop), or stopped (with Let it use it again), or nothing. An agent
 *  whose turn is over uses nothing, though its limits on where the pages may go hold a little longer (`using`). */
export function agentBanner(lane: BrowserLane | undefined, agent: string, working: boolean): { kind: "using"; line: string; detail: string | null } | { kind: "stopped"; line: string } | null {
  if (!lane) return null;
  if (lane.stopped) return { kind: "stopped", line: BROWSER_WORDS.stopped };
  if (lane.agent.using && working) return { kind: "using", line: `${agent} is using this browser`, detail: lane.agent.action };
  return null;
}

/** A console line's tone: errors and dialogs stand out; the rest is quiet. */
export function levelTone(level: ConsoleLevel): "danger" | "warning" | "quiet" {
  return level === "error" ? "danger" : level === "warn" || level === "dialog" ? "warning" : "quiet";
}
