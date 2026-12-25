// Development only: a lane's browser over `?preview=environment&state=running&browser=<mode>` (the followed lane's
// Browser view), answering the browser's commands as Rust would (src-tauri/src/browser.rs):
//   &browser=empty        nothing open yet, the dev server running: Open the dev server
//   &browser=tabs         three tabs (the dev server, its settings page, the docs), the console with lines
//   &browser=agent        the lane's agent is using the browser: the banner with its last action and Stop
//   &browser=stopped      the person stopped it: Let the agent use it again
//   &browser=keep         the lane keeps its own sign-ins
//   &browser=refused      a typed file: address refused, said plainly
//   &browser=waiting      the app's first page is still coming (with state=starting: the app starts)
//   &browser=failed       the page didn't open: Reload
//   &browser=window       the tabs are the person's own, in windows
//   &width=390            how wide the pages are (1200 without it)
//   &browser=unavailable  a computer without the browser (Windows)
// `&agents=old`: an engine without laneBrowserV1. Nothing here opens a page.

import { emit } from "@tauri-apps/api/event";

import { laneView } from "../terminal/laneView.ts";
import type { Store } from "../store.ts";

const mode = () => new URLSearchParams(location.search).get("browser");

export const tab = (id: number, url: string, title: string, extra: Record<string, unknown> = {}) =>
  ({ id, url, title, loading: false, canBack: id === 1, canForward: false, width: Number(new URLSearchParams(location.search).get("width")) || 1200, started: extra.loading !== true, failed: false, window: mode() === "window", ...extra });

const TABS = [
  tab(1, "http://127.0.0.1:41000/refunds", "Refunds · Acme admin"),
  tab(2, "http://127.0.0.1:41000/settings/billing", "Billing settings · Acme admin"),
  tab(3, "https://react.dev/reference/react/useActionState", "useActionState – React", { canBack: false }),
];

const CONSOLE = [
  { seq: 1, level: "info", text: "[vite] connected.", at: 1766250000000 },
  { seq: 2, level: "log", text: "Refunds loaded: 24 rows in 182 ms", at: 1766250000400 },
  { seq: 3, level: "warn", text: "Warning: Each child in a list should have a unique \"key\" prop. Check the render method of `RefundTable`.", at: 1766250001200 },
  { seq: 4, level: "error", text: "TypeError: Cannot read properties of undefined (reading 'amount') at RefundRow (src/refunds/RefundRow.tsx:31:22)", at: 1766250003900 },
  { seq: 5, level: "dialog", text: "confirm, answered Cancel: Issue a refund of $129.00?", at: 1766250004100 },
];

/** A cloud run's live preview (`?preview=cloud&live=open|over|starting|asleep|…`: what Open preview answers). */
const LIVE = "70000000-0000-4000-a000-0000000000aa";
export const lanes = new Map<string, Record<string, unknown>>();

export function laneFor(thread: string) {
  const m = mode();
  const tabs = m === "empty" || m === "refused" ? []
    : m === "waiting" || m === "failed" ? [tab(1, "http://127.0.0.1:41000/", "", { loading: m === "waiting", failed: m === "failed", canBack: false })] : TABS;
  return {
    thread,
    tabs,
    active: tabs.length ? 1 : null,
    keep: m === "keep",
    agent: m === "agent" ? { using: true, action: "Clicked e14", at: Date.now() } : { using: false, action: null, at: null },
    stopped: m === "stopped",
  };
}

/** Rust's answers to the browser's commands; undefined for any other command. */
export function previewBrowserCommand(command: string, args: Record<string, unknown>): unknown {
  if (command === "cloud_preview_open") {
    const live = new URLSearchParams(location.search).get("live");
    if (live !== "open" && live !== "over") return { state: live ?? "host" };
    const lane = { ...laneFor(LIVE), tabs: [tab(1, "", "")], active: 1 };
    lanes.set(LIVE, lane);
    void emit("browser://state", { thread: LIVE, lane });
    return { state: "open", lane: LIVE, endsAt: Date.now() + (live === "over" ? -1 : 900_000) };
  }
  if (!command.startsWith("browser_")) return undefined;
  const thread = String(args.thread ?? "");
  const lane = lanes.get(thread) ?? laneFor(thread);
  lanes.set(thread, lane);
  const update = (change: Record<string, unknown>) => {
    const next = { ...lane, ...change };
    lanes.set(thread, next);
    void emit("browser://state", { thread, lane: next });
    return next;
  };
  switch (command) {
    case "browser_support":
      return mode() === "unavailable" ? { available: false, pick: false, profiles: false } : { available: true, pick: true, profiles: true };
    case "browser_check_page":
      return { opened: true, blank: false, errors: [] };
    case "browser_state":
      return lane;
    case "browser_open":
      if (typeof args.address === "string" && args.address.startsWith("file:")) {
        throw { reason: "browserAddressRefused", message: "Vix Code's browser opens web addresses (http or https) only." };
      }
      return update({ tabs: [tab(1, "http://127.0.0.1:41000/", "Acme admin")], active: 1 });
    case "browser_show":
      return update({ active: args.tab });
    case "browser_width":
      return update({ tabs: (lane.tabs as { id: number }[]).map((item) => item.id === args.tab ? { ...item, width: args.width } : item) });
    case "browser_close": {
      const tabs = (lane.tabs as { id: number }[]).filter((item) => item.id !== args.tab);
      return update({ tabs, active: tabs.at(-1)?.id ?? null });
    }
    case "browser_set_profile":
      return update({ keep: args.keep === true });
    case "browser_forget_profile":
      return update({ keep: false, tabs: [], active: null });
    case "browser_stop_agent":
      return update({ stopped: true, agent: { using: false, action: null, at: Date.now() } });
    case "browser_allow_agent":
      return update({ stopped: false });
    case "browser_console": {
      const after = Number(args.after) || 0;
      return { entries: args.tab === 1 ? CONSOLE.filter((entry) => entry.seq > after) : [], next: args.tab === 1 ? CONSOLE.length : 0, dropped: 0 };
    }
    case "browser_reload":
      return update({ tabs: (lane.tabs as { id: number }[]).map((item) => item.id === args.tab ? { ...item, failed: false, title: "Acme admin" } : item) });
    case "browser_check_page":
      return { opened: true, blank: false, errors: [] };
    case "browser_pick":
      return { outcome: "cancelled" };
    default:
      return lane;
  }
}

/** Shows the followed lane's Browser view, and in `refused` types a file address as the person would. */
export async function seedBrowser(store: Store, request: string) {
  const m = mode();
  const thread = store.get().requests[request]?.followed;
  if (!m || !thread) return;
  laneView.setTab(thread, "Browser");
  await store.browser.refresh(thread);
  if (m === "refused") await store.browser.open(thread, "file:///Users/someone/.ssh/id_ed25519");
}
