// The window's own tabs, beside the page on screen: the project terminals (TerminalPage.tsx), then the browser tabs
// (BrowserPage.tsx). Beside which page they stand and which tab is next; and for terminals, which project a new one opens
// in and what it's called there. Pure, for the tests: the store keeps the lists (`terminalPages`, `browser.pages`) and the
// core owns the shells (src-tauri/src/terminal_page.rs) and the pages (src-tauri/src/browser_tabs.rs).

import type { MachineAddress } from "../terminal/machines.ts";
import { placeExists, placeKey, type Place, type Places, type ViewHistory } from "./history.ts";
import { clipAtWord } from "./treeText.ts";

/** One terminal of the person's: a tab of the strip, in a project's folder or on another machine. */
export interface TerminalPage {
  id: string;
  /** The registered project whose folder it's in. */
  project?: string;
  /** The machine it's on, reached over SSH (terminal/machines.ts). */
  machine?: string;
  /** The address its terminal started with, while the machine has another one now. */
  address?: MachineAddress;
  title: string;
}

/** The terminal page that has nothing to open in: no project yet. */
export const NO_TERMINAL = "";

/** A tab of the strip besides the page's own. */
export type StripTab = { kind: "terminal"; id: string } | { kind: "browser"; id: string };
const isTab = (view: Place) => view.kind === "terminal" || view.kind === "browser";
const same = (one: Place) => (other: Place) => placeKey(one) === placeKey(other);

/** The strip's tabs besides the page's own, in its order. */
export function stripTabs(places: Pick<Places, "terminalPages" | "browser">): StripTab[] {
  return [
    ...(places.terminalPages ?? []).map(({ id }) => ({ kind: "terminal" as const, id })),
    ...(places.browser?.pages ?? []).map((id) => ({ kind: "browser" as const, id })),
  ];
}

/** The page the tabs stand beside: the one on screen, or while a tab is, the last one that wasn't. */
export function besideView<V extends Place>(view: V, history: ViewHistory<V>, places: Places, fallback: V): V {
  if (!isTab(view)) return view;
  for (let index = history.back.length - 1; index >= 0; index -= 1) {
    const left = history.back[index]!;
    if (!isTab(left) && placeExists(left, places)) return left;
  }
  return fallback;
}

/** The strip's next or previous tab from `view`: the page, then the tabs in order, round again. Null with one tab. */
export function stepTab<V extends Place>(view: V, beside: V, tabs: readonly V[], delta: 1 | -1): V | null {
  if (!tabs.length) return null;
  const all = [beside, ...tabs];
  const at = tabs.findIndex(same(view)) + 1;
  return all[(at + delta + all.length) % all.length]!;
}

/** Where the window goes when the tab on screen closes: the tab after it, else the one before, else the page. */
export function afterClosing<V extends Place>(closed: V, before: readonly V[], left: readonly V[], beside: V): V {
  const at = before.findIndex(same(closed));
  const still = (tab: V) => left.some(same(tab));
  return before.slice(at + 1).find(still) ?? before.slice(0, Math.max(0, at)).reverse().find(still) ?? beside;
}

/** What choosing a project for a new terminal looks at. */
export interface ProjectChoice {
  projects: readonly { id: string }[];
  requests: Readonly<Record<string, { projectId: string } | undefined>>;
  terminalPages: readonly TerminalPage[];
  /** New request's project, as last chosen there. */
  composing: string | null;
}

/** The project a new terminal opens in: the terminal's or the open request's own, else New request's, else the first.
 *  Null with no project on this computer. */
export function terminalProject(view: Place, beside: Place, choice: ProjectChoice): string | null {
  const known = (id: string | null | undefined) => (id && choice.projects.some((project) => project.id === id) ? id : null);
  if (view.kind === "terminal") {
    const own = known(choice.terminalPages.find((page) => page.id === view.id)?.project);
    if (own) return own;
  }
  const request = beside.kind === "thread" && beside.id ? choice.requests[beside.id]?.projectId : null;
  return known(request) ?? known(choice.composing) ?? choice.projects[0]?.id ?? null;
}

/** A lane's name, short enough for a terminal's tab. */
export function shortCopyName(name: string | undefined): string {
  return clipAtWord((name ?? "").trim(), 22) || "Copy";
}

/** A tab's name in a lane's terminal. A shell nobody named is called after the lane, as a terminal app names a tab after
 *  its folder: the folder itself is a long id. */
export function copyTabTitle(title: string, copy: string): string {
  const number = /^Shell(?: (\d+))?$/.exec(title);
  return number ? `${copy}${number[1] ? ` ${number[1]}` : ""}` : title;
}

/** A folder as people read it: the home folder is ~. */
export function shownFolder(root: string): string {
  return root.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, "~");
}
